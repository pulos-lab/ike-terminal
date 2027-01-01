/**
 * Arkusz wyceny: sprawdzony komplet danych spółki → wartości znane, prognozy
 * analityków i propozycje założeń. Wszystkie kwoty wychodzą stąd w walucie kursu,
 * więc ekran niczego już nie przelicza.
 */
import {
  addYears,
  currencyBucket,
  afterTax,
  marginFromEps,
  penceFactor,
  type ForecastRow,
  type Triple,
  type ValuationResponse,
  type ValuationSheet,
} from 'shared';
import { toPriceCurrency, type EstimateRange } from '../valuation/data-checks.js';
import type { CompanySnapshot } from '../valuation/company-snapshot.js';
import { daysBetween, samePeriodEnd } from '../valuation/sources/source-result.js';
import type { LiveQuote } from './company-metrics.js';
import { describeSheetSources, isLoading, pickRevenue, targetsOf } from './sources.js';

type Maybe = number | null;

const YEARS = 5;
const YEAR_DAYS = 365.25;
/** Powyżej tego P/E zakładanie, że rynek zapłaci tyle samo za kilka lat, to życzenie. */
const MAX_EXIT_PE = 25;
const MAX_TREND_GROWTH = 0.15;
const TREND_STEP = 0.05;
/** Skok marży między dwoma zyskownymi latami: zwykle cykl, nie nowy poziom. */
const CYCLE_SWING = 0.25;
/** Stawki spoza tego zakresu to skutek odpisów i strat, nie podatek na przyszłość. */
const MAX_TAX_RATE = 0.5;
const POLISH_CIT = 0.19;
/**
 * Średnia poniżej tego progu to zwykle rozliczenie dawnych strat, a nie podatek na lata.
 * Chyba że niska stawka powtarza się od lat: CD Projekt korzysta z ulgi IP Box.
 */
const LOW_TAX_RATE = 0.15;
const STEADY_TAX_YEARS = 4;
const MIN_ANALYSTS = 3;

const QUANTILES = ['low', 'avg', 'high'] as const;
const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x));
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
/** Do 0,1 punktu procentowego: tyle widać w polu, więc tyle liczymy. */
const permille = (x: number) => Math.round(x * 1000) / 1000;
const roundPe = (x: number) => (x < 10 ? Math.round(x * 2) / 2 : Math.round(x));
const growthOf = (now: Maybe | undefined, before: Maybe | undefined): Maybe =>
  now != null && before != null && before > 0 && now > 0 ? now / before - 1 : null;
const triple = <T>(fn: (i: 0 | 1 | 2) => T): Triple<T> => [fn(0), fn(1), fn(2)];
const EMPTY: Triple = [null, null, null];

export function buildValuationSheet(
  symbol: string,
  snapshot: CompanySnapshot,
  quote: Pick<LiveQuote, 'price' | 'quoteTime' | 'source'> | null,
  today: string,
): Omit<ValuationResponse, 'saved' | 'quoteRefreshAt'> {
  return {
    symbol,
    loading: isLoading(snapshot),
    name: snapshot.name || symbol,
    findings: snapshot.report.findings.map(({ level, message }) => ({
      level,
      message: message.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, '$3.$2.$1'),
    })),
    sources: describeSheetSources(snapshot, quote?.source ?? 'Yahoo Finance'),
    companyReport: snapshot.facts.companyReport,
    sheet: snapshot.report.status === 'blocked' ? null : sheetOf(snapshot, quote, today),
  };
}

