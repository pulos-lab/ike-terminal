/**
 * Zdarzenia splitów z Yahoo — trwały magazyn per ticker zamiast cache'u per okno dat.
 *
 * DLACZEGO. Silnik pyta o zdarzenia splitów w czterech miejscach, każde z innym
 * oknem: proaktywny skan trzymanych papierów (`fetchSplitsForHeldTickers`, od
 * pierwszej transakcji), spółki bazowe opcji (od startu historii), rozliczenie
 * wygasłych opcji (od dnia wygaśnięcia) i potwierdzanie heurystyki /
 * samonaprawa dat (do JUTRA). Dawny cache trzymał wynik w pamięci 12 h pod
 * kluczem `ticker+start+end`, więc ten sam ticker szedł do sieci kilka razy,
 * a po każdym restarcie (deploy) i co dobę (data w kluczu) wszystko od nowa.
 * Pomiar 2026-12-21 na portfelu ze 180 wpisami: 133 zapytania o splity
 * w ścieżce JEDNEGO wczytania dashboardu po restarcie, za globalnym limiterem
 * Yahoo (4 naraz) — razem z resztą 5–11 s zamiast milisekund.
 *
 * JAK. Jedno zapytanie `range=max` oddaje CAŁĄ historię splitów tickera
 * (~30–40 KB, ~80 ms). Trzymamy ją w `price_history.db` (przeżywa restart),
 * a okno każdego wołającego przycinamy w pamięci — wynik jest identyczny jak
 * z zapytania o samo okno (zdarzenie ma znacznik otwarcia sesji, więc
 * `[start, end)` po dacie UTC = `[period1, period2)` po znaczniku).
 *
 * KIEDY SIEĆ:
 * - brak wpisu (pierwszy raz dla tickera) → pobranie w ścieżce żądania, jak dotąd;
 * - wpis świeży (`ok` < 12 h, `not_found` < 7 dni) → zero sieci;
 * - wpis nieaktualny → odpowiedź ze starego wpisu, odświeżenie w TLE (jedno na
 *   ticker); zmiana listy zdarzeń podbija `getSplitEventsVersion()`, który
 *   siedzi w kluczach memo historii i pozycji — nowy split wchodzi przy
 *   następnym żądaniu, bez czekania na wygaśnięcie memo;
 * - okno sięga POZA dziś (dzień ex: potwierdzenie heurystyki, samonaprawa dat)
 *   i wpis ma > 1 h → pobranie w ścieżce żądania. Yahoo dopisuje zdarzenie
 *   rano w dniu ex; te ścieżki odpalają się tylko przy dowodzie splitu, więc
 *   koszt jest rzadki, a bez tego wracałby błąd SNDK (data zastępcza);
 * - błąd sieci / otwarty bezpiecznik → nic nie zapisujemy, zwracamy to, co jest
 *   (albo pustą listę, jak dawny `catch`), kolejne żądanie spróbuje ponownie.
 */
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { config } from '../config.js';

export interface SplitEvent {
  /** Data UTC znacznika zdarzenia (YYYY-MM-DD) — jak w dawnym `fetchYahooSplitEvents`. */
  date: string;
  ratio: number;
}

export type SplitHistoryStatus = 'ok' | 'not_found';

export interface StoredSplitHistory {
  status: SplitHistoryStatus;
  /** Wszystkie zdarzenia tickera, posortowane po dacie, BEZ sklejania duplikatów. */
  events: SplitEvent[];
  /** Moment pobrania (ms od epoki). */
  fetchedAt: number;
}

/** Wynik pobrania z sieci; `null` = błąd przejściowy (sieć, bezpiecznik) — nie zapisujemy. */
export type SplitHistoryFetchResult = { status: SplitHistoryStatus; events: SplitEvent[] } | null;

export interface SplitEventsStore {
  get(ticker: string): StoredSplitHistory | null;
  put(ticker: string, value: StoredSplitHistory): void;
}

