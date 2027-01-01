/**
 * Raporty złożone w SEC (XBRL companyfacts): przychody, liczba akcji
 * z rozwodnieniem i zapasowe sprawozdania. Wszystko z JEDNEGO żądania na spółkę.
 *
 * Dla przychodów to niezależne potwierdzenie Yahoo i jedyne darmowe źródło, które
 * pokazuje dane przeliczone wstecz: ten sam okres występuje w kolejnych raportach
 * z różnymi kwotami.
 */
import { secUserAgent } from '../../sec-ratio-resolver.js';
import { createPacer } from '../pacer.js';
import {
  daysBetween,
  finite,
  type DatedValue,
  type QuarterFigures,
  type SourceResult,
} from './source-result.js';

const TICKERS_URL = 'https://www.sec.gov/files/company_tickers.json';
const FACTS_URL = 'https://data.sec.gov/api/xbrl/companyfacts';
const FETCH_TIMEOUT_MS = 20_000;
/** SEC odcina adres na 10 minut po przekroczeniu limitu; pytanie w tym czasie przedłuża karę. */
const PAUSE_MS = 15 * 60_000;
const paced = createPacer(250);
let pausedUntil = 0;

/**
 * Od najszerszego pojęcia: `Revenues` obejmuje też przychody spoza umów
 * z klientami. Kolejność jest stała — dobieranie pojęcia tak, żeby zgadzało się
 * z innym źródłem, odebrałoby SEC rolę niezależnego świadka.
 */
const REVENUE_CONCEPTS = [
  ['us-gaap', 'Revenues'],
  ['us-gaap', 'RevenueFromContractWithCustomerExcludingAssessedTax'],
  ['us-gaap', 'RevenueFromContractWithCustomerIncludingAssessedTax'],
  ['ifrs-full', 'Revenue'],
  ['ifrs-full', 'RevenueFromContractsWithCustomers'],
] as const;

const PERIODIC_FORM = /^(10-K|10-Q|20-F|40-F|6-K|10-KT)/;
const ANNUAL_DAYS = [350, 380] as const;

interface SecFact {
  start: string;
  end: string;
  value: number;
  filed: string;
}

export interface SecRevenue {
  annual: DatedValue[];
  /** Kwoty za ten sam okres z kolejnych raportów; `null`, gdy spółka nie składa kwartalnych. */
  reportedPeriods: { end: string; values: number[] }[] | null;
  lastReportEnd: string;
  /**
   * Przychody od początku bieżącego roku i za ten sam okres rok wcześniej, w wersji
   * z czasu raportu rocznego (patrz `beforeYearReport`).
   */
  yearToDate: { end: string; value: number; yearAgo: number } | null;
}

