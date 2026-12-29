import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const testCache = new Map<string, unknown>();
vi.mock('../price-cache.js', () => ({
  getCached: (key: string) => testCache.get(key),
  setCached: (key: string, value: unknown) => {
    testCache.set(key, value);
  },
}));

// Historia w pamięci (realna to SQLite price_history.db) — upsert po dacie.
const persisted = new Map<string, Map<string, { close: number; source: string }>>();
const rowsOf = (ticker: string) =>
  [...(persisted.get(ticker) ?? new Map())]
    .map(([date, r]) => ({ date: date as string, close: r.close as number }))
    .sort((a, b) => a.date.localeCompare(b.date));
const store = (ticker: string, rows: Array<{ date: string; close: number }>, source: string) => {
  const m = persisted.get(ticker) ?? new Map();
  for (const r of rows) m.set(r.date, { close: r.close, source });
  persisted.set(ticker, m);
};
vi.mock('../history-cache.js', () => ({
  storeHistoricalPrices: (t: string, rows: Array<{ date: string; close: number }>, s: string) =>
    store(t, rows, s),
  loadHistoricalPrices: (t: string, start?: string) =>
    rowsOf(t).filter((r) => !start || r.date >= start),
  getLastCachedDate: (t: string) => rowsOf(t).at(-1)?.date ?? null,
  getFirstCachedDate: (t: string) => rowsOf(t)[0]?.date ?? null,
  invalidateCachedPrices: () => {},
}));

vi.mock('../yahoo-auth.js', () => ({
  getYahooAuth: vi.fn(async () => ({ crumb: 'C', cookies: 'A=1' })),
  invalidateYahooAuth: vi.fn(),
}));

import { fetchYahooDailyClosesDirect, fetchYahooHistory } from '../yahoo-finance.js';
import { getPriceGaps, updatePriceGaps } from '../frozen-session-fill.js';
import { setYahooGuardForTests } from '../yahoo-guard.js';
import { resetBiznesradarCooldownForTests } from '../biznesradar.js';
import { setBiznesradarGuardForTests } from '../biznesradar-guard.js';
import { createSourceGuard, createMemoryGuardStore } from '../source-guard.js';
import { resetHistoryTailChecks } from '../history-tail-freshness.js';
import { resetYahooHistoryDeadEndsForTests } from '../yahoo-history-dead-ends.js';

const TICKER = 'TST.WA';
const START = '2026-09-01';

type Session = { date: string; close: number; frozen?: boolean };

function weekdays(from: string, to: string): string[] {
  const out: string[] = [];
  const end = new Date(`${to}T12:00:00Z`);
  for (const d = new Date(`${from}T12:00:00Z`); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().split('T')[0]);
  }
  return out;
}

/** Prawdziwe zamknięcie: rośnie o 0,1 dziennie, więc każda sesja ma swój kurs. */
const trueClose = (date: string) =>
  Number((50 + (Date.parse(date) - Date.parse('2026-09-01')) / 864e6).toFixed(2));
const truth = (from: string, to: string): Session[] =>
  weekdays(from, to).map((date) => ({ date, close: trueClose(date) }));

/** Yahoo z zamrożonym odcinkiem: kopia ostatniego kursu, wolumen 0. */
function withFrozen(rows: Session[], from: string, to: string, close: number): Session[] {
  return rows.map((r) => (r.date >= from && r.date <= to ? { ...r, close, frozen: true } : r));
}

let yahoo: Session[] = [];
let biznesradar: Session[] = [];
let brStatus = 200;
let brCalls = 0;

function yahooResponse(url: string) {
  const q = new URL(url).searchParams;
  const rows = yahoo.filter((r) => {
    const ts = new Date(`${r.date}T08:00:00Z`).getTime() / 1000;
    return ts >= Number(q.get('period1')) && ts < Number(q.get('period2'));
  });
  const quote = {
    open: rows.map((r) => (r.frozen ? r.close : r.close - 0.05)),
    high: rows.map((r) => (r.frozen ? r.close : r.close + 0.05)),
    low: rows.map((r) => (r.frozen ? r.close : r.close - 0.1)),
    close: rows.map((r) => r.close),
    volume: rows.map((r) => (r.frozen ? 0 : 1000)),
  };
  const timestamp = rows.map((r) => new Date(`${r.date}T08:00:00Z`).getTime() / 1000);
  return { chart: { result: [{ timestamp, indicators: { quote: [quote] } }] } };
}

