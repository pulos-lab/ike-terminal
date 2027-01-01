/**
 * Dane spółki do wyceny: pobranie z Yahoo, SEC, Nasdaq, BiznesRadaru, Money.pl i Bankiera, złożenie
 * w jeden komplet i przepuszczenie przez `checkCompanyData`.
 *
 * Odpowiedzi serwisów trzyma `source-cache.ts`, każdą z własnym terminem ważności.
 * Komplet i kontrole liczymy przy każdym odczycie: dane poprawne wczoraj mogą dziś
 * być za stare. Zapasowe źródła pytamy tylko wtedy, gdy główne zawiedzie.
 */
import {
  currencyBucket,
  type BrokerForecast,
  type CompanyReport,
  type Recommendations,
} from 'shared';
import { getLiveQuote, type Quote } from '../research/live-quote.js';
import { fetchPriceChart, type PriceChart } from '../research/price-chart.js';
import {
  checkCompanyData,
  LIMITS,
  type CheckReport,
  type CompanyData,
  type ReportedShares,
} from './data-checks.js';
import { pickForecast, shortBroker } from './broker-forecast.js';
import { currentRecommendations, mergeRecommendations } from './recommendations.js';
import {
  createSourceCache,
  DAY_MS,
  getSourceCache,
  reportTtlMs,
  type Loaded,
  type SourceCache,
} from './source-cache.js';
import { resolvePlSlug } from '../earnings/symbol-resolver.js';
import {
  coversQuarter,
  currentFromReports,
  needsYearReport,
  pickReports,
  reportEnd,
  type DatedReport,
  type FiledCurrent,
  type ReportSite,
  type Witness,
} from './filed-reports.js';
import {
  fetchMoneyCompanies,
  fetchMoneyReport,
  fetchMoneyReportList,
} from './sources/money-reports.js';
import type { FiledReport, ReportLink } from './sources/espi-report.js';
import { fetchBrReport, fetchBrReportList } from './sources/br-reports.js';
import {
  fetchLatestRecommendations,
  fetchRecommendations,
  LATEST_RECOMMENDATIONS_URL,
  recommendationsUrl,
  type RawRecommendation,
} from './sources/bankier-recommendations.js';
import { fetchBrCompany, type BrCompany } from './sources/biznesradar.js';
import { fetchCrossRate, fetchNbpTables } from './sources/fx.js';
import {
  fetchAnalystReports,
  fetchForecastTables,
  type AnalystReport,
  type ForecastTable,
} from './sources/gpw-reports.js';
import {
  fetchNasdaqForecast,
  fetchNasdaqMarket,
  type EpsForecast,
  type NasdaqMarket,
} from './sources/nasdaq.js';
import {
  fetchSecCompany,
  fetchSecTickers,
  type SecCompany,
  type SecQuarter,
  type SecRevenue,
} from './sources/sec.js';
import {
  daysBetween,
  samePeriodEnd,
  type DatedValue,
  type Pending,
  type QuarterFigures,
  type SourceResult,
  type SourceStatus,
} from './sources/source-result.js';
import {
  fetchYahooReports,
  fetchYahooSummary,
  parseYahooCompany,
  yahooNewestQuarter,
  yahooRatings,
  yahooReportsEnd,
  type YahooCompany,
  type YahooStats,
  type YahooSummary,
} from './sources/yahoo.js';

const HISTORY_YEARS = 5;
const FX_TTL_MS = DAY_MS / 2;
/** Prognozy EPS z Nasdaq zmieniają się głównie po wynikach. */
const NASDAQ_TTL_MS = 3 * DAY_MS;
const RECOMMENDATIONS_TTL_MS = 14 * DAY_MS;
const MAX_REPORT_AGE_DAYS = 365;
const TICKERS_TTL_MS = 30 * DAY_MS;
/** Taki ruch od ostatniego zamknięcia bywa splitem, więc warto odświeżyć wykres. */
const JUMP = 0.2;

export type SourceName = 'Yahoo' | 'SEC' | 'Nasdaq' | 'BiznesRadar' | 'ESPI';

/** Kwoty w walucie sprawozdań, o ile nie zaznaczono inaczej. */
export interface CompanyFacts {
  cash: (DatedValue & { source: SourceName }) | null;
  debt: (DatedValue & { source: SourceName }) | null;
  taxRates: DatedValue[];
  freeCashFlow: DatedValue[];
  /** W walucie kursu. */
  priceTarget: YahooCompany['priceTarget'];
  /** Ceny w walucie kursu, w dzisiejszej skali. `null`, gdy źródło ich nie ma albo nie odpowiada. */
  recommendations: Recommendations | null;
  /** Potwierdzone z naszymi danymi za ostatni rok, w walucie sprawozdań. */
  brokerForecast: BrokerForecast | null;
  /** Yahoo nie ma prognoz, więc `estimates` pochodzą z `brokerForecast`. */
  estimatesFromBroker: boolean;
  /** Prognozy EPS z Nasdaq na wszystkie lata, w dolarach. */
  epsOutlook: EpsForecast[];
  /** Przychody z ostatnich 4 kwartałów — kandydaci, od najlepszego źródła. */
  ttm: (DatedValue & { source: SourceName })[];
  commonEquity: DatedValue | null;
  freeCashFlowTtm: DatedValue | null;
  /** Kwartały rosnąco, osobno z każdego źródła. */
  quarterlyNetIncome: Partial<Record<SourceName, DatedValue[]>>;
  quarterlyRevenue: Partial<Record<SourceName, DatedValue[]>>;
  /** Szereg na wykresy, w całości z jednego źródła. */
  quarters: { source: SourceName; items: QuarterFigures[] } | null;
  stats: YahooStats;
  /** Zysk z działalności zaniechanej w ostatnich 4 kwartałach, wliczony w zysk netto. */
  discontinuedTtm: DatedValue | null;
  companyReport: CompanyReport | null;
  /** Bieżące wartości wprost z raportów spółki: z SEC albo z komunikatów ESPI. */
  current: FiledCurrent | null;
}

export interface CollectedCompany {
  name: string;
  data: Omit<CompanyData, 'today'>;
  facts: CompanyFacts;
  sources: Record<SourceName, SourceStatus>;
}

export interface CompanySnapshot extends CollectedCompany {
  report: CheckReport;
  /** Przychody TTM; `null`, gdy brak nowszego raportu albo kontrole ich nie dopuszczają. */
  ttmRevenue: (DatedValue & { source: SourceName }) | null;
  fetchedAt: number;
}

