/** Składanie źródeł w jeden komplet, kontrole i magazyn — bez sieci. */
import { describe, expect, it, vi } from 'vitest';
import {
  assembleCompany,
  createSnapshotService,
  quarterSeries,
  toSnapshot,
  type SnapshotDeps,
  type SourceInputs,
} from '../company-snapshot.js';
import type { RawRecommendation } from '../sources/bankier-recommendations.js';
import type { AnalystReport, ForecastTable } from '../sources/gpw-reports.js';
import type { FiledReport, ReportLink } from '../sources/espi-report.js';
import type { BrCompany } from '../sources/biznesradar.js';
import type { SourceResult } from '../sources/source-result.js';
import type { SecCompany, SecRevenue } from '../sources/sec.js';
import { createSourceCache, DAY_MS, RETRY_DELAYS_MS } from '../source-cache.js';
import type { YahooCompany } from '../sources/yahoo.js';

const TODAY = '2026-12-28';
const NOW = Date.parse(`${TODAY}T12:00:00Z`);

const estimate = (avg: number, yearAgo: number | null) => ({
  low: avg * 0.95,
  avg,
  high: avg * 1.05,
  analysts: 10,
  yearAgo,
  currency: 'USD',
});
const yahoo = (over: Partial<YahooCompany> = {}): YahooCompany => ({
  name: 'Spółka',
  price: { value: 100, currency: 'USD', asOf: '2026-12-24' },
  marketCap: 100e6,
  oneClassShares: 1e6,
  reportingCurrency: 'USD',
  isFinancial: false,
  mostRecentQuarter: '2026-09-30',
  estimates: [
    { end: '2026-12-31', revenue: estimate(60e6, 50e6), eps: estimate(6, 5) },
    { end: '2027-12-31', revenue: estimate(70e6, null), eps: estimate(7, null) },
  ],
  priceTarget: null,
  annual: [
    {
      end: '2025-12-31',
      revenue: 50e6,
      operatingIncome: 7e6,
      netIncome: 5e6,
      freeCashFlow: 4e6,
      taxRate: 0.2,
    },
  ],
  quarterlyRevenue: [
    { end: '2025-12-31', value: 13e6 },
    { end: '2026-03-31', value: 14e6 },
    { end: '2026-06-30', value: 15e6 },
    { end: '2026-09-30', value: 16e6 },
  ],
  shares: { end: '2026-09-30', value: 1e6 },
  cash: { end: '2026-09-30', value: 3e6 },
  debt: { end: '2026-09-30', value: 1e6 },
  commonEquity: null,
  quarterlyNetIncome: [],
  quarterlyOperatingIncome: [],
  quarterlyDepreciation: [],
  freeCashFlowTtm: null,
  stats: {} as YahooCompany['stats'],
  ...over,
});
const sec = (over: Partial<SecRevenue> = {}, rest: Partial<SecCompany> = {}): SecCompany => ({
  revenue: revenue(over),
  shares: { outstanding: 1e6, asOf: '2026-09-30', dilution: 2e4, excluded: null },
  statements: { annual: [], cash: null, debt: null },
  current: null,
  quarters: [],
  ...rest,
});
const revenue = (over: Partial<SecRevenue> = {}): SecRevenue => ({
  annual: [
    { end: '2024-12-31', value: 45e6 },
    { end: '2025-12-31', value: 50e6 },
  ],
  reportedPeriods: [],
  lastReportEnd: '2026-09-30',
  yearToDate: { end: '2026-09-30', value: 45e6, yearAgo: 37e6 },
  ...over,
});
const inputs = (over: Partial<SourceInputs> = {}): SourceInputs => ({
  symbol: 'AAA',
  yahoo: yahoo(),
  splits: [],
  fx: {},
  sec: { status: 'ok', data: sec() },
  nasdaq: { status: 'missing' },
  br: null,
  ...over,
});
const snapshot = (over: Partial<SourceInputs> = {}) =>
  toSnapshot(assembleCompany(inputs(over)), TODAY, NOW);

