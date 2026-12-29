/**
 * Trwały magazyn odpowiedzi zewnętrznych serwisów, wspólny dla wszystkich
 * użytkowników. Trzy zasady:
 *  - każde źródło ma własny termin ważności, więc raport kwartalny nie jest
 *    pobierany co dzień tylko dlatego, że co dzień zmieniają się prognozy,
 *  - po awarii kolejne próby są coraz rzadsze,
 *  - przeterminowany zapis oddajemy od razu, a odświeżamy w tle,
 *  - ostatnia dobra odpowiedź zostaje zapasem na czas awarii (`staleSince`).
 */
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { config } from '../../config.js';
import type { SourceResult } from './sources/source-result.js';

const HOUR = 3600_000;
export const DAY_MS = 24 * HOUR;
/** Przerwy po kolejnych nieudanych próbach. */
export const RETRY_DELAYS_MS = [HOUR / 4, HOUR, 4 * HOUR, 12 * HOUR, DAY_MS];
/** „Nie mamy takiej spółki” zmienia się rzadko. */
export const MISSING_TTL_MS = 7 * DAY_MS;

/** `staleSince` = źródło teraz nie odpowiada, dane są z tej chwili (epoch ms). */
export type Loaded<T> =
  | { status: 'ok'; data: T; fetchedAt: number; staleSince?: number }
  | { status: 'missing' }
  | { status: 'failed' };

interface Entry {
  status: 'ok' | 'missing' | 'failed';
  json: string | null;
  fetchedAt: number;
  failures: number;
  retryAt: number;
}

export interface ReadOptions<T> {
  source: string;
  symbol: string;
  ttlMs: number | ((data: T) => number);
  missingTtlMs?: number;
  /** Odpowiedź starsza niż ta chwila jest nieważna, np. pobrana przed splitem. */
  notBefore?: number;
  load: () => Promise<SourceResult<T>>;
}

export interface SourceCache {
  read<T>(options: ReadOptions<T>): Promise<Loaded<T>>;
}

/** Wersja kształtu danych — zmiana typów w `sources/*` wymaga podbicia. */
const VERSION = 4;
/** Do tylu terminów ważności zapis jest na tyle świeży, że nie każemy na niego czekać. */
const BACKGROUND_TTLS = 3;