function sheetOf(
  snapshot: CompanySnapshot,
  quote: Pick<LiveQuote, 'price' | 'quoteTime' | 'source'> | null,
  today: string,
): ValuationSheet | null {
  const { data, facts, report } = snapshot;
  const money = (v: number, currency: string | null = data.reportingCurrency) =>
    toPriceCurrency(data, v, currency);
  const lastYear = data.annual.at(-1);
  const lastRevenue = report.use.lastRevenue == null ? null : money(report.use.lastRevenue);
  const shares = report.use.shares;
  if (!lastYear || lastRevenue == null || shares == null) return null;

  const price = (quote?.price ?? data.price.value) * penceFactor(data.price.currency);
  const marketCap = price * shares;
  const isFinancial = data.isFinancial === true;

  // --- Historia -----------------------------------------------------------
  const history = data.annual.map((year, i) => {
    const raw =
      i === data.annual.length - 1 ? report.use.lastRevenue : (pickRevenue(year.revenue) ?? null);
    const revenue = raw == null ? null : money(raw);
    // Marża z jednego źródła: zysk BiznesRadaru dzielimy przez jego przychody.
    const base = year.revenue.BiznesRadar ?? year.revenue.Yahoo ?? raw;
    return {
      end: year.end,
      revenue,
      growth: null as Maybe,
      operatingMargin:
        year.operatingIncome != null && base != null && base > 0
          ? year.operatingIncome / base
          : null,
    };
  });
  history.forEach((year, i) => {
    const before = history[i - 1];
    if (before && Math.abs(daysBetween(before.end, year.end) - 365) <= 15) {
      year.growth = growthOf(year.revenue, before.revenue);
    }
  });
  const margins = history.flatMap((y) => (y.operatingMargin == null ? [] : [y.operatingMargin]));
  const salesGrowth = trendOf(history);

  const ttmValue = snapshot.ttmRevenue ? money(snapshot.ttmRevenue.value) : null;
  const ttm =
    snapshot.ttmRevenue && ttmValue != null
      ? {
          end: snapshot.ttmRevenue.end,
          revenue: ttmValue,
          growth: growthOf(ttmValue, lastRevenue),
        }
      : null;

  // --- Prognozy -----------------------------------------------------------
  const inPriceCurrency = (range: EstimateRange): Triple<number> | null => {
    const values = QUANTILES.map((q) => money(range[q], range.currency));
    return values.some((v) => v == null) ? null : (values as Triple<number>);
  };
  const forecast = (
    pick: 'revenue' | 'eps',
    base: (first: EstimateRange) => Maybe,
  ): (ForecastRow & { yearAgo: Maybe })[] => {
    const rows: (ForecastRow & { yearAgo: Maybe })[] = [];
    for (const [i, estimate] of data.estimates.entries()) {
      const values = inPriceCurrency(estimate[pick]);
      // Bez pierwszego roku drugi nie miałby do czego się odnieść.
      if (!values) break;
      const yearAgo = i === 0 ? base(estimate[pick]) : null;
      rows.push({
        end: estimate.end,
        values,
        growth: triple((q) => growthOf(values[q], i === 0 ? yearAgo : rows[i - 1].values[q])),
        analysts: estimate[pick].analysts,
        yearAgo,
      });
    }
    return rows;
  };
  const broker = facts.brokerForecast;
  const brokerYear = (end: string) => {
    const year = broker?.years.find((y) => samePeriodEnd(y.end, end));
    const [sales, income] = [year && money(year.revenue), year && money(year.netIncome)];
    return sales != null && income != null ? { revenue: sales, eps: income / shares! } : null;
  };
  /** Obok średniej z Yahoo; gdy innych prognoz nie ma, byłoby to powtórzenie. */
  const besideYahoo = (end: string, what: 'revenue' | 'eps') =>
    facts.estimatesFromBroker ? null : (brokerYear(end)?.[what] ?? null);
  const revenue = forecast('revenue', () => lastRevenue).map((row) => ({
    ...row,
    broker: besideYahoo(row.end, 'revenue'),
  }));
  const outlook = (end: string) => facts.epsOutlook.find((f) => samePeriodEnd(f.end, end));
  const eps = forecast('eps', (first) =>
    first.yearAgo == null ? null : money(first.yearAgo, first.currency),
  ).map((row) => {
    const second = outlook(row.end);
    return {
      ...row,
      nasdaq: second ? money(second.avg, second.currency) : null,
      broker: besideYahoo(row.end, 'eps'),
    };
  });

  const firstYearEnd = data.estimates[0]?.end ?? addYears(lastYear.end, 1);
  const thirdYearEnd = addYears(firstYearEnd, 2);
  const third = outlook(thirdYearEnd);
  const beforeThird = outlook(addYears(firstYearEnd, 1));
  const thirdValues = third && QUANTILES.map((q) => money(third[q], third.currency));
  // Dom maklerski do domu maklerskiego, tak jak niżej Nasdaq do Nasdaqa.
  const brokerThird = brokerYear(thirdYearEnd);
  const brokerSecond = brokerYear(addYears(firstYearEnd, 1));
  const fromBroker = (what: 'revenue' | 'eps'): ForecastRow | null => {
    if (!brokerThird) return null;
    const value = brokerThird[what];
    return {
      end: thirdYearEnd,
      values: [value, value, value],
      growth: triple(() => growthOf(value, brokerSecond?.[what])),
      analysts: 1,
    };
  };
  const revenueThirdYear = fromBroker('revenue');
  const brokerEps = fromBroker('eps');
  const epsThirdYear: ValuationSheet['forecasts']['epsThirdYear'] =
    third && thirdValues && thirdValues.every((v) => v != null)
      ? {
          from: 'nasdaq',
          end: thirdYearEnd,
          values: thirdValues as Triple<number>,
          // Nasdaq do Nasdaqa: Yahoo potrafi liczyć EPS według innej definicji.
          growth: triple((q) => growthOf(third[QUANTILES[q]], beforeThird?.[QUANTILES[q]])),
          analysts: third.analysts,
        }
      : brokerEps && { ...brokerEps, from: 'broker' };

  // --- Propozycje ---------------------------------------------------------
  const taxRates = facts.taxRates
    .map((t) => t.value)
    .filter((rate) => rate >= 0 && rate <= MAX_TAX_RATE);
  const averageTax = taxRates.length > 0 ? permille(mean(taxRates)) : null;
  const isPolish = data.symbol.endsWith('.WA') && data.reportingCurrency === 'PLN';
  const oneOffTax =
    isPolish &&
    averageTax != null &&
    averageTax < LOW_TAX_RATE &&
    taxRates.length < STEADY_TAX_YEARS;
  const taxRate = oneOffTax ? POLISH_CIT : averageTax;

  const [first, second] = revenue;
  const growth1: Triple = first
    ? triple((q) => permille(first.values[q] / lastRevenue - 1))
    : EMPTY;
  const growth2: Triple =
    first && second
      ? triple((q) =>
          first.values[q] > 0 ? permille(second.values[q] / first.values[q] - 1) : null,
        )
      : EMPTY;
  const trendParts = [salesGrowth?.value, second?.growth[1]].filter((x) => x != null) as number[];
  const trendBase =
    trendParts.length > 0
      ? Math.round(clamp(mean(trendParts), 0, MAX_TREND_GROWTH) * 100) / 100
      : null;
  const trend: Triple =
    trendBase == null ? EMPTY : triple((i) => permille(trendBase + (i - 1) * TREND_STEP));

  const thirdGrowth = revenueThirdYear?.growth[1];
  const growth3: Triple =
    thirdGrowth == null ? trend : triple((i) => permille(thirdGrowth + (i - 1) * TREND_STEP));

  const analystMargins = marginsFromEps();
  const analystMargin = analystMargins[1];
  const [beforeLast, last] = history.slice(-2).map((y) => y.operatingMargin);
  const cyclical =
    beforeLast != null &&
    last != null &&
    beforeLast > 0 &&
    last > 0 &&
    Math.abs(last - beforeLast) > CYCLE_SWING;
  const openEnded =
    analystMargin == null || analystMargin <= 0 || !(lastYear.netIncome! > 0) || cyclical;

  const margin = openEnded ? EMPTY : analystMargins;

  const firstNetIncome = triple((i) => {
    const [g, m] = [growth1[i], analystMargins[i]];
    return g == null || m == null ? null : afterTax(lastRevenue * (1 + g) * m, taxRate);
  });
  const baseIncome = firstNetIncome[1];
  const exitPeBase =
    openEnded || baseIncome == null || baseIncome <= 0
      ? null
      : Math.min(MAX_EXIT_PE, marketCap / baseIncome);
  const cash = cashReturns();

  function marginInYear(year: 0 | 1): Triple | null {
    const [e, r] = [eps[year], revenue[year]];
    if (!e || !r || taxRate == null || !samePeriodEnd(e.end, r.end)) return null;
    return triple((q) =>
      marginFromEps({ eps: e.values[q], shares: shares!, taxRate, revenue: r.values[q] }),
    );
  }

  function marginsFromEps(): Triple {
    const margin = marginInYear(0);
    const base = margin?.[1];
    if (!margin || base == null) return EMPTY;
    // Jeden analityk ma minimum równe maksimum, więc rozstęp zakładamy sami.
    const [low, high] =
      eps[0].analysts < MIN_ANALYSTS
        ? [base - Math.abs(base) * 0.1, base + Math.abs(base) * 0.1]
        : [Math.min(base, margin[0] ?? base), Math.max(base, margin[2] ?? base)];
    return [permille(low), permille(base), permille(high)];
  }

  /** Ile z zysku trafia do akcjonariuszy: wolne przepływy, a w banku dywidenda. */
  function cashReturns(): {
    hint: ValuationSheet['hints']['cashYield'];
    suggested: Triple;
  } {
    const lastIncome = lastYear!.netIncome == null ? null : money(lastYear!.netIncome);
    let share: Maybe;
    let lastYield: Maybe;
    if (isFinancial) {
      // Przepływy banku i brokera obejmują pieniądze klientów.
      const paid = facts.stats.dividend == null ? null : facts.stats.dividend * shares!;
      lastYield = paid == null ? null : paid / marketCap;
      share = paid != null && lastIncome != null && lastIncome > 0 ? paid / lastIncome : null;
    } else {
      const flows = facts.freeCashFlow.flatMap((flow) => {
        const income = data.annual.find((y) => samePeriodEnd(y.end, flow.end))?.netIncome;
        return income == null ? [] : [{ flow: flow.value, income }];
      });
      const income = flows.reduce((sum, f) => sum + f.income, 0);
      share = income > 0 ? flows.reduce((sum, f) => sum + f.flow, 0) / income : null;
      const latest = facts.freeCashFlow.at(-1);
      const value = latest && samePeriodEnd(latest.end, lastYear!.end) ? money(latest.value) : null;
      lastYield = value == null ? null : value / marketCap;
    }
    const flat = lastYield == null ? null : permille(Math.max(0, lastYield));
    return {
      hint: lastYield == null ? null : { value: lastYield, from: isFinancial ? 'dividend' : 'fcf' },
      suggested: triple((i) => {
        const income = firstNetIncome[i];
        return openEnded || share == null || income == null
          ? flat
          : permille((Math.max(0, income) * clamp(share, 0, 1)) / marketCap);
      }),
    };
  }

  const cashAmount = facts.cash && money(facts.cash.value);
  const debtAmount = facts.debt && money(facts.debt.value);
  const target = facts.priceTarget;
  const brokers =
    currencyBucket(data.price.currency) === 'PLN' ? targetsOf(facts.recommendations) : [];
  const brokerTargets = brokers.map((b) => b.target);

  return {
    currency: currencyBucket(data.price.currency),
    priceCurrency: data.price.currency,
    priceDate: quote?.quoteTime
      ? new Date(quote.quoteTime).toISOString().slice(0, 10)
      : data.price.asOf,
    firstYearEnd,
    yearsToFirstYearEnd: daysBetween(today, firstYearEnd) / YEAR_DAYS,
    lastRevenue,
    known: {
      price,
      shares,
      taxRate,
      netCash:
        report.use.netCash && cashAmount != null && debtAmount != null
          ? cashAmount - debtAmount
          : // Pieniędzy klientów nie doliczamy; nieznanego długu nie wolno przemilczeć.
            isFinancial
            ? 0
            : null,
    },
    suggested: {
      growth1,
      growth2,
      growth3,
      margin1: margin,
      margin2: margin,
      margin3: margin,
      margin,
      laterGrowth: trend,
      exitPe: exitPeBase == null ? EMPTY : triple((i) => roundPe(exitPeBase * [0.75, 1, 1.25][i])),
      cashYield: cash.suggested,
      years: YEARS,
    },
    history,
    ttm,
    forecasts: {
      revenue: revenue.map(({ yearAgo: _yearAgo, ...row }) => row),
      eps,
      revenueThirdYear,
      epsThirdYear,
      broker: broker && {
        name: broker.broker,
        date: broker.date,
        url: broker.url,
        only: facts.estimatesFromBroker,
      },
      priceTarget: target
        ? {
            values: triple((i) => target[QUANTILES[i]] * penceFactor(data.price.currency)),
            analysts: target.analysts,
            // Daty są z tego samego źródła tylko dla spółek z USA.
            latest: isPolish ? null : (facts.recommendations?.items[0]?.date ?? null),
          }
        : null,
      brokerTarget:
        brokers.length > 0
          ? {
              values: [Math.min(...brokerTargets), mean(brokerTargets), Math.max(...brokerTargets)],
              brokers: brokers.length,
              latest: brokers[0].date,
              items: brokers,
            }
          : null,
    },
    hints: {
      analystMargins: [analystMargin, marginInYear(1)?.[1] ?? null],
      marginRange: margins.length > 0 ? [Math.min(...margins), Math.max(...margins)] : null,
      salesGrowth,
      cashYield: cash.hint,
      dilution: report.use.sharesFrom?.dilution ?? null,
      openEnded,
      replacedTaxRate: oneOffTax ? averageTax : null,
      isFinancial,
    },
  };
}

/** SEC to dokument spółki, BiznesRadar polskie źródło, Yahoo na końcu. */
/** Średnioroczny wzrost z ostatnich 3 lat, a przy krótszej historii z tylu, ile jest. */
function trendOf(history: ValuationSheet['history']): ValuationSheet['hints']['salesGrowth'] {
  const last = history.at(-1);
  for (const years of [3, 2, 1]) {
    const base = history.at(-1 - years);
    if (!last?.revenue || !base?.revenue || !(base.revenue > 0)) continue;
    if (Math.abs(daysBetween(base.end, last.end) - years * YEAR_DAYS) > 15) continue;
    return { value: (last.revenue / base.revenue) ** (1 / years) - 1, years };
  }
  return null;
}
