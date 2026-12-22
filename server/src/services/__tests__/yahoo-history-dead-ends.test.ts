import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const testCache = new Map<string, unknown>();
vi.mock('../price-cache.js', () => ({
  getCached: (key: string) => testCache.get(key),
  setCached: (key: string, value: unknown) => {
    testCache.set(key, value);
  },
}));

// Historia w pamięci (realna to SQLite price_history.db) — upsert po dacie.
const persisted = new Map<string, Map<string, number>>();
const rowsOf = (ticker: string) =>
  [...(persisted.get(ticker) ?? new Map<string, number>()).entries()]
    .map(([date, close]) => ({ date, close }))
    .sort((a, b) => a.date.localeCompare(b.date));
vi.mock('../history-cache.js', () => ({
  storeHistoricalPrices: (ticker: string, rows: Array<{ date: string; close: number }>) => {
    const m = persisted.get(ticker) ?? new Map<string, number>();
    for (const r of rows) m.set(r.date, r.close);
    persisted.set(ticker, m);
  },
  loadHistoricalPrices: (ticker: string, start?: string) =>
    rowsOf(ticker).filter((r) => !start || r.date >= start),
  getLastCachedDate: (ticker: string) => rowsOf(ticker).at(-1)?.date ?? null,
  getFirstCachedDate: (ticker: string) => rowsOf(ticker)[0]?.date ?? null,
  invalidateCachedPrices: () => {},
}));

vi.mock('../yahoo-auth.js', () => ({
  getYahooAuth: vi.fn(async () => ({ crumb: 'C', cookies: 'A=1' })),
  invalidateYahooAuth: vi.fn(),
}));

import { fetchYahooHistory } from '../yahoo-finance.js';
import { setYahooGuardForTests } from '../yahoo-guard.js';
import { setLiveQuoteStoreForTests } from '../live-quote-store.js';
import { createSourceGuard, createMemoryGuardStore } from '../source-guard.js';
import { resetHistoryTailChecks } from '../history-tail-freshness.js';
import {
  FLOOR_TTL_MS,
  NOT_FOUND_TTL_MS,
  getYahooHistoryFloor,
  isLongExpiredOption,
  isYahooHistoryNotFound,
  resetYahooHistoryDeadEndsForTests,
} from '../yahoo-history-dead-ends.js';

// Środa, sesja trwa — „ostatnia zakończona sesja" = wtorek 2026-11-17.
const NOW = new Date('2026-11-18T10:00:00Z');
const PORTFOLIO_START = '2026-09-01';

const isoOf = (sec: string) => new Date(Number(sec) * 1000).toISOString().split('T')[0];

