/**
 * Dane spółki z Yahoo: kurs, kapitalizacja, prognozy analityków, sprawozdania.
 *
 * Yahoo miesza waluty w jednej odpowiedzi (kurs, sprawozdania, prognozy
 * przychodów i prognozy EPS mogą być w czterech różnych), dlatego każda kwota
 * niesie własną walutę, a brak waluty zostaje brakiem.
 */
import type { BrokerRecommendation } from 'shared';
import { yahooAuthedJson } from '../../yahoo-finance.js';
import type { EstimateRange } from '../data-checks.js';
import { finite, type DatedValue, type SourceResult } from './source-result.js';

const SUMMARY_URL = 'https://query2.finance.yahoo.com/v10/finance/quoteSummary';
const TIMESERIES_URL =
  'https://query2.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries';
const MODULES =
  'price,assetProfile,financialData,defaultKeyStatistics,earningsTrend,summaryDetail,calendarEvents,earningsHistory,upgradeDowngradeHistory';
const HISTORY_YEARS = 6;
const MAX_RATINGS = 150;
const YEAR_SECONDS = 31_557_600;

const SERIES = [
  'annualTotalRevenue',
  'annualOperatingRevenue',
  'annualOperatingIncome',
  'annualNetIncomeCommonStockholders',
  'annualFreeCashFlow',
  'annualTaxRateForCalcs',
  'quarterlyTotalRevenue',
  'quarterlyOperatingRevenue',
  'quarterlyOrdinarySharesNumber',
  'quarterlyCashCashEquivalentsAndShortTermInvestments',
  'quarterlyCashAndCashEquivalents',
  'quarterlyTotalDebt',
  'quarterlyCommonStockEquity',
  'quarterlyNetIncomeCommonStockholders',
  'quarterlyOperatingIncome',
  'quarterlyReconciledDepreciation',
  'trailingFreeCashFlow',
] as const;

/** Dostawcy danych i giełdy siedzą w sektorze finansowym, ale nie trzymają pieniędzy klientów. */
const FINANCIAL_BUT_OWN_CASH = new Set(['Financial Data & Stock Exchanges']);

/**
 * Gotowe wskaźniki Yahoo, których nie da się albo nie trzeba liczyć samemu.
 * Świadomie BEZ `priceToSales`, `priceToBook`, `enterpriseToRevenue`, `forwardPE`
 * i `freeCashflow`: mieszają waluty albo bywają stare (P/S TSMC 0,37 zamiast 12,
 * Forward P/E CD Projektu 194 zamiast 37). Liczymy je w `research/company-metrics.ts`.
 */
export interface YahooStats {
  trailingPe: number | null;
  peg: number | null;
  /** Kwoty za 4 ostatnie kwartały, w walucie sprawozdań. */
  revenueTtm: number | null;
  netIncomeTtm: number | null;
  ebitda: number | null;
  /** Na akcję; bywa nowsza niż bilans w szeregach. */
  bookValue: number | null;
  grossMargin: number | null;
  operatingMargin: number | null;
  profitMargin: number | null;
  roe: number | null;
  currentRatio: number | null;
  quickRatio: number | null;
  debtToEquity: number | null;
  salesGrowthQuarter: number | null;
  epsGrowthQuarter: number | null;
  epsSurprise: number | null;
  epsNextQuarter: { value: number; currency: string | null } | null;
  nextEarnings: string | null;
  /** W walucie kursu. */
  dividend: number | null;
  exDate: string | null;
  float: number | null;
  insiders: number | null;
  institutions: number | null;
  shortFloat: number | null;
  sharesShort: number | null;
  high52: number | null;
  low52: number | null;
  beta: number | null;
  averageVolume: number | null;
}

export interface YahooCompany {
  name: string;
  price: { value: number; currency: string; asOf: string };
  marketCap: number;
  oneClassShares: number | null;
  reportingCurrency: string;
  /** `null`, gdy Yahoo nie podaje branży. */
  isFinancial: boolean | null;
  mostRecentQuarter: string | null;
  estimates: { end: string; revenue: EstimateRange; eps: EstimateRange }[];
  priceTarget: { low: number; avg: number; high: number; analysts: number } | null;
  annual: {
    end: string;
    revenue: number;
    operatingIncome: number | null;
    netIncome: number | null;
    freeCashFlow: number | null;
    taxRate: number | null;
  }[];
  quarterlyRevenue: DatedValue[];
  shares: DatedValue | null;
  cash: DatedValue | null;
  debt: DatedValue | null;
  /** Kapitał zwykłych akcjonariuszy, bez akcji uprzywilejowanych. */
  commonEquity: DatedValue | null;
  quarterlyNetIncome: DatedValue[];
  quarterlyOperatingIncome: DatedValue[];
  quarterlyDepreciation: DatedValue[];
  freeCashFlowTtm: DatedValue | null;
  stats: YahooStats;
}

