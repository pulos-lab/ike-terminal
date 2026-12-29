/** Wskaźniki na kafel: waluty, świeżość i oznaczanie niepewnych liczb — bez sieci. */
import { describe, expect, it } from 'vitest';
import {
  assembleCompany,
  toSnapshot,
  type SourceInputs,
} from '../../valuation/company-snapshot.js';
import type { YahooCompany, YahooStats } from '../../valuation/sources/yahoo.js';
import type { SecCompany } from '../../valuation/sources/sec.js';
import type { BrCompany } from '../../valuation/sources/biznesradar.js';
import { computeCompanyMetrics } from '../company-metrics.js';
import type { PriceChart } from '../price-chart.js';

const TODAY = '2026-12-28';
const QUARTERS = ['2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30'];
const quarters = (value: number) => QUARTERS.map((end) => ({ end, value }));

const stats = (over: Partial<YahooStats> = {}): YahooStats => ({
  trailingPe: 20,
  peg: 1.5,
  revenueTtm: 60e6,
  netIncomeTtm: 5e6,
  ebitda: 10e6,
  bookValue: 25,
  grossMargin: 0.5,
  operatingMargin: 0.2,
  profitMargin: 0.1,
  roe: 0.2,
  currentRatio: 2,
  quickRatio: 1.5,
  debtToEquity: 0.3,
  salesGrowthQuarter: 0.1,
  epsGrowthQuarter: 0.1,
  epsSurprise: 0.05,
  epsNextQuarter: { value: 1.5, currency: 'USD' },
  nextEarnings: '2027-02-10',
  dividend: 2,
  exDate: '2026-12-02',
  float: 0.9e6,
  insiders: 0.05,
  institutions: 0.7,
  shortFloat: 0.02,
  sharesShort: 30_000,
  high52: 120,
  low52: 80,
  beta: 1.1,
  averageVolume: 10_000,
  ...over,
});
const estimate = (avg: number, yearAgo: number | null, currency = 'USD') => ({
  low: avg * 0.95,
  avg,
  high: avg * 1.05,
  analysts: 10,
  yearAgo,
  currency,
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
    { end: '2027-12-31', revenue: estimate(70e6, null), eps: estimate(8, null) },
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
  quarterlyRevenue: quarters(15e6),
  shares: { end: '2026-09-30', value: 1e6 },
  cash: { end: '2026-09-30', value: 3e6 },
  debt: { end: '2026-09-30', value: 1e6 },
  commonEquity: { end: '2026-09-30', value: 20e6 },
  quarterlyNetIncome: quarters(1.25e6),
  quarterlyOperatingIncome: [],
  quarterlyDepreciation: [],
  freeCashFlowTtm: { end: '2026-09-30', value: 4e6 },
  stats: stats(),
  ...over,
});
const metrics = (
  y: YahooCompany,
  over: Partial<SourceInputs> = {},
  chart: PriceChart | null = { bars: [], dividends: [] },
  quote: Parameters<typeof computeCompanyMetrics>[3] = null,
) =>
  computeCompanyMetrics(
    'AAA',
    toSnapshot(
      assembleCompany({
        symbol: 'AAA',
        yahoo: y,
        splits: [],
        fx: {},
        sec: null,
        nasdaq: null,
        br: null,
        ...over,
      }),
      TODAY,
      0,
    ),
    chart,
    quote,
    TODAY,
  );