/** Po jakim czasie wpis `ok` uznajemy za nieaktualny (odświeżenie w tle). */
export const SPLIT_HISTORY_OK_TTL_MS = 12 * 60 * 60 * 1000;
/** Ticker nieznany Yahoo (404 / 200 bez wyniku) — sprawdzamy ponownie po tygodniu. */
export const SPLIT_HISTORY_NOT_FOUND_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Okno sięgające poza dziś wymaga wpisu nie starszego niż to. */
export const SPLIT_HISTORY_TODAY_MAX_AGE_MS = 60 * 60 * 1000;

interface SplitEventsRow {
  status: string;
  events_json: string;
  fetched_at: number;
}

export function createSplitEventsStore(options: { dbFile?: string } = {}): SplitEventsStore {
  // Pod vitestem domyślnie pamięć — testy dotykające ścieżki cen nie mogą
  // pisać do prawdziwej price_history.db (wzorzec live-quote-store).
  const defaultFile = process.env.VITEST
    ? ':memory:'
    : path.join(config.dataDir, 'price_history.db');
  const dbFile = options.dbFile ?? defaultFile;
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
        CREATE TABLE IF NOT EXISTS split_events (
          ticker      TEXT PRIMARY KEY,
          status      TEXT NOT NULL,
          events_json TEXT NOT NULL,
          fetched_at  INTEGER NOT NULL
        );
      `);
    }
    return db;
  }

  return {
    get(ticker) {
      try {
        const row = getDb()
          .prepare('SELECT status, events_json, fetched_at FROM split_events WHERE ticker = ?')
          .get(ticker) as SplitEventsRow | undefined;
        if (!row) return null;
        const status: SplitHistoryStatus = row.status === 'not_found' ? 'not_found' : 'ok';
        const parsed: unknown = JSON.parse(row.events_json);
        const events = Array.isArray(parsed) ? (parsed as SplitEvent[]) : [];
        return { status, events, fetchedAt: row.fetched_at };
      } catch (err) {
        // Uszkodzony wpis/baza → zachowujemy się jak przy braku wpisu (sieć).
        console.warn(`[split-events] odczyt ${ticker} nieudany:`, (err as Error).message);
        return null;
      }
    },
    put(ticker, value) {
      try {
        getDb()
          .prepare(
            `INSERT INTO split_events (ticker, status, events_json, fetched_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(ticker) DO UPDATE SET
               status = excluded.status,
               events_json = excluded.events_json,
               fetched_at = excluded.fetched_at`,
          )
          .run(ticker, value.status, JSON.stringify(value.events), value.fetchedAt);
      } catch (err) {
        console.warn(`[split-events] zapis ${ticker} nieudany:`, (err as Error).message);
      }
    },
  };
}

/**
 * Przycięcie do okna `[startDate, endDate)` + sklejenie duplikatów Yahoo (ten sam
 * split w dwóch sąsiednich dniach, np. EDU 1:10 na 2022-04-07 i 2022-04-08 —
 * zliczenie obu podwoiłoby korektę). Kolejność jak w dawnym kodzie: najpierw
 * okno, potem sklejanie — wynik bit w bit jak z zapytania o samo okno.
 */
export function selectSplitEventsInWindow(
  events: SplitEvent[],
  startDate: string,
  endDate: string,
): SplitEvent[] {
  const inWindow = events
    .filter((e) => e.date >= startDate && e.date < endDate)
    .sort((a, b) => a.date.localeCompare(b.date));
  const out: SplitEvent[] = [];
  for (const e of inWindow) {
    const prev = out[out.length - 1];
    if (
      prev &&
      Math.abs(prev.ratio - e.ratio) < 1e-9 &&
      Math.abs(Date.parse(e.date) - Date.parse(prev.date)) <= 4 * 86_400_000
    ) {
      continue;
    }
    out.push(e);
  }
  return out;
}

function sameEvents(a: SplitEvent[], b: SplitEvent[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((e, i) => e.date === b[i].date && Math.abs(e.ratio - b[i].ratio) < 1e-12);
}

/**
 * Globalny licznik zmian list zdarzeń splitów (dowolny ticker). Siedzi
 * w kluczach memo historii i pozycji: gdy odświeżenie w tle przyniesie nowy
 * split, następne żądanie przelicza portfel zamiast podawać memo sprzed niego.
 * Stan modułu, nie serwisu — memo importuje go bez zależności od yahoo-finance
 * (testy silnika mockują tamten moduł w całości).
 */
let splitEventsVersion = 0;

export function getSplitEventsVersion(): number {
  return splitEventsVersion;
}

function bumpSplitEventsVersion(): void {
  splitEventsVersion += 1;
}

export interface SplitEventsService {
  /** Zdarzenia w oknie `[startDate, endDate)`; `endDate` domyślnie dziś (UTC). */
  getEvents(ticker: string, startDate: string, endDate?: string): Promise<SplitEvent[]>;
  /** Do testów: czeka na zakończenie odświeżeń w tle. */
  settle(): Promise<void>;
}

export function createSplitEventsService(deps: {
  store: SplitEventsStore;
  fetchHistory: (ticker: string) => Promise<SplitHistoryFetchResult>;
  now?: () => number;
  /** Wołane, gdy odświeżenie zmieniło listę istniejącego wpisu (domyślnie globalny licznik). */
  onChange?: () => void;
}): SplitEventsService {
  const now = deps.now ?? (() => Date.now());
  const onChange = deps.onChange ?? bumpSplitEventsVersion;
  const inFlight = new Map<string, Promise<StoredSplitHistory | null>>();

  function isStale(stored: StoredSplitHistory, nowMs: number): boolean {
    const ttl = stored.status === 'ok' ? SPLIT_HISTORY_OK_TTL_MS : SPLIT_HISTORY_NOT_FOUND_TTL_MS;
    return nowMs - stored.fetchedAt >= ttl;
  }

  /** Pobranie z sieci + zapis; jedno w locie na ticker. `null` = błąd przejściowy. */
  function refresh(ticker: string): Promise<StoredSplitHistory | null> {
    const existing = inFlight.get(ticker);
    if (existing) return existing;
    const promise = (async () => {
      const previous = deps.store.get(ticker);
      let result: SplitHistoryFetchResult;
      try {
        result = await deps.fetchHistory(ticker);
      } catch (err) {
        console.error(`Yahoo split events fetch failed for ${ticker}:`, err);
        result = null;
      }
      if (!result) return null;
      const sorted = [...result.events].sort((a, b) => a.date.localeCompare(b.date));
      const stored: StoredSplitHistory = {
        status: result.status,
        events: sorted,
        fetchedAt: now(),
      };
      deps.store.put(ticker, stored);
      // Zmiana listy przy ISTNIEJĄCYM wpisie = wcześniejsze przeliczenia szły na
      // starych danych → nowa wersja unieważnia memo. Pierwszy wpis nie: ten,
      // kto go pobrał, czekał na niego w ścieżce żądania.
      if (previous && !sameEvents(previous.events, sorted)) onChange();
      return stored;
    })().finally(() => inFlight.delete(ticker));
    inFlight.set(ticker, promise);
    return promise;
  }

  return {
    async getEvents(ticker, startDate, endDate) {
      const nowMs = now();
      const today = new Date(nowMs).toISOString().split('T')[0];
      const end = endDate || today;
      const stored = deps.store.get(ticker);

      let events: SplitEvent[];
      if (!stored) {
        events = (await refresh(ticker))?.events ?? [];
      } else if (end > today && nowMs - stored.fetchedAt > SPLIT_HISTORY_TODAY_MAX_AGE_MS) {
        events = ((await refresh(ticker)) ?? stored).events;
      } else {
        if (isStale(stored, nowMs)) {
          void refresh(ticker).catch(() => {
            /* obsłużone w refresh */
          });
        }
        events = stored.events;
      }
      return selectSplitEventsInWindow(events, startDate, end);
    },
    async settle() {
      await Promise.allSettled([...inFlight.values()]);
    },
  };
}