export type YahooParse =
  | { status: 'ok'; data: YahooCompany }
  | { status: 'unsupported' }
  | { status: 'failed' };

const isoDate = (seconds: unknown): string | null => {
  const s = finite(seconds);
  return s == null ? null : new Date(s * 1000).toISOString().slice(0, 10);
};

/** Zakres prognoz; `null`, gdy brakuje choć jednej liczby albo nikt nie prognozuje. */
function parseRange(raw: any, yearAgoKey: string, currencyKey: string): EstimateRange | null {
  const low = finite(raw?.low?.raw);
  const avg = finite(raw?.avg?.raw);
  const high = finite(raw?.high?.raw);
  const analysts = finite(raw?.numberOfAnalysts?.raw);
  if (low == null || avg == null || high == null || !analysts) return null;
  const currency = raw?.[currencyKey];
  return {
    low,
    avg,
    high,
    analysts,
    yearAgo: finite(raw?.[yearAgoKey]?.raw),
    currency: typeof currency === 'string' && currency ? currency : null,
  };
}

export function parseYahooCompany(summary: any, timeseries: any): YahooParse {
  const q = summary?.quoteSummary?.result?.[0];
  if (!q) return { status: 'failed' };
  if (q.price?.quoteType !== 'EQUITY') return { status: 'unsupported' };

  const series = new Map<string, { end: string; value: number; currency: string }[]>();
  for (const item of timeseries?.timeseries?.result ?? []) {
    const key = item?.meta?.type?.[0];
    if (!Array.isArray(item?.[key])) continue;
    const rows = item[key].flatMap((v: any) => {
      const value = finite(v?.reportedValue?.raw);
      return value == null || typeof v.asOfDate !== 'string'
        ? []
        : [{ end: v.asOfDate as string, value, currency: String(v.currencyCode ?? '') }];
    });
    rows.sort((a: DatedValue, b: DatedValue) => a.end.localeCompare(b.end));
    series.set(key, rows);
  }
  const rowsOf = (key: (typeof SERIES)[number]) => series.get(key) ?? [];
  const pick = (a: (typeof SERIES)[number], b: (typeof SERIES)[number]) =>
    rowsOf(a).length > 0 ? rowsOf(a) : rowsOf(b);

  const revenue = pick('annualTotalRevenue', 'annualOperatingRevenue');
  // Waluta z samych sprawozdań jest pewniejsza niż pole `financialCurrency`.
  const reportingCurrency = revenue.at(-1)?.currency || q.financialData?.financialCurrency;
  const value = finite(q.price?.regularMarketPrice?.raw);
  const marketCap = finite(q.price?.marketCap?.raw);
  const asOf = isoDate(q.price?.regularMarketTime?.raw ?? q.price?.regularMarketTime);
  const currency = q.price?.currency;
  if (value == null || marketCap == null || !asOf || !currency || !reportingCurrency) {
    return { status: 'failed' };
  }

  // Spółka mogła zmienić walutę sprawozdań — starszych lat nie wolno z nimi mieszać.
  const money = (rows: { end: string; value: number; currency: string }[]): DatedValue[] =>
    rows
      .filter((r) => r.currency === reportingCurrency)
      .map(({ end, value: v }) => ({ end, value: v }));
  const at = (rows: DatedValue[], end: string) => rows.find((r) => r.end === end)?.value ?? null;

  const operatingIncome = money(rowsOf('annualOperatingIncome'));
  const netIncome = money(rowsOf('annualNetIncomeCommonStockholders'));
  const freeCashFlow = money(rowsOf('annualFreeCashFlow'));
  const taxRate = rowsOf('annualTaxRateForCalcs');
  const target = q.financialData;
  const targets = [target?.targetLowPrice, target?.targetMeanPrice, target?.targetHighPrice].map(
    (x) => finite(x?.raw),
  );
  const targetAnalysts = finite(target?.numberOfAnalystOpinions?.raw);
  const sector = q.assetProfile?.sector;
  const industry = q.assetProfile?.industry;

  return {
    status: 'ok',
    data: {
      name: q.price?.longName || q.price?.shortName || q.price?.symbol || '',
      price: { value, currency, asOf },
      marketCap,
      oneClassShares: finite(q.defaultKeyStatistics?.sharesOutstanding?.raw),
      reportingCurrency,
      isFinancial: sector
        ? sector === 'Financial Services' && !FINANCIAL_BUT_OWN_CASH.has(industry)
        : null,
      mostRecentQuarter: isoDate(q.defaultKeyStatistics?.mostRecentQuarter?.raw),
      estimates: ['0y', '+1y'].flatMap((period) => {
        const t = q.earningsTrend?.trend?.find((x: any) => x?.period === period);
        const r = parseRange(t?.revenueEstimate, 'yearAgoRevenue', 'revenueCurrency');
        const e = parseRange(t?.earningsEstimate, 'yearAgoEps', 'earningsCurrency');
        return typeof t?.endDate === 'string' && r && e
          ? [{ end: t.endDate, revenue: r, eps: e }]
          : [];
      }),
      priceTarget:
        targets.every((x) => x != null) && targetAnalysts
          ? {
              low: targets[0] as number,
              avg: targets[1] as number,
              high: targets[2] as number,
              analysts: targetAnalysts,
            }
          : null,
      annual: money(revenue).map((r) => ({
        end: r.end,
        revenue: r.value,
        operatingIncome: at(operatingIncome, r.end),
        netIncome: at(netIncome, r.end),
        freeCashFlow: at(freeCashFlow, r.end),
        taxRate: at(taxRate, r.end),
      })),
      quarterlyRevenue: money(pick('quarterlyTotalRevenue', 'quarterlyOperatingRevenue')),
      shares: lastOf(rowsOf('quarterlyOrdinarySharesNumber')),
      cash: lastOf(
        money(
          pick(
            'quarterlyCashCashEquivalentsAndShortTermInvestments',
            'quarterlyCashAndCashEquivalents',
          ),
        ),
      ),
      debt: lastOf(money(rowsOf('quarterlyTotalDebt'))),
      commonEquity: lastOf(money(rowsOf('quarterlyCommonStockEquity'))),
      quarterlyNetIncome: money(rowsOf('quarterlyNetIncomeCommonStockholders')),
      quarterlyOperatingIncome: money(rowsOf('quarterlyOperatingIncome')),
      quarterlyDepreciation: money(rowsOf('quarterlyReconciledDepreciation')),
      freeCashFlowTtm: lastOf(money(rowsOf('trailingFreeCashFlow'))),
      stats: parseStats(q),
    },
  };
}

