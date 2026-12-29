import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type Row = { date: string; close: number; source?: string };
const store = new Map<string, Row[]>();
vi.mock('../history-cache.js', () => ({
  loadHistoricalPrices: (t: string, start?: string) =>
    (store.get(t) ?? []).filter((r) => !start || r.date >= start),
  storeHistoricalPrices: (t: string, data: Row[], source: string) => {
    const merged = new Map((store.get(t) ?? []).map((r) => [r.date, r]));
    for (const r of data) merged.set(r.date, { ...r, source });
    store.set(
      t,
      [...merged.values()].sort((a, b) => a.date.localeCompare(b.date)),
    );
  },
  getLastCachedDate: (t: string) => store.get(t)?.at(-1)?.date ?? null,
  getFirstCachedDate: (t: string) => store.get(t)?.[0]?.date ?? null,
}));

import { updateBenchmarkPrices } from '../benchmark-updater.js';
import { resetBiznesradarCooldownForTests } from '../biznesradar.js';
import { setBiznesradarGuardForTests } from '../biznesradar-guard.js';
import { createMemoryGuardStore, createSourceGuard } from '../source-guard.js';
import { resetHistoryTailChecks } from '../history-tail-freshness.js';
import { fetchStooqHistory } from '../stooq.js';

const SLUGS = ['WIG', 'WIG20', 'mWIG40', 'sWIG80'];
const KEYS = ['wig', 'wig20', 'mwig40', 'swig80'];

let brRows: Array<[string, string]>;
let brDown: boolean;
let yahooBar: { date: string; close: number } | null;
let urls: string[];

const page = (rows: Array<[string, string]>) =>
  `<table class="qTableFull">${rows
    .map(([d, c]) => `<tr><td>${d}</td><td>1</td><td>1</td><td>1</td><td>${c}</td><td>1</td></tr>`)
    .join('')}</table>`;

beforeEach(() => {
  // Środek sesji we wtorek; ostatnia zakończona sesja to poniedziałek 28.12.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T08:40:00Z') });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  store.clear();
  for (const k of KEYS) {
    store.set(k, [
      { date: '2026-10-01', close: 90 },
      { date: '2026-12-21', close: 100 },
      { date: '2026-12-23', close: 102 },
    ]);
  }
  brRows = [
    ['29.12.2026', '999'],
    ['28.12.2026', '103'],
    ['23.12.2026', '102'],
    ['22.12.2026', '101'],
    ['21.12.2026', '100'],
    ['01.10.2026', '90'],
  ];
  brDown = false;
  yahooBar = null;
  urls = [];
  resetHistoryTailChecks();
  resetBiznesradarCooldownForTests();
  setBiznesradarGuardForTests(
    createSourceGuard({ name: 'biznesradar', store: createMemoryGuardStore(), notify: () => {} }),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      if (url.includes('biznesradar.pl')) {
        if (brDown) throw new Error('timeout');
        // Jak prawdziwa strona: wielkość liter w adresie indeksu ma znaczenie.
        const known = SLUGS.includes(url.split('/').at(-1)!);
        return { status: known ? 200 : 404, ok: known, url, text: async () => page(brRows) };
      }
      if (url.includes('finance.yahoo.com')) {
        const result = yahooBar && {
          timestamp: [Date.parse(`${yahooBar.date}T08:00:00Z`) / 1000],
          indicators: { quote: [{ close: [yahooBar.close] }] },
        };
        const body = { chart: { result: result ? [result] : null } };
        return { status: 200, ok: true, json: async () => body };
      }
      throw new Error(`nieoczekiwany adres: ${url}`);
    }),
  );
});

afterEach(() => {
  setBiznesradarGuardForTests(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const dates = (k: string) => store.get(k)!.map((r) => r.date);

describe('updateBenchmarkPrices', () => {
  it('dopisuje zakończone sesje i dziurę w środku, bez trwającej', async () => {
    await updateBenchmarkPrices();
    for (const k of KEYS) {
      expect(dates(k)).toEqual([
        '2026-10-01',
        '2026-12-21',
        '2026-12-22',
        '2026-12-23',
        '2026-12-28',
      ]);
      expect(store.get(k)!.at(-1)).toEqual({
        date: '2026-12-28',
        close: 103,
        source: 'biznesradar',
      });
    }
    expect(urls).toHaveLength(4);
  });

  it('nie nadpisuje zapisanych sesji', async () => {
    store.get('wig')![2].close = 555;
    await updateBenchmarkPrices();
    expect(store.get('wig')!.find((r) => r.date === '2026-12-23')!.close).toBe(555);
  });

  it('aktualna seria nie rusza sieci', async () => {
    await updateBenchmarkPrices();
    urls = [];
    await updateBenchmarkPrices();
    expect(urls).toEqual([]);
  });

  it('po awarii BiznesRadaru bierze z Yahoo zakończoną sesję', async () => {
    brDown = true;
    yahooBar = { date: '2026-12-28', close: 103 };
    await updateBenchmarkPrices();
    expect(store.get('wig')!.at(-1)).toEqual({
      date: '2026-12-28',
      close: 103,
      source: 'yahoo-close',
    });
  });

  it('kurs trwającej sesji z Yahoo nie trafia do bazy', async () => {
    brDown = true;
    yahooBar = { date: '2026-12-29', close: 999 };
    await updateBenchmarkPrices();
    for (const k of KEYS) expect(dates(k).at(-1)).toBe('2026-12-23');
  });
});

describe('fetchStooqHistory dla indeksu', () => {
  it('równoległe żądania dociągają zamknięcia raz i nie pytają Stooqa', async () => {
    const [a, b] = await Promise.all([
      fetchStooqHistory('wig', '2026-12-01'),
      fetchStooqHistory('wig', '2026-12-22'),
    ]);
    expect(a.map((r) => r.date)).toEqual(['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-28']);
    expect(b.map((r) => r.date)).toEqual(['2026-12-22', '2026-12-23', '2026-12-28']);
    expect(urls).toEqual(['https://www.biznesradar.pl/notowania-historyczne/WIG']);
  });

  it('gdy żadne źródło nie działa, oddaje to, co zapisane', async () => {
    brDown = true;
    expect(await fetchStooqHistory('wig')).toHaveLength(3);
  });
});