export function parseSecRevenue(json: any, currency: string): SecRevenue | null {
  const candidates = REVENUE_CONCEPTS.flatMap(([taxonomy, concept]) => {
    const rows = json?.facts?.[taxonomy]?.[concept]?.units?.[currency];
    if (!Array.isArray(rows)) return [];
    const facts = rows.flatMap((x: any): SecFact[] => {
      const value = finite(x?.val);
      return value != null && x.start && x.end && PERIODIC_FORM.test(x.form ?? '')
        ? [{ start: x.start, end: x.end, value, filed: x.filed ?? '' }]
        : [];
    });
    const annualEnd = facts.filter(isAnnual).reduce((max, f) => (f.end > max ? f.end : max), '');
    return annualEnd ? [{ facts, annualEnd }] : [];
  });
  if (candidates.length === 0) return null;
  // Porzucone pojęcie kończy się lata temu — liczą się tylko te z najnowszym rokiem.
  const newest = candidates.reduce((max, c) => (c.annualEnd > max ? c.annualEnd : max), '');
  const { facts } = candidates.find((c) => c.annualEnd === newest)!;

  const byPeriod = new Map<string, SecFact[]>();
  for (const f of facts) {
    const key = `${f.start}|${f.end}`;
    byPeriod.set(key, [...(byPeriod.get(key) ?? []), f]);
  }
  // Rok w kwocie z PIERWSZEGO raportu dałby bazę sprzed przekształcenia — bierzemy najnowszą.
  const latest = (list: SecFact[]) => list.reduce((a, b) => (b.filed >= a.filed ? b : a));

  const annual = [...byPeriod.values()]
    .map(latest)
    .filter(isAnnual)
    .sort((a, b) => a.end.localeCompare(b.end))
    .map((f) => ({ end: f.end, value: f.value }));

  const hasInterim = facts.some((f) => f.end > newest || (!isAnnual(f) && inLastYear(f, newest)));
  const reportedPeriods = hasInterim
    ? [...byPeriod.values()]
        .map((list) => ({
          end: list[0].end,
          values: [...new Set(list.map((f) => f.value))].sort((a, b) => a - b),
        }))
        .filter((p) => p.values.length > 1)
        .sort((a, b) => a.end.localeCompare(b.end))
    : null;

  return {
    annual,
    reportedPeriods,
    lastReportEnd: facts.reduce((max, f) => (f.end > max ? f.end : max), ''),
    yearToDate: yearToDate(),
  };

  function yearToDate(): SecRevenue['yearToDate'] {
    const periods = [...byPeriod.values()].map(latest);
    const current = periods
      .filter((f) => Math.abs(daysBetween(newest, f.start) - 1) <= 7 && f.end > newest)
      .sort((a, b) => a.end.localeCompare(b.end))
      .at(-1);
    if (!current) return null;
    const length = daysBetween(current.start, current.end);
    const year = periods.find((f) => isAnnual(f) && f.end === newest);
    const previous = beforeYearReport(
      facts.filter(
        (f) =>
          Math.abs(daysBetween(f.end, current.end) - 364) <= 10 &&
          Math.abs(daysBetween(f.start, f.end) - length) <= 10,
      ),
      year?.filed,
      facts.filter((f) => isAnnual(f) && year != null && isYearBefore(f, year)),
    );
    return previous ? { end: current.end, value: current.value, yearAgo: previous.value } : null;
  }
}

/**
 * Od roku odejmujemy zeszłoroczny okres w tej wersji, z której ten rok powstał.
 * Po sprzedaży części firmy nowy raport podaje go bez niej, a rok dalej ją zawiera —
 * różnica trafiłaby do ostatnich 4 kwartałów.
 *
 * Gdy sprzedaż była przed samym raportem rocznym, rok już jej nie zawiera, a kwartały
 * bez niej podaje dopiero następny raport. Poznajemy to po tym, że raport roczny
 * przeliczył też poprzedni rok (`yearsBefore` = wszystkie wersje tego roku).
 */
function beforeYearReport<T extends { filed: string; value: number }>(
  versions: T[],
  yearFiled = '',
  yearsBefore: T[] = [],
): T | null {
  const oldest = yearsBefore.reduce<T | null>((a, b) => (!a || b.filed < a.filed ? b : a), null);
  const inYearReport = yearsBefore.find((f) => f.filed === yearFiled);
  const restated =
    oldest != null &&
    inYearReport != null &&
    Math.abs(inYearReport.value - oldest.value) > Math.abs(oldest.value) * 0.005;
  if (restated)
    return versions.reduce<T | null>((a, b) => (!a || b.filed >= a.filed ? b : a), null);
  const known = versions.filter((f) => f.filed <= yearFiled);
  const pool = known.length > 0 ? known : versions;
  return pool.reduce<T | null>((a, b) => (!a || b.filed >= a.filed ? b : a), null);
}

const isYearBefore = (f: { end: string }, year: { end: string }): boolean =>
  Math.abs(daysBetween(f.end, year.end) - 364) <= 10;

function isAnnual(f: SecFact): boolean {
  const days = daysBetween(f.start, f.end);
  return days >= ANNUAL_DAYS[0] && days <= ANNUAL_DAYS[1];
}

function inLastYear(f: SecFact, yearEnd: string): boolean {
  const age = daysBetween(f.end, yearEnd);
  return age >= 0 && age < 365;
}

export interface SecShares {
  /** Akcje w obrocie, bez rozwodnienia. */
  outstanding: number;
  asOf: string;
  /**
   * Akcje z opcji, warrantów, przyznanych akcji pracowniczych i obligacji
   * zamiennych, policzone przez spółkę jako „diluted − basic”. Przy stracie zero.
   */
  dilution: number;
  /** Przy stracie: papiery, których raport nie doliczył, bo zmniejszałyby stratę na akcję. */
  excluded: number | null;
}