function parseStats(q: any): YahooStats {
  const detail = q.summaryDetail;
  const key = q.defaultKeyStatistics;
  const fin = q.financialData;
  const num = (field: any) => finite(field?.raw);
  const ratio = (field: any) => {
    const v = num(field);
    return v == null ? null : v / 100;
  };
  const quarter = q.earningsTrend?.trend?.find((t: any) => t?.period === '0q')?.earningsEstimate;
  const reported = (q.earningsHistory?.history ?? []).filter((h: any) => num(h?.epsActual) != null);
  return {
    trailingPe: num(detail?.trailingPE),
    peg: num(key?.pegRatio),
    revenueTtm: num(fin?.totalRevenue),
    netIncomeTtm: num(key?.netIncomeToCommon),
    ebitda: num(fin?.ebitda),
    bookValue: num(key?.bookValue),
    grossMargin: num(fin?.grossMargins),
    operatingMargin: num(fin?.operatingMargins),
    profitMargin: num(fin?.profitMargins),
    roe: num(fin?.returnOnEquity),
    currentRatio: num(fin?.currentRatio),
    quickRatio: num(fin?.quickRatio),
    // To jedno pole Yahoo podaje w procentach.
    debtToEquity: ratio(fin?.debtToEquity),
    salesGrowthQuarter: num(fin?.revenueGrowth),
    epsGrowthQuarter: num(fin?.earningsGrowth),
    epsSurprise: num(reported.at(-1)?.surprisePercent),
    epsNextQuarter:
      num(quarter?.avg) == null
        ? null
        : { value: num(quarter.avg) as number, currency: quarter.earningsCurrency ?? null },
    nextEarnings: isoDate(q.calendarEvents?.earnings?.earningsDate?.[0]?.raw),
    dividend: num(detail?.dividendRate),
    exDate: isoDate(detail?.exDividendDate?.raw),
    float: num(key?.floatShares),
    insiders: num(key?.heldPercentInsiders),
    institutions: num(key?.heldPercentInstitutions),
    shortFloat: num(key?.shortPercentOfFloat),
    sharesShort: num(key?.sharesShort),
    high52: num(detail?.fiftyTwoWeekHigh),
    low52: num(detail?.fiftyTwoWeekLow),
    beta: num(detail?.beta),
    averageVolume: num(detail?.averageVolume),
  };
}

