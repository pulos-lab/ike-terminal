/** Czytanie odpowiedzi czterech źródeł — bez sieci, na okrojonych odpowiedziach. */
import { describe, expect, it, vi } from 'vitest';
import { createMemoryGuardStore, createSourceGuard } from '../../source-guard.js';
import {
  buildBrCompany,
  fetchBrCompany,
  isBrPageFor,
  parseBrProfile,
  parseBrTable,
} from '../sources/biznesradar.js';
import { fetchCrossRate, parseNbpTable } from '../sources/fx.js';
import {
  fetchNasdaqForecast,
  parseNasdaqForecast,
  parseNasdaqMarket,
  parseNasdaqQuote,
} from '../sources/nasdaq.js';
import {
  fetchSecCompany,
  fetchSecTickers,
  parseSecCompany,
  parseSecCurrent,
  parseSecQuarters,
  parseSecRevenue,
  parseSecShares,
  parseSecStatements,
  parseSecTickers,
  resetSecPauseForTests,
} from '../sources/sec.js';
import { parseYahooCompany } from '../sources/yahoo.js';

vi.mock('../../yahoo-finance.js', async (original) => ({
  ...(await original<object>()),
  fetchFxRate: vi.fn(async () => null),
}));

const guard = () => createSourceGuard({ name: 'test', store: createMemoryGuardStore() });
const reply = (body: string, status = 200, url = '') => {
  const resp = new Response(body, { status });
  Object.defineProperty(resp, 'url', { value: url });
  return resp;
};

describe('Yahoo', () => {
  const range = (avg: number, extra: object) => ({
    low: { raw: avg * 0.9 },
    avg: { raw: avg },
    high: { raw: avg * 1.1 },
    numberOfAnalysts: { raw: 5 },
    ...extra,
  });
  const summary = (over: object = {}) => ({
    quoteSummary: {
      result: [
        {
          price: {
            quoteType: 'EQUITY',
            longName: 'Spółka',
            currency: 'USD',
            regularMarketPrice: { raw: 10 },
            marketCap: { raw: 1000 },
            regularMarketTime: 1_798_135_200,
          },
          assetProfile: { sector: 'Technology', industry: 'Software' },
          financialData: { financialCurrency: 'USD' },
          earningsTrend: {
            trend: [
              { period: '0q', endDate: '2026-12-31' },
              {
                period: '0y',
                endDate: '2026-12-31',
                revenueEstimate: range(500, {
                  yearAgoRevenue: { raw: 400 },
                  revenueCurrency: 'TWD',
                }),
                earningsEstimate: range(1, { yearAgoEps: { raw: 0.8 }, earningsCurrency: 'USD' }),
              },
              {
                period: '+1y',
                endDate: '2027-12-31',
                revenueEstimate: range(600, { numberOfAnalysts: { raw: 0 } }),
                earningsEstimate: range(2, {}),
              },
            ],
          },
          ...over,
        },
      ],
    },
  });
  const series = (type: string, rows: [string, number, string][]) => ({
    meta: { type: [type] },
    [type]: [
      null,
      ...rows.map(([asOfDate, raw, currencyCode]) => ({
        asOfDate,
        reportedValue: { raw },
        currencyCode,
      })),
    ],
  });
  const timeseries = (...result: object[]) => ({ timeseries: { result } });
  const parse = (s: unknown, t: unknown) => {
    const r = parseYahooCompany(s, t);
    if (r.status !== 'ok') throw new Error(r.status);
    return r.data;
  };
  const revenue = series('annualOperatingRevenue', [
    ['2024-12-31', 300, 'USD'],
    ['2025-12-31', 400, 'TWD'],
  ]);

  it('bierze walutę ze sprawozdań i nie miesza jej ze starszą', () => {
    const c = parse(summary(), timeseries(revenue));
    expect(c.reportingCurrency).toBe('TWD');
    expect(c.annual.map((y) => y.end)).toEqual(['2025-12-31']);
    expect(c.price.asOf).toBe('2026-12-24');
  });

  it('trzyma osobne waluty prognoz i pomija rok bez analityków', () => {
    const { estimates } = parse(summary(), timeseries(revenue));
    expect(estimates).toHaveLength(1);
    expect(estimates[0].revenue).toMatchObject({ currency: 'TWD', yearAgo: 400, analysts: 5 });
    expect(estimates[0].eps.currency).toBe('USD');
  });

  it('nie zgaduje waluty, której Yahoo nie podało', () => {
    const s = summary();
    const trend = s.quoteSummary.result[0].earningsTrend.trend[1] as any;
    delete trend.earningsEstimate.earningsCurrency;
    expect(parse(s, timeseries(revenue)).estimates[0].eps.currency).toBeNull();
  });

  it.each([
    ['Financial Services', 'Capital Markets', true],
    ['Financial Services', 'Financial Data & Stock Exchanges', false],
    ['Technology', 'Software', false],
    [undefined, undefined, null],
  ])('branża %s / %s → finansowa: %s', (sector, industry, expected) => {
    const s = summary({ assetProfile: { sector, industry } });
    expect(parse(s, timeseries(revenue)).isFinancial).toBe(expected);
  });

  it('odróżnia ETF od pustej odpowiedzi', () => {
    expect(parseYahooCompany(summary({ price: { quoteType: 'ETF' } }), {}).status).toBe(
      'unsupported',
    );
    expect(parseYahooCompany({ quoteSummary: { result: null } }, {}).status).toBe('failed');
    expect(parseYahooCompany(summary({ price: { quoteType: 'EQUITY' } }), {}).status).toBe(
      'failed',
    );
  });
});