type Concepts = readonly (readonly [taxonomy: string, concept: string])[];
const COVER: Concepts = [['dei', 'EntityCommonStockSharesOutstanding']];
const BALANCE_SHARES: Concepts = [
  ['us-gaap', 'CommonStockSharesOutstanding'],
  ['ifrs-full', 'NumberOfSharesOutstanding'],
];
const BASIC: Concepts = [
  ['us-gaap', 'WeightedAverageNumberOfSharesOutstandingBasic'],
  ['us-gaap', 'WeightedAverageNumberOfShareOutstandingBasicAndDiluted'],
  ['ifrs-full', 'WeightedAverageShares'],
];
const DILUTED: Concepts = [
  ['us-gaap', 'WeightedAverageNumberOfDilutedSharesOutstanding'],
  ['us-gaap', 'WeightedAverageNumberOfShareOutstandingBasicAndDiluted'],
  ['ifrs-full', 'AdjustedWeightedAverageShares'],
];
const EXCLUDED: Concepts = [
  ['us-gaap', 'AntidilutiveSecuritiesExcludedFromComputationOfEarningsPerShareAmount'],
];

interface Fact extends DatedValue {
  start: string | null;
  filed: string;
}

function factsOf(json: any, concepts: Concepts, unit: string): Fact[][] {
  return concepts.map(([taxonomy, concept]) => {
    const rows = json?.facts?.[taxonomy]?.[concept]?.units?.[unit];
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((x: any): Fact[] => {
      const value = finite(x?.val);
      return value != null && x.end && PERIODIC_FORM.test(x.form ?? '')
        ? [{ start: x.start ?? null, end: x.end, value, filed: x.filed ?? '' }]
        : [];
    });
  });
}

/** Najświeższa wartość; przy tym samym końcu okresu kwartał przed rokiem, nowszy raport przed starszym. */
function newestFact(lists: Fact[][]): Fact | null {
  return lists.flat().reduce<Fact | null>((best, f) => {
    if (!best || f.end !== best.end) return !best || f.end > best.end ? f : best;
    if (f.start !== best.start) return (f.start ?? '') > (best.start ?? '') ? f : best;
    return f.filed > best.filed ? f : best;
  }, null);
}

export function parseSecShares(json: any): SecShares | null {
  const newest = (concepts: Concepts) => {
    const f = newestFact(factsOf(json, concepts, 'shares'));
    return f && f.value > 0 ? f : null;
  };
  const basic = newest(BASIC);
  const diluted = newest(DILUTED);
  // Od najdokładniejszej: okładka raportu, bilans, średnia z kwartału. Spółki z kilkoma
  // klasami akcji nie mają pierwszej albo mają ją sprzed lat.
  const counts = [newest(COVER), newest(BALANCE_SHARES), basic].filter((f) => f != null);
  const last = counts.reduce((max, f) => (f.end > max ? f.end : max), '');
  const outstanding = counts.find((f) => daysBetween(f.end, last) <= 120);
  if (!outstanding) return null;
  const samePeriod = basic && diluted && basic.end === diluted.end && basic.start === diluted.start;
  const fresh = samePeriod && Math.abs(daysBetween(basic.end, outstanding.end)) <= 400;
  const dilution = fresh ? Math.max(0, diluted.value - basic.value) : 0;
  const excluded = newest(EXCLUDED);
  return {
    outstanding: outstanding.value,
    asOf: outstanding.end,
    dilution,
    excluded: dilution === 0 && fresh && excluded?.end === basic.end ? excluded.value : null,
  };
}