function biznesradarPage(url: string): string {
  const page = Number(url.match(/,(\d+)$/)?.[1] ?? 1);
  const rows = [...biznesradar].reverse().slice((page - 1) * 50, page * 50);
  const cells = (r: Session) =>
    [r.date.split('-').reverse().join('.'), '1', '1', '1', String(r.close), '1', '1']
      .map((c) => `<td>${c}</td>`)
      .join('');
  return `<table class="qTableFull">${rows.map((r) => `<tr>${cells(r)}</tr>`).join('')}</table>`;
}

const guard = (name: string) =>
  createSourceGuard({ name, store: createMemoryGuardStore(), notify: () => {} });

beforeEach(() => {
  // Tylko Date — limitery używają prawdziwych timerów.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-28T10:00:00Z'));
  testCache.clear();
  persisted.clear();
  resetHistoryTailChecks();
  resetYahooHistoryDeadEndsForTests();
  updatePriceGaps(TICKER, getPriceGaps(TICKER), []);
  setYahooGuardForTests(guard('yahoo-test'));
  setBiznesradarGuardForTests(guard('biznesradar-test'));
  yahoo = truth(START, '2026-12-25');
  biznesradar = truth(START, '2026-12-25');
  resetBiznesradarCooldownForTests();
  brStatus = 200;
  brCalls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.includes('yahoo.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => yahooResponse(url),
          text: async () => '',
        };
      }
      brCalls += 1;
      return {
        ok: brStatus === 200,
        status: brStatus,
        url,
        text: async () => biznesradarPage(url),
      };
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  setYahooGuardForTests(null);
  setBiznesradarGuardForTests(null);
  vi.unstubAllGlobals();
});

const sourceOf = (date: string) => persisted.get(TICKER)?.get(date)?.source;
const closeOf = (rows: Array<{ date: string; close: number }>, date: string) =>
  rows.find((r) => r.date === date)?.close;

