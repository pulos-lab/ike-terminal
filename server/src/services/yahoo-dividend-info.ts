/**
 * Nadchodzące dywidendy spółek zagranicznych z Yahoo — trwały magazyn per ticker.
 *
 * DLACZEGO. `/dividends/upcoming` pytało Yahoo w trakcie żądania, po kolei dla
 * każdej pozycji: kalendarz (v10 quoteSummary) i — przy nadchodzącej wypłacie —
 * ostatnie dywidendy do estymaty kwoty (v8 events). Cache był wyłącznie
 * w pamięci, więc po każdym restarcie (deploy) i co 12 h użytkownik czekał na
 * N kolejnych zapytań (portfel z 30 spółkami z USA: 2–4 s).
 *
 * Teraz wynik leży w `price_history.db` (tabela `yahoo_dividend_info`):
 * - wpis świeży (< `DIVIDEND_INFO_TTL_MS`) → bez sieci;
 * - wpis nieaktualny → odpowiedź ze starego, odświeżenie w tle (jedno na ticker);
 * - brak wpisu (pierwszy raz dla tickera) → pobranie w ścieżce żądania.
 *
 * Kalendarz dywidend zmienia się rzadko (spółka ogłasza termin z wyprzedzeniem
 * tygodni), więc odpowiedź sprzed kilku godzin jest dla tego widoku pełnoprawna.
 * Błąd przejściowy niczego nie zapisuje — następne żądanie ponawia.
 */

import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import type { UpcomingDividend } from 'shared';
import { config } from '../config.js';
import { estimateDividendPerShare, assumedPayoutsPerYear } from './dividend-estimate.js';
import {
  fetchDividendCalendar,
  fetchYahooDividendEvents,
  type DividendCalendar,
} from './yahoo-finance.js';

export const DIVIDEND_INFO_TTL_MS = 12 * 3600_000;

/** Okno ostatnich dywidend do estymaty — rok z zapasem na przesunięty termin. */
const EVENTS_LOOKBACK_DAYS = 400;

export interface YahooDividendInfo {
  calendar: DividendCalendar;
  /** Ostatnie dywidendy (data ex, kwota na akcję) — tylko gdy wypłata była w drodze. */
  events: Array<{ date: string; amount: number }>;
}

/** Pozycja potrzebna do zbudowania wpisu (podzbiór pozycji silnika). */
export interface DividendPositionLike {
  ticker: string;
  paperName: string;
  currency: string;
  shares: number;
}

function isoDaysAgo(today: string, days: number): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().split('T')[0];
}

/** Odcięcie przed nami albo wypłata jeszcze w drodze — tylko wtedy wpis ma sens. */
export function isDividendInFlight(cal: DividendCalendar, today: string): boolean {
  if (!cal.exDividendDate) return false;
  if (cal.exDividendDate >= today) return true;
  return cal.paymentDate != null && cal.paymentDate >= today;
}

/**
 * Wpis „nadchodząca dywidenda" z danych Yahoo (null, gdy nic nie nadchodzi).
 * Estymata kwoty: ostatnia realna dywidenda z roku wstecz, fallback roczna
 * stawka / liczba wypłat w roku (`estimateDividendPerShare`).
 */
export function upcomingFromYahooInfo(
  info: YahooDividendInfo,
  pos: DividendPositionLike,
  today: string,
): UpcomingDividend | null {
  const cal = info.calendar;
  if (!isDividendInFlight(cal, today) || !cal.exDividendDate) return null;
  const yearAgo = isoDaysAgo(today, 365);
  const events = info.events.filter((e) => e.date >= yearAgo);
  const perShare = estimateDividendPerShare(
    events,
    cal.dividendRate ?? 0,
    assumedPayoutsPerYear(pos.ticker),
  );
  return {
    ticker: pos.ticker,
    name: pos.paperName,
    exDividendDate: cal.exDividendDate,
    paymentDate: cal.paymentDate,
    estimatedAmount: perShare ? Math.round(perShare * pos.shares * 100) / 100 : 0,
    currency: pos.currency,
    shares: pos.shares,
    dividendPerShare: perShare,
    // Yahoo zwraca yield jako ułamek (0.042); kalendarz GPW jako procent (4.2).
    // Normalizujemy do procentów — jednostka zadeklarowana w typie UpcomingDividend.
    dividendYield: cal.dividendYield !== null ? cal.dividendYield * 100 : null,
    source: 'yahoo',
  };
}

export interface DividendInfoStore {
  get(ticker: string): { info: YahooDividendInfo; fetchedAt: number } | null;
  put(ticker: string, info: YahooDividendInfo, fetchedAt: number): void;
}