describe('quarterSeries', () => {
  const ENDS = ['2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30'];
  const rows = (...values: number[]) => values.map((value, i) => ({ end: ENDS[i], value }));
  const reported = (over: object[] = []) =>
    ENDS.map((end, i) => ({
      end,
      revenue: 100,
      reportedGrowth: 0.1,
      operatingIncome: 10,
      depreciation: 4,
      amortization: 6,
      netIncome: 5,
      ...over[i],
    }));
  const series = (quarters: SecCompany['quarters'], depreciation: number[]) =>
    quarterSeries(
      null,
      sec({}, { quarters }),
      yahoo({ quarterlyDepreciation: rows(...depreciation) }),
    );
  const ebitda = (s: ReturnType<typeof series>) => s?.items.map((q) => q.ebitda);

  it('amortyzację z raportów bierze tak, jak potwierdza ją Yahoo', () => {
    expect(ebitda(series(reported(), [4, 4, 4, 4, 4]))).toEqual([14, 14, 14, 14, 14]);
    expect(ebitda(series(reported(), [10, 10, 10, 10, 10]))).toEqual([20, 20, 20, 20, 20]);
    expect(ebitda(series(reported(), [7, 7, 7, 7, 7]))).toEqual(Array(5).fill(null));
    expect(ebitda(series(reported(), []))).toEqual(Array(5).fill(null));
  });

  it('ujemną amortyzację z różnicy okresów pomija', () => {
    const odd = reported([{}, { depreciation: -1 }]);
    expect(ebitda(series(odd, [4, 4, 4, 4, 4]))?.[1]).toBeNull();
  });

  describe('wydzielenie części firmy w BiznesRadarze', () => {
    const YEAR = ['2025-03-31', '2025-06-30', ...ENDS];
    const line = (...values: number[]) => values.map((value, i) => ({ end: YEAR[i], value }));
    const br = (sold: number[]) =>
      quarterSeries(
        {
          name: 'Spółka',
          profile: null,
          annual: [
            {
              end: '2025-12-31',
              revenue: 1,
              operatingIncome: null,
              netIncome: null,
              freeCashFlow: null,
              taxRate: null,
            },
          ],
          quarterlyRevenue: line(226, 217, 349, 75, 191, 244, 209),
          quarterlyNetIncome: line(9, 9, 9, 9, 9, 9, 9),
          quarterlyOperatingIncome: line(96, 73, 195, 108, 97, 148, 100),
          quarterlyEbitda: line(113, 90, 213, 126, 110, 161, 113),
          quarterlyDiscontinued: line(...sold),
          cash: null,
          debt: null,
        },
        null,
        yahoo(),
      )!.items;
    const incomparable = (items: ReturnType<typeof br>) =>
      items.map((q) => q.reportedGrowth === null);

    it('IV kwartału z dwóch wersji nie pokazuje, a roku po nim nie porównuje', () => {
      const items = br([0, 0, 0, 74, 0, 0, 0]);
      expect(items[3]).toMatchObject({ revenue: null, operatingIncome: null, ebitda: null });
      expect(items[3].netIncome).toBe(9);
      expect(items[4]).toMatchObject({ revenue: 191, operatingIncome: 97 });
      expect(incomparable(items)).toEqual([false, false, false, true, true, true, true]);
    });

    it('wydzielenie w trakcie roku psuje tylko porównanie, a drobne nic', () => {
      const midYear = br([0, 74, 74, 74, 0, 0, 0]);
      expect(midYear.every((q) => q.revenue != null)).toBe(true);
      expect(incomparable(midYear)).toEqual([false, true, true, true, true, false, false]);
      expect(incomparable(br([0, 0, 0, -1, 0, 0, 0]))).toEqual(Array(7).fill(false));
    });
  });

  it('szereg urwany lata temu zastępuje danymi z Yahoo', () => {
    const old = reported().map((q) => ({ ...q, end: q.end.replace('202', '201') }));
    expect(series(old, [])).toMatchObject({ source: 'Yahoo', items: { length: 4 } });
    expect(series(reported(), [])?.source).toBe('SEC');
  });
});

