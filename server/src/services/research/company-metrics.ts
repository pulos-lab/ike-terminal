/**
 * Wskaźniki spółki na kafel watchlisty.
 *
 * Zasada: iloraz liczymy sami z kwot sprowadzonych do waluty kursu, a gotowe pola
 * Yahoo służą najwyżej za świadka. Yahoo dzieli kapitalizację w dolarach przez
 * przychody w dolarach tajwańskich i nie widzi w tym nic złego.
 */
import {
  currencyBucket,
  penceFactor,
  type CheckedMetric,
  type QuarterlyResults,
  type ResearchCompany,
} from 'shared';
import { toPriceCurrency } from '../valuation/data-checks.js';
import { sumLastFourQuarters, type CompanySnapshot } from '../valuation/company-snapshot.js';
import { daysBetween, samePeriodEnd, type DatedValue } from '../valuation/sources/source-result.js';
import {
  computeTechnicals,
  hasGap,
  hasRanges,
  sparkline,
  withLiveQuote,
  type PriceChart,
} from './price-chart.js';
import { describeCompanySources, isLoading } from './sources.js';

/** Od tej różnicy między źródłami P/E pokazujemy jako niepewne. */
const PE_TOLERANCE = 0.1;
/** Wzrost kwartalny: różnica w punktach procentowych. */
const GROWTH_TOLERANCE = 0.03;
/** Taka różnica w danych sprzed roku to przeliczenie, a nie zaokrąglenie. */
const RESTATED = 0.005;
const QUARTERS_SHOWN = 16;

export interface LiveQuote {
  source?: string;
  price: number;
  previousClose: number | null;
  /** epoch ms */
  quoteTime?: number | null;
}