/** Dni robocze od `from` do `to` włącznie (YYYY-MM-DD). */
function weekdays(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T12:00:00Z`);
  const end = new Date(`${to}T12:00:00Z`);
  for (; d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().split('T')[0]);
  }
  return out;
}

function seed(ticker: string, from: string, to: string): void {
  const m = new Map<string, number>();
  for (const date of weekdays(from, to)) m.set(date, 100);
  persisted.set(ticker, m);
}

type Reply =
  | { status: number; body?: string }
  | { bars: string[] } // 200 ze słupkami (daty sesji)
  | { empty: true }; // 200 bez wyniku

/** Fetch zwracający odpowiedź wyliczoną z zakresu `[period1, period2)` zapytania. */
function stubYahoo(reply: (from: string, to: string) => Reply) {
  const fetchMock = vi.fn(async (url: string) => {
    const q = new URL(url).searchParams;
    const r = reply(isoOf(q.get('period1')!), isoOf(q.get('period2')!));
    if ('status' in r) {
      return {
        ok: false,
        status: r.status,
        text: async () => r.body ?? '',
        json: async () => ({}),
      };
    }
    const result =
      'empty' in r
        ? null
        : {
            timestamp: r.bars.map((d) => Math.floor(new Date(`${d}T14:30:00Z`).getTime() / 1000)),
            indicators: { quote: [{ close: r.bars.map(() => 101) }] },
          };
    return {
      ok: true,
      status: 200,
      json: async () => ({ chart: { result: result ? [result] : [] } }),
      text: async () => '',
    };
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** Kolejne przeliczenie (inny portfel / po restarcie) — bez cache'u pamięciowego. */
async function fetchFresh(ticker: string, start = PORTFOLIO_START) {
  testCache.clear();
  resetHistoryTailChecks();
  return fetchYahooHistory(ticker, start);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  testCache.clear();
  persisted.clear();
  resetHistoryTailChecks();
  resetYahooHistoryDeadEndsForTests();
  setYahooGuardForTests(createSourceGuard({ name: 'yahoo-test', store: createMemoryGuardStore() }));
  setLiveQuoteStoreForTests({ upsert: () => {}, get: () => null, getMany: () => new Map() });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  setYahooGuardForTests(null);
  setLiveQuoteStoreForTests(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('isLongExpiredOption', () => {
  it('opcja po terminie + 7 dni → tak; w okresie łaski, przed terminem i nie-opcja → nie', () => {
    expect(isLongExpiredOption('ADBE220715P00390000', '2026-11-18')).toBe(true);
    expect(isLongExpiredOption('ADBE261111P00390000', '2026-11-18')).toBe(false); // 7 dni po
    expect(isLongExpiredOption('ADBE261110P00390000', '2026-11-18')).toBe(true); // 8 dni po
    expect(isLongExpiredOption('ASTS271217P00025000', '2026-11-18')).toBe(false);
    expect(isLongExpiredOption('NVDA', '2026-11-18')).toBe(false);
    expect(isLongExpiredOption('CDR.WA', '2026-11-18')).toBe(false);
  });
});

describe('fetchYahooHistory — ślepe zaułki', () => {
  it('wygasła opcja: zero sieci, zostaje to, co w cache', async () => {
    seed('DKNG220520P00045000', '2022-04-01', '2022-05-20');
    const fetchMock = stubYahoo(() => ({ status: 404 }));

    const data = await fetchYahooHistory('DKNG220520P00045000', '2022-04-01');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(data.at(-1)?.date).toBe('2022-05-20');
  });

  it('404 utrwalone: kolejne przeliczenia bez sieci aż do wygaśnięcia, potem jedno sprawdzenie', async () => {
    const fetchMock = stubYahoo(() => ({ status: 404 }));

    expect(await fetchFresh('FRC')).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(isYahooHistoryNotFound('FRC', NOW.getTime())).toBe(true);

    vi.setSystemTime(NOW.getTime() + NOT_FOUND_TTL_MS - 1);
    await fetchFresh('FRC');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.setSystemTime(NOW.getTime() + NOT_FOUND_TTL_MS);
    await fetchFresh('FRC');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('po wygaśnięciu 404 symbol oddaje dane → wpis 404 skasowany', async () => {
    stubYahoo(() => ({ status: 404 }));
    await fetchFresh('NEWCO');

    vi.setSystemTime(NOW.getTime() + NOT_FOUND_TTL_MS);
    stubYahoo((from, to) => ({ bars: weekdays(from, to) }));
    const data = await fetchFresh('NEWCO');

    expect(data.length).toBeGreaterThan(10);
    expect(isYahooHistoryNotFound('NEWCO', NOW.getTime() + NOT_FOUND_TTL_MS)).toBe(false);
  });

  it('400 przy pobieraniu wstecz (debiut po starcie portfela) → granica utrwalona, pobranie do przodu idzie dalej', async () => {
    // Papier notowany od 2026-10-01, cache do 2026-11-13 (piątek) — brakuje 16–17.11.
    seed('ARM', '2026-10-01', '2026-11-13');
    const fetchMock = stubYahoo((from, to) =>
      to <= '2026-10-01'
        ? { status: 400, body: '{"chart":{"error":{"code":"Bad Request"}}}' }
        : { bars: weekdays(from, to) },
    );

    const data = await fetchFresh('ARM');

    // REGRESJA: dawniej wyjątek z 400 przerywał pętlę i ogon nie dochodził.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(data.at(-1)?.date).toBe('2026-11-17');
    expect(getYahooHistoryFloor('ARM', NOW.getTime())).toBe('2026-10-01');

    // Kolejne przeliczenie: cache „pokrywa początek" dzięki granicy → zero sieci.
    await fetchFresh('ARM');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('200 bez słupków przed pierwszą datą cache → też granica', async () => {
    seed('RIVN', '2026-10-01', '2026-11-17');
    const fetchMock = stubYahoo(() => ({ empty: true }));

    await fetchFresh('RIVN'); // wstecz + do przodu (cache kończy się przed dziś)
    const afterFirst = fetchMock.mock.calls.length;
    await fetchFresh('RIVN');

    expect(fetchMock).toHaveBeenCalledTimes(afterFirst);
    expect(getYahooHistoryFloor('RIVN', NOW.getTime())).toBe('2026-10-01');
  });

  it('granica wygasa po FLOOR_TTL_MS — jedno ponowne sprawdzenie', async () => {
    seed('RIVN', '2026-10-01', '2026-11-17');
    const fetchMock = stubYahoo(() => ({ empty: true }));
    await fetchFresh('RIVN');

    // Tuż przed wygaśnięciem: ogon aktualny, granica ważna → zero sieci.
    vi.setSystemTime(new Date('2026-12-16T10:00:00Z'));
    seed('RIVN', '2026-10-01', '2026-12-15');
    const before = fetchMock.mock.calls.length;
    await fetchFresh('RIVN');
    expect(fetchMock).toHaveBeenCalledTimes(before);

    // Po FLOOR_TTL_MS → granica przestaje obowiązywać, wraca pobranie wstecz
    // (i jak dotąd dociągnięcie ogona) — a granica zapisuje się na nowo.
    vi.setSystemTime(NOW.getTime() + FLOOR_TTL_MS);
    seed('RIVN', '2026-10-01', '2026-12-17');
    await fetchFresh('RIVN');
    const urls = fetchMock.mock.calls.slice(before).map(([u]) => new URL(u as string));
    expect(isoOf(urls[0].searchParams.get('period1')!)).toBe(PORTFOLIO_START);
    expect(getYahooHistoryFloor('RIVN', NOW.getTime() + FLOOR_TTL_MS)).toBe('2026-10-01');
  });

  it('Yahoo ma wcześniejsze słupki → zapis, bez granicy', async () => {
    seed('NVDA', '2026-10-01', '2026-11-17');
    stubYahoo((from, to) => ({ bars: weekdays(from, to) }));

    const data = await fetchFresh('NVDA');

    expect(data[0].date).toBe('2026-09-01');
    expect(getYahooHistoryFloor('NVDA', NOW.getTime())).toBeNull();
  });

  it('błąd przejściowy (500) przy pobieraniu wstecz → nic nie utrwalone, następne przeliczenie ponawia', async () => {
    seed('ARM', '2026-10-01', '2026-11-17');
    const fetchMock = stubYahoo(() => ({ status: 500 }));

    const data = await fetchFresh('ARM');
    await fetchFresh('ARM');

    expect(data.at(-1)?.date).toBe('2026-11-17'); // cache jak dawniej
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getYahooHistoryFloor('ARM', NOW.getTime())).toBeNull();
    expect(isYahooHistoryNotFound('ARM', NOW.getTime())).toBe(false);
  });

  it('400 przy braku jakiegokolwiek cache → bez granicy (nie wiadomo, od kiedy papier jest notowany)', async () => {
    const fetchMock = stubYahoo(() => ({ status: 400 }));

    await fetchFresh('XYZ');
    await fetchFresh('XYZ');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getYahooHistoryFloor('XYZ', NOW.getTime())).toBeNull();
  });
});