const INCOME = {
  operatingIncome: [
    ['us-gaap', 'OperatingIncomeLoss'],
    ['ifrs-full', 'ProfitLossFromOperatingActivities'],
  ],
  netIncome: [
    ['us-gaap', 'NetIncomeLossAvailableToCommonStockholdersBasic'],
    ['us-gaap', 'NetIncomeLoss'],
    ['ifrs-full', 'ProfitLossAttributableToOwnersOfParent'],
  ],
  tax: [
    ['us-gaap', 'IncomeTaxExpenseBenefit'],
    ['ifrs-full', 'IncomeTaxExpenseContinuingOperations'],
  ],
  beforeTax: [
    [
      'us-gaap',
      'IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest',
    ],
    ['ifrs-full', 'ProfitLossBeforeTax'],
  ],
  operatingCash: [
    ['us-gaap', 'NetCashProvidedByUsedInOperatingActivities'],
    ['ifrs-full', 'CashFlowsFromUsedInOperatingActivities'],
  ],
  investment: [
    ['us-gaap', 'PaymentsToAcquirePropertyPlantAndEquipment'],
    ['us-gaap', 'PaymentsToAcquireProductiveAssets'],
  ],
} satisfies Record<string, Concepts>;

export interface SecStatements {
  annual: {
    end: string;
    operatingIncome: number | null;
    netIncome: number | null;
    freeCashFlow: number | null;
    taxRate: number | null;
  }[];
  cash: DatedValue | null;
  debt: DatedValue | null;
}

/** Zapas na wypadek, gdy Yahoo nie poda sprawozdania. */
export function parseSecStatements(json: any, currency: string, years: string[]): SecStatements {
  const yearly = (concepts: Concepts, end: string): number | null => {
    for (const facts of factsOf(json, concepts, currency)) {
      const found = facts.filter(
        (f) =>
          f.end === end &&
          f.start != null &&
          daysBetween(f.start, f.end) >= ANNUAL_DAYS[0] &&
          daysBetween(f.start, f.end) <= ANNUAL_DAYS[1],
      );
      if (found.length > 0) return newestFact([found])!.value;
    }
    return null;
  };
  const cashFact = newestFact(
    factsOf(
      json,
      [
        ['us-gaap', 'CashAndCashEquivalentsAtCarryingValue'],
        ['ifrs-full', 'CashAndCashEquivalents'],
      ],
      currency,
    ),
  );
  const at = (end: string, ...concepts: string[]): number | null => {
    for (const concept of concepts) {
      const same = factsOf(json, [['us-gaap', concept]], currency)[0].filter((f) => f.end === end);
      if (same.length > 0) return newestFact([same])!.value;
    }
    return null;
  };

  function cash(): DatedValue | null {
    if (!cashFact) return null;
    const { end } = cashFact;
    const total = at(end, 'CashCashEquivalentsAndShortTermInvestments');
    if (total != null) return { end, value: total };
    const securities = [
      'ShortTermInvestments',
      'MarketableSecuritiesCurrent',
      'AvailableForSaleSecuritiesDebtSecuritiesCurrent',
    ];
    const invested = at(end, ...securities);
    if (invested != null) return { end, value: cashFact.value + invested };
    // Spółka podawała papiery wartościowe, a teraz ich nie widzimy: sama gotówka zaniżałaby sumę.
    const recent = newestFact(
      factsOf(
        json,
        securities.map((c) => ['us-gaap', c] as const),
        currency,
      ),
    );
    return recent && recent.value > 0 && daysBetween(recent.end, end) <= 730
      ? null
      : { end, value: cashFact.value };
  }

  function debt(): DatedValue | null {
    if (!cashFact) return null;
    const { end } = cashFact;
    const longTerm = at(end, 'LongTermDebtNoncurrent');
    const total =
      longTerm == null
        ? at(end, 'LongTermDebt')
        : longTerm + (at(end, 'LongTermDebtCurrent', 'DebtCurrent') ?? 0);
    // Brak pola to brak danych, nie brak długu.
    return total == null
      ? null
      : { end, value: total + (at(end, 'CommercialPaper', 'ShortTermBorrowings') ?? 0) };
  }

  return {
    annual: years.map((end) => {
      const [tax, beforeTax] = [yearly(INCOME.tax, end), yearly(INCOME.beforeTax, end)];
      const [flow, spent] = [yearly(INCOME.operatingCash, end), yearly(INCOME.investment, end)];
      return {
        end,
        operatingIncome: yearly(INCOME.operatingIncome, end),
        netIncome: yearly(INCOME.netIncome, end),
        freeCashFlow: flow != null && spent != null ? flow - spent : null,
        taxRate: tax != null && beforeTax != null && beforeTax > 0 ? tax / beforeTax : null,
      };
    }),
    cash: cash(),
    debt: debt(),
  };
}