export type SnapshotResult =
  | { status: 'ok'; snapshot: CompanySnapshot }
  /** `unknown` = nie ma takiego symbolu, `unsupported` = nie akcje, `unavailable` = awaria źródła. */
  | { status: 'unknown' | 'unsupported' | 'unavailable' };

export interface SourceInputs {
  symbol: string;
  yahoo: YahooCompany;
  splits: { date: string; ratio: number }[] | null;
  fx: Record<string, number>;
  /** Domyślnie `ok`; `failed`, gdy choć jedna z dwóch odpowiedzi Yahoo nie doszła. */
  yahooStatus?: SourceStatus;
  sec: SourceResult<SecCompany> | Pending | null;
  nasdaq: SourceResult<EpsForecast[]> | Pending | null;
  br: SourceResult<BrCompany> | Pending | null;
  espi?: SourceResult<FiledReports> | Pending | null;
  /** Strona najnowszego raportu ESPI, także wtedy, gdy nie ma w nim tabeli. */
  filedReport?: CompanyReport | null;
  recommendations?: CompanyFacts['recommendations'];
  analystReport?: (AnalystReport & { tables: ForecastTable[] }) | null;
  /** Dzień pobrania z BiznesRadaru — jego liczba akcji nie ma własnej daty. */
  brDate?: string;
  staleSources?: CompanyData['staleSources'];
  pendingSources?: string[];
}

/** Raporty okresowe spółki z GPW potrzebne do policzenia bieżących wartości. */
export interface FiledReports {
  via: ReportSite;
  newest: DatedReport;
  previous: DatedReport | null;
  year: DatedReport | null;
}

/** Liczba akcji z raportu w SEC albo z profilu na BiznesRadarze. */
function reportedShares(
  sec: SecCompany | null,
  br: BrCompany | null,
  brDate: string | undefined,
): ReportedShares | null {
  if (sec?.shares) return { source: 'SEC', ...sec.shares };
  return br?.profile && brDate
    ? {
        source: 'BiznesRadar',
        outstanding: br.profile.shares,
        asOf: brDate,
        dilution: null,
        excluded: null,
      }
    : null;
}

/**
 * Strona z raportem spółki, a gdy konkretnego nie znamy, lista jej komunikatów. Na
 * NewConnect zawsze lista: BiznesRadar miesza komunikaty spółek o tej samej nazwie
 * (AQUA z Bielska-Białej i z Poznania), a na liście widać, czyj to raport.
 * Lista także wtedy, gdy inne źródło zna nowszy kwartał: TSM składa kwartalne jako
 * dokumenty bez danych, więc „ostatni” raport w SEC ma sprzed dwóch lat.
 */
