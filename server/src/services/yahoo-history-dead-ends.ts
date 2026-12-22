/**
 * Ślepe zaułki historii dziennej Yahoo — pamięć odpowiedzi, które się nie zmienią.
 *
 * DLACZEGO. Po restarcie serwera (deploy) i co dobę pierwsze przeliczenie
 * dashboardu pytało Yahoo o historię papierów, dla których odpowiedź znamy
 * z góry. Pomiar na portfelu ze 180 wpisami: ~90 z ~175 zapytań w ścieżce
 * żądania kończyło się błędem, każde za globalnym limiterem Yahoo (4 naraz):
 *
 * 1. **Wygasłe opcje** (63×404) — Yahoo usuwa kontrakt po terminie, więc
 *    historii po tickerze OCC już nie ma. Rozpoznajemy je po dacie z tickera,
 *    bez pytania sieci (`isLongExpiredOption`).
 * 2. **Papiery nieznane Yahoo** (7×404: delisty typu CS, FRC, GGPI) —
 *    odpowiedź „No data found, symbol may be delisted". Utrwalamy ją na
 *    `NOT_FOUND_TTL_MS`; po tym czasie jedno ponowne sprawdzenie.
 * 3. **Pobieranie wstecz sprzed debiutu** (16×400: ARM, RIVN, opcje z 2027) —
 *    portfel prosi o historię od swojej pierwszej transakcji, a papier
 *    notowany jest od później. Yahoo odpowiada 400 „Data doesn't exist for
 *    startDate…" (albo 200 bez słupków) i trwały cache nigdy nie „pokrywa
 *    początku", więc pytanie wracało przy każdym przeliczeniu. Utrwalamy
 *    dolną granicę: „przed tą datą Yahoo nic nie ma" (`FLOOR_TTL_MS`).
 *
 * Wszystko leży w `price_history.db`, bo cały problem to restart — pamięć
 * procesu by go nie przeżyła. Błąd przejściowy (sieć, 5xx, 429, otwarty
 * bezpiecznik) NICZEGO tu nie zapisuje.
 */

import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { parseOccTicker } from 'shared';
import { config } from '../config.js';

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Jak długo wierzymy 404. Krótko, bo pomyłka jest kosztowna w jedną stronę:
 * świeży debiut albo symbol chwilowo nieznany Yahoo dostałby cenę dopiero po
 * tym czasie. 6 h pokrywa serię deployów jednego dnia.
 */
export const NOT_FOUND_TTL_MS = 6 * HOUR_MS;

/** Dolna granica historii (debiut) praktycznie się nie zmienia — sprawdzamy raz w miesiącu. */
export const FLOOR_TTL_MS = 30 * DAY_MS;

/**
 * Po ilu dniach od terminu opcja na pewno nie ma już historii u Yahoo. Zapas na
 * zamknięcie sesji wygaśnięcia, które dociera dzień–dwa później.
 */
export const OPTION_EXPIRED_GRACE_DAYS = 7;

/** Opcja (ticker OCC), której termin minął ponad `OPTION_EXPIRED_GRACE_DAYS` dni przed `today`. */
export function isLongExpiredOption(ticker: string, today: string): boolean {
  const opt = parseOccTicker(ticker);
  if (!opt) return false;
  const cutoff = new Date(`${opt.expiry}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() + OPTION_EXPIRED_GRACE_DAYS);
  return cutoff.toISOString().split('T')[0] < today;
}

interface DeadEndRow {
  not_found_at: number | null;
  floor_date: string | null;
  floor_checked_at: number | null;
}

let db: Database.Database | null = null;

function getDb(): Database.Database {
  if (!db) {
    // Pod vitestem pamięć — testy ścieżki cen nie mogą pisać do prawdziwej
    // price_history.db (wzorzec live-quote-store / split-events-store).
    const dbFile = process.env.VITEST ? ':memory:' : path.join(config.dataDir, 'price_history.db');
    if (dbFile !== ':memory:') {
      const dir = path.dirname(dbFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    }
    db = new Database(dbFile);
    db.pragma('journal_mode = WAL');
    db.exec(`
      CREATE TABLE IF NOT EXISTS yahoo_history_dead_ends (
        ticker           TEXT PRIMARY KEY,
        not_found_at     INTEGER,
        floor_date       TEXT,
        floor_checked_at INTEGER
      );
    `);
  }
  return db;
}

function readRow(ticker: string): DeadEndRow | null {
  try {
    const row = getDb()
      .prepare(
        'SELECT not_found_at, floor_date, floor_checked_at FROM yahoo_history_dead_ends WHERE ticker = ?',
      )
      .get(ticker) as DeadEndRow | undefined;
    return row ?? null;
  } catch (err) {
    // Uszkodzona baza → zachowujemy się jak bez wpisu (pytamy sieć, jak dawniej).
    console.warn(`[yahoo-dead-ends] odczyt ${ticker} nieudany:`, (err as Error).message);
    return null;
  }
}

function write(sql: string, ...args: unknown[]): void {
  try {
    getDb()
      .prepare(sql)
      .run(...args);
  } catch (err) {
    console.warn('[yahoo-dead-ends] zapis nieudany:', (err as Error).message);
  }
}

/** Yahoo odpowiedziało 404 na ten ticker mniej niż `NOT_FOUND_TTL_MS` temu. */
export function isYahooHistoryNotFound(ticker: string, nowMs: number): boolean {
  const at = readRow(ticker)?.not_found_at;
  return at != null && nowMs - at < NOT_FOUND_TTL_MS;
}

export function noteYahooHistoryNotFound(ticker: string, nowMs: number): void {
  write(
    `INSERT INTO yahoo_history_dead_ends (ticker, not_found_at) VALUES (?, ?)
     ON CONFLICT(ticker) DO UPDATE SET not_found_at = excluded.not_found_at`,
    ticker,
    nowMs,
  );
}

/** Yahoo oddało dane — wcześniejsze 404 przestaje obowiązywać. */
export function clearYahooHistoryNotFound(ticker: string): void {
  write(
    'UPDATE yahoo_history_dead_ends SET not_found_at = NULL WHERE ticker = ? AND not_found_at IS NOT NULL',
    ticker,
  );
}

/**
 * Data, przed którą Yahoo nie ma historii tickera (sprawdzone w ostatnich
 * `FLOOR_TTL_MS`), albo null.
 */
export function getYahooHistoryFloor(ticker: string, nowMs: number): string | null {
  const row = readRow(ticker);
  if (!row?.floor_date || row.floor_checked_at == null) return null;
  return nowMs - row.floor_checked_at < FLOOR_TTL_MS ? row.floor_date : null;
}

export function noteYahooHistoryFloor(ticker: string, floorDate: string, nowMs: number): void {
  write(
    `INSERT INTO yahoo_history_dead_ends (ticker, floor_date, floor_checked_at) VALUES (?, ?, ?)
     ON CONFLICT(ticker) DO UPDATE SET
       floor_date = excluded.floor_date,
       floor_checked_at = excluded.floor_checked_at`,
    ticker,
    floorDate,
    nowMs,
  );
}

/** Tylko do testów: czyści tabelę (baza pod vitestem żyje w pamięci procesu). */
export function resetYahooHistoryDeadEndsForTests(): void {
  write('DELETE FROM yahoo_history_dead_ends');
}