const COST: Concepts = [
  ['us-gaap', 'CostOfRevenue'],
  ['us-gaap', 'CostOfGoodsAndServicesSold'],
];
const PREFERRED: Concepts = [
  ['us-gaap', 'PreferredStockValue'],
  ['us-gaap', 'PreferredStockValueOutstanding'],
  ['us-gaap', 'ConvertiblePreferredStockNonredeemableOrRedeemableIssuerOptionValue'],
];
const EPS: Concepts = [
  ['us-gaap', 'EarningsPerShareDiluted'],
  ['us-gaap', 'EarningsPerShareBasicAndDiluted'],
];

/** Ostatni kwartał i ten sam kwartał rok wcześniej, oba z najnowszego raportu. */
export interface QuarterPair {
  value: number;
  yearAgo: number;
}

/** Bieżące wartości policzone wprost z ostatniego raportu rocznego i kwartalnych. */
export interface SecCurrent {
  end: string;
  /** Sumy z ostatnich 4 kwartałów. */
  revenue: number | null;
  grossProfit: number | null;
  operatingIncome: number | null;
  netIncome: number | null;
  freeCashFlow: number | null;
  /** Kapitał akcjonariuszy zwykłych: teraz i rok wcześniej. */
  equity: number | null;
  equityYearAgo: number | null;
  currentRatio: number | null;
  quarter: { revenue: QuarterPair | null; eps: QuarterPair | null };
}

interface Period extends SecFact {
  days: number;
}

/** Wszystkie wersje każdego okresu, od najnowszego raportu, osobno dla każdego pojęcia. */
const allPeriods = (json: any, concepts: Concepts, unit: string): Period[][] =>
  factsOf(json, concepts, unit).map((facts) =>
    facts
      .flatMap((f) =>
        f.start == null ? [] : [{ ...f, start: f.start, days: daysBetween(f.start, f.end) }],
      )
      .sort((a, b) => b.filed.localeCompare(a.filed)),
  );

const sameYearAgo = (x: Period, p: Period) =>
  Math.abs(daysBetween(x.end, p.end) - 364) <= 10 && Math.abs(x.days - p.days) <= 10;

const isQuarter = (p: Period) => p.days >= 80 && p.days <= 100;

/**
 * Ostatnie 4 kwartały = ostatni rok + od początku roku − ten sam okres rok temu.
 * Kwartał porównujemy z danymi sprzed roku z NAJNOWSZEGO raportu: spółka przelicza
 * je tam sama po sprzedaży części firmy albo splicie.
 */