describe('SEC', () => {
  const fact = (start: string, end: string, val: number, filed: string, form = '10-Q') => ({
    start,
    end,
    val,
    filed,
    form,
  });
  const facts = (concepts: Record<string, object[]>, currency = 'USD') => ({
    facts: {
      'us-gaap': Object.fromEntries(
        Object.entries(concepts).map(([k, v]) => [k, { units: { [currency]: v } }]),
      ),
    },
  });
  const rfc = 'RevenueFromContractWithCustomerExcludingAssessedTax';
  const year = (val: number, filed = '2026-02-01') =>
    fact('2025-01-01', '2025-12-31', val, filed, '10-K');

  it('liczy TTM z roku i okresów narastających, a nie z samego kwartału', () => {
    const r = parseSecRevenue(
      facts({
        Revenues: [
          year(1000),
          fact('2025-01-01', '2025-09-30', 700, '2025-11-01'),
          fact('2026-01-01', '2026-03-31', 300, '2026-05-01'),
          fact('2026-07-01', '2026-09-30', 350, '2026-11-01'),
          fact('2026-01-01', '2026-09-30', 980, '2026-11-01'),
        ],
      }),
      'USD',
    )!;
    expect(r.yearToDate).toEqual({ end: '2026-09-30', value: 980, yearAgo: 700 });
    expect(r.lastReportEnd).toBe('2026-09-30');
    expect(r.reportedPeriods).toEqual([]);
  });

  it('zgłasza okres przeliczony wstecz, a od roku odejmuje wersję, z której rok powstał', () => {
    const r = parseSecRevenue(
      facts({
        Revenues: [
          year(1000),
          fact('2025-01-01', '2025-09-30', 700, '2025-11-01'),
          fact('2025-01-01', '2025-09-30', 600, '2026-11-01'),
          fact('2026-01-01', '2026-09-30', 800, '2026-11-01'),
        ],
      }),
      'USD',
    )!;
    expect(r.reportedPeriods).toEqual([{ end: '2025-09-30', values: [600, 700] }]);
    // 1000 + 800 − 700: sprzedana część firmy (100) nie wraca do ostatnich 4 kwartałów.
    expect(r.yearToDate?.yearAgo).toBe(700);
  });

  it('pomija pojęcie porzucone lata temu, a z bieżących bierze najszersze', () => {
    const old = fact('2017-01-01', '2017-12-31', 5, '2018-02-01', '10-K');
    expect(parseSecRevenue(facts({ Revenues: [old], [rfc]: [year(900)] }), 'USD')?.annual).toEqual([
      { end: '2025-12-31', value: 900 },
    ]);
    expect(
      parseSecRevenue(facts({ Revenues: [year(1000)], [rfc]: [year(900)] }), 'USD')?.annual,
    ).toEqual([{ end: '2025-12-31', value: 1000 }]);
  });

  it('rozumie rok 52- i 53-tygodniowy, a komunikaty 8-K pomija', () => {
    const r = parseSecRevenue(
      facts({
        Revenues: [
          fact('2025-01-27', '2026-01-25', 1000, '2026-02-20', '10-K'),
          fact('2025-01-27', '2026-01-25', 999, '2026-02-10', '8-K'),
        ],
      }),
      'USD',
    )!;
    expect(r.annual).toEqual([{ end: '2026-01-25', value: 1000 }]);
  });

  it('bez raportów kwartalnych nie twierdzi, że sprawdziło przeliczenia', () => {
    expect(parseSecRevenue(facts({ Revenues: [year(1000)] }), 'USD')?.reportedPeriods).toBeNull();
  });

  it('nie bierze kwot przeliczonych na inną walutę', () => {
    expect(parseSecRevenue(facts({ Revenues: [year(1000)] }, 'USD'), 'CNY')).toBeNull();
  });

  it('rozróżnia awarię od braku raportów, a po odmowie przestaje pytać', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const answer = (body: string, status = 200) =>
      vi.fn(async () => reply(body, status)) as unknown as typeof fetch;
    expect((await fetchSecTickers(answer('', 503))).status).toBe('failed');
    expect((await fetchSecCompany(1, 'USD', answer('', 404))).status).toBe('missing');
    expect((await fetchSecCompany(1, 'USD', answer('{}'))).status).toBe('missing');
    const blocked = answer('', 403);
    await fetchSecCompany(1, 'USD', blocked);
    expect((await fetchSecCompany(2, 'USD', blocked)).status).toBe('failed');
    expect(blocked).toHaveBeenCalledTimes(1);
    resetSecPauseForTests();
    vi.restoreAllMocks();
  });

  it('czyta katalog tickerów', () => {
    expect(parseSecTickers({ 0: { cik_str: 320193, ticker: 'aapl' }, 1: { ticker: 'X' } })).toEqual(
      { AAPL: 320193 },
    );
  });

  describe('liczba akcji', () => {
    const at = (end: string, val: number, filed = end, form = '10-Q') => ({
      end,
      val,
      filed,
      form,
    });
    const period = (val: number, start = '2026-07-01') => ({ ...at('2026-09-30', val), start });
    const shares = (gaap: Record<string, object[]>, dei: object[] = []) =>
      parseSecShares({
        facts: {
          dei: { EntityCommonStockSharesOutstanding: { units: { shares: dei } } },
          'us-gaap': Object.fromEntries(
            Object.entries(gaap).map(([k, v]) => [k, { units: { shares: v } }]),
          ),
        },
      });
    const BASIC = 'WeightedAverageNumberOfSharesOutstandingBasic';
    const DILUTED = 'WeightedAverageNumberOfDilutedSharesOutstanding';

    it('to stan z okładki raportu, a opcje i warranty to różnica średnich z kwartału', () => {
      expect(
        shares(
          {
            [BASIC]: [period(980), period(990, '2026-01-01')],
            [DILUTED]: [period(1030), period(1090, '2026-01-01')],
          },
          [at('2026-10-20', 1000), at('2026-07-20', 1100)],
        ),
      ).toEqual({ outstanding: 1000, asOf: '2026-10-20', dilution: 50, excluded: null });
    });

    it('okładkę sprzed lat pomija i bierze bilans albo średnią', () => {
      const old = [at('2019-10-20', 5)];
      const weighted = { [BASIC]: [period(980)], [DILUTED]: [period(1030)] };
      expect(shares(weighted, old)?.outstanding).toBe(980);
      expect(
        shares({ ...weighted, CommonStockSharesOutstanding: [at('2026-09-30', 995)] }, old)
          ?.outstanding,
      ).toBe(995);
    });

    it('przy stracie podaje papiery, których raport nie doliczył', () => {
      expect(
        shares({
          [BASIC]: [period(980)],
          [DILUTED]: [period(980)],
          AntidilutiveSecuritiesExcludedFromComputationOfEarningsPerShareAmount: [period(70)],
        }),
      ).toMatchObject({ dilution: 0, excluded: 70 });
    });

    it('liczby porzuconej lata temu nie bierze za aktualną', () => {
      const old = { [BASIC]: { units: { shares: [at('2015-09-30', 5)] } } };
      const json = facts({ Revenues: [year(1000)] });
      Object.assign(json.facts['us-gaap'], old);
      expect(parseSecCompany(json, 'USD')).toMatchObject({ shares: null });
    });

    it('link prowadzi do ostatniego raportu w pierwszej wersji, a nie do korekty', () => {
      const json: any = facts({ Revenues: [year(1000)] });
      const assets = (end: string, filed: string, accn: string, form = '10-Q') => ({
        ...{ end, filed, accn, form, val: 1 },
      });
      const newest = assets('2026-09-30', '2026-11-01', '0001045810-26-000200');
      json.facts['us-gaap'].Assets = {
        units: {
          USD: [
            assets('2025-12-31', '2026-11-01', '0001045810-26-000200'),
            assets('2026-09-30', '2026-12-01', '0001045810-26-000300', '10-Q/A'),
            newest,
          ],
        },
      };
      expect(parseSecCompany(json, 'USD')?.report).toBeNull();
      json.cik = 1045810;
      expect(parseSecCompany(json, 'USD')?.report).toEqual({
        url: 'https://www.sec.gov/Archives/edgar/data/1045810/000104581026000200/0001045810-26-000200-index.htm',
        end: '2026-09-30',
      });
    });

    it('bez żadnej liczby oddaje brak, nie zero', () => {
      expect(shares({})).toBeNull();
    });
  });

  describe('bieżące wartości z ostatniego raportu', () => {
    const END = '2026-09-30';
    const nine = (now: number, before: number) => [
      fact('2026-01-01', END, now, '2026-11-01'),
      fact('2025-01-01', '2025-09-30', before, '2025-11-01'),
    ];
    const third = (now: number, before: number) => [
      fact('2026-07-01', END, now, '2026-11-01'),
      fact('2025-07-01', '2025-09-30', before + 50, '2025-11-01'),
      fact('2025-07-01', '2025-09-30', before, '2026-11-01'),
    ];
    const point = (end: string, val: number) => ({ end, val, filed: '2026-11-01', form: '10-Q' });
    const current = (concepts: Record<string, object[]>, end = END) =>
      parseSecCurrent(facts(concepts), 'USD', end);

    it('sumuje 4 kwartały i porównuje kwartał z przeliczonym rokiem ubiegłym', () => {
      const r = current({
        Revenues: [year(1000), ...nine(900, 700), ...third(330, 250)],
        CostOfRevenue: [year(400), ...nine(350, 270)],
        NetIncomeLoss: [year(100), ...nine(-50, 70)],
        NetCashProvidedByUsedInOperatingActivities: [year(200), ...nine(150, 120)],
        PaymentsToAcquirePropertyPlantAndEquipment: [year(60), ...nine(50, 40)],
        AssetsCurrent: [point(END, 300)],
        LiabilitiesCurrent: [point(END, 150)],
      });
      expect(r).toMatchObject({
        revenue: 1200,
        grossProfit: 720,
        netIncome: -20,
        freeCashFlow: 160,
        operatingIncome: null,
        currentRatio: 2,
        quarter: { revenue: { value: 330, yearAgo: 250 }, eps: null },
      });
    });

    it('gdy raport roczny przeliczył poprzedni rok, odejmuje już przeliczony okres', () => {
      const restated = fact('2025-01-01', '2025-09-30', 600, '2026-11-01');
      const before = (val: number, filed: string) =>
        fact('2024-01-01', '2024-12-31', val, filed, '10-K');
      const periods = [year(1000), ...nine(900, 700), restated, before(950, '2025-02-01')];
      const revenue = (inYearReport: number) =>
        current({ Revenues: [...periods, before(inYearReport, '2026-02-01')] }).revenue;
      expect(revenue(800)).toBe(1300);
      expect(revenue(950)).toBe(1200);
    });

    it('bez kompletu okresów nie zgaduje', () => {
      const [now] = nine(900, 700);
      expect(current({ Revenues: [year(1000), now] }).revenue).toBeNull();
      expect(current({ Revenues: [now] }).quarter.revenue).toBeNull();
    });

    it('po raporcie rocznym IV kwartał to rok minus trzy kwartały', () => {
      const r = current(
        {
          Revenues: [
            year(1000),
            fact('2025-01-01', '2025-09-30', 700, '2025-11-01'),
            fact('2024-01-01', '2024-12-31', 800, '2026-02-01', '10-K'),
            fact('2024-01-01', '2024-09-30', 600, '2025-11-01'),
          ],
        },
        '2025-12-31',
      );
      expect(r.revenue).toBe(1000);
      expect(r.quarter.revenue).toEqual({ value: 300, yearAgo: 200 });
    });

    it('kapitał zwykłych akcjonariuszy bez akcji uprzywilejowanych', () => {
      const StockholdersEquity = [point(END, 500), point('2025-09-30', 400)];
      expect(current({ StockholdersEquity })).toMatchObject({ equity: 500, equityYearAgo: 400 });
      const preferred = 'ConvertiblePreferredStockNonredeemableOrRedeemableIssuerOptionValue';
      expect(current({ StockholdersEquity, [preferred]: [point(END, 20)] }).equity).toBe(480);
      const unknownValue = facts({ StockholdersEquity });
      Object.assign(unknownValue.facts['us-gaap'], {
        PreferredStockSharesOutstanding: { units: { shares: [point(END, 19)] } },
      });
      expect(parseSecCurrent(unknownValue, 'USD', END).equity).toBeNull();
    });
  });

  describe('szereg kwartałów', () => {
    const first = (y: number, val: number, filed: string) =>
      fact(`${y}-01-01`, `${y}-03-31`, val, filed);
    const nineMonths = (y: number, val: number, filed: string) =>
      fact(`${y}-01-01`, `${y}-09-30`, val, filed);
    const full = (y: number, val: number, filed: string) =>
      fact(`${y}-01-01`, `${y}-12-31`, val, filed, '10-K');
    const quarters = (concepts: Record<string, object[]>) =>
      Object.fromEntries(parseSecQuarters(facts(concepts), 'USD').map((q) => [q.end, q]));

    it('IV kwartał i amortyzację liczy z okresów od początku roku', () => {
      const q = quarters({
        Revenues: [
          full(2025, 1000, '2026-02-01'),
          full(2024, 800, '2026-02-01'),
          nineMonths(2025, 700, '2025-11-01'),
          nineMonths(2024, 600, '2025-11-01'),
        ],
        OperatingIncomeLoss: [full(2025, 100, '2026-02-01'), nineMonths(2025, 110, '2025-11-01')],
        Depreciation: [full(2025, 40, '2026-02-01'), nineMonths(2025, 30, '2025-11-01')],
      });
      expect(q['2025-12-31']).toMatchObject({
        revenue: 300,
        reportedGrowth: 0.5,
        operatingIncome: -10,
        depreciation: 10,
        amortization: null,
        netIncome: null,
      });
    });

    it('zmianę liczy z jednego raportu, gdy spółka wydzieliła część firmy', () => {
      const q = quarters({
        Revenues: [
          first(2025, 200, '2025-05-01'),
          first(2025, 90, '2026-05-01'),
          first(2026, 99, '2026-05-01'),
          first(2027, 120, '2027-05-01'),
          first(2026, 100, '2027-05-01'),
        ],
      });
      expect(q['2026-03-31'].reportedGrowth).toBeCloseTo(0.1, 9);
      expect(q['2027-03-31'].reportedGrowth).toBeCloseTo(0.2, 9);
      expect(q['2025-03-31']).toMatchObject({ revenue: 90, reportedGrowth: null });
    });

    it('IV kwartału nie porównuje, gdy dopiero raport roczny przeliczył poprzedni rok', () => {
      const q = quarters({
        Revenues: [
          full(2024, 800, '2025-02-01'),
          full(2024, 500, '2026-02-01'),
          full(2025, 1000, '2026-02-01'),
          nineMonths(2025, 700, '2025-11-01'),
          nineMonths(2024, 600, '2025-11-01'),
        ],
      });
      expect(q['2025-12-31'].reportedGrowth).toBeNull();
    });

    it('bierze jedno pojęcie: to z najnowszym kwartałem', () => {
      const q = quarters({
        Revenues: [first(2024, 5, '2024-05-01'), first(2025, 6, '2025-05-01')],
        [rfc]: [first(2025, 60, '2025-05-01'), first(2026, 70, '2026-05-01')],
      });
      expect(Object.values(q).map((x) => x.revenue)).toEqual([60, 70]);
    });
  });

  it('zapasowe sprawozdanie: brak długu to brak danych, a gotówka obejmuje papiery', () => {
    const point = (val: number) => ({ end: '2026-09-30', val, filed: '2026-11-01', form: '10-Q' });
    const base = {
      OperatingIncomeLoss: [year(200)],
      IncomeTaxExpenseBenefit: [year(40)],
      IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest: [
        year(200),
      ],
      CashAndCashEquivalentsAtCarryingValue: [point(30)],
      MarketableSecuritiesCurrent: [point(70)],
    };
    const r = parseSecStatements(facts(base), 'USD', ['2025-12-31']);
    expect(r.annual[0]).toMatchObject({ operatingIncome: 200, netIncome: null, taxRate: 0.2 });
    expect(r.cash).toEqual({ end: '2026-09-30', value: 100 });
    expect(r.debt).toBeNull();
    const withDebt = {
      ...base,
      LongTermDebtNoncurrent: [point(9)],
      LongTermDebtCurrent: [point(1)],
    };
    expect(parseSecStatements(facts(withDebt), 'USD', []).debt?.value).toBe(10);
  });
});