describe('assembleCompany', () => {
  it('link do raportu: konkretny, a bez niego lista, na czas pobierania żaden', () => {
    const link = (over: Parameters<typeof snapshot>[0]) => snapshot(over).facts.companyReport;
    const report = { url: 'https://example.test/10-q', end: '2026-09-30' };
    expect(link({ sec: { status: 'ok', data: sec({}, { report }) } })).toEqual({
      site: 'SEC',
      ...report,
    });
    expect(link({ sec: { status: 'ok', data: sec() } })).toMatchObject({ site: 'SEC', end: null });
    // Inne źródło zna już nowszy kwartał, więc to nie jest ostatni raport.
    expect(
      link({
        yahoo: yahoo({ mostRecentQuarter: '2026-09-30' }),
        sec: { status: 'ok', data: sec({}, { report: { ...report, end: '2024-12-31' } }) },
      }),
    ).toMatchObject({ site: 'SEC', end: null });
    expect(link({ sec: { status: 'missing' } })).toBeNull();
    const nc = { symbol: 'ABC.WA', sec: null };
    expect(link({ ...nc, espi: { status: 'missing' } })).toMatchObject({
      url: 'https://www.biznesradar.pl/wiadomosci/ABC',
      end: null,
    });
    expect(link({ ...nc, espi: { status: 'pending' } })).toBeNull();
    // Raport jest, choć bez tabeli, z której czytamy liczby.
    const filedReport = { site: 'Money.pl', url: 'https://example.test/r', end: '2026-09-30' };
    expect(link({ ...nc, espi: { status: 'missing' }, filedReport })).toEqual(filedReport);
  });

  it('łączy lata po dacie i dokłada starsze z SEC', () => {
    const s = snapshot();
    expect(s.report).toMatchObject({ status: 'ok', findings: [] });
    expect(s.data.annual.map((y) => [y.end, y.revenue])).toEqual([
      ['2024-12-31', { SEC: 45e6 }],
      ['2025-12-31', { Yahoo: 50e6, SEC: 50e6 }],
    ]);
    expect(s.ttmRevenue).toEqual({ end: '2026-09-30', value: 58e6, source: 'SEC' });
  });

  it('uznaje 25 i 31 stycznia za koniec tego samego roku', () => {
    const s = snapshot({
      yahoo: yahoo({ annual: [{ ...yahoo().annual[0], end: '2026-01-31' }] }),
      sec: { status: 'ok', data: sec({ annual: [{ end: '2026-01-25', value: 50e6 }] }) },
    });
    expect(s.data.annual).toHaveLength(1);
  });

  it('nowszy rok z SEC wchodzi do danych, zanim pokaże go Yahoo', () => {
    const s = snapshot({
      sec: { status: 'ok', data: sec({ annual: [{ end: '2026-12-31', value: 61e6 }] }) },
    });
    expect(s.data.annual.at(-1)?.end).toBe('2026-12-31');
    // Prognoza na 2026 nie następuje już po ostatnim roku.
    expect(s.report.status).toBe('blocked');
  });

  it('dla GPW bierze wyniki i bilans z BiznesRadaru', () => {
    const br: BrCompany = {
      name: 'Spółka',
      profile: { shares: 1e6, price: 100 },
      annual: [
        {
          end: '2025-12-31',
          revenue: 50e6,
          operatingIncome: 8e6,
          netIncome: 6e6,
          freeCashFlow: 3e6,
          taxRate: 0.19,
        },
      ],
      quarterlyRevenue: [],
      quarterlyNetIncome: [],
      quarterlyOperatingIncome: [],
      quarterlyEbitda: [],
      quarterlyDiscontinued: [],
      cash: { end: '2026-09-30', value: 9e6 },
      debt: null,
    };
    const s = snapshot({ sec: null, nasdaq: null, br: { status: 'ok', data: br }, brDate: TODAY });
    expect(s.report.use.sharesFrom).toMatchObject({ source: 'BiznesRadar', dilution: null });
    expect(s.data.annual[0]).toMatchObject({ operatingIncome: 8e6, netIncome: 6e6 });
    expect(s.facts.cash).toEqual({ end: '2026-09-30', value: 9e6, source: 'BiznesRadar' });
    expect(s.facts.debt?.source).toBe('Yahoo');
    expect(s.sources).toMatchObject({ SEC: 'not-applicable', BiznesRadar: 'ok' });
  });

  it('awaria źródła jest widoczna, a brak spółki w źródle nie', () => {
    expect(snapshot({ sec: { status: 'failed' } }).report.findings.map((f) => f.id)).toContain(
      'source-unavailable',
    );
    expect(snapshot({ sec: { status: 'missing' } }).report.findings.map((f) => f.id)).not.toContain(
      'source-unavailable',
    );
  });

  it('nie liczy TTM ze źródła, które zaniżyło rok', () => {
    const low = yahoo({ annual: [{ ...yahoo().annual[0], revenue: 48e6 }] });
    const s = snapshot({
      yahoo: low,
      sec: { status: 'ok', data: sec({ yearToDate: null }) },
    });
    expect(s.report.use.lastRevenue).toBe(50e6);
    expect(s.ttmRevenue).toBeNull();
  });

  it('nie sumuje kwartałów, gdy jednego brakuje', () => {
    const q = yahoo().quarterlyRevenue;
    const s = snapshot({
      yahoo: yahoo({ quarterlyRevenue: [{ end: '2025-09-30', value: 1 }, q[0], q[2], q[3]] }),
      sec: { status: 'missing' },
    });
    expect(s.facts.ttm).toEqual([]);
  });
});