export function parseSecCurrent(json: any, currency: string, end: string): SecCurrent {
  const periodsOf = (concepts: Concepts, unit: string) => allPeriods(json, concepts, unit);
  const yearBefore = (periods: Period[], p: Period) => periods.find((x) => sameYearAgo(x, p));
  const firstOf = <T>(lists: Period[][], pick: (periods: Period[]) => T | null): T | null => {
    for (const periods of lists) {
      const found = pick(periods);
      if (found != null) return found;
    }
    return null;
  };

  const lastFourQuarters = (concepts: Concepts): number | null =>
    firstOf(periodsOf(concepts, currency), (periods) => {
      const now = periods
        .filter((p) => p.end === end && p.days <= ANNUAL_DAYS[1])
        .sort((a, b) => b.days - a.days)[0];
      if (!now) return null;
      if (now.days >= ANNUAL_DAYS[0]) return now.value;
      const year = periods.find(
        (p) =>
          p.days >= ANNUAL_DAYS[0] &&
          p.days <= ANNUAL_DAYS[1] &&
          Math.abs(daysBetween(p.end, now.start) - 1) <= 7,
      );
      const before = beforeYearReport(
        periods.filter((x) => sameYearAgo(x, now)),
        year?.filed,
        periods.filter((x) => year != null && x.days >= ANNUAL_DAYS[0] && sameYearAgo(x, year)),
      );
      return before && year ? year.value + now.value - before.value : null;
    });

  const quarter = (concepts: Concepts, unit: string, additive: boolean): QuarterPair | null =>
    firstOf(periodsOf(concepts, unit), (periods) => {
      const now = periods.find((p) => p.end === end && isQuarter(p));
      const before = now && yearBefore(periods, now);
      if (before) return { value: now.value, yearAgo: before.value };
      // Czwartego kwartału nikt nie raportuje osobno: rok minus trzy kwartały.
      const year = periods.find((p) => p.end === end && p.days >= ANNUAL_DAYS[0]);
      const lastYear = year && yearBefore(periods, year);
      const nine = (y: Period | undefined) =>
        y && periods.find((p) => p.start === y.start && p.days >= 250 && p.days <= 290);
      const [a, b] = [nine(year), nine(lastYear)];
      return additive && year && lastYear && a && b
        ? { value: year.value - a.value, yearAgo: lastYear.value - b.value }
        : null;
    });

  const balance = (concepts: Concepts, near: (date: string) => boolean): number | null => {
    for (const facts of factsOf(json, concepts, currency)) {
      const f = newestFact([facts.filter((x) => x.start == null && near(x.end))]);
      if (f) return f.value;
    }
    return null;
  };
  const atEnd = (date: string) => date === end;
  const yearAgo = (date: string) => Math.abs(daysBetween(date, end) - 364) <= 10;
  const equity = (near: (date: string) => boolean) => {
    const total = balance(
      [
        ['us-gaap', 'StockholdersEquity'],
        ['ifrs-full', 'EquityAttributableToOwnersOfParent'],
      ],
      near,
    );
    if (total == null) return null;
    const preferred = PREFERRED.map((c) => balance([c], near) ?? 0);
    const value = Math.max(...preferred);
    // Akcje uprzywilejowane są, ale nie wiemy, za ile: kapitału zwykłych akcji nie zgadujemy.
    const issued = newestFact(
      factsOf(json, [['us-gaap', 'PreferredStockSharesOutstanding']], 'shares').map((facts) =>
        facts.filter((f) => near(f.end)),
      ),
    );
    return value === 0 && issued && issued.value > 0 ? null : total - value;
  };

  const revenue = lastFourQuarters(REVENUE_CONCEPTS);
  const cost = lastFourQuarters(COST);
  const flow = lastFourQuarters(INCOME.operatingCash);
  const spent = lastFourQuarters(INCOME.investment);
  const [assets, liabilities] = [
    balance([['us-gaap', 'AssetsCurrent']], atEnd),
    balance([['us-gaap', 'LiabilitiesCurrent']], atEnd),
  ];
  return {
    end,
    revenue,
    grossProfit:
      lastFourQuarters([['us-gaap', 'GrossProfit']]) ??
      (revenue != null && cost != null ? revenue - cost : null),
    operatingIncome: lastFourQuarters(INCOME.operatingIncome),
    netIncome: lastFourQuarters(INCOME.netIncome),
    freeCashFlow: flow != null && spent != null ? flow - spent : null,
    equity: equity(atEnd),
    equityYearAgo: equity(yearAgo),
    currentRatio: assets != null && liabilities ? assets / liabilities : null,
    quarter: {
      revenue: quarter(REVENUE_CONCEPTS, currency, true),
      eps: quarter(EPS, `${currency}/shares`, false),
    },
  };
}

/** Cztery lata na wykresie i rok wcześniejszy do porównania. */
const QUARTERS_KEPT = 20;
/** Część spółek podaje amortyzację wartości niematerialnych osobno, patrz `amortization`. */
const DEPRECIATION: Concepts = [
  ['us-gaap', 'DepreciationDepletionAndAmortization'],
  ['us-gaap', 'DepreciationAmortizationAndAccretionNet'],
  ['us-gaap', 'DepreciationAndAmortization'],
  ['us-gaap', 'OtherDepreciationAndAmortization'],
  ['us-gaap', 'Depreciation'],
];
const AMORTIZATION: Concepts = [['us-gaap', 'AmortizationOfIntangibleAssets']];
/** Od tej różnicy spółka przeliczyła dane, np. po sprzedaży części firmy. */
const RESTATED = 0.005;

export interface SecQuarter extends Omit<QuarterFigures, 'ebitda'> {
  depreciation: number | null;
  /** Wartości niematerialnych; bywa już wliczona w `depreciation`. */
  amortization: number | null;
}