describe('fetchYahooHistory — zamrożone słupki', () => {
  it('REGRESJA: miesiące powtórzonego kursu wracają jako prawdziwe zamknięcia', async () => {
    const stuck = trueClose('2026-10-13');
    yahoo = withFrozen(yahoo, '2026-10-14', '2026-12-25', stuck);

    const data = await fetchYahooHistory(TICKER, START);

    expect(data).toEqual(truth(START, '2026-12-25'));
    expect(sourceOf('2026-10-13')).toBe('yahoo');
    expect(sourceOf('2026-12-23')).toBe('biznesradar');
  });

  it('nie zapisuje niczego pod kluczem bez sufiksu (czyta go zapas Stooq)', async () => {
    yahoo = withFrozen(yahoo, '2026-10-05', '2026-10-06', trueClose('2026-10-02'));
    await fetchYahooHistory(TICKER, START);
    expect([...persisted.keys()]).toEqual([TICKER]);
  });

  it('seria bez zamrożonych słupków nie pyta drugiego źródła', async () => {
    await fetchYahooHistory(TICKER, START);
    expect(brCalls).toBe(0);
  });

  it('dociąganie ogona nie nadpisuje zamknięcia uzupełnionego wcześniej', async () => {
    const stuck = trueClose('2026-10-13');
    yahoo = withFrozen(yahoo, '2026-10-14', '2026-12-25', stuck);
    await fetchYahooHistory(TICKER, START);

    // Następna sesja, też zamrożona: odpowiedź zaczyna się od ostatniej znanej daty.
    vi.setSystemTime(new Date('2026-12-29T10:00:00Z'));
    yahoo = [...yahoo, { date: '2026-12-28', close: stuck, frozen: true }];
    biznesradar = truth(START, '2026-12-28');
    const data = await fetchYahooHistory(TICKER, START);

    expect(closeOf(data, '2026-12-25')).toBe(trueClose('2026-12-25'));
    expect(closeOf(data, '2026-12-28')).toBe(trueClose('2026-12-28'));
  });

  it('święto i dzień bez obrotu: nie ma wiersza ani ponownych pytań', async () => {
    yahoo = withFrozen(yahoo, '2026-11-11', '2026-11-11', trueClose('2026-11-10'));
    biznesradar = biznesradar.filter((r) => r.date !== '2026-11-11');

    const data = await fetchYahooHistory(TICKER, START);

    expect(closeOf(data, '2026-11-11')).toBeUndefined();
    expect(getPriceGaps(TICKER)).toEqual([]);
  });

  it('źródła w różnej skali: luka zostaje pusta', async () => {
    yahoo = withFrozen(yahoo, '2026-10-05', '2026-10-06', trueClose('2026-10-02'));
    biznesradar = biznesradar.map((r) => ({ ...r, close: r.close * 10 }));

    const data = await fetchYahooHistory(TICKER, START);

    expect(closeOf(data, '2026-10-05')).toBeUndefined();
    expect(closeOf(data, '2026-10-02')).toBe(trueClose('2026-10-02'));
    expect(data.at(-1)?.date).toBe('2026-12-25');
  });

  it('BiznesRadar nie odpowiada: luka czeka i uzupełnia się przy następnym pytaniu', async () => {
    yahoo = withFrozen(yahoo, '2026-10-05', '2026-10-06', trueClose('2026-10-02'));
    brStatus = 500;
    const first = await fetchYahooHistory(TICKER, START);
    expect(closeOf(first, '2026-10-05')).toBeUndefined();
    expect(getPriceGaps(TICKER)).toEqual(['2026-10-05', '2026-10-06']);

    // Yahoo ma już komplet nowszych sesji, więc samo dociąganie ogona by tu nie wróciło.
    brStatus = 200;
    testCache.clear();
    vi.setSystemTime(new Date('2026-12-28T10:11:00Z'));
    const second = await fetchYahooHistory(TICKER, START);
    expect(second).toEqual(truth(START, '2026-12-25'));
    expect(getPriceGaps(TICKER)).toEqual([]);
  });

  it('po błędzie BiznesRadar kolejne spółki nie czekają na niego z osobna', async () => {
    yahoo = withFrozen(yahoo, '2026-10-05', '2026-10-06', trueClose('2026-10-02'));
    brStatus = 500;
    await fetchYahooHistory(TICKER, START);
    await fetchYahooHistory('INNA.WA', START);
    expect(brCalls).toBe(1);
    expect(getPriceGaps('INNA.WA')).toEqual(['2026-10-05', '2026-10-06']);
  });

  it('wczorajsza sesja jeszcze nieopublikowana czeka, dawna nie', async () => {
    const stuck = trueClose('2026-12-23');
    yahoo = withFrozen(yahoo, '2026-12-24', '2026-12-25', stuck);
    biznesradar = truth(START, '2026-12-23');
    await fetchYahooHistory(TICKER, START);
    expect(getPriceGaps(TICKER)).toEqual(['2026-12-24', '2026-12-25']);

    vi.setSystemTime(new Date('2027-01-11T10:00:00Z'));
    testCache.clear();
    await fetchYahooHistory(TICKER, START);
    expect(getPriceGaps(TICKER)).toEqual([]);
  });

  it('spółka bez obrotu, nieznana drugiemu źródłu, zachowuje notowania', async () => {
    const traded = ['2026-09-01', '2026-10-20', '2026-12-01'];
    let last = 0;
    yahoo = weekdays(START, '2026-12-25').map((date) => {
      if (traded.includes(date)) last = trueClose(date);
      return { date, close: last, frozen: !traded.includes(date) };
    });
    brStatus = 404;

    const data = await fetchYahooHistory(TICKER, START);

    expect(data).toEqual(traded.map((date) => ({ date, close: trueClose(date) })));
    expect(getPriceGaps(TICKER)).toEqual([]);
  });

  it('zakres zaczyna się w środku zamrożenia: sesje do porównania sprzed zakresu', async () => {
    const stuck = trueClose('2026-10-13');
    yahoo = withFrozen(yahoo, '2026-10-14', '2026-12-25', stuck);

    const data = await fetchYahooHistory(TICKER, '2026-11-02');

    expect(data).toEqual(truth('2026-11-02', '2026-12-25'));
  });

  it('cała seria zamrożona bez drugiego źródła: zostaje jedna znana cena', async () => {
    yahoo = withFrozen(yahoo, START, '2026-12-25', 42);
    brStatus = 404;
    expect(await fetchYahooHistory(TICKER, START)).toEqual([{ date: START, close: 42 }]);
  });

  it('poza GPW: zamrożony słupek odpada, a BiznesRadar nie jest pytany', async () => {
    yahoo = withFrozen(yahoo, '2026-12-04', '2026-12-04', trueClose('2026-12-03'));
    const data = await fetchYahooHistory('TST.DE', START);
    expect(closeOf(data, '2026-12-04')).toBeUndefined();
    expect(data).toHaveLength(yahoo.length - 1);
    expect(brCalls).toBe(0);
  });
});

describe('fetchYahooDailyClosesDirect', () => {
  it('oddaje serię bez zamrożonych słupków, niczego nie zapisując', async () => {
    yahoo = withFrozen(yahoo, '2026-10-05', '2026-10-06', trueClose('2026-10-02'));
    const rows = await fetchYahooDailyClosesDirect(TICKER, START, '2026-12-28', '2026-12-28');
    expect(rows?.map((r) => r.date)).not.toContain('2026-10-05');
    expect(rows).toHaveLength(yahoo.length - 2);
    expect(persisted.size).toBe(0);
  });
});