export function createDividendInfoStore(options: { dbFile?: string } = {}): DividendInfoStore {
  // Pod vitestem pamięć — testy nie mogą pisać do prawdziwej price_history.db.
  const dbFile =
    options.dbFile ??
    (process.env.VITEST ? ':memory:' : path.join(config.dataDir, 'price_history.db'));
  let db: Database.Database | null = null;

  function getDb(): Database.Database {
    if (!db) {
      if (dbFile !== ':memory:') {
        const dir = path.dirname(dbFile);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      }
      db = new Database(dbFile);
      db.pragma('journal_mode = WAL');
      db.exec(`
        CREATE TABLE IF NOT EXISTS yahoo_dividend_info (
          ticker     TEXT PRIMARY KEY,
          info_json  TEXT NOT NULL,
          fetched_at INTEGER NOT NULL
        );
      `);
    }
    return db;
  }

  return {
    get(ticker) {
      try {
        const row = getDb()
          .prepare('SELECT info_json, fetched_at FROM yahoo_dividend_info WHERE ticker = ?')
          .get(ticker) as { info_json: string; fetched_at: number } | undefined;
        if (!row) return null;
        return { info: JSON.parse(row.info_json) as YahooDividendInfo, fetchedAt: row.fetched_at };
      } catch (err) {
        // Uszkodzony wpis/baza → jak brak wpisu (pytamy sieć, jak dawniej).
        console.warn(`[dividend-info] odczyt ${ticker} nieudany:`, (err as Error).message);
        return null;
      }
    },
    put(ticker, info, fetchedAt) {
      try {
        getDb()
          .prepare(
            `INSERT INTO yahoo_dividend_info (ticker, info_json, fetched_at) VALUES (?, ?, ?)
             ON CONFLICT(ticker) DO UPDATE SET
               info_json = excluded.info_json, fetched_at = excluded.fetched_at`,
          )
          .run(ticker, JSON.stringify(info), fetchedAt);
      } catch (err) {
        console.warn(`[dividend-info] zapis ${ticker} nieudany:`, (err as Error).message);
      }
    },
  };
}

export interface DividendInfoService {
  /** Dane dywidendowe tickera albo null (Yahoo nie odpowiedziało, a wpisu brak). */
  get(ticker: string): Promise<YahooDividendInfo | null>;
  /** Czeka na trwające odświeżenia w tle (testy). */
  settle(): Promise<void>;
}

export function createDividendInfoService(deps: {
  store: DividendInfoStore;
  /** null = błąd przejściowy albo symbol nieznany — nic nie zapisujemy. */
  fetchCalendar: (ticker: string) => Promise<DividendCalendar | null>;
  fetchEvents: (ticker: string, since: string) => Promise<Array<{ date: string; amount: number }>>;
  now?: () => number;
}): DividendInfoService {
  const now = deps.now ?? (() => Date.now());
  const inFlight = new Map<string, Promise<YahooDividendInfo | null>>();

  async function doFetch(ticker: string): Promise<YahooDividendInfo | null> {
    const calendar = await deps.fetchCalendar(ticker);
    if (!calendar) return null;
    const today = new Date(now()).toISOString().split('T')[0];
    // Ostatnie dywidendy tylko przy wypłacie w drodze — inaczej estymata
    // nie jest potrzebna, a to drugie zapytanie na ticker.
    const events = isDividendInFlight(calendar, today)
      ? await deps.fetchEvents(ticker, isoDaysAgo(today, EVENTS_LOOKBACK_DAYS))
      : [];
    const info: YahooDividendInfo = { calendar, events };
    deps.store.put(ticker, info, now());
    return info;
  }

  function refresh(ticker: string): Promise<YahooDividendInfo | null> {
    let p = inFlight.get(ticker);
    if (!p) {
      p = doFetch(ticker)
        .catch((err) => {
          console.warn(`[dividend-info] ${ticker}:`, (err as Error).message);
          return null;
        })
        .finally(() => inFlight.delete(ticker));
      inFlight.set(ticker, p);
    }
    return p;
  }

  return {
    async get(ticker) {
      const entry = deps.store.get(ticker);
      if (!entry) return refresh(ticker);
      if (now() - entry.fetchedAt >= DIVIDEND_INFO_TTL_MS) void refresh(ticker);
      return entry.info;
    },
    async settle() {
      await Promise.all([...inFlight.values()]);
    },
  };
}

let service: DividendInfoService | null = null;

/** Leniwy singleton — baza otwiera się przy pierwszym użyciu. */
export function getDividendInfoService(): DividendInfoService {
  service ??= createDividendInfoService({
    store: createDividendInfoStore(),
    fetchCalendar: fetchDividendCalendar,
    fetchEvents: (ticker, since) => fetchYahooDividendEvents(ticker, since),
  });
  return service;
}