/**
 * Kwartały wprost z raportów. IV kwartału i przepływów pieniężnych nikt nie podaje osobno,
 * więc to różnica dwóch okresów liczonych od początku tego samego roku.
 */
export function parseSecQuarters(json: any, currency: string): SecQuarter[] {
  const series = (concepts: Concepts) => {
    const lists = allPeriods(json, concepts, currency).map((periods) => {
      const values = new Map<string, number>();
      for (const end of new Set(periods.map((p) => p.end))) {
        const value = quarterOf(periods, end);
        if (value != null) values.set(end, value);
      }
      const newest = [...values.keys()].reduce((a, b) => (b > a ? b : a), '');
      return { periods, values, newest };
    });
    // Jedno pojęcie na cały szereg: ich mieszanie udawałoby wzrost albo spadek.
    return lists.reduce((best, l) => (l.newest > best.newest ? l : best));
  };
  const revenue = series(REVENUE_CONCEPTS);
  const [operating, depreciation, amortization, net] = [
    INCOME.operatingIncome,
    DEPRECIATION,
    AMORTIZATION,
    INCOME.netIncome,
  ].map((concepts) => series(concepts).values);
  return [...revenue.values]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-QUARTERS_KEPT)
    .map(([end, value]) => ({
      end,
      revenue: value,
      reportedGrowth: growthInReport(revenue.periods, end),
      operatingIncome: operating.get(end) ?? null,
      depreciation: depreciation.get(end) ?? null,
      amortization: amortization.get(end) ?? null,
      netIncome: net.get(end) ?? null,
    }));
}

const isYear = (p: Period) => p.days >= ANNUAL_DAYS[0] && p.days <= ANNUAL_DAYS[1];
const sameStartQuarterEarlier = (p: Period, whole: Period) =>
  p.start === whole.start && Math.abs(daysBetween(p.end, whole.end) - 91) <= 10;

function quarterOf(periods: Period[], end: string): number | null {
  const direct = periods.find((p) => p.end === end && isQuarter(p));
  if (direct) return direct.value;
  const whole = periods.find((p) => p.end === end && p.days > 100 && p.days <= ANNUAL_DAYS[1]);
  if (!whole) return null;
  const earlier = periods.filter((p) => sameStartQuarterEarlier(p, whole));
  const before = isYear(whole)
    ? beforeYearReport(
        earlier,
        whole.filed,
        periods.filter((p) => sameYearAgo(p, whole)),
      )
    : earlier[0];
  return before ? whole.value - before.value : null;
}

/**
 * Zmiana kwartału do roku wcześniej z jednego raportu. Szereg złożony z najnowszych wersji
 * nie wystarcza: GE po wydzieleniu dwóch spółek ma rok 2023 bez nich, a 2022 z nimi.
 */
function growthInReport(periods: Period[], end: string): number | null {
  const change = (now: number, before: number) => (before > 0 ? now / before - 1 : null);
  /** Okres i ten sam okres rok wcześniej, oba z jednego raportu. */
  const pairOf = (fits: (p: Period) => boolean) => {
    for (const now of periods.filter(fits)) {
      const before = periods.find((p) => p.filed === now.filed && sameYearAgo(p, now));
      if (before) return { now, before };
    }
    return null;
  };
  const quarter = pairOf((p) => p.end === end && isQuarter(p));
  if (quarter) return change(quarter.now.value, quarter.before.value);
  const year = pairOf((p) => p.end === end && isYear(p));
  const nine = year && pairOf((p) => sameStartQuarterEarlier(p, year.now));
  if (!year || !nine) return null;
  // Raport roczny przeliczył poprzedni rok, a 9 miesięcy znamy tylko sprzed zmiany.
  const known = periods.find((p) => p.filed < year.now.filed && sameYearAgo(p, year.now));
  if (known && Math.abs(year.before.value / known.value - 1) > RESTATED) return null;
  return change(year.now.value - nine.now.value, year.before.value - nine.before.value);
}

export interface SecCompany {
  revenue: SecRevenue | null;
  shares: SecShares | null;
  statements: SecStatements;
  current: SecCurrent | null;
  quarters: SecQuarter[];
  /** Strona ostatniego raportu. Zapis w `source-cache` sprzed tego pola go nie ma. */
  report?: { url: string; end: string } | null;
}

