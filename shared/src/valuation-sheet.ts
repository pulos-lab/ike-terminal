/**
 * Arkusz wyceny spółki: dane z serwera, propozycje założeń i to, co użytkownik
 * wpisał sam. Kwoty w walucie `currency` i pełnych jednostkach, procenty jako ułamki.
 */
import type { BrokerRecommendation, CompanyReport, DataSource } from './research.js';
import { valueCompany, type ValuationInputs, type ValuationResult } from './valuation.js';

type Maybe = number | null;
/** Wariant pesymistyczny, bazowy, optymistyczny — w prognozach: minimum, średnia, maksimum. */
export type Triple<T = Maybe> = [T, T, T];

export const SCENARIO_FIELDS = [
  'growth1',
  'growth2',
  'growth3',
  'margin1',
  'margin2',
  'margin3',
  'margin',
  'laterGrowth',
  'exitPe',
  'cashYield',
] as const;
/** Kolejność lat; `margin` to ostatni rok inwestycji. */
const MARGINS = ['margin1', 'margin2', 'margin3', 'margin'] as const;
export type ScenarioField = (typeof SCENARIO_FIELDS)[number];

export const KNOWN_FIELDS = ['price', 'shares', 'taxRate', 'netCash'] as const;
export type KnownField = (typeof KNOWN_FIELDS)[number];

export type SheetKey = `${ScenarioField}.${0 | 1 | 2}` | 'years' | KnownField;

/**
 * Tylko pola zmienione przez użytkownika. Brak klucza = idziemy za propozycją
 * (albo za danymi), więc nowa prognoza analityków sama trafia do arkusza.
 * `null` = pole celowo wyczyszczone.
 */
export type SheetValues = Partial<Record<SheetKey, Maybe>>;

export interface ForecastRow {
  /** Koniec roku obrotowego. */
  end: string;
  values: Triple<number>;
  /** Rok do roku: minimum do minimum, średnia do średniej, maksimum do maksimum. */
  growth: Triple;
  analysts: number;
}

export interface ValuationSheet {
  /** Waluta wszystkich kwot (funty, nie pensy). */
  currency: string;
  /** Waluta kursu na giełdzie; `GBp` = pensy. */
  priceCurrency: string;
  priceDate: string;
  firstYearEnd: string;
  /** Ujemne, gdy rok się skończył, a raportu jeszcze nie ma. */
  yearsToFirstYearEnd: number;
  lastRevenue: number;
  known: Record<KnownField, Maybe>;
  suggested: Record<ScenarioField, Triple> & { years: number };
  history: { end: string; revenue: Maybe; growth: Maybe; operatingMargin: Maybe }[];
  ttm: { end: string; revenue: number; growth: Maybe } | null;
  forecasts: {
    /** `broker` = prognoza z raportu GPW na ten sam rok, obok średniej z Yahoo. */
    revenue: (ForecastRow & { broker: Maybe })[];
    /** `nasdaq` = średnia z drugiego źródła na ten sam rok. */
    eps: (ForecastRow & { yearAgo: Maybe; nasdaq: Maybe; broker: Maybe })[];
    /** Trzeci rok: przychody zna tylko raport GPW, a EPS Nasdaq (USA) albo raport GPW. */
    revenueThirdYear: ForecastRow | null;
    epsThirdYear: (ForecastRow & { from: 'nasdaq' | 'broker' }) | null;
    /** Raport GPW; `only` = Yahoo nie ma prognoz, więc wszystkie są z niego. */
    broker: { name: string; date: string; url: string; only: boolean } | null;
    /** `latest` = najnowsza rekomendacja, o ile źródło podaje daty. */
    priceTarget: { values: Triple<number>; analysts: number; latest: string | null } | null;
    /** Ceny docelowe z rekomendacji polskich domów maklerskich. */
    brokerTarget: {
      values: Triple<number>;
      brokers: number;
      latest: string;
      /** Rekomendacje, z których jest średnia, od najnowszej. */
      items: (BrokerRecommendation & { target: number })[];
    } | null;
  };
  hints: {
    /** Marża, przy której wychodzi średni EPS analityków, w dwóch pierwszych latach. */
    analystMargins: [Maybe, Maybe];
    marginRange: [number, number] | null;
    salesGrowth: { value: number; years: number } | null;
    /** Ostatni roczny przepływ albo (spółka finansowa) dywidenda do kapitalizacji. */
    cashYield: { value: number; from: 'fcf' | 'dividend' } | null;
    /** Akcje z opcji, warrantów i programów pracowniczych, już wliczone w `known.shares`. */
    dilution: Maybe;
    /** Historia nie daje dobrej podpowiedzi — marża i P/E zostają puste. */
    openEnded: boolean;
    /** Zbyt niska średnia z ostatnich lat, zamiast której wstawiliśmy stawkę CIT. */
    replacedTaxRate: number | null;
    isFinancial: boolean;
  };
}