describe('computeCompanyMetrics', () => {
  it('liczy wskaźniki z kwot, nie z gotowych pól', () => {
    const m = metrics(yahoo());
    expect(m.valuation.pe).toEqual({ value: 20 });
    expect(m.valuation).toMatchObject({
      forwardPe: 12.5,
      pb: 5,
      pFcf: 25,
      enterpriseValue: 98e6,
      evEbitda: 9.8,
    });
    expect(m.valuation.ps).toBeCloseTo(100 / 60, 9);
    expect(m.results).toMatchObject({ salesPeriod: 'TTM', sales: 60e6, eps: 5 });
    expect(m.shares.shortRatio).toBe(3);
    expect(m.notes).toEqual([]);
  });

  it('przelicza sprawozdania w innej walucie, także prognozę i bilans', () => {
    // Te same wartości ekonomiczne zapisane w TWD (30 za 1 USD).
    const k = 30;
    const twd = (rows: { end: string; value: number }[]) =>
      rows.map((r) => ({ ...r, value: r.value * k }));
    const usd = yahoo();
    const m = metrics(
      yahoo({
        reportingCurrency: 'TWD',
        annual: [
          {
            ...usd.annual[0],
            revenue: 50e6 * k,
            operatingIncome: 7e6 * k,
            netIncome: 5e6 * k,
            freeCashFlow: 4e6 * k,
          },
        ],
        estimates: [
          {
            end: '2026-12-31',
            revenue: estimate(60e6 * k, 50e6 * k, 'TWD'),
            eps: estimate(6, 5),
          },
          {
            end: '2027-12-31',
            revenue: estimate(70e6 * k, null, 'TWD'),
            eps: estimate(8 * k, null, 'TWD'),
          },
        ],
        quarterlyRevenue: twd(usd.quarterlyRevenue),
        quarterlyNetIncome: twd(usd.quarterlyNetIncome),
        commonEquity: { end: '2026-09-30', value: 20e6 * k },
        freeCashFlowTtm: { end: '2026-09-30', value: 4e6 * k },
        stats: stats({ netIncomeTtm: 5e6 * k, ebitda: 10e6 * k, bookValue: 1 }),
      }),
      { fx: { TWD: k } },
    );
    expect(m.valuation.pe.value).toBeCloseTo(20, 9);
    expect(m.valuation.ps).toBeCloseTo(100 / 60, 9);
    expect(m.valuation.pb).toBeCloseTo(5, 9);
    expect(m.valuation.pFcf).toBeCloseTo(25, 9);
    expect(m.valuation.forwardPe).toBeCloseTo(12.5, 9);
    expect(m.results.sales).toBeCloseTo(60e6, 3);
  });

  it('bez kursu waluty nie liczy nic zamiast liczyć 1:1', () => {
    const m = metrics(yahoo({ reportingCurrency: 'TWD' }));
    expect(m.valuation).toMatchObject({ ps: null, pb: null, pFcf: null, evSales: null });
    expect(m.valuation.pe.value).toBeNull();
  });

  it('kurs w pensach: P/E z funtów, a dywidenda dzielona przez EPS w funtach', () => {
    const y = yahoo({
      price: { value: 10_000, currency: 'GBp', asOf: '2026-12-24' },
      reportingCurrency: 'GBP',
      estimates: [
        {
          end: '2026-12-31',
          revenue: estimate(60e6, 50e6, 'GBP'),
          eps: estimate(6, 5, 'GBP'),
        },
        { end: '2027-12-31', revenue: estimate(70e6, null, 'GBP'), eps: estimate(8, null, 'GBP') },
      ],
    });
    const m = metrics(y, {}, { bars: [], dividends: [{ date: '2026-06-01', amount: 100 }] });
    expect(m.valuation.forwardPe).toBeCloseTo(12.5, 9);
    expect(m.valuation.pe.value).toBeCloseTo(20, 9);
    expect(m.shares.dividendTtm).toBeCloseTo(1, 9);
    expect(m.shares.payout).toBeCloseTo(0.2, 9);
    expect(m.currency).toBe('GBP');
  });

  it('ruch kursu od pobrania danych przesuwa kapitalizację i wskaźniki', () => {
    const quote = { price: 110, previousClose: 100, quoteTime: Date.parse('2026-12-28T16:00Z') };
    const m = metrics(yahoo(), {}, null, quote);
    expect(m.valuation.marketCap).toBeCloseTo(110e6, 3);
    expect(m.valuation.pe.value).toBeCloseTo(22, 9);
    expect(m.valuation.pe.range).toBeUndefined();
    expect(m.dayChange).toBeCloseTo(0.1, 9);
    expect(m.priceDate).toBe('2026-12-28');
  });

  it('niepotwierdzone P/E pokazuje rozrzut, potwierdzone przez jedno źródło nie', () => {
    const doubtful = metrics(yahoo({ stats: stats({ trailingPe: 40, netIncomeTtm: 2e6 }) }));
    expect(doubtful.valuation.pe).toEqual({ value: 20, range: [20, 50] });
    expect(doubtful.notes[0]).toContain('od 20,0× do 50,0×');
    const confirmed = metrics(yahoo({ stats: stats({ trailingPe: 40 }) }));
    expect(confirmed.valuation.pe).toEqual({ value: 20 });
  });

  it('przy stracie nie pokazuje dodatniego P/E z Yahoo', () => {
    const m = metrics(
      yahoo({ quarterlyNetIncome: quarters(-1e6), stats: stats({ trailingPe: 674 }) }),
    );
    expect(m.valuation.pe).toEqual({ value: null });
    expect(m.results.netIncome).toBe(-4e6);
    expect(m.shares.payout).toBeNull();
  });

  it('nie miesza starego bilansu z nowym raportem', () => {
    const old = { end: '2026-06-30', value: 10e6 };
    const m = metrics(yahoo({ commonEquity: old, freeCashFlowTtm: old }));
    // Zapas: świeższa wartość księgowa na akcję, bo waluta jest ta sama.
    expect(m.valuation.pb).toBe(4);
    expect(m.valuation.pFcf).toBeNull();
  });

  it('bez czterech kwartałów wraca do roku i mówi, którego', () => {
    const m = metrics(yahoo({ quarterlyRevenue: quarters(15e6).slice(1) }));
    expect(m.results).toMatchObject({ sales: 50e6, salesPeriod: '2025-12-31' });
  });

  it('dla GPW porównuje wzrost kwartalny z BiznesRadarem', () => {
    const br = (before: number): BrCompany => ({
      annual: [
        {
          end: '2025-12-31',
          revenue: 50e6,
          operatingIncome: 7e6,
          netIncome: 5e6,
          freeCashFlow: 4e6,
          taxRate: 0.19,
        },
      ],
      quarterlyRevenue: [{ end: '2025-09-30', value: before }, ...quarters(15e6)],
      quarterlyNetIncome: quarters(1.25e6),
      quarterlyOperatingIncome: [],
      quarterlyEbitda: [],
      quarterlyDiscontinued: [],
      cash: null,
      debt: null,
    });
    const growth = (before: number) =>
      metrics(yahoo(), { br: { status: 'ok', data: br(before) } }).results.salesGrowthQuarter;
    expect(growth(15e6 / 1.09)).toEqual({ value: 0.1 });
    expect(growth(15e6 / 0.8).range?.map((x) => +x.toFixed(3))).toEqual([-0.2, 0.1]);
  });

  it('kwartały: zmiana rok do roku, a po przeliczeniu roku ta sama co Sales Q/Q', () => {
    const before = { end: '2025-09-30', value: 12e6 };
    const y = yahoo({ quarterlyRevenue: [before, ...quarters(15e6)] });
    const plain = metrics(y).quarterly!;
    expect(plain).toMatchObject({ yearEnd: '2025-12-31', restated: false });
    expect(plain.items.map((q) => q.revenueGrowth)).toEqual([null, null, null, null, 0.25]);

    const current = {
      end: '2026-09-30',
      revenue: null,
      grossProfit: null,
      operatingIncome: null,
      netIncome: null,
      freeCashFlow: null,
      equity: null,
      equityYearAgo: null,
      currentRatio: null,
      quarter: { revenue: { value: 15e6, yearAgo: 10e6 }, eps: null },
    };
    const m = metrics(y, {
      sec: {
        status: 'ok',
        data: {
          revenue: null,
          shares: null,
          statements: { annual: [], cash: null, debt: null },
          current,
          quarters: [],
        },
      },
    });
    expect(m.quarterly).toMatchObject({ restated: true });
    expect(m.quarterly!.items.at(-1)!.revenueGrowth).toBe(0.5);
    expect(m.results.salesGrowthQuarter.value).toBe(0.5);
  });

  it('bez prognoz analityków nie pokazuje PEG z Yahoo', () => {
    expect(metrics(yahoo()).valuation.peg).toBe(1.5);
    expect(metrics(yahoo({ estimates: [] })).valuation.peg).toBeNull();
  });

  it('jednorazowy zysk ze sprzedaży części firmy tłumaczy różnicę w P/E', () => {
    const br: BrCompany = {
      name: 'Spółka',
      profile: null,
      annual: [],
      quarterlyRevenue: [],
      quarterlyNetIncome: quarters(1.25e6),
      quarterlyOperatingIncome: [],
      quarterlyEbitda: [],
      quarterlyDiscontinued: quarters(0.25e6),
      cash: null,
      debt: null,
    };
    // Yahoo podaje zysk bez sprzedanej części: 4 mln zamiast 5 mln.
    const pe = (netIncomeTtm: number) =>
      metrics(yahoo({ stats: stats({ netIncomeTtm, trailingPe: null }) }), {
        br: { status: 'ok', data: br },
      });
    const m = pe(4e6);
    expect(m.valuation.pe).toEqual({ value: 20 });
    expect(m.notes.join()).toMatch(/zawiera 1 mln USD z działalności zaniechanej.*wynosi 25,0×/);
    expect(pe(3e6).valuation.pe.range).toBeDefined();
  });

  it('spółkę z USA liczy z raportów w SEC, a starszy raport pomija', () => {
    const company = (end: string): SecCompany => ({
      revenue: null,
      shares: null,
      statements: { annual: [], cash: null, debt: null },
      current: {
        end,
        revenue: 60e6,
        grossProfit: 36e6,
        operatingIncome: 15e6,
        netIncome: 4e6,
        freeCashFlow: 2e6,
        equity: 25e6,
        equityYearAgo: 15e6,
        currentRatio: 3,
        quarter: {
          revenue: { value: 15e6, yearAgo: 12e6 },
          eps: { value: 1, yearAgo: -2 },
        },
      },
    });
    const m = metrics(yahoo(), { sec: { status: 'ok', data: company('2026-09-30') } });
    expect(m.valuation).toMatchObject({ pb: 4, pFcf: 50 });
    expect(m.valuation.pe.value).toBe(25);
    expect(m.results.salesGrowthQuarter.value).toBeCloseTo(0.25, 9);
    expect(m.results.salesGrowthQuarter.range).toBeUndefined();
    expect(m.results.epsGrowthQuarter).toBeNull();
    expect(m.profitability).toMatchObject({
      grossMargin: 0.6,
      operatingMargin: 0.25,
      roe: 0.2,
      currentRatio: 3,
    });
    expect(m.sources.find((s) => s.what === 'Z raportów spółki')?.from).toContain(
      'SEC, do 30.09.2026',
    );
    const old = metrics(yahoo(), { sec: { status: 'ok', data: company('2026-06-30') } });
    expect(old.valuation.pe.value).toBe(20);
    expect(old.profitability.operatingMargin).toBe(0.2);
  });

  it('spółka finansowa nie dostaje EV ani P/FCF', () => {
    const m = metrics(yahoo({ isFinancial: true }));
    expect(m.valuation).toMatchObject({
      enterpriseValue: null,
      evEbitda: null,
      evSales: null,
      pFcf: null,
    });
  });

  it('odrzuca free float większy niż liczba akcji i minioną datę wyników', () => {
    const m = metrics(yahoo({ stats: stats({ float: 8e6, nextEarnings: '2026-11-17' }) }));
    expect(m.shares.float).toBeNull();
    expect(m.results.nextEarnings).toBeNull();
  });

  it('procent od straty nic nie znaczy, więc go nie pokazuje', () => {
    const y = yahoo();
    y.estimates[0].eps.yearAgo = -3;
    expect(metrics(y).results.epsGrowthThisYear).toBeNull();
  });

  it('podaje źródło tego, czego naprawdę użyto', () => {
    const from = (...args: Parameters<typeof metrics>) =>
      Object.fromEntries(metrics(...args).sources.map((s) => [s.what, s.from]));
    const bar = { date: '2026-12-23', close: 100, high: 101, low: 99 };
    const chart = { bars: [bar], dividends: [], splits: [] };
    expect(from(yahoo(), {}, chart)).toMatchObject({
      Kurs: 'Yahoo Finance, z 24.12.2026',
      Wykres: 'Yahoo Finance',
      Przychody: 'Yahoo Finance, do 30.09.2026',
      'Zysk netto': 'Yahoo Finance, do 30.09.2026',
      'Gotówka i dług': 'Yahoo Finance, na 30.09.2026',
    });
    const quote = {
      source: 'Nasdaq',
      price: 101,
      previousClose: null,
      quoteTime: Date.parse('2026-12-28T12:00Z'),
    };
    const outage = from(
      yahoo({ quarterlyNetIncome: [], freeCashFlowTtm: null }),
      { yahooStatus: 'failed' },
      { ...chart, bars: [{ ...bar, high: null, low: null }], splits: null },
      quote,
    );
    expect(outage.Kurs).toBe('Nasdaq, z 28.12.2026');
    expect(outage.Wykres).toBe('zamknięcia zapisane wcześniej w aplikacji, do 23.12.2026');
    expect(outage['Teraz nie odpowiada']).toBe('Yahoo Finance: brak danych');
  });
});