/**
 * Ostatni raport poznajemy po bilansie: ma go każdy, a jego datą jest koniec okresu.
 * Przy korekcie bierzemy pierwszą wersję, bo korekta bywa samym uzupełnieniem.
 */
function latestReport(json: any): SecCompany['report'] {
  const rows = ['us-gaap', 'ifrs-full'].flatMap((taxonomy) =>
    Object.values<any>(json?.facts?.[taxonomy]?.Assets?.units ?? {}).flat(),
  );
  const last = rows
    .filter((x) => x?.end && x.filed && PERIODIC_FORM.test(x.form ?? ''))
    .reduce<any>(
      (a, b) => (!a || b.end > a.end || (b.end === a.end && b.filed < a.filed) ? b : a),
      null,
    );
  if (!last || !/^\d{10}-\d{2}-\d{6}$/.test(last.accn ?? '') || !Number.isInteger(json.cik)) {
    return null;
  }
  const folder = `${json.cik}/${last.accn.replaceAll('-', '')}`;
  return {
    url: `https://www.sec.gov/Archives/edgar/data/${folder}/${last.accn}-index.htm`,
    end: last.end,
  };
}

export function parseSecCompany(json: any, currency: string): SecCompany | null {
  const revenue = parseSecRevenue(json, currency);
  const counted = parseSecShares(json);
  // Spółka z klasami akcji potrafi przestać podawać ich sumę (Berkshire w 2015).
  const outdated =
    counted && revenue && daysBetween(counted.asOf, revenue.lastReportEnd ?? counted.asOf) > 400;
  const shares = outdated ? null : counted;
  if (!revenue && !shares) return null;
  const years = (revenue?.annual ?? []).slice(-6).map((y) => y.end);
  return {
    revenue,
    shares,
    statements: parseSecStatements(json, currency, years),
    current: revenue ? parseSecCurrent(json, currency, revenue.lastReportEnd) : null,
    quarters: parseSecQuarters(json, currency),
    report: latestReport(json),
  };
}

export function parseSecTickers(json: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of Object.values((json ?? {}) as Record<string, any>)) {
    if (typeof row?.ticker === 'string' && Number.isInteger(row.cik_str)) {
      out[row.ticker.toUpperCase()] = row.cik_str;
    }
  }
  return out;
}

function secJson(url: string, fetchFn: typeof fetch): Promise<any> {
  return paced(async () => {
    if (Date.now() < pausedUntil) throw new Error('przerwa po odmowie SEC');
    const resp = await fetchFn(url, {
      headers: { 'User-Agent': secUserAgent() },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (resp.status === 404) return null;
    if (resp.status === 403 || resp.status === 429) pausedUntil = Date.now() + PAUSE_MS;
    if (!resp.ok) throw new Error(`SEC HTTP ${resp.status}`);
    return resp.json();
  });
}

async function guarded<T>(
  what: string,
  load: () => Promise<SourceResult<T>>,
): Promise<SourceResult<T>> {
  try {
    return await load();
  } catch (err) {
    console.warn(`[valuation/sec] ${what}:`, (err as Error).message);
    return { status: 'failed' };
  }
}

/** Numery spółek w SEC, wszystkie naraz. */
export const fetchSecTickers = (
  fetchFn: typeof fetch = fetch,
): Promise<SourceResult<Record<string, number>>> =>
  guarded<Record<string, number>>('lista spółek', async () => {
    const data = parseSecTickers(await secJson(TICKERS_URL, fetchFn));
    return Object.keys(data).length > 0 ? { status: 'ok', data } : { status: 'failed' };
  });

export const fetchSecCompany = (
  cik: number,
  currency: string,
  fetchFn: typeof fetch = fetch,
): Promise<SourceResult<SecCompany>> =>
  guarded<SecCompany>(`CIK ${cik}`, async () => {
    const facts = await secJson(`${FACTS_URL}/CIK${String(cik).padStart(10, '0')}.json`, fetchFn);
    const data = facts ? parseSecCompany(facts, currency) : null;
    return data ? { status: 'ok', data } : { status: 'missing' };
  });

/** Tylko do testów: koniec przerwy po odmowie. */
export function resetSecPauseForTests(): void {
  pausedUntil = 0;
}