export interface SavedValuation {
  /** Rok, od którego liczone były wpisane wzrosty. */
  firstYearEnd: string;
  values: SheetValues;
}

export interface ValuationResponse {
  symbol: string;
  name: string;
  findings: { level: 'info' | 'warn' | 'block'; message: string }[];
  sources: DataSource[];
  companyReport: CompanyReport | null;
  /** `null` = kontrole danych zablokowały wycenę, powody są w `findings`. */
  sheet: ValuationSheet | null;
  saved: SavedValuation | null;
  /** Część źródeł jeszcze nie odpowiedziała, więc propozycje mogą się zmienić. */
  loading: boolean;
  quoteRefreshAt: string;
}

/** Zakres dozwolonych wartości: [od, do], granice wliczone. */
const LIMITS: Record<ScenarioField | KnownField | 'years', [number, number]> = {
  growth1: [-0.99, 10],
  growth2: [-0.99, 10],
  growth3: [-0.99, 10],
  laterGrowth: [-0.99, 1],
  margin1: [-10, 1],
  margin2: [-10, 1],
  margin3: [-10, 1],
  margin: [-10, 1],
  exitPe: [0, 1000],
  cashYield: [-1, 1],
  years: [0.25, 30],
  price: [1e-6, 1e9],
  shares: [1, 1e13],
  taxRate: [0, 0.99],
  netCash: [-1e16, 1e16],
};

const SCENARIO_KEYS = SCENARIO_FIELDS.flatMap((f) =>
  ([0, 1, 2] as const).map((i): SheetKey => `${f}.${i}`),
);
const SHEET_KEYS: ReadonlySet<string> = new Set<SheetKey>([
  ...SCENARIO_KEYS,
  'years',
  ...KNOWN_FIELDS,
]);

export function isAllowedValue(key: SheetKey, value: number): boolean {
  const [min, max] = LIMITS[key.split('.')[0] as keyof typeof LIMITS];
  return Number.isFinite(value) && value >= min && value <= max;
}

/** Wartości z niezaufanego źródła; `null`, gdy cokolwiek jest nie tak. */
export function parseSheetValues(raw: unknown): SheetValues | null {
  if (typeof raw !== 'object' || raw == null || Array.isArray(raw)) return null;
  const out: SheetValues = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!SHEET_KEYS.has(key)) return null;
    const k = key as SheetKey;
    if (value !== null && !(typeof value === 'number' && isAllowedValue(k, value))) return null;
    out[k] = value;
  }
  return out;
}

const isKnown = (key: SheetKey): key is KnownField =>
  (KNOWN_FIELDS as readonly string[]).includes(key);

/** Wartość z danych albo propozycja, zanim użytkownik coś zmieni. */
function defaultValue(sheet: ValuationSheet, key: SheetKey): Maybe {
  if (key === 'years') return sheet.suggested.years;
  if (isKnown(key)) return sheet.known[key];
  const [field, i] = key.split('.') as [ScenarioField, string];
  return sheet.suggested[field][Number(i)];
}

