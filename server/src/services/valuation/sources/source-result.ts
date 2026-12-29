/**
 * Odpowiedź źródła. `missing` = źródło odpowiedziało, że danych nie ma;
 * `failed` = nie odpowiedziało albo odpowiedziało czymś nieczytelnym. Różnica
 * jest ważna: awaria nie może wyglądać jak „sprawdzone i w porządku”.
 */
export type SourceResult<T> =
  | { status: 'ok'; data: T }
  | { status: 'missing' }
  | { status: 'failed' };

/** `pending` = odpowiedź jeszcze nie przyszła; nie czekamy na nią z resztą danych. */
export type Pending = { status: 'pending' };

export type SourceStatus =
  | SourceResult<never>['status']
  | Pending['status']
  | 'ok'
  | 'not-applicable';

export interface DatedValue {
  end: string;
  value: number;
}

/** Jeden kwartał z rachunku wyników, w walucie sprawozdań. */
export interface QuarterFigures {
  end: string;
  /** `null` = źródło miesza dane sprzed i po wydzieleniu części firmy. */
  revenue: number | null;
  operatingIncome: number | null;
  /** Zysk operacyjny + amortyzacja. */
  ebitda: number | null;
  netIncome: number | null;
  /**
   * Przychody do kwartału sprzed roku, obie kwoty z TEGO SAMEGO raportu; `null` = nie da się
   * tego ustalić. Brak pola = źródło nie zna wersji z raportów i zmianę liczymy z szeregu.
   */
  reportedGrowth?: number | null;
}

const DAY_MS = 86_400_000;

export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/** Ten sam okres w różnych źródłach: 25 stycznia w SEC to 31 stycznia w Yahoo. */
export const samePeriodEnd = (a: string, b: string): boolean => Math.abs(daysBetween(a, b)) <= 10;

export const monthEnd = (year: number, month: number): string =>
  new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);

export const finite = (x: unknown): number | null =>
  typeof x === 'number' && Number.isFinite(x) ? x : null;