describe('zapasowe kursy walut', () => {
  it('NBP liczy przez złotego', async () => {
    const usd = parseNbpTable([
      {
        rates: [
          { code: 'USD', mid: 4 },
          { code: 'X', mid: 0 },
        ],
      },
    ]);
    expect(usd).toEqual({ USD: 4 });
    const nbp = async () => ({ PLN: 1, USD: 4, TWD: 0.125 });
    expect(await fetchCrossRate('USD', 'TWD', nbp)).toEqual({ status: 'ok', data: 32 });
    expect(await fetchCrossRate('USD', 'XXX', nbp)).toEqual({ status: 'failed' });
  });
});

describe('Nasdaq', () => {
  const row = (fiscalEnd: string, over: object = {}) => ({
    fiscalEnd,
    consensusEPSForecast: 2,
    lowEPSForecast: 1,
    highEPSForecast: 3,
    noOfEstimates: 4,
    ...over,
  });
  const body = (...rows: object[]) => ({ data: { yearlyForecast: { rows } } });

  it('zamienia miesiąc na koniec roku obrotowego', () => {
    const r = parseNasdaqForecast(body(row('Jan 2028'), row('Jan 2027')));
    expect(r.map((x) => x.end)).toEqual(['2027-01-31', '2028-01-31']);
    expect(r[0]).toMatchObject({ low: 1, avg: 2, high: 3, analysts: 4, currency: 'USD' });
  });

  it('pomija wiersze niepełne', () => {
    const rows = [row('Dec 2027', { consensusEPSForecast: 'N/A' }), row('2027'), row('Foo 2027')];
    expect(parseNasdaqForecast(body(...rows))).toEqual([]);
    expect(parseNasdaqForecast({ data: null })).toEqual([]);
  });

  it('zapasowy kurs, kapitalizacja i ceny docelowe', () => {
    const quote = (lastTradeTimestamp: string) =>
      parseNasdaqQuote({
        data: {
          companyName: 'Apple Inc. Common Stock',
          primaryData: { lastSalePrice: '$1,234.50', lastTradeTimestamp },
        },
      });
    expect(quote('Closed at Dec 8, 2026 4:00 PM ET')).toEqual({
      name: 'Apple Inc.',
      price: 1234.5,
      asOf: '2026-12-08',
    });
    expect(quote('')).toBeNull();
    const summary = (sector: string) => ({
      data: { summaryData: { MarketCap: { value: '1,000,000' }, Sector: { value: sector } } },
    });
    const targets = {
      data: {
        consensusOverview: {
          lowPriceTarget: 1,
          priceTarget: 2,
          highPriceTarget: 3,
          buy: 4,
          hold: 1,
        },
      },
    };
    expect(parseNasdaqMarket(summary('Finance'), targets)).toEqual({
      marketCap: 1e6,
      isFinancial: true,
      priceTarget: { low: 1, avg: 2, high: 3, analysts: 5 },
    });
    expect(parseNasdaqMarket(summary('N/A'), null)).toMatchObject({
      isFinancial: null,
      priceTarget: null,
    });
  });

  it('blokadę zgłasza bezpiecznikowi, a brak prognoz nie jest awarią', async () => {
    const g = guard();
    const blocked = vi.spyOn(g, 'registerBlock');
    const get = (r: Response) =>
      fetchNasdaqForecast('AAA', { guard: g, fetchFn: (async () => r) as typeof fetch });
    expect((await get(reply('', 403))).status).toBe('failed');
    expect(blocked).toHaveBeenCalledTimes(1);
    expect((await get(reply(JSON.stringify({ data: null })))).status).toBe('missing');
  });
});