function lastOf(rows: DatedValue[]): DatedValue | null {
  const last = rows.at(-1);
  return last ? { end: last.end, value: last.value } : null;
}

/** Rekomendacje z datami, od najnowszych. Yahoo ma je tylko dla spółek notowanych w USA. */
export function yahooRatings(summary: any): BrokerRecommendation[] {
  const history = summary?.quoteSummary?.result?.[0]?.upgradeDowngradeHistory?.history;
  return (Array.isArray(history) ? history : [])
    .flatMap((r: any): BrokerRecommendation[] => {
      const date = isoDate(r?.epochGradeDate);
      if (!date || !r.firm || !r.toGrade) return [];
      return [
        {
          date,
          broker: r.firm,
          rating: r.toGrade,
          target: finite(r.currentPriceTarget) || null,
          priceAtIssue: null,
        },
      ];
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

/** Odpowiedzi trzymamy surowe: poprawka czytania nie wymaga wtedy nowego pobrania. */
export type YahooSummary = { kind: 'company' | 'other'; json: any };

const warn = (symbol: string, err: unknown) =>
  console.warn(`[valuation/yahoo] ${symbol}:`, (err as Error).message);

/** Kurs, kapitalizacja, prognozy analityków i wskaźniki. */
export async function fetchYahooSummary(symbol: string): Promise<SourceResult<YahooSummary>> {
  try {
    const result = await yahooAuthedJson(
      `${SUMMARY_URL}/${encodeURIComponent(symbol)}`,
      { modules: MODULES },
      symbol,
    );
    if (result.status === 'not_found') return { status: 'missing' };
    const type =
      result.status === 'ok' ? result.json?.quoteSummary?.result?.[0]?.price?.quoteType : undefined;
    if (result.status !== 'ok' || !type) return { status: 'failed' };
    // Apple ma w historii prawie tysiąc rekomendacji od 2012 roku.
    const ratings = result.json.quoteSummary.result[0].upgradeDowngradeHistory;
    if (Array.isArray(ratings?.history)) ratings.history = ratings.history.slice(0, MAX_RATINGS);
    // Dla ETF-u wystarczy wiedzieć, że to nie spółka.
    return {
      status: 'ok',
      data:
        type === 'EQUITY' ? { kind: 'company', json: result.json } : { kind: 'other', json: null },
    };
  } catch (err) {
    warn(symbol, err);
    return { status: 'failed' };
  }
}

/** Sprawozdania roczne i kwartalne. */
export async function fetchYahooReports(symbol: string, nowMs: number): Promise<SourceResult<any>> {
  try {
    const now = Math.floor(nowMs / 1000);
    const result = await yahooAuthedJson(
      `${TIMESERIES_URL}/${encodeURIComponent(symbol)}`,
      {
        symbol,
        type: SERIES.join(','),
        period1: String(now - HISTORY_YEARS * YEAR_SECONDS),
        period2: String(now),
      },
      symbol,
    );
    if (result.status === 'not_found') return { status: 'missing' };
    return result.status === 'ok' && Array.isArray(result.json?.timeseries?.result)
      ? { status: 'ok', data: result.json }
      : { status: 'failed' };
  } catch (err) {
    warn(symbol, err);
    return { status: 'failed' };
  }
}

export const yahooNewestQuarter = (summary: any): string | null =>
  isoDate(summary?.quoteSummary?.result?.[0]?.defaultKeyStatistics?.mostRecentQuarter?.raw);

/** Koniec najnowszego okresu w sprawozdaniach. */
export function yahooReportsEnd(json: any): string | null {
  const dates = (json?.timeseries?.result ?? []).flatMap((item: any) => {
    const rows = item?.[item?.meta?.type?.[0]];
    return Array.isArray(rows) ? rows.flatMap((r: any) => r?.asOfDate ?? []) : [];
  });
  return dates.length > 0 ? dates.reduce((a: string, b: string) => (b > a ? b : a)) : null;
}