describe('liczba akcji', () => {
  it('bierze ją z SEC razem z opcjami i warrantami', () => {
    const { use } = snapshot().report;
    expect(use.shares).toBe(1.02e6);
    expect(use.sharesFrom).toEqual({
      source: 'SEC',
      asOf: '2026-09-30',
      outstanding: 1e6,
      dilution: 2e4,
    });
  });

  it('gdy SEC liczy inną klasę akcji, wraca do Yahoo i to mówi', () => {
    const shares = { outstanding: 700, asOf: '2026-09-30', dilution: 0, excluded: null };
    const s = snapshot({ sec: { status: 'ok', data: sec({}, { shares }) } });
    expect(s.report.use).toMatchObject({ shares: 1e6, sharesFrom: { source: 'Yahoo' } });
    expect(s.report.findings).toEqual([expect.objectContaining({ id: 'shares', level: 'warn' })]);
  });

  it('przelicza split po dacie raportu, także rozwodnienie', () => {
    const s = snapshot({
      yahoo: yahoo({
        marketCap: 1e9,
        oneClassShares: null,
        annual: [{ ...yahoo().annual[0], netIncome: 5e7 }],
      }),
      splits: [{ date: '2026-11-02', ratio: 10 }],
    });
    expect(s.report.use.shares).toBeCloseTo(1.02e7);
  });

  it('przy stracie ostrzega o opcjach, których raport nie doliczył', () => {
    const shares = { outstanding: 1e6, asOf: '2026-09-30', dilution: 0, excluded: 9e4 };
    const s = snapshot({ sec: { status: 'ok', data: sec({}, { shares }) } });
    expect(s.report.findings).toEqual([expect.objectContaining({ id: 'dilution', level: 'warn' })]);
  });
});