export function currentValue(sheet: ValuationSheet, values: SheetValues, key: SheetKey): Maybe {
  const own = values[key];
  // Puste pole „znane” wraca do danych: nie ma sensu wycena bez kursu.
  if (own != null) return own;
  const earlier = earlierMargin(values, key);
  if (earlier != null) return earlier;
  return own === null && !isKnown(key) ? null : defaultValue(sheet, key);
}

/** Wpisana marża obowiązuje też w następnych latach, dopóki nie dostaną własnej; puste pole = jak rok wcześniej. */
function earlierMargin(values: SheetValues, key: SheetKey): Maybe {
  const [field, i] = key.split('.');
  const year = (MARGINS as readonly string[]).indexOf(field);
  for (let y = year - 1; y >= 0; y--) {
    const value = values[`${MARGINS[y]}.${i}` as SheetKey];
    if (value != null) return value;
  }
  return null;
}

export function valueScenarios(
  sheet: ValuationSheet,
  values: SheetValues,
): Triple<ValuationResult & { operatingIncome: Maybe }> {
  const at = (key: SheetKey) => currentValue(sheet, values, key);
  const scenario = (i: 0 | 1 | 2) => {
    const input: ValuationInputs = {
      price: at('price'),
      shares: at('shares'),
      taxRate: at('taxRate'),
      netCash: at('netCash'),
      lastRevenue: sheet.lastRevenue,
      growth: [at(`growth1.${i}`), at(`growth2.${i}`), at(`growth3.${i}`)],
      laterGrowth: at(`laterGrowth.${i}`),
      operatingMargin: [at(`margin1.${i}`), at(`margin2.${i}`), at(`margin3.${i}`)],
      finalMargin: at(`margin.${i}`),
      exitPe: at(`exitPe.${i}`),
      cashYield: at(`cashYield.${i}`),
      years: at('years'),
      yearsToFirstYearEnd: sheet.yearsToFirstYearEnd,
    };
    const result = valueCompany(input);
    const [revenue, margin] = [result.revenue[0], input.operatingMargin[0]];
    return {
      ...result,
      operatingIncome: revenue == null || margin == null ? null : revenue * margin,
    };
  };
  return [scenario(0), scenario(1), scenario(2)];
}

const YEAR_MS = 31_557_600_000;

/**
 * Zapis sprzed końca roku obrotowego: „wzrost w 2027” ma dalej dotyczyć 2027,
 * a okres inwestycji kończyć się w tym samym roku co wcześniej.
 */
export function alignSaved(
  saved: SavedValuation,
  firstYearEnd: string,
): { values: SheetValues; shifted: number } {
  const passed = Math.round((Date.parse(firstYearEnd) - Date.parse(saved.firstYearEnd)) / YEAR_MS);
  if (passed === 0) return { values: { ...saved.values }, shifted: 0 };
  const before = { ...saved.values };
  for (const key of SCENARIO_KEYS) {
    // Marża z roku, który minął, ma dalej obowiązywać w latach, które z niej korzystały.
    const inherited = before[key] ?? earlierMargin(before, key);
    if (inherited != null) before[key] = inherited;
  }
  const values: SheetValues = {};
  for (const [key, value] of Object.entries(before) as [SheetKey, Maybe][]) {
    const yearly = /^(growth|margin)([123])\.([012])$/.exec(key);
    if (yearly) {
      const year = Number(yearly[2]) - passed;
      if (year >= 1 && year <= 3) values[`${yearly[1]}${year}.${yearly[3]}` as SheetKey] = value;
    } else if (key === 'years') {
      const left = value == null ? null : value - passed;
      if (left == null || isAllowedValue('years', left)) values.years = left;
    } else {
      values[key] = value;
    }
  }
  return { values, shifted: passed };
}

/** Koniec miesiąca zostaje końcem miesiąca: po 28.02.2027 jest 29.02.2028. */
export function addYears(date: string, years: number): string {
  const [y, m] = date.split('-').map(Number);
  const isMonthEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) === date;
  return isMonthEnd
    ? new Date(Date.UTC(y + years, m, 0)).toISOString().slice(0, 10)
    : `${y + years}${date.slice(4)}`;
}