function reportPage(input: SourceInputs): CompanyReport | null {
  const { symbol, espi, sec, br, yahoo } = input;
  const quarters = br?.status === 'ok' ? br.data.quarterlyRevenue : [];
  const isNewest = (r: { end: string | null }) =>
    [quarters.at(-1)?.end, yahoo.mostRecentQuarter].every((q) => coversQuarter(r.end!, q ?? null));
  if (symbol.endsWith('.WA')) {
    if (input.filedReport && isNewest(input.filedReport)) return input.filedReport;
    if (espi?.status === 'pending') return null;
    const ticker = encodeURIComponent(symbol.replace('.WA', ''));
    return {
      site: 'BiznesRadar',
      url: `https://www.biznesradar.pl/wiadomosci/${ticker}`,
      end: null,
    };
  }
  if (sec?.status === 'ok' && sec.data.report && isNewest(sec.data.report))
    return { site: 'SEC', ...sec.data.report };
  return sec?.status === 'ok' || sec?.status === 'failed'
    ? {
        site: 'SEC',
        // Nowsza strona `/edgar/browse/` nie rozpoznaje tickerów, tylko numery CIK.
        url: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&owner=exclude&CIK=${encodeURIComponent(symbol)}`,
        end: null,
      }
    : null;
}

export function assembleCompany(input: SourceInputs): CollectedCompany {
  const { yahoo } = input;
  const secCompany = input.sec?.status === 'ok' ? input.sec.data : null;
  const sec = secCompany?.revenue ?? null;
  const statements = secCompany?.statements;
  const br = input.br?.status === 'ok' ? input.br.data : null;
  const nasdaq = input.nasdaq?.status === 'ok' ? input.nasdaq.data : [];
  const sources: CollectedCompany['sources'] = {
    Yahoo: input.yahooStatus ?? 'ok',
    SEC: input.sec?.status ?? 'not-applicable',
    Nasdaq: input.nasdaq?.status ?? 'not-applicable',
    BiznesRadar: input.br?.status ?? 'not-applicable',
    ESPI: input.espi?.status ?? 'not-applicable',
  };
  const current: FiledCurrent | null =
    input.espi?.status === 'ok'
      ? currentFromReports({ ...input.espi.data, witness: witnessOf(br, yahoo) })
      : secCompany?.current
        ? { ...secCompany.current, source: 'SEC' }
        : null;

  // Lata łączymy po dacie końca. Nowszy rok z SEC albo BiznesRadaru wchodzi do
  // historii, nawet gdy Yahoo jeszcze go nie ma.
  const ends = yahoo.annual.map((y) => y.end);
  for (const { end } of [...(br?.annual ?? []), ...(sec?.annual ?? [])]) {
    if (!ends.some((e) => samePeriodEnd(e, end))) ends.push(end);
  }
  const years = ends
    .sort((a, b) => a.localeCompare(b))
    .slice(-HISTORY_YEARS)
    .map((end) => {
      const byEnd = <T extends { end: string }>(rows: T[] | undefined) =>
        rows?.find((r) => samePeriodEnd(r.end, end));
      const income = byEnd(br?.annual) ?? byEnd(yahoo.annual) ?? byEnd(statements?.annual);
      return { end, y: byEnd(yahoo.annual), b: byEnd(br?.annual), s: byEnd(sec?.annual), income };
    });

  const annual = years.map(({ end, y, b, s, income }) => ({
    end,
    revenue: {
      ...(y ? { Yahoo: y.revenue } : {}),
      ...(s ? { SEC: s.value } : {}),
      ...(b ? { BiznesRadar: b.revenue } : {}),
    },
    // Cały rachunek wyników z jednego źródła: dla GPW polskiego, dla USA z Yahoo,
    // a gdy Yahoo nie odpowie — prosto z raportów w SEC.
    operatingIncome: income?.operatingIncome ?? null,
    netIncome: income?.netIncome ?? null,
  }));

  const lastEnd = years.at(-1)?.end ?? null;
  const cash =
    tagged(br?.cash, 'BiznesRadar') ??
    tagged(yahoo.cash, 'Yahoo') ??
    tagged(statements?.cash, 'SEC');
  const debt =
    tagged(br?.debt, 'BiznesRadar') ??
    tagged(yahoo.debt, 'Yahoo') ??
    tagged(statements?.debt, 'SEC');
  const latest = (dates: (string | null | undefined)[]) =>
    dates.reduce<string | null>((max, d) => (d && (!max || d > max) ? d : max), null);
  const lastYearQuarters = lastEnd
    ? [br?.quarterlyRevenue, yahoo.quarterlyRevenue]
        .map((rows) =>
          (rows ?? []).filter((r) => {
            const age = daysBetween(r.end, lastEnd);
            return age >= -10 && age < 350;
          }),
        )
        .find((rows) => rows.length === 4)
        ?.map((r) => r.value)
    : undefined;

  const brokerForecast = forecastFromReport();
  const estimatesFromBroker = yahoo.estimates.length === 0 && brokerForecast != null;

  function forecastFromReport(): BrokerForecast | null {
    if (!input.analystReport) return null;
    const { tables, broker, date, url } = input.analystReport;
    const forecast = pickForecast(
      tables,
      annual.map((y) => ({
        end: y.end,
        revenue: Object.values(y.revenue),
        netIncome: y.netIncome,
      })),
    );
    return forecast && { broker: shortBroker(broker), date, url, years: forecast };
  }

  function estimatesOf(forecast: BrokerForecast): CompanyData['estimates'] {
    const shares = yahoo.marketCap / yahoo.price.value;
    const last = annual.at(-1)!;
    const one = (value: number, yearAgo: number | null) => ({
      low: value,
      avg: value,
      high: value,
      analysts: 1,
      yearAgo,
      currency: yahoo.reportingCurrency,
    });
    return forecast.years.slice(0, 2).map((y, i) => ({
      end: y.end,
      // Bez roku bazowego: kontrola wzięłaby nasze przychody za osobne źródło.
      revenue: one(y.revenue, null),
      eps: one(
        y.netIncome / shares,
        i > 0 || last.netIncome == null ? null : last.netIncome / shares,
      ),
    }));
  }

  return {
    name: yahoo.name,
    sources,
    data: {
      symbol: input.symbol,
      price: yahoo.price,
      marketCap: yahoo.marketCap,
      reportingCurrency: yahoo.reportingCurrency,
      fx: input.fx,
      shares: {
        reported: reportedShares(secCompany, br, input.brDate),
        balance: yahoo.shares?.value ?? null,
        asOf: yahoo.shares?.end ?? null,
        oneClass: yahoo.oneClassShares,
      },
      splits: input.splits,
      annual,
      estimates: estimatesFromBroker ? estimatesOf(brokerForecast!) : yahoo.estimates,
      ...(estimatesFromBroker
        ? { estimatesFrom: { broker: brokerForecast!.broker, date: brokerForecast!.date } }
        : {}),
      epsSecondSource: nasdaq.map(({ end, avg, currency }) => ({ end, avg, currency })),
      ...(sec?.reportedPeriods ? { reportedPeriods: sec.reportedPeriods } : {}),
      ...(lastYearQuarters ? { lastYearQuarters } : {}),
      ttmFromReports: current?.source === 'ESPI' && current.revenue != null,
      balance: { cashAsOf: cash?.end ?? null, debtAsOf: debt?.end ?? null },
      lastReportEnd: latest([
        sec?.lastReportEnd,
        br?.quarterlyRevenue.at(-1)?.end,
        yahoo.quarterlyRevenue.at(-1)?.end,
        yahoo.mostRecentQuarter,
      ]),
      isFinancial: yahoo.isFinancial,
      staleSources: input.staleSources ?? [],
      pendingSources: input.pendingSources ?? [],
      // Bez raportów spółki te same wartości mamy z BiznesRadaru i Yahoo, więc niczego nie brakuje.
      failedSources: (Object.keys(sources) as SourceName[]).filter(
        (s) => s !== 'ESPI' && sources[s] === 'failed',
      ),
    },
    facts: {
      cash,
      debt,
      taxRates: years.flatMap(({ end, income }) => dated(end, income?.taxRate)),
      freeCashFlow: years.flatMap(({ end, income }) => dated(end, income?.freeCashFlow)),
      priceTarget: yahoo.priceTarget,
      recommendations: input.recommendations ?? null,
      brokerForecast,
      companyReport: reportPage(input),
      estimatesFromBroker,
      epsOutlook: nasdaq,
      ttm: [
        ...(current?.source === 'ESPI' && current.revenue != null
          ? [{ end: current.end, value: current.revenue, source: 'ESPI' as const }]
          : []),
        ...ttmCandidates(sec, br, yahoo),
      ],
      commonEquity: yahoo.commonEquity,
      freeCashFlowTtm: yahoo.freeCashFlowTtm,
      quarterlyNetIncome: {
        Yahoo: yahoo.quarterlyNetIncome,
        ...(br ? { BiznesRadar: br.quarterlyNetIncome } : {}),
      },
      quarterlyRevenue: {
        Yahoo: yahoo.quarterlyRevenue,
        ...(br ? { BiznesRadar: br.quarterlyRevenue } : {}),
      },
      quarters: quarterSeries(br, secCompany, yahoo),
      stats: yahoo.stats,
      discontinuedTtm:
        current?.discontinued != null
          ? { end: current.end, value: current.discontinued }
          : sumLastFourQuarters(br?.quarterlyDiscontinued),
      current,
    },
  };
}

/** Od tej różnicy amortyzacja z raportu nie jest pełna albo jest policzona dwa razy. */
const DEPRECIATION_TOLERANCE = 0.1;
const MAX_QUARTER_LAG_DAYS = 100;

/** Działalność zaniechana mniejsza niż ta część EBIT-u nie zmienia obrazu kwartału. */
const MINOR_DISCONTINUED = 0.1;

/**
 * Gdy spółka wydziela część firmy, przychody i EBIT są od tej chwili bez niej, a wcześniejsze
 * z nią. IV kwartał BiznesRadar liczy jako rok minus 9 miesięcy, więc miesza obie wersje:
 * CD Projekt po sprzedaży GOG-a miał w IV kwartale 2025 marżę 144%.
 */
function brQuarters(br: BrCompany): QuarterFigures[] {
  const at = (rows: DatedValue[], end: string) => rows.find((r) => r.end === end)?.value ?? null;
  const ends = br.quarterlyRevenue.map((q) => q.end);
  const split = ends.map((end, i) => {
    const sold = at(br.quarterlyDiscontinued, end);
    if (!sold || i === 0 || at(br.quarterlyDiscontinued, ends[i - 1])) return false;
    const ebit = at(br.quarterlyOperatingIncome, end);
    return ebit == null || Math.abs(sold) > Math.abs(ebit) * MINOR_DISCONTINUED;
  });
  return br.quarterlyRevenue.map(({ end, value }, i) => {
    const mixed = split[i] && br.annual.some((y) => samePeriodEnd(y.end, end));
    // Rok po wydzieleniu porównywałby firmę bez sprzedanej części z firmą z tą częścią.
    const incomparable = split.slice(Math.max(0, i - 3), i + 1).includes(true);
    return {
      end,
      revenue: mixed ? null : value,
      operatingIncome: mixed ? null : at(br.quarterlyOperatingIncome, end),
      ebitda: mixed ? null : at(br.quarterlyEbitda, end),
      netIncome: at(br.quarterlyNetIncome, end),
      ...(incomparable ? { reportedGrowth: null } : {}),
    };
  });
}

/** Źródeł nie mieszamy: każde inaczej dzieli przychody i zysk operacyjny. */
export function quarterSeries(
  br: BrCompany | null,
  sec: SecCompany | null,
  yahoo: YahooCompany,
): CompanyFacts['quarters'] {
  const at = (rows: DatedValue[], end: string) =>
    rows.find((r) => samePeriodEnd(r.end, end))?.value ?? null;
  const plus = (a: number | null, b: number | null) => (a == null || b == null ? null : a + b);
  if (br && br.quarterlyRevenue.length > 0) {
    return {
      source: 'BiznesRadar',
      items: brQuarters(br),
    };
  }
  const reported = sec?.quarters ?? [];
  const newest = reported.at(-1)?.end;
  const known = yahoo.quarterlyRevenue.at(-1)?.end;
  // Po zmianie pojęcia w raportach szereg potrafi się urwać lata temu (JPMorgan w 2014).
  const upToDate = newest && (!known || daysBetween(newest, known) <= MAX_QUARTER_LAG_DAYS);
  if (upToDate && reported.length >= yahoo.quarterlyRevenue.length) {
    const depreciation = confirmedDepreciation(reported);
    return {
      source: 'SEC',
      items: reported.map((q) => ({
        end: q.end,
        revenue: q.revenue,
        reportedGrowth: q.reportedGrowth,
        operatingIncome: q.operatingIncome,
        ebitda: plus(q.operatingIncome, depreciation(q)),
        netIncome: q.netIncome,
      })),
    };
  }

  /** Raporty dzielą amortyzację na pozycje różnie, więc o wyborze rozstrzyga Yahoo. */
  function confirmedDepreciation(quarters: SecQuarter[]): (q: SecQuarter) => number | null {
    const ways = [
      (q: SecQuarter) => q.depreciation,
      (q: SecQuarter) => plus(q.depreciation, q.amortization),
    ];
    const gapOf = (way: (q: SecQuarter) => number | null) => {
      const pairs = quarters.flatMap((q) => {
        const [own, other] = [way(q), at(yahoo.quarterlyDepreciation, q.end)];
        return own == null || other == null ? [] : [[own, other]];
      });
      const [own, other] = [0, 1].map((i) => pairs.reduce((sum, p) => sum + p[i], 0));
      return pairs.length >= 2 && other > 0 ? Math.abs(own / other - 1) : Infinity;
    };
    const best = ways.find((way) => gapOf(way) <= DEPRECIATION_TOLERANCE);
    if (!best) return () => null;
    return (q) => {
      const [value, previous] = [best(q), quarters[quarters.indexOf(q) - 1]];
      const before = previous ? best(previous) : null;
      // Amortyzacja nie spada nagle: raport roczny podzielił ją inaczej niż kwartalne (AMD 2023).
      const broken = value != null && (value <= 0 || (before != null && value < before / 2));
      return broken ? null : value;
    };
  }

  if (yahoo.quarterlyRevenue.length === 0) return null;
  return {
    source: 'Yahoo',
    items: yahoo.quarterlyRevenue.map(({ end, value }) => {
      const ebit = at(yahoo.quarterlyOperatingIncome, end);
      const depreciation = at(yahoo.quarterlyDepreciation, end);
      return {
        end,
        revenue: value,
        operatingIncome: ebit,
        ebitda: plus(ebit, depreciation),
        netIncome: at(yahoo.quarterlyNetIncome, end),
      };
    }),
  };
}

/** Z czym porównujemy raport: BiznesRadar, a gdy nie ma tabel spółki (banki), Yahoo. */
function witnessOf(br: BrCompany | null, yahoo: YahooCompany): Witness {
  const annual = br && br.annual.length > 0 ? br.annual : yahoo.annual;
  const pick = (a: DatedValue[] | undefined, b: DatedValue[]) => (a && a.length > 0 ? a : b);
  return {
    annual: annual.map(({ end, revenue, operatingIncome, netIncome }) => ({
      end,
      revenue,
      operatingIncome,
      netIncome,
    })),
    revenue: pick(br?.quarterlyRevenue, yahoo.quarterlyRevenue),
    operatingIncome: br?.quarterlyOperatingIncome ?? [],
    netIncome: pick(br?.quarterlyNetIncome, yahoo.quarterlyNetIncome),
    equity: yahoo.commonEquity,
  };
}

const dated = (end: string, value: number | null | undefined): DatedValue[] =>
  value == null ? [] : [{ end, value }];

function tagged(value: DatedValue | null | undefined, source: SourceName) {
  return value ? { ...value, source } : null;
}

/** Suma czterech ostatnich kwartałów; `null`, gdy któregoś brakuje. */
export function sumLastFourQuarters(rows: DatedValue[] | undefined): DatedValue | null {
  const four = (rows ?? []).slice(-4);
  // Cztery ostatnie wiersze to cztery KOLEJNE kwartały tylko, gdy żadnego nie brakuje.
  if (four.length < 4 || Math.abs(daysBetween(four[0].end, four[3].end) - 274) > 15) return null;
  return { end: four[3].end, value: four.reduce((sum, r) => sum + r.value, 0) };
}

function ttmCandidates(
  sec: SecRevenue | null,
  br: BrCompany | null,
  yahoo: YahooCompany,
): CompanyFacts['ttm'] {
  const lastFour = (rows: DatedValue[] | undefined, source: SourceName): CompanyFacts['ttm'] => {
    const sum = sumLastFourQuarters(rows);
    return sum ? [{ ...sum, source }] : [];
  };
  const year = sec?.annual.at(-1);
  const ytd = sec?.yearToDate;
  return [
    ...(year && ytd
      ? [{ end: ytd.end, value: year.value + ytd.value - ytd.yearAgo, source: 'SEC' as const }]
      : []),
    ...lastFour(br?.quarterlyRevenue, 'BiznesRadar'),
    ...lastFour(yahoo.quarterlyRevenue, 'Yahoo'),
  ];
}

export function toSnapshot(
  collected: CollectedCompany,
  today: string,
  fetchedAt: number,
): CompanySnapshot {
  const report = checkCompanyData({ ...collected.data, today });
  const lastYear = collected.data.annual.at(-1);
  const trusted = report.use.lastRevenue;
  const ttmRevenue =
    !report.use.ttm || !lastYear || trusted == null
      ? null
      : (collected.facts.ttm.find((t) => {
          // Źródło, które pomyliło się w przychodach rocznych, nie daje też TTM.
          // Rok do sumy z raportów bierzemy z BiznesRadaru.
          const from = t.source === 'ESPI' ? 'BiznesRadar' : t.source;
          const annual = (lastYear.revenue as Record<string, number>)[from];
          return (
            t.end > lastYear.end &&
            !samePeriodEnd(t.end, lastYear.end) &&
            annual != null &&
            Math.abs(annual / trusted - 1) <= LIMITS.revenueMatch
          );
        }) ?? null);
  return { ...collected, report, ttmRevenue, fetchedAt };
}

export interface SnapshotDeps {
  fetchQuote: (symbol: string) => Promise<Quote | null>;
  /** Wykres niesie też splity; `notBefore` = nie przyjmuj zapisu starszego niż ta chwila. */
  fetchChart: (symbol: string, notBefore?: number) => Promise<Loaded<PriceChart>>;
  fetchSummary: (symbol: string) => Promise<SourceResult<YahooSummary>>;
  fetchReports: (symbol: string, nowMs: number) => Promise<SourceResult<any>>;
  fetchRate: (from: string, to: string) => Promise<SourceResult<number>>;
  fetchSecTickers: () => Promise<SourceResult<Record<string, number>>>;
  fetchSecCompany: (cik: number, currency: string) => Promise<SourceResult<SecCompany>>;
  fetchNasdaq: (symbol: string) => Promise<SourceResult<EpsForecast[]>>;
  fetchNasdaqMarket: (symbol: string) => Promise<SourceResult<NasdaqMarket>>;
  fetchBr: (symbol: string, withReports: boolean) => Promise<SourceResult<BrCompany>>;
  /** Ticker → ISIN, którym Money.pl adresuje spółkę. */
  fetchMoneyCompanies: () => Promise<SourceResult<Record<string, string>>>;
  fetchMoneyReportList: (isin: string) => Promise<SourceResult<ReportLink[]>>;
  fetchMoneyReport: (url: string) => Promise<SourceResult<FiledReport>>;
  fetchBrReportList: (symbol: string) => Promise<SourceResult<ReportLink[]>>;
  fetchBrReport: (url: string) => Promise<SourceResult<FiledReport>>;
  fetchRecommendations: (slug: string) => Promise<SourceResult<RawRecommendation[]>>;
  fetchLatestRecommendations: () => Promise<SourceResult<Record<string, RawRecommendation[]>>>;
  fetchAnalystReports: () => Promise<SourceResult<Record<string, AnalystReport>>>;
  fetchForecastTables: (url: string) => Promise<SourceResult<ForecastTable[]>>;
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Od kiedy dane na akcję są już po ostatnim splicie. Rano w dniu splitu Yahoo miesza
 * stare i nowe liczby, więc po otwarciu sesji pytamy jeszcze raz.
 */
function splitCutoff(splits: { date: string }[] | null, nowMs: number): number {
  const last = (splits ?? []).reduce((max, s) => (s.date > max ? s.date : max), '');
  if (!last) return 0;
  const day = Date.parse(last);
  const opened = day + 15 * 3600_000;
  return nowMs >= opened ? opened : nowMs >= day ? day : 0;
}

/** Skrót danych Yahoo złożony z zapasowych źródeł: bez prognoz i wskaźników. */
function summaryFrom(p: {
  name: string;
  price: number;
  currency: string;
  quoteTime: number;
  marketCap: number;
}): any {
  return {
    quoteSummary: {
      result: [
        {
          price: {
            quoteType: 'EQUITY',
            longName: p.name,
            currency: p.currency,
            regularMarketPrice: { raw: p.price },
            regularMarketTime: Math.floor(p.quoteTime / 1000),
            marketCap: { raw: p.marketCap },
          },
          financialData: { financialCurrency: currencyBucket(p.currency) },
        },
      ],
    },
  };
}

export async function collectCompany(
  symbol: string,
  deps: SnapshotDeps,
  cache: SourceCache,
  nowMs: number,
  /** Ile po danych z Yahoo czekać na resztę źródeł. Spóźnione zapisują się w tle. */
  waitMs = Infinity,
): Promise<
  | { status: 'ok'; collected: CollectedCompany; fetchedAt: number }
  | { status: 'unknown' | 'unsupported' | 'unavailable' }
> {
  const isUs = !symbol.includes('.');
  const isWarsaw = symbol.endsWith('.WA');
  const staleSince = new Map<string, number>();
  /** Zapamiętuje, z którego serwisu mamy tylko starszy zapis. */
  const track = <T>(source: string, loaded: Loaded<T>): Loaded<T> => {
    if (loaded.status === 'ok' && loaded.staleSince != null) {
      staleSince.set(source, Math.min(loaded.staleSince, staleSince.get(source) ?? Infinity));
    }
    return loaded;
  };

  const [quote, firstChart] = await Promise.all([deps.fetchQuote(symbol), deps.fetchChart(symbol)]);
  let chart = firstChart;
  const lastClose = chart.status === 'ok' ? chart.data.bars.at(-1)?.close : undefined;
  if (quote && lastClose && Math.abs(quote.price / lastClose - 1) > JUMP) {
    // Najwyżej raz dziennie: zapis z dzisiaj już ten warunek spełnia.
    chart = await deps.fetchChart(symbol, Date.parse(isoDay(nowMs)));
  }
  const splits = chart.status === 'ok' ? chart.data.splits : null;
  const notBefore = splitCutoff(splits, nowMs);

  const summary = await cache.read({
    source: 'yahoo-summary',
    symbol,
    ttlMs: DAY_MS,
    missingTtlMs: DAY_MS,
    notBefore,
    load: () => deps.fetchSummary(symbol),
  });
  if (summary.status === 'missing') return { status: 'unknown' };
  if (summary.status === 'ok' && summary.data.kind === 'other') return { status: 'unsupported' };
  const newestQuarter = summary.status === 'ok' ? yahooNewestQuarter(summary.data.json) : null;
  /** Gdy Yahoo zna już nowszy kwartał niż zapisane sprawozdanie, pytamy codziennie. */
  const reportsTtl = (lastEnd: string | null) =>
    lastEnd && newestQuarter && daysBetween(lastEnd, newestQuarter) > 10
      ? DAY_MS
      : reportTtlMs(lastEnd, nowMs);
  const reports = track(
    'Yahoo',
    await cache.read({
      source: 'yahoo-reports',
      symbol,
      ttlMs: (json: any) => reportsTtl(yahooReportsEnd(json)),
      load: () => deps.fetchReports(symbol, nowMs),
    }),
  );
  const reportsJson = reports.status === 'ok' ? reports.data : null;

  const readBr = async (withReports: boolean) => {
    const loaded = await cache.read({
      source: withReports ? 'biznesradar' : 'biznesradar-profile',
      symbol,
      ttlMs: (br: BrCompany) =>
        withReports && br.quarterlyRevenue.length > 0
          ? reportsTtl(br.quarterlyRevenue.at(-1)!.end)
          : 7 * DAY_MS,
      load: () => deps.fetchBr(symbol, withReports),
    });
    return track('BiznesRadar', loaded);
  };

  // Zapis sprzed splitu, którego nie dało się odświeżyć, ma ceny w starej skali.
  const usable = summary.status === 'ok' && summary.fetchedAt >= notBefore;
  let yahoo: YahooCompany | null = null;
  if (usable) {
    track('Yahoo', summary);
    const parsed = parseYahooCompany(summary.data.json, reportsJson);
    if (parsed.status === 'ok') yahoo = parsed.data;
    if (yahoo && quote && summary.staleSince != null) freshen(yahoo, quote, nowMs);
  }
  const summaryOk = yahoo != null;
  yahoo ??= await fromBackups();
  if (!yahoo) return { status: 'unavailable' };

  /** Yahoo nie podało kursu z kapitalizacją: Nasdaq dla USA, BiznesRadar dla GPW. */
  async function fromBackups(): Promise<YahooCompany | null> {
    if (!quote || !(isUs || isWarsaw)) return null;
    let marketCap: number | null = null;
    let market: NasdaqMarket | null = null;
    let name = quote.name ?? '';
    if (isUs) {
      const loaded = await cache.read({
        source: 'nasdaq-market',
        symbol,
        ttlMs: DAY_MS,
        load: () => deps.fetchNasdaqMarket(symbol),
      });
      if (loaded.status === 'ok') {
        market = loaded.data;
        marketCap = market.marketCap;
      }
    } else {
      const loaded = await readBr(true);
      if (loaded.status === 'ok' && loaded.data.profile) {
        marketCap = loaded.data.profile.shares * quote.price;
        name = loaded.data.name;
      }
    }
    if (marketCap == null) return null;
    const json = summaryFrom({
      name,
      price: quote.price,
      currency: quote.currency,
      quoteTime: quote.quoteTime ?? nowMs,
      marketCap,
    });
    const parsed = parseYahooCompany(json, reportsJson);
    return parsed.status === 'ok'
      ? {
          ...parsed.data,
          isFinancial: market?.isFinancial ?? null,
          priceTarget: market?.priceTarget ?? null,
        }
      : null;
  }

  // Tabele BiznesRadaru są w złotych, więc spółce raportującej w euro niczego nie potwierdzą.
  const inZloty = yahoo.reportingCurrency === 'PLN';
  const priceCurrency = currencyBucket(yahoo.price.currency);
  const reportingCurrency = yahoo.reportingCurrency;
  const foreign = new Set(
    [
      reportingCurrency,
      ...yahoo.estimates.flatMap((e) => [e.revenue.currency, e.eps.currency]),
      ...(isUs ? ['USD'] : []),
    ]
      .map((c) => currencyBucket(c))
      .filter((c) => c && c !== priceCurrency),
  );

  async function loadSec(): Promise<SourceResult<SecCompany>> {
    const readTickers = (ttlMs: number) =>
      cache.read({ source: 'sec-tickers', symbol: '*', ttlMs, load: deps.fetchSecTickers });
    let tickers = await readTickers(TICKERS_TTL_MS);
    if (tickers.status === 'ok' && !tickers.data[symbol]) {
      // Nowa spółka albo zmieniony ticker: lista starsza niż doba może jej jeszcze nie mieć.
      tickers = await readTickers(DAY_MS / 3);
    }
    if (tickers.status !== 'ok') return { status: 'failed' };
    const cik = tickers.data[symbol];
    return cik ? deps.fetchSecCompany(cik, reportingCurrency) : { status: 'missing' };
  }

  const brReports = isWarsaw ? readBr(inZloty || !summaryOk) : null;

  async function bankierSlug(): Promise<string | undefined> {
    const known = await brReports;
    const name = known?.status === 'ok' ? known.data.name : yahoo!.name;
    return resolvePlSlug(symbol, name)?.symbolKey;
  }

  /**
   * Codziennie pytamy tylko o wspólną listę najnowszych wydań, jedną dla wszystkich
   * spółek. Strona spółki dokłada historię i to, co wypadło z listy, więc wystarczy rzadko.
   */
  async function loadRecommendations(): Promise<CompanyFacts['recommendations']> {
    const market = chart.status === 'ok' ? chart.data : { bars: [], splits: null };
    const current = (rows: RawRecommendation[]) =>
      currentRecommendations(rows, market, isoDay(nowMs));
    if (isUs) {
      const items = summary.status === 'ok' ? current(yahooRatings(summary.data.json)) : [];
      const url = `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}/analysis/`;
      return items.length > 0 ? { source: 'Yahoo Finance', url, items } : null;
    }
    if (!isWarsaw) return null;
    const slug = await bankierSlug();
    if (!slug) return { source: 'Bankier', url: LATEST_RECOMMENDATIONS_URL, items: [] };
    const [history, latest] = await Promise.all([
      cache.read({
        source: 'bankier-recommendations',
        symbol,
        ttlMs: RECOMMENDATIONS_TTL_MS,
        missingTtlMs: RECOMMENDATIONS_TTL_MS,
        load: () => deps.fetchRecommendations(slug),
      }),
      cache.read({
        source: 'bankier-recommendations-latest',
        symbol: '*',
        ttlMs: DAY_MS,
        load: deps.fetchLatestRecommendations,
      }),
    ]);
    const fresh = latest.status === 'ok' ? (latest.data[slug] ?? []) : [];
    if (history.status === 'failed' && fresh.length === 0) return null;
    const rows = mergeRecommendations(history.status === 'ok' ? history.data : [], fresh);
    return { source: 'Bankier', url: recommendationsUrl(slug), items: current(rows) };
  }

  /** Jedna lista raportów dla wszystkich spółek dziennie, a każdy PDF raz na zawsze. */
  async function loadAnalystReport(): Promise<SourceInputs['analystReport']> {
    if (!isWarsaw) return null;
    const list = await cache.read({
      source: 'gpw-reports',
      symbol: '*',
      ttlMs: DAY_MS,
      load: deps.fetchAnalystReports,
    });
    const report = list.status === 'ok' ? list.data[symbol.replace('.WA', '')] : undefined;
    if (!report || daysBetween(report.date, isoDay(nowMs)) > MAX_REPORT_AGE_DAYS) return null;
    const tables = await cache.read({
      source: 'gpw-report',
      symbol: report.url,
      ttlMs: Infinity,
      missingTtlMs: Infinity,
      load: () => deps.fetchForecastTables(report.url),
    });
    return tables.status === 'ok' ? { ...report, tables: tables.data } : null;
  }

  /** ISIN spółki dla Money.pl; świeży debiut może być jeszcze nieznany zapisanej liście. */
  async function moneyReportList(): Promise<SourceResult<ReportLink[]>> {
    const ticker = symbol.replace('.WA', '');
    const readCompanies = (ttlMs: number) =>
      cache.read({
        source: 'money-companies',
        symbol: '*',
        ttlMs,
        load: deps.fetchMoneyCompanies,
      });
    let companies = await readCompanies(TICKERS_TTL_MS);
    if (companies.status === 'ok' && !companies.data[ticker])
      companies = await readCompanies(DAY_MS);
    if (companies.status !== 'ok') return { status: 'failed' };
    const isin = companies.data[ticker];
    return isin ? deps.fetchMoneyReportList(isin) : { status: 'missing' };
  }

  /** Raporty spółki z Money.pl, a gdy nie odpowiada — z BiznesRadaru. */
  async function loadFiled(): Promise<SourceResult<FiledReports> | null> {
    if (!isWarsaw || !inZloty) return null;
    const main = await loadFiledFrom({
      via: 'Money.pl',
      listSource: 'money-list',
      fetchList: moneyReportList,
      fetchReport: deps.fetchMoneyReport,
    });
    if (main.status !== 'failed') return main;
    return loadFiledFrom({
      via: 'BiznesRadar',
      listSource: 'biznesradar-list',
      fetchList: () => deps.fetchBrReportList(symbol),
      fetchReport: deps.fetchBrReport,
    });
  }

  let filedReport: CompanyReport | null = null;

  /** Lista, a z niej 2 raporty na kwartał. Raz pobrany raport się nie zmienia. */
  async function loadFiledFrom(site: {
    via: ReportSite;
    listSource: string;
    fetchList: () => Promise<SourceResult<ReportLink[]>>;
    fetchReport: (url: string) => Promise<SourceResult<FiledReport>>;
  }): Promise<SourceResult<FiledReports>> {
    const known = await brReports;
    const br = known?.status === 'ok' ? known.data : null;
    const yearEnd = br?.annual.at(-1)?.end ?? yahoo!.annual.at(-1)?.end;
    if (!yearEnd) return { status: 'missing' };
    const newest = [br?.quarterlyRevenue.at(-1)?.end, newestQuarter]
      .filter((d) => d != null)
      .reduce<string | null>((max, d) => (!max || d > max ? d : max), null);
    const list = await cache.read({
      source: site.listSource,
      symbol,
      // O nowym raporcie wiemy z BiznesRadaru i Yahoo; bez niego lista jest nam zbędna.
      ttlMs: (links: ReportLink[]) =>
        links.some((l) => coversQuarter(reportEnd(l, yearEnd), newest)) ? 30 * DAY_MS : DAY_MS,
      missingTtlMs: 30 * DAY_MS,
      load: site.fetchList,
    });
    if (list.status !== 'ok') return { status: list.status };
    const picked = pickReports(list.data, yearEnd);
    if (!picked) return { status: 'missing' };
    filedReport = { site: site.via, url: picked.newest.link.url, end: picked.newest.end };
    type Picked = typeof picked.newest | null;
    const read = async (report: Picked): Promise<Loaded<DatedReport>> => {
      if (!report) return { status: 'missing' };
      const { url, months } = report.link;
      const loaded = await cache.read({
        source: 'company-report',
        symbol: url,
        ttlMs: Infinity,
        missingTtlMs: Infinity,
        load: () => site.fetchReport(url),
      });
      if (loaded.status !== 'ok') return loaded;
      // Okres z tabeli musi się zgadzać z tym, co wynika z rodzaju i daty raportu.
      return loaded.data.end && !samePeriodEnd(loaded.data.end, report.end)
        ? { status: 'missing' }
        : { ...loaded, data: { ...loaded.data, end: report.end, months } };
    };
    const newestReport = await read(picked.newest);
    if (newestReport.status !== 'ok') return { status: newestReport.status };
    const data = (r: Loaded<DatedReport>) => (r.status === 'ok' ? r.data : null);
    const previous = data(await read(picked.previous));
    const reports = { via: site.via, newest: newestReport.data, previous, year: null };
    // Raport roczny rozstrzyga tylko wtedy, gdy spółka przeliczyła poprzedni rok.
    const witness = witnessOf(br, yahoo!);
    return {
      status: 'ok',
      data: needsYearReport(reports.newest, witness)
        ? { ...reports, year: data(await read(picked.year)) }
        : reports,
    };
  }

  const late: Pending = { status: 'pending' };
  const pending = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  const deadline =
    waitMs === Infinity
      ? null
      : new Promise<Pending>((resolve) => {
          timer = setTimeout(() => resolve(late), waitMs);
        });
  /** Zapisane odpowiedzi przychodzą przed zegarem, więc przegrywa z nim tylko sieć. */
  async function inTime<T>(source: string, work: Promise<T>): Promise<T | Pending> {
    const result = deadline ? await Promise.race([work, deadline]) : await work;
    if (result === late) pending.add(source);
    return result;
  }
  const orNull = <T>(x: T | Pending): T | null => (x === late ? null : (x as T));

  const [sec, nasdaq, br, rates, espi, recommendations, analystReport] = await Promise.all([
    isUs
      ? inTime(
          'SEC',
          cache
            .read({
              source: 'sec',
              // Kwoty wybieramy po walucie, więc zmiana waluty to inny zapis.
              symbol: `${symbol}|${reportingCurrency}`,
              ttlMs: (c: SecCompany) =>
                reportsTtl(c.revenue?.lastReportEnd ?? c.shares?.asOf ?? null),
              load: loadSec,
            })
            .then((x) => track('SEC', x)),
        )
      : null,
    isUs
      ? inTime(
          'Nasdaq',
          cache
            .read({
              source: 'nasdaq-forecast',
              symbol,
              ttlMs: NASDAQ_TTL_MS,
              notBefore,
              load: () => deps.fetchNasdaq(symbol),
            })
            .then((x) => track('Nasdaq', x)),
        )
      : null,
    brReports && inTime('BiznesRadar', brReports),
    Promise.all(
      [...foreign].map(async (c) => {
        const rate = await cache.read({
          source: 'fx',
          symbol: `${priceCurrency}${c}`,
          ttlMs: FX_TTL_MS,
          load: () => deps.fetchRate(priceCurrency, c),
        });
        return rate.status === 'ok' ? [[c, rate.data] as const] : [];
      }),
    ),
    inTime('ESPI', loadFiled()),
    inTime('Bankier', loadRecommendations()).then(orNull),
    inTime('GPW', loadAnalystReport()).then(orNull),
  ]);
  clearTimeout(timer);

  return {
    status: 'ok',
    fetchedAt: summary.status === 'ok' ? summary.fetchedAt : nowMs,
    collected: assembleCompany({
      symbol,
      yahoo,
      yahooStatus: summaryOk && reports.status !== 'failed' ? 'ok' : 'failed',
      splits,
      fx: Object.fromEntries(rates.flat()),
      sec,
      nasdaq,
      br,
      espi,
      filedReport,
      recommendations,
      analystReport,
      ...(br?.status === 'ok' ? { brDate: isoDay(br.fetchedAt) } : {}),
      pendingSources: [...pending],
      staleSources: [...staleSince].map(([source, since]) => ({ source, since: isoDay(since) })),
    }),
  };
}

/** Starszy zapis Yahoo dostaje dzisiejszy kurs, o ile różnica nie wygląda na split. */
function freshen(yahoo: YahooCompany, quote: Quote, nowMs: number): void {
  const move = quote.price / yahoo.price.value;
  if (quote.currency !== yahoo.price.currency || !(move > 0.5 && move < 2)) return;
  yahoo.price = {
    value: quote.price,
    currency: quote.currency,
    asOf: isoDay(quote.quoteTime ?? nowMs),
  };
  yahoo.marketCap *= move;
  if (yahoo.stats.trailingPe != null) yahoo.stats.trailingPe *= move;
}

export interface SnapshotService {
  /** Bez `waitMs` czeka na wszystkie źródła. */
  get(symbol: string, options?: { waitMs?: number }): Promise<SnapshotResult>;
}

export function createSnapshotService(options: {
  deps: SnapshotDeps;
  cache?: SourceCache;
  now?: () => number;
}): SnapshotService {
  const now = options.now ?? (() => Date.now());
  const cache = options.cache ?? createSourceCache({ now });
  return {
    async get(symbol, { waitMs } = {}) {
      const key = symbol.trim().toUpperCase();
      const result = await collectCompany(key, options.deps, cache, now(), waitMs);
      return result.status === 'ok'
        ? {
            status: 'ok',
            snapshot: toSnapshot(result.collected, isoDay(now()), result.fetchedAt),
          }
        : { status: result.status };
    },
  };
}

export const liveDeps = (cache: SourceCache): SnapshotDeps => ({
  fetchQuote: getLiveQuote,
  fetchChart: (symbol, notBefore) => fetchPriceChart(symbol, { notBefore, cache }),
  fetchSummary: fetchYahooSummary,
  fetchReports: fetchYahooReports,
  fetchRate: (from, to) =>
    fetchCrossRate(from, to, async () => {
      const nbp = await cache.read({
        source: 'nbp',
        symbol: '*',
        ttlMs: FX_TTL_MS,
        load: () => fetchNbpTables(),
      });
      return nbp.status === 'ok' ? nbp.data : null;
    }),
  fetchSecTickers: () => fetchSecTickers(),
  fetchSecCompany: (cik, currency) => fetchSecCompany(cik, currency),
  fetchNasdaq: (symbol) => fetchNasdaqForecast(symbol),
  fetchNasdaqMarket: (symbol) => fetchNasdaqMarket(symbol),
  fetchBr: (symbol, withReports) => fetchBrCompany(symbol, { withReports }),
  fetchMoneyCompanies: () => fetchMoneyCompanies(),
  fetchMoneyReportList: (isin) => fetchMoneyReportList(isin),
  fetchMoneyReport: (url) => fetchMoneyReport(url),
  fetchBrReportList: (symbol) => fetchBrReportList(symbol),
  fetchBrReport: (url) => fetchBrReport(url),
  fetchRecommendations: (slug) => fetchRecommendations(slug),
  fetchLatestRecommendations: () => fetchLatestRecommendations(),
  fetchAnalystReports: () => fetchAnalystReports(),
  fetchForecastTables: (url) => fetchForecastTables(url),
});

let service: SnapshotService | null = null;

/** Leniwy singleton — baza otwiera się przy pierwszym użyciu. */
export function getSnapshotService(): SnapshotService {
  const cache = getSourceCache();
  service ??= createSnapshotService({ cache, deps: liveDeps(cache) });
  return service;
}