export function createSourceCache(
  options: { dbFile?: string; now?: () => number } = {},
): SourceCache {
  const now = options.now ?? (() => Date.now());
  // Pod vitestem pamięć — testy nie mogą pisać do prawdziwej price_history.db.
  const dbFile =
    options.dbFile ??
    (process.env.VITEST ? ':memory:' : path.join(config.dataDir, 'price_history.db'));
  let db: Database.Database | null = null;
  const inFlight = new Map<string, Promise<Loaded<unknown>>>();

  const open = (): Database.Database => {
    if (!db) {
      if (dbFile !== ':memory:') fs.mkdirSync(path.dirname(dbFile), { recursive: true });
      db = new Database(dbFile);
      db.pragma('journal_mode = WAL');
      db.exec(`
        CREATE TABLE IF NOT EXISTS research_source (
          source     TEXT NOT NULL,
          symbol     TEXT NOT NULL,
          version    INTEGER NOT NULL,
          status     TEXT NOT NULL,
          data_json  TEXT,
          fetched_at INTEGER NOT NULL,
          failures   INTEGER NOT NULL,
          retry_at   INTEGER NOT NULL,
          PRIMARY KEY (source, symbol)
        );
      `);
    }
    return db;
  };

  function get(source: string, symbol: string): Entry | null {
    try {
      return (
        (open()
          .prepare(
            `SELECT status, data_json AS json, fetched_at AS fetchedAt, failures,
                    retry_at AS retryAt
             FROM research_source WHERE source = ? AND symbol = ? AND version = ?`,
          )
          .get(source, symbol, VERSION) as Entry | undefined) ?? null
      );
    } catch (err) {
      console.warn(`[research/cache] odczyt ${source} ${symbol}:`, (err as Error).message);
      return null;
    }
  }

  function put(source: string, symbol: string, e: Entry): void {
    try {
      open()
        .prepare(
          `INSERT OR REPLACE INTO research_source
             (source, symbol, version, status, data_json, fetched_at, failures, retry_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(source, symbol, VERSION, e.status, e.json, e.fetchedAt, e.failures, e.retryAt);
    } catch (err) {
      console.warn(`[research/cache] zapis ${source} ${symbol}:`, (err as Error).message);
    }
  }

  async function resolve<T>(o: ReadOptions<T>): Promise<Loaded<T>> {
    const entry = get(o.source, o.symbol);
    const stored = entry?.status === 'ok' && entry.json ? (JSON.parse(entry.json) as T) : null;
    const at = entry?.fetchedAt ?? 0;
    const stale = (): Loaded<T> =>
      stored == null
        ? { status: 'failed' }
        : { status: 'ok', data: stored, fetchedAt: at, staleSince: at };

    if (entry && entry.status !== 'failed' && at >= (o.notBefore ?? 0)) {
      const ttl =
        stored == null
          ? (o.missingTtlMs ?? MISSING_TTL_MS)
          : typeof o.ttlMs === 'function'
            ? o.ttlMs(stored)
            : o.ttlMs;
      const known: Loaded<T> =
        stored == null ? { status: 'missing' } : { status: 'ok', data: stored, fetchedAt: at };
      if (now() - at < ttl) return known;
      if (now() >= entry.retryAt && now() - at < BACKGROUND_TTLS * ttl) {
        void refresh(o, entry, stored);
        return known;
      }
    }
    if (entry && now() < entry.retryAt) return stale();
    return refresh(o, entry, stored);
  }

  const refreshing = new Map<string, Promise<Loaded<unknown>>>();
  function refresh<T>(o: ReadOptions<T>, entry: Entry | null, stored: T | null) {
    const key = `${o.source}|${o.symbol}`;
    let pending = refreshing.get(key) as Promise<Loaded<T>> | undefined;
    if (!pending) {
      pending = fetchAndStore(o, entry, stored).finally(() => refreshing.delete(key));
      refreshing.set(key, pending);
    }
    return pending;
  }

  async function fetchAndStore<T>(
    o: ReadOptions<T>,
    entry: Entry | null,
    stored: T | null,
  ): Promise<Loaded<T>> {
    const at = entry?.fetchedAt ?? 0;
    // Czytnik nie powinien rzucać, ale odświeżanie w tle nie ma kto złapać.
    const result = await o.load().catch((err: unknown): SourceResult<T> => {
      console.warn(`[research/cache] ${o.source} ${o.symbol}:`, (err as Error).message);
      return { status: 'failed' };
    });
    if (result.status === 'ok') {
      const fetchedAt = now();
      const json = JSON.stringify(result.data);
      put(o.source, o.symbol, { status: 'ok', json, fetchedAt, failures: 0, retryAt: 0 });
      return { status: 'ok', data: result.data, fetchedAt };
    }
    if (result.status === 'missing' && stored == null) {
      const fetchedAt = now();
      put(o.source, o.symbol, {
        status: 'missing',
        json: null,
        fetchedAt,
        failures: 0,
        retryAt: 0,
      });
      return { status: 'missing' };
    }
    // „Nie ma” o spółce, którą źródło już znało, to zwykle chwilowy błąd. Zniknięcie
    // z giełdy wyłapie kontrola daty kursu.
    const failures = (entry?.failures ?? 0) + 1;
    put(o.source, o.symbol, {
      status: stored == null ? 'failed' : 'ok',
      json: entry?.json ?? null,
      fetchedAt: at,
      failures,
      retryAt: now() + RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length) - 1],
    });
    return stored == null
      ? { status: 'failed' }
      : { status: 'ok', data: stored, fetchedAt: at, staleSince: at };
  }

  return {
    read<T>(o: ReadOptions<T>) {
      const key = `${o.source}|${o.symbol}`;
      let pending = inFlight.get(key) as Promise<Loaded<T>> | undefined;
      if (!pending) {
        pending = resolve(o).finally(() => inFlight.delete(key));
        inFlight.set(key, pending);
      }
      return pending;
    },
  };
}

let shared: SourceCache | null = null;

/** Leniwy singleton — baza otwiera się przy pierwszym użyciu. */
export function getSourceCache(): SourceCache {
  shared ??= createSourceCache();
  return shared;
}

/**
 * Jak długo trzymać sprawozdania. Nowy raport wychodzi zwykle 3–10 tygodni po
 * końcu kwartału, więc dopiero wtedy warto pytać codziennie.
 */
export function reportTtlMs(lastReportEnd: string | null, nowMs: number): number {
  if (!lastReportEnd) return DAY_MS;
  const age = (nowMs - Date.parse(lastReportEnd)) / DAY_MS;
  if (age <= 100) return 7 * DAY_MS;
  return age <= 170 ? DAY_MS : 3 * DAY_MS;
}