describe('createSnapshotService', () => {
  const summaryJson = (price = 100, currency = 'USD', reporting = 'USD', yearAgo = 50e6) => {
    const range = (avg: number, key: string, ago: number, cur: string) => ({
      low: { raw: avg },
      avg: { raw: avg },
      high: { raw: avg },
      numberOfAnalysts: { raw: 9 },
      [key]: { raw: ago },
      [cur]: reporting,
    });
    return {
      quoteSummary: {
        result: [
          {
            price: {
              quoteType: 'EQUITY',
              longName: 'Spółka',
              currency,
              regularMarketPrice: { raw: price },
              marketCap: { raw: price * 1e6 },
              regularMarketTime: NOW / 1000,
            },
            assetProfile: { sector: 'Technology' },
            financialData: { financialCurrency: reporting },
            earningsTrend: {
              trend: [
                {
                  period: '0y',
                  endDate: '2026-12-31',
                  revenueEstimate: range(60e6, 'yearAgoRevenue', yearAgo, 'revenueCurrency'),
                  earningsEstimate: range(6, 'yearAgoEps', 5, 'earningsCurrency'),
                },
              ],
            },
          },
        ],
      },
    };
  };
  const reportsJson = (currency = 'USD') => {
    const rows = (type: string, list: [string, number][]) => ({
      meta: { type: [type] },
      [type]: list.map(([asOfDate, raw]) => ({
        asOfDate,
        reportedValue: { raw },
        currencyCode: currency,
      })),
    });
    return {
      timeseries: {
        result: [
          rows('annualTotalRevenue', [['2025-12-31', 50e6]]),
          rows('annualNetIncomeCommonStockholders', [['2025-12-31', 5e6]]),
          rows('quarterlyOrdinarySharesNumber', [['2026-09-30', 1e6]]),
        ],
      },
    };
  };
  const br = (): BrCompany => ({
    name: 'Polska',
    profile: { shares: 1e6, price: 100 },
    annual: [
      {
        end: '2025-12-31',
        revenue: 50e6,
        operatingIncome: 7e6,
        netIncome: 5e6,
        freeCashFlow: null,
        taxRate: 0.19,
      },
    ],
    quarterlyRevenue: [{ end: '2026-09-30', value: 13e6 }],
    quarterlyNetIncome: [],
    quarterlyOperatingIncome: [],
    quarterlyEbitda: [],
    quarterlyDiscontinued: [],
    cash: null,
    debt: null,
  });
  const ok = <T>(data: T) => ({ status: 'ok' as const, data });
  const failed = { status: 'failed' as const };

  const setup = (over: Partial<SnapshotDeps> = {}) => {
    let time = NOW;
    const deps = {
      fetchQuote: vi.fn(async () => ({
        source: 'Yahoo Finance' as const,
        price: 100,
        currency: 'USD',
        previousClose: 99,
        quoteTime: time,
      })),
      fetchChart: vi.fn(async () => ({
        ...ok({
          bars: [{ date: TODAY, close: 100, high: 100, low: 100 }],
          dividends: [],
          splits: [],
        }),
        fetchedAt: time,
      })),
      fetchSummary: vi.fn(async () => ok({ kind: 'company' as const, json: summaryJson() })),
      fetchReports: vi.fn(async () => ok(reportsJson())),
      fetchRate: vi.fn(async () => ok(4)),
      fetchSecTickers: vi.fn(async () => ok({ AAA: 1 })),
      fetchSecCompany: vi.fn(async () => ok(sec())),
      fetchNasdaq: vi.fn(async () => ({ status: 'missing' as const })),
      fetchNasdaqMarket: vi.fn(async () =>
        ok({ marketCap: 100e6, isFinancial: false, priceTarget: null }),
      ),
      fetchBr: vi.fn(async () => ok(br())),
      fetchMoneyCompanies: vi.fn(
        async (): Promise<SourceResult<Record<string, string>>> =>
          ok({ CDR: 'isin-cdr', PKN: 'isin-pkn', KGH: 'isin-kgh' }),
      ),
      fetchMoneyReportList: vi.fn(
        async (_isin: string): Promise<SourceResult<ReportLink[]>> => ({ status: 'missing' }),
      ),
      fetchMoneyReport: vi.fn(async (_url: string): Promise<SourceResult<FiledReport>> => failed),
      fetchBrReportList: vi.fn(
        async (_symbol: string): Promise<SourceResult<ReportLink[]>> => ({ status: 'missing' }),
      ),
      fetchBrReport: vi.fn(async (_url: string): Promise<SourceResult<FiledReport>> => failed),
      fetchRecommendations: vi.fn(
        async (_slug: string): Promise<SourceResult<RawRecommendation[]>> => ({
          status: 'missing',
        }),
      ),
      fetchLatestRecommendations: vi.fn(
        async (): Promise<SourceResult<Record<string, RawRecommendation[]>>> => failed,
      ),
      fetchAnalystReports: vi.fn(
        async (): Promise<SourceResult<Record<string, AnalystReport>>> => failed,
      ),
      fetchForecastTables: vi.fn(
        async (_url: string): Promise<SourceResult<ForecastTable[]>> => ({ status: 'missing' }),
      ),
      ...over,
    } satisfies SnapshotDeps;
    const now = () => time;
    const service = createSnapshotService({
      cache: createSourceCache({ dbFile: ':memory:', now }),
      deps,
      now,
    });
    const get = async (symbol = 'AAA') => {
      const r = await service.get(symbol);
      if (r.status !== 'ok') throw new Error(r.status);
      return r.snapshot;
    };
    const calls = () =>
      Object.fromEntries(
        Object.entries(deps).map(([k, f]) => [
          k.replace('fetch', ''),
          vi.mocked(f).mock.calls.length,
        ]),
      );
    return { service, deps, get, calls, forward: (ms: number) => (time += ms) };
  };

  it('pyta sieć raz, a w ciągu tygodnia odświeża tylko to, co się zmienia', async () => {
    const { get, calls, forward } = setup();
    await Promise.all([get('aaa'), get('AAA')]);
    const once = { Summary: 1, Reports: 1, SecTickers: 1, SecCompany: 1, Nasdaq: 1 };
    expect(calls()).toMatchObject({ ...once, NasdaqMarket: 0, Br: 0, Rate: 0 });
    forward(DAY_MS - 1);
    await get();
    expect(calls()).toMatchObject(once);
    forward(2 * DAY_MS);
    await get();
    await vi.waitFor(() => expect(calls().Summary).toBe(2));
    expect(calls()).toMatchObject({ ...once, Summary: 2 });
  });

  it('awaria jednego źródła nie odpytuje pozostałych, a próby są coraz rzadsze', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { get, calls, forward } = setup({ fetchSecCompany: vi.fn(async () => failed) });
    expect((await get()).data.failedSources).toEqual(['SEC']);
    await get();
    expect(calls().SecCompany).toBe(1);
    forward(RETRY_DELAYS_MS[0]);
    await get();
    expect(calls().SecCompany).toBe(2);
    forward(RETRY_DELAYS_MS[0]);
    await get();
    expect(calls()).toMatchObject({ SecCompany: 2, Summary: 1, Reports: 1 });
  });

  it('nie czeka na spóźnione źródło, a jego odpowiedź oddaje przy następnym pytaniu', async () => {
    let answer!: (r: SourceResult<SecCompany>) => void;
    const { service, deps } = setup({
      fetchSecCompany: vi.fn(() => new Promise<SourceResult<SecCompany>>((r) => (answer = r))),
    });
    const get = async () => {
      const r = await service.get('AAA', { waitMs: 0 });
      if (r.status !== 'ok') throw new Error(r.status);
      return r.snapshot;
    };
    const early = await get();
    expect(early.sources.SEC).toBe('pending');
    // Spóźnienie to nie awaria i nie „spółki tam nie ma”.
    expect(early.data.failedSources).toEqual([]);
    expect(early.report.findings.map((f) => f.id)).not.toContain('source-unavailable');

    await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
    // Nasdaq już odpowiedział, więc czekamy tylko na SEC.
    const second = await get();
    expect(second.data.pendingSources).toEqual(['SEC']);
    expect(second.report.findings.map((f) => f.id)).toContain('source-pending');

    answer(ok(sec()));
    await vi.waitFor(async () => expect((await get()).data.pendingSources).toEqual([]));
    expect((await get()).sources.SEC).toBe('ok');
    expect(deps.fetchSecCompany).toHaveBeenCalledTimes(1);
  });

  it('przy długiej awarii Yahoo oddaje starszy zapis z datą i dzisiejszym kursem', async () => {
    const { get, deps, forward } = setup();
    await get();
    deps.fetchSummary.mockResolvedValue(failed as never);
    forward(10 * DAY_MS);
    deps.fetchQuote.mockImplementation(async () => ({
      source: 'Yahoo Finance' as const,
      price: 110,
      currency: 'USD',
      previousClose: 109,
      quoteTime: NOW + 10 * DAY_MS,
    }));
    const s = await get();
    expect(s.data.price).toEqual({ value: 110, currency: 'USD', asOf: '2027-01-07' });
    expect(s.report.findings).toContainEqual(
      expect.objectContaining({ id: 'source-stale', level: 'warn' }),
    );
    expect(s.report.status).toBe('warn');
  });

  it('bez Yahoo składa spółkę z USA z Nasdaq i SEC', async () => {
    const statements = {
      annual: [
        {
          end: '2025-12-31',
          operatingIncome: 7e6,
          netIncome: 5e6,
          freeCashFlow: 4e6,
          taxRate: 0.2,
        },
      ],
      cash: { end: '2026-09-30', value: 3e6 },
      debt: { end: '2026-09-30', value: 1e6 },
    };
    const { get } = setup({
      fetchSummary: vi.fn(async () => failed),
      fetchReports: vi.fn(async () => failed),
      fetchSecCompany: vi.fn(async () => ok(sec({}, { statements }))),
    });
    const s = await get();
    expect(s.sources).toMatchObject({ Yahoo: 'failed', SEC: 'ok' });
    expect(s.report.status).toBe('warn');
    expect(s.report.use).toMatchObject({ shares: 1.02e6, lastRevenue: 50e6 });
    expect(s.data.annual.at(-1)).toMatchObject({ operatingIncome: 7e6, netIncome: 5e6 });
    expect(s.facts.cash?.source).toBe('SEC');
  });

  it('bez Yahoo składa spółkę z GPW z BiznesRadaru', async () => {
    const { get, calls } = setup({
      fetchSummary: vi.fn(async () => failed),
      fetchReports: vi.fn(async () => failed),
      fetchQuote: vi.fn(async () => ({
        source: 'Yahoo Finance' as const,
        price: 100,
        currency: 'PLN',
        previousClose: null,
        quoteTime: null,
      })),
    });
    const s = await get('AAA.WA');
    expect(s.name).toBe('Polska');
    expect(s.report.status).toBe('warn');
    expect(s.report.use).toMatchObject({ shares: 1e6, lastRevenue: 50e6 });
    expect(calls()).toMatchObject({ Br: 1, SecCompany: 0, NasdaqMarket: 0 });
  });

  it('raporty z GPW pobiera raz, a awarię Money.pl zastępuje BiznesRadar', async () => {
    const ENDS = ['2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31'];
    const rows = (values: number[]) =>
      [...ENDS, '2026-06-30', '2026-09-30'].map((end, i) => ({ end, value: values[i] }));
    const company = {
      ...br(),
      name: 'CD PROJEKT',
      quarterlyRevenue: rows([10e6, 12e6, 13e6, 15e6, 14e6, 15e6, 16e6]),
    };
    const link = (months: number, published: string) => ({
      url: `r${months}`,
      months,
      consolidated: true,
      published,
    });
    const report = (now: number, before: number): FiledReport => ({
      end: null,
      unit: 1e3,
      revenue: { now, before },
      operatingIncome: null,
      netIncome: null,
      discontinued: null,
      eps: null,
      averageShares: null,
      equity: null,
      equityWithMinority: null,
    });
    const { get, deps, calls, forward } = setup({
      fetchSummary: vi.fn(async () => failed),
      fetchReports: vi.fn(async () => failed),
      fetchQuote: vi.fn(async () => ({
        source: 'Yahoo Finance' as const,
        price: 100,
        currency: 'PLN',
        previousClose: null,
        quoteTime: null,
      })),
      fetchBr: vi.fn(async () => ok(company)),
      fetchMoneyReportList: vi.fn(async () =>
        ok([link(9, '2026-11-24'), link(6, '2026-08-27'), link(12, '2026-03-19')]),
      ),
      fetchMoneyReport: vi.fn(async (url: string) =>
        ok(url === 'r9' ? report(45_000, 35_000) : report(29_000, 22_000)),
      ),
    });
    const s = await get('CDR.WA');
    expect(deps.fetchMoneyReportList).toHaveBeenCalledWith('isin-cdr');
    expect(s.sources.ESPI).toBe('ok');
    expect(s.facts.current?.via).toBe('Money.pl');
    expect(s.facts.companyReport).toEqual({ site: 'Money.pl', url: 'r9', end: '2026-09-30' });
    expect(s.facts.current?.quarter.revenue).toEqual({ value: 16e6, yearAgo: 13e6 });
    expect(s.ttmRevenue).toEqual({ end: '2026-09-30', value: 60e6, source: 'ESPI' });
    // Raport roczny jest zbędny, dopóki spółka nie przeliczyła poprzedniego roku.
    expect(calls()).toMatchObject({ MoneyReportList: 1, MoneyReport: 2, BrReportList: 0 });
    forward(8 * DAY_MS);
    await get('CDR.WA');
    expect(calls()).toMatchObject({ MoneyReportList: 1, MoneyReport: 2, BrReportList: 0 });

    // Money.pl nie odpowiada: te same raporty z BiznesRadaru.
    deps.fetchMoneyReportList.mockResolvedValue(failed);
    deps.fetchBrReportList.mockResolvedValue(ok([link(9, '2026-11-24'), link(6, '2026-08-27')]));
    deps.fetchBrReport.mockImplementation(async (url: string) =>
      ok(url === 'r9' ? report(45_000, 35_000) : report(29_000, 22_000)),
    );
    const other = await get('PKN.WA');
    expect(other.sources.ESPI).toBe('ok');
    expect(other.facts.current?.via).toBe('BiznesRadar');
    expect(other.ttmRevenue?.value).toBe(60e6);

    // Bez obu serwisów te same wartości mamy z tabel BiznesRadaru i Yahoo, więc nie ostrzegamy.
    deps.fetchBrReportList.mockResolvedValue(failed);
    const none = await get('KGH.WA');
    expect(none.sources.ESPI).toBe('failed');
    expect(none.facts.current).toBeNull();
    expect(none.facts.companyReport).toEqual({
      site: 'BiznesRadar',
      url: 'https://www.biznesradar.pl/wiadomosci/KGH',
      end: null,
    });
    expect(none.report.findings.map((f) => f.message).join()).not.toContain('ESPI');
  });

  it('o nowe rekomendacje pyta raz dziennie jedną listą dla wszystkich spółek', async () => {
    const row = (date: string, broker: string, target: number) => ({
      date,
      broker,
      rating: 'Kupuj',
      target,
      priceAtIssue: 100,
    });
    const { get, deps, calls, forward } = setup({
      fetchBr: vi.fn(async (symbol: string) =>
        ok({ ...br(), name: symbol === 'CDR.WA' ? 'CD PROJEKT' : 'ORLEN' }),
      ),
      fetchRecommendations: vi.fn(async () => ok([row('2026-11-29', 'DM A', 120)])),
      fetchLatestRecommendations: vi.fn(async () => ok({ PKNORLEN: [row(TODAY, 'DM B', 140)] })),
    });
    const brokers = (s: Awaited<ReturnType<typeof get>>) =>
      s.facts.recommendations?.items.map((r) => r.broker);
    expect(brokers(await get('CDR.WA'))).toEqual(['DM A']);
    expect(brokers(await get('PKN.WA'))).toEqual(['DM B', 'DM A']);
    expect(deps.fetchRecommendations).toHaveBeenCalledWith('CDPROJEKT');
    expect(calls()).toMatchObject({ Recommendations: 2, LatestRecommendations: 1 });
    forward(2 * DAY_MS);
    await get('CDR.WA');
    await vi.waitFor(() => expect(calls().LatestRecommendations).toBe(2));
    expect(calls().Recommendations).toBe(2);
    expect((await get('AAA')).facts.recommendations).toBeNull();
  });

  it('raport GPW wypełnia prognozy, gdy Yahoo ich nie ma, a PDF pobiera raz', async () => {
    const report = { date: '2026-11-30', broker: 'Dom Maklerski A', url: 'https://example.test/a' };
    const summary = (withForecast: boolean) => {
      const json = summaryJson();
      if (!withForecast) json.quoteSummary.result[0].earningsTrend.trend = [];
      return ok({ kind: 'company' as const, json });
    };
    const { get, calls, forward } = setup({
      fetchSummary: vi.fn(async (symbol: string) => summary(symbol !== 'CDR.WA')),
      fetchAnalystReports: vi.fn(async () =>
        ok({ CDR: report, PKN: report, KGH: { ...report, date: '2025-11-30' } }),
      ),
      fetchForecastTables: vi.fn(async () =>
        ok<ForecastTable[]>([
          {
            columns: [2025, 2026, 2027, 2028].map((year, i) => ({ year, forecast: i > 0 })),
            rows: [
              { kind: 'revenue', values: [50, 60, 66, 70], step: 1 },
              { kind: 'netIncome', values: [5, 6, 7, 8], step: 0.1 },
            ],
          },
        ]),
      ),
    });
    const alone = await get('CDR.WA');
    expect(alone.facts.brokerForecast).toMatchObject({ broker: 'DM A', date: '2026-11-30' });
    expect(alone.facts.estimatesFromBroker).toBe(true);
    expect(alone.data.estimates.map((e) => [e.end, e.revenue.avg, e.eps.avg])).toEqual([
      ['2026-12-31', 60e6, 6],
      ['2027-12-31', 66e6, 7],
    ]);
    expect(alone.data.estimates[0]).toMatchObject({
      revenue: { yearAgo: null },
      eps: { yearAgo: 5 },
    });
    const warnings = alone.report.findings.filter((f) => f.id === 'analysts');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain('DM A');

    const beside = await get('PKN.WA');
    expect(beside.facts.estimatesFromBroker).toBe(false);
    expect(beside.facts.brokerForecast?.years).toHaveLength(3);
    // Raport sprzed ponad roku nikomu już nie pomoże.
    expect((await get('KGH.WA')).facts.brokerForecast).toBeNull();
    forward(2 * DAY_MS);
    await get('CDR.WA');
    await vi.waitFor(() => expect(calls().AnalystReports).toBe(2));
    expect(calls().ForecastTables).toBe(1);
  });

  it('po splicie nie używa zapisu w starej skali', async () => {
    const { get, deps, calls, forward } = setup();
    await get();
    forward(DAY_MS / 2);
    const splits = [{ date: '2026-12-29', ratio: 10 }];
    deps.fetchQuote.mockResolvedValue({
      source: 'Yahoo Finance' as const,
      price: 10,
      currency: 'USD',
      previousClose: 10,
      quoteTime: NOW + DAY_MS / 2,
    });
    deps.fetchChart.mockImplementation((async (_symbol: string, notBefore?: number) => ({
      ...ok({
        bars: [{ date: TODAY, close: notBefore ? 10 : 100, high: null, low: null }],
        dividends: [],
        splits: notBefore ? splits : [],
      }),
      fetchedAt: NOW,
    })) as never);
    await get();
    expect(calls().Summary).toBe(2);
    expect(calls().Reports).toBe(1);
  });

  it('rozróżnia brak symbolu, ETF i awarię', async () => {
    const other = ok({ kind: 'other' as const, json: null });
    for (const [given, expected] of [
      [{ status: 'missing' as const }, 'unknown'],
      [other, 'unsupported'],
      [failed, 'unavailable'],
    ] as const) {
      const { service, calls } = setup({
        fetchSummary: vi.fn(async () => given),
        fetchNasdaqMarket: vi.fn(async () => failed),
      });
      expect(await service.get('AAA')).toEqual({ status: expected });
      expect(calls().SecCompany).toBe(0);
    }
  });

  it('spółce z GPW raportującej w euro bierze z BiznesRadaru samą liczbę akcji', async () => {
    const { get, deps } = setup({
      fetchSummary: vi.fn(async () =>
        ok({ kind: 'company' as const, json: summaryJson(100, 'PLN', 'EUR') }),
      ),
      fetchReports: vi.fn(async () => ok(reportsJson('EUR'))),
    });
    await get('AAA.WA');
    expect(deps.fetchBr).toHaveBeenCalledWith('AAA.WA', false);
    expect(deps.fetchRate).toHaveBeenCalledWith('PLN', 'EUR');
    expect(deps.fetchSecCompany).not.toHaveBeenCalled();
  });

  it('nieudany kurs waluty blokuje wynik zamiast liczyć 1:1', async () => {
    const { get } = setup({
      fetchSummary: vi.fn(async () =>
        ok({ kind: 'company' as const, json: summaryJson(100, 'USD', 'CHF') }),
      ),
      fetchReports: vi.fn(async () => ok(reportsJson('CHF'))),
      fetchRate: vi.fn(async () => failed),
    });
    expect((await get()).report.status).toBe('blocked');
  });
});