describe('BiznesRadar', () => {
  const cell = (v: string) =>
    `<td class="h"><span class="value"><span class="pv"><span>${v}</span></span></span><div class="changeqq">k/k <span class="pv"><span>-64.09%</span></span></div></td>`;
  const html = (options: {
    title?: string;
    periods: string[];
    rows: Record<string, string[]>;
    unit?: string;
  }) =>
    `<title>Raporty finansowe: ${options.title ?? 'ORLEN (PKN)'}- BiznesRadar.pl</title><p>${options.unit ?? 'dane w tys. PLN'}</p><table><tr>${options.periods
      .map((p) => `<th class="thq h">\n${p.replace('(', '<span>(')}</span>\t</th>`)
      .join('')}</tr>${Object.entries(options.rows)
      .map(
        ([field, values]) =>
          `<tr class="bold" data-field="${field}"><td class="f">x</td>${values.map(cell).join('')}</tr>`,
      )
      .join('')}</table>`;
  const annualPage = html({
    periods: ['2024 (gru 24)', '2025 (gru 25)', 'O4K (wrz 26)*'],
    rows: {
      IncomeRevenues: ['1 000', '2 000', '9 999'],
      IncomeEBIT: ['100', '-200', '9'],
      IncomeBeforeTaxProfit: ['100', '-250', '9'],
      IncomeNetProfit: ['81', '-250', '9'],
      IncomeShareholderNetProfit: ['80', '-240', '9'],
    },
  });
  const quarters = ['2025/Q4 (gru 25)', '2026/Q1 (mar 26)', '2026/Q2 (cze 26)', '2026/Q3 (wrz 26)'];
  const quarterPage = html({
    periods: quarters,
    rows: {
      IncomeRevenues: ['500', '510', '520', '530'],
      IncomeEBITDA: ['50', '', '-52', '53'],
    },
  });
  const balancePage = html({
    periods: ['2025 (gru 25)', '2026/Q3 (wrz 26)'],
    rows: {
      BalanceCash: ['10', '40'],
      BalanceNoncurrentBorrowings: ['5', '20'],
      BalanceCurrentLeasing: ['', '3'],
    },
  });

  it('czyta tysiące, pomija kolumnę „O4K” i zmiany procentowe', () => {
    const t = parseBrTable(annualPage)!;
    expect(t.periods).toEqual([
      { end: '2024-12-31', quarterly: false },
      { end: '2025-12-31', quarterly: false },
    ]);
    expect(t.rows.get('IncomeRevenues')).toEqual([1_000_000, 2_000_000]);
    expect(t.rows.get('IncomeEBIT')).toEqual([100_000, -200_000]);
  });

  it('rok bierze z etykiety, gdy serwis pomylił go w nawiasie', () => {
    // Tak wyglądały nagłówki PKO: trzeci kwartał 2026 jako „wrz 28”.
    const typo = html({ periods: ['2026/Q3 (wrz 28)'], rows: { IncomeRevenues: ['1'] } });
    expect(parseBrTable(typo)!.periods).toEqual([{ end: '2026-09-30', quarterly: true }]);
    // Rok obrotowy inny niż kalendarzowy zostaje według nawiasu.
    const shifted = html({ periods: ['2026 (wrz 25)'], rows: { IncomeRevenues: ['1'] } });
    expect(parseBrTable(shifted)!.periods[0].end).toBe('2025-09-30');
  });

  it('odrzuca nieznaną jednostkę i wiersz z przesuniętą kolumną', () => {
    expect(parseBrTable(annualPage.replace('tys. PLN', 'mln EUR'))).toBeNull();
    const shifted = html({
      periods: ['2024 (gru 24)', '2025 (gru 25)'],
      rows: { IncomeRevenues: ['1'], IncomeEBIT: ['1', '2'] },
    });
    expect([...parseBrTable(shifted)!.rows.keys()]).toEqual(['IncomeEBIT']);
  });

  it('składa bilans z ostatniej kolumny, a stawki podatku przy stracie nie liczy', () => {
    const c = buildBrCompany({
      annual: parseBrTable(annualPage)!,
      quarterly: parseBrTable(quarterPage),
      cashFlow: null,
      balance: parseBrTable(balancePage),
    })!;
    expect(c.cash).toEqual({ end: '2026-09-30', value: 40_000 });
    expect(c.debt).toEqual({ end: '2026-09-30', value: 23_000 });
    expect(c.annual[0].taxRate).toBeCloseTo(0.19, 9);
    expect(c.annual[1].taxRate).toBeNull();
    expect(c.quarterlyRevenue).toHaveLength(4);
    expect(c.quarterlyEbitda.map((q) => q.value)).toEqual([50_000, -52_000, 53_000]);
  });

  const header =
    '<table><tr><th>Liczba akcji:</th><td><a>1&nbsp;160 942 049</a></td></tr><tr><th>Kapitalizacja:</th><td>116 094 204 900</td></tr></table>';

  it('liczbę akcji czyta z nagłówka tej samej strony', () => {
    expect(parseBrProfile(header)).toEqual({ shares: 1_160_942_049, price: 100 });
    expect(parseBrProfile('<th>Liczba akcji:</th><td>-</td>')).toBeNull();
  });

  it('po samą liczbę akcji wysyła jedno zapytanie, także dla banku bez tabeli', async () => {
    for (const [body, options] of [
      [annualPage + header, { withReports: false }],
      [
        '<title>Raporty finansowe: Rachunek zysków i strat ORLEN (PKN)- BiznesRadar.pl</title>' +
          header,
        {},
      ],
    ] as const) {
      const fetchFn = vi.fn(async (url: unknown) =>
        reply(body, 200, String(url)),
      ) as unknown as typeof fetch;
      const r = await fetchBrCompany('PKN.WA', { ...options, fetchFn, guard: guard() });
      expect(r.status === 'ok' && r.data).toMatchObject({
        name: 'ORLEN',
        profile: { shares: 1_160_942_049 },
        annual: [],
      });
      expect(fetchFn).toHaveBeenCalledTimes(1);
    }
  });

  it('rozpoznaje stronę po tickerze', () => {
    const page = (title: string) => `<title>Raporty finansowe: ${title}- BiznesRadar.pl</title>`;
    expect(isBrPageFor(page('ORLEN (PKN)'), 'PKN')).toBe(true);
    expect(isBrPageFor(page('XTB'), 'XTB')).toBe(true);
    expect(isBrPageFor(page('APS AUTOMATYKA POMIARY'), 'APS')).toBe(true);
    expect(isBrPageFor(page('ORZEL (ORL)'), 'PKN')).toBe(false);
    expect(isBrPageFor(page('GRUPA XTB'), 'TB')).toBe(false);
  });

  /** Udaje serwis: ticker przekierowuje na adres spółki i GUBI dopisek `,Q`. */
  const site =
    (calls: string[]): typeof fetch =>
    async (input) => {
      const url = String(input);
      calls.push(url.split('/').slice(3).join('/'));
      const target = url.replace(/\/PKN(,Q)?$/, '/ORLEN');
      if (target.includes('bilans')) return reply(balancePage, 200, target);
      return reply(target.endsWith(',Q') ? quarterPage : annualPage, 200, target);
    };

  it('pyta o kwartały pod adresem spółki, nie tickera', async () => {
    const calls: string[] = [];
    const r = await fetchBrCompany('PKN.WA', { fetchFn: site(calls), guard: guard() });
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(calls).toContain('raporty-finansowe-rachunek-zyskow-i-strat/ORLEN,Q');
    expect(r.data.quarterlyRevenue.map((q) => q.end)).toEqual([
      '2025-12-31',
      '2026-03-31',
      '2026-06-30',
      '2026-09-30',
    ]);
  });

  it('tabeli rocznej oddanej zamiast kwartalnej nie bierze za kwartały', async () => {
    const wrong: typeof fetch = async (input) => reply(annualPage, 200, String(input));
    const r = await fetchBrCompany('PKN.WA', { fetchFn: wrong, guard: guard() });
    expect(r.status === 'ok' && r.data.quarterlyRevenue).toEqual([]);
  });

  it('blokadę oddaje jako awarię, 404 jako brak spółki', async () => {
    const get = (status: number) =>
      fetchBrCompany('PKN.WA', { fetchFn: async () => reply('', status), guard: guard() });
    expect((await get(429)).status).toBe('failed');
    expect((await get(404)).status).toBe('missing');
  });
});