export function computeCompanyMetrics(
  symbol: string,
  snapshot: CompanySnapshot,
  chart: PriceChart | null,
  quote: LiveQuote | null,
  today: string,
): Omit<ResearchCompany, 'quoteRefreshAt'> {
  const { data, facts, report } = snapshot;
  const { stats } = facts;
  const priceCurrency = data.price.currency;
  const price = quote?.price ?? data.price.value;
  const major = price * penceFactor(priceCurrency);
  // Komplet danych ma do 12 godzin, kurs jest z teraz: kapitalizację przesuwamy o ruch kursu.
  const marketCap = data.marketCap * (price / data.price.value);

  const money = (v: number | null | undefined, currency = data.reportingCurrency) =>
    v == null ? null : toPriceCurrency(data, v, currency);
  const fresh = (v: DatedValue | null | undefined) =>
    v && (!data.lastReportEnd || samePeriodEnd(v.end, data.lastReportEnd)) ? v.value : null;
  const per = (part: number | null) => (part != null && part > 0 ? marketCap / part : null);
  const isFinancial = data.isFinancial;

  const lastYear = data.annual.at(-1);
  const yearIsLatest =
    lastYear != null && (!data.lastReportEnd || samePeriodEnd(lastYear.end, data.lastReportEnd));
  // Bez wiarygodnych 4 kwartałów wracamy do ostatniego roku i mówimy to wprost.
  const useTtm = snapshot.ttmRevenue != null || yearIsLatest;
  const sales = money(snapshot.ttmRevenue?.value ?? report.use.lastRevenue);

  // Wartości wprost z raportów spółki; starszego raportu nie mieszamy z nowszymi danymi.
  const filed =
    facts.current && fresh({ end: facts.current.end, value: 0 }) != null ? facts.current : null;

  const quarters = facts.quarterlyNetIncome;
  const netIncomeFrom =
    (filed?.netIncome != null
      ? { end: filed.end, value: filed.netIncome, source: filed.source }
      : null) ??
    (['BiznesRadar', 'Yahoo'] as const)
      .map((source) => ({ source, sum: sumLastFourQuarters(quarters[source]) }))
      .flatMap(({ source, sum }) => (sum && fresh(sum) != null ? [{ ...sum, source }] : []))[0] ??
    null;
  const netIncome = money(netIncomeFrom?.value ?? stats.netIncomeTtm);
  const peWitnesses = [
    per(money(stats.netIncomeTtm)),
    // P/E z Yahoo jest z chwili pobrania sprawozdań — sprowadzamy je do bieżącego kursu.
    stats.trailingPe == null ? null : stats.trailingPe * (price / data.price.value),
  ];
  // Yahoo pomija zysk ze sprzedanej części firmy, a raport wlicza go do zysku netto.
  const oneOff = netIncome != null ? money(fresh(facts.discontinuedTtm)) : null;
  const withoutOneOff = oneOff ? checkedPe(per(netIncome! - oneOff), peWitnesses) : null;
  const explained = withoutOneOff?.value != null && !withoutOneOff.range;
  const pe = explained ? { value: per(netIncome) } : checkedPe(per(netIncome), peWitnesses);

  const enterpriseValue = netCashValue();
  function netCashValue(): number | null {
    if (!report.use.netCash) return null;
    const cash = money(facts.cash?.value);
    const debt = money(facts.debt?.value);
    return cash == null || debt == null ? null : marketCap - cash + debt;
  }
  const positive = (v: number | null) => (v != null && v > 0 ? v : null);
  const ev = positive(enterpriseValue);
  const ebitda = positive(money(stats.ebitda));

  const shares = report.use.shares;
  const nextYear = data.estimates[1];
  const nextEps = nextYear ? money(nextYear.eps.avg, nextYear.eps.currency ?? '') : null;
  const thisYear = data.estimates[0];
  // Procent od straty albo zera nic nie znaczy.
  const growth = (now: number | null | undefined, before: number | null | undefined) =>
    now != null && before != null && before > 0 ? now / before - 1 : null;

  const base = data.annual.at(-4);
  const yearRevenue = (y: typeof base) => {
    const values = y?.revenue as Record<string, number> | undefined;
    return values?.SEC ?? values?.BiznesRadar ?? values?.Yahoo ?? null;
  };
  const threeYears =
    base && lastYear && Math.abs(daysBetween(base.end, lastYear.end) - 1096) <= 15
      ? growth(yearRevenue(lastYear), yearRevenue(base))
      : null;

  const yearAgo = shiftYear(today);
  const bars = chart?.bars ?? [];
  const paid = (chart?.dividends ?? []).filter((d) => d.date > yearAgo && d.date <= today);
  // Wypłaty z wykresu są w pensach, a pole `dividendRate` w funtach — wszędzie funty.
  const dividendTtm =
    paid.length > 0
      ? paid.reduce((sum, d) => sum + d.amount, 0) * penceFactor(priceCurrency)
      : null;
  const eps = netIncome != null && shares ? netIncome / shares : null;
  // Wartość księgowa na akcję nie mówi, czy to akcja, czy ADR, ani w jakiej jest
  // walucie — sięgamy po nią tylko, gdy obie wątpliwości odpadają.
  const equity =
    money(filed?.equity ?? fresh(facts.commonEquity)) ??
    (shares && stats.bookValue && data.reportingCurrency === priceCurrency
      ? stats.bookValue * shares
      : null);
  const cashFlowTtm = filed?.freeCashFlow ?? fresh(facts.freeCashFlowTtm);
  // Roczny przepływ tylko, gdy to wciąż najświeższe sprawozdanie.
  const freeCashFlow = cashFlowTtm ?? fresh(facts.freeCashFlow.at(-1));
  const priceDate = quote?.quoteTime
    ? new Date(quote.quoteTime).toISOString().slice(0, 10)
    : data.price.asOf;

  const notes = report.findings
    .filter((f) => f.level === 'block' || f.id === 'source-pending')
    .map((f) => f.message);
  if (pe.range) {
    notes.push(`P/E jest niepewne: źródła podają od ${dec(pe.range[0])}× do ${dec(pe.range[1])}×.`);
  }
  if (pe.value != null && oneOff && Math.abs(oneOff / netIncome!) > PE_TOLERANCE / 2) {
    const amount = (oneOff / 1e6).toLocaleString('pl-PL', { maximumFractionDigits: 1 });
    const other = per(netIncome! - oneOff);
    notes.push(
      `Zysk netto zawiera ${amount} mln ${currencyBucket(priceCurrency)} z działalności zaniechanej, np. ze sprzedaży części firmy.` +
        (other ? ` Bez tego P/E wynosi ${dec(other)}×.` : ''),
    );
  }
  const salesGrowthQuarter = checkedGrowth();
  if (salesGrowthQuarter.range) {
    const [low, high] = salesGrowthQuarter.range.map((x) => `${dec(x * 100)}%`);
    notes.push(`Sales Q/Q jest niepewne: źródła podają od ${low} do ${high}.`);
  }
  if (isFinancial) notes.push('To spółka finansowa, więc nie liczymy EV ani P/FCF.');
  if (!chart) notes.push('Historia kursu chwilowo niedostępna.');
  if (hasGap(bars.filter((b) => b.date >= yearAgo))) {
    notes.push('W historii kursu brakuje części sesji, więc niektóre wskaźniki kursu są puste.');
  } else if (!hasRanges(bars)) {
    notes.push(
      'Yahoo nie ma części ostatnich sesji. Zamknięcia uzupełniliśmy z BiznesRadaru, a ATR i Volatility zostają puste.',
    );
  }

  function checkedGrowth(): CheckedMetric {
    // Raport spółki sam podaje kwartał sprzed roku, już przeliczony po zmianach w firmie.
    const reported = filed?.quarter.revenue;
    if (reported) return { value: growth(reported.value, reported.yearAgo) };
    const rows = facts.quarterlyRevenue.BiznesRadar ?? [];
    const last = rows.at(-1);
    const before = last && rows.find((r) => Math.abs(daysBetween(r.end, last.end) - 365) <= 10);
    const own = fresh(last) == null ? null : growth(last?.value, before?.value);
    const yahoo = stats.salesGrowthQuarter;
    if (own == null || yahoo == null) return { value: yahoo ?? own };
    return Math.abs(own - yahoo) > GROWTH_TOLERANCE
      ? { value: yahoo, range: [Math.min(own, yahoo), Math.max(own, yahoo)] }
      : { value: yahoo };
  }

  function quarterlyResults(): QuarterlyResults | null {
    const all = facts.quarters?.items ?? [];
    const last = all.at(-1);
    if (!last) return null;
    // Ostatnia zmiana ma być tą samą liczbą co Sales Q/Q nad wykresem.
    const reported =
      filed?.quarter.revenue && samePeriodEnd(filed.end, last.end) ? filed.quarter.revenue : null;
    let restated = false;
    const withGrowth = ({ reportedGrowth, ...q }: (typeof all)[number]) => {
      const before = all.find((x) => Math.abs(daysBetween(x.end, q.end) - 365) <= 10);
      const ofBars = growth(q.revenue, before?.revenue);
      const revenueGrowth =
        q.end === last.end && reported
          ? growth(reported.value, reported.yearAgo)
          : reportedGrowth === undefined
            ? ofBars
            : reportedGrowth;
      if (revenueGrowth != null && ofBars != null) {
        restated ||= Math.abs((1 + revenueGrowth) / (1 + ofBars) - 1) > RESTATED;
      }
      return { ...q, revenueGrowth };
    };
    const items = all.slice(-QUARTERS_SHOWN).map(withGrowth);
    return { yearEnd: lastYear?.end ?? last.end, restated, items };
  }

  function ofSales(part: number | null | undefined): number | null {
    return part != null && filed?.revenue && filed.revenue > 0 ? part / filed.revenue : null;
  }

  /** Zysk z 4 kwartałów do średniego kapitału z początku i końca tego okresu. */
  function reportedRoe(): number | null {
    if (filed?.netIncome == null || filed.equity == null || filed.equityYearAgo == null)
      return null;
    const average = (filed.equity + filed.equityYearAgo) / 2;
    return average > 0 ? filed.netIncome / average : null;
  }

  return {
    symbol,
    name: snapshot.name,
    priceCurrency,
    currency: currencyBucket(priceCurrency),
    reportingCurrency: data.reportingCurrency,
    price,
    dayChange: quote?.previousClose ? quote.price / quote.previousClose - 1 : null,
    priceDate,
    isFinancial,
    valuation: {
      marketCap,
      enterpriseValue,
      pe,
      forwardPe: nextEps != null && nextEps > 0 ? major / nextEps : null,
      // Bez prognoz nie wiadomo, z jakiego wzrostu Yahoo go policzyło (Sevenet: 0,13).
      peg: data.estimates.length > 0 && !facts.estimatesFromBroker ? positive(stats.peg) : null,
      ps: per(sales),
      pb: per(equity),
      pFcf: isFinancial ? null : per(money(freeCashFlow)),
      evEbitda: ev && ebitda ? ev / ebitda : null,
      evSales: ev && sales ? ev / sales : null,
    },
    results: {
      sales,
      salesPeriod: useTtm ? 'TTM' : (lastYear?.end ?? 'TTM'),
      netIncome,
      eps,
      epsNextQuarter: stats.epsNextQuarter
        ? money(stats.epsNextQuarter.value, stats.epsNextQuarter.currency ?? '')
        : null,
      epsGrowthThisYear: growth(thisYear?.eps.avg, thisYear?.eps.yearAgo),
      epsGrowthNextYear: growth(nextYear?.eps.avg, thisYear?.eps.avg),
      salesGrowthQuarter,
      epsGrowthQuarter: filed?.quarter.eps
        ? growth(filed.quarter.eps.value, filed.quarter.eps.yearAgo)
        : stats.epsGrowthQuarter,
      salesGrowth3Y: threeYears == null ? null : (1 + threeYears) ** (1 / 3) - 1,
      epsSurprise: stats.epsSurprise,
      nextEarnings: stats.nextEarnings && stats.nextEarnings >= today ? stats.nextEarnings : null,
    },
    profitability: {
      grossMargin: isFinancial ? null : (ofSales(filed?.grossProfit) ?? stats.grossMargin),
      operatingMargin: ofSales(filed?.operatingIncome) ?? stats.operatingMargin,
      profitMargin: ofSales(filed?.netIncome) ?? stats.profitMargin,
      roe: reportedRoe() ?? stats.roe,
      currentRatio: filed?.currentRatio ?? stats.currentRatio,
      quickRatio: stats.quickRatio,
      debtToEquity: stats.debtToEquity,
    },
    shares: {
      dividend: stats.dividend,
      dividendTtm,
      exDate: stats.dividend || dividendTtm ? stats.exDate : null,
      payout: dividendTtm != null && eps != null && eps > 0 ? dividendTtm / eps : null,
      outstanding: report.use.sharesFrom?.outstanding ?? null,
      // Dla ADR-ów Yahoo liczy free float w zwykłych akcjach — wychodzi więcej niż wszystkich.
      float: stats.float != null && shares && stats.float <= shares * 1.02 ? stats.float : null,
      insiders: stats.insiders,
      institutions: stats.institutions,
      shortFloat: stats.shortFloat,
      shortRatio:
        stats.sharesShort && stats.averageVolume ? stats.sharesShort / stats.averageVolume : null,
    },
    trading: {
      high52: stats.high52,
      low52: stats.low52,
      ...computeTechnicals(bars, price),
      beta: stats.beta,
      averageVolume: stats.averageVolume,
    },
    spark: sparkline(chart ? withLiveQuote(chart, quote) : [], yearAgo),
    quarterly: quarterlyResults(),
    recommendations: facts.recommendations,
    brokerForecast: facts.brokerForecast,
    notes,
    loading: isLoading(snapshot),
    sources: describeCompanySources(snapshot, {
      price: { source: quote?.source ?? 'Yahoo Finance', date: priceDate },
      chart,
      netIncome: netIncomeFrom,
      filed,
      yearlyCashFlow: !isFinancial && cashFlowTtm == null && freeCashFlow != null,
    }),
  };
}

/**
 * P/E jest pewne, gdy potwierdza je choć jeden świadek. `value: null` przy
 * stracie, nawet jeśli Yahoo podaje dodatnie P/E.
 */
function checkedPe(value: number | null, witnesses: (number | null)[]): CheckedMetric {
  const others = witnesses.filter((w): w is number => w != null && w > 0);
  if (value == null || others.length === 0) return { value };
  if (others.some((w) => Math.abs(w / value - 1) <= PE_TOLERANCE)) return { value };
  const all = [value, ...others];
  return { value, range: [Math.min(...all), Math.max(...all)] };
}

const dec = (x: number) => x.toFixed(1).replace('.', ',').replace('-', '−');

function shiftYear(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() - 1);
  return d.toISOString().slice(0, 10);
}
