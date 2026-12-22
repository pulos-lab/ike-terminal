/**
 * Mapowanie kolumn eksportu Trading 212 — WYŁĄCZNIE po nazwach nagłówka.
 *
 * Powód: T212 nie ma jednego układu. Na 27 realnych próbkach naliczyliśmy
 * 14 różnych nagłówków, bo broker dokłada kolumny zależnie od tego, co się
 * w okresie wydarzyło (`Withholding tax`, `Stamp duty reserve tax`, `French
 * transaction tax`, `Finra fee`, `Charge amount`, `Merchant name/category`,
 * `Currency conversion from/to amount`), a do tego występują DWA różne
 * PORZĄDKI kolumn:
 *
 *   Action,Time,ISIN,Ticker,Name,No. of shares,Price / share,…,Notes,ID,…
 *   Action,Time,ISIN,Ticker,Name,Notes,ID,No. of shares,Price / share,…
 *
 * Każdy indeks pozycyjny byłby więc błędny w połowie plików. Mapowanie po
 * nazwach jest odporne na dokładanie, usuwanie i przestawianie kolumn — to
 * jedyne, co się w tym formacie zmienia.
 */

import type { LayoutReport } from 'shared';
import { normalizeForDetect, parseNumber } from '../utils.js';
import { markCritical, resolveTable, type ColumnSpec, type TableSpec } from '../layout-guard.js';

/** Opłata/podatek transakcyjny: kwota + własna kolumna waluty. */
export interface T212FeeColumn {
  label: string;
  amount: number;
  currency: number;
}

export interface T212Columns {
  action: number;
  time: number;
  isin: number;
  ticker: number;
  name: number;
  shares: number;
  price: number;
  priceCurrency: number;
  /** Kurs w konwencji quote-per-payment (jak DEGIRO); bywa "Not available". */
  exchangeRate: number;
  /** Kwota rozliczenia W WALUCIE KONTA — NIE ilość × cena. */
  total: number;
  totalCurrency: number;
  withholdingTax: number;
  withholdingTaxCurrency: number;
  notes: number;
  id: number;
  /** Wszystkie obecne kolumny opłat i podatków transakcyjnych. */
  fees: T212FeeColumn[];
  /** Kolumny wymiany walut (nowszy wariant; starszy podaje kwoty w `Notes`). */
  fxFromAmount: number;
  fxFromCurrency: number;
  fxToAmount: number;
  fxToCurrency: number;
}

/**
 * Kolumny opłat i podatków transakcyjnych doliczanych do prowizji.
 *
 * `charge amount` bywa w nagłówku, ale w ŻADNEJ z posiadanych próbek nie ma
 * wartości — traktujemy ją jak opłatę na podstawie nazwy, świadomie bez
 * potwierdzenia w danych.
 */
const FEE_COLUMNS = [
  'currency conversion fee',
  'finra fee',
  'french transaction tax',
  'stamp duty reserve tax',
  'stamp duty',
  'transaction fee',
  'charge amount',
] as const;

type T212Key = Exclude<keyof T212Columns, 'fees'>;

const core = (label: string, ...names: string[]): ColumnSpec => ({
  label,
  names: [label.toLowerCase(), ...names],
  role: 'critical',
});
const optional = (label: string): ColumnSpec => ({
  label,
  names: [label.toLowerCase()],
  role: 'variable',
});

const COLUMNS: Record<T212Key, ColumnSpec> = {
  action: core('Action'),
  // Jeden z wariantów nazywa kolumnę "Time (UTC)" — bez aliasu parser wywala się
  // na pliku, który poza tym jest identyczny.
  time: core('Time', 'time (utc)'),
  isin: core('ISIN'),
  ticker: core('Ticker'),
  name: core('Name'),
  shares: core('No. of shares'),
  price: core('Price / share'),
  priceCurrency: core('Currency (Price / share)'),
  exchangeRate: core('Exchange rate'),
  total: core('Total'),
  totalCurrency: core('Currency (Total)'),
  notes: core('Notes'),
  id: core('ID'),
  withholdingTax: optional('Withholding tax'),
  withholdingTaxCurrency: optional('Currency (Withholding tax)'),
  fxFromAmount: optional('Currency conversion from amount'),
  fxFromCurrency: optional('Currency (Currency conversion from amount)'),
  fxToAmount: optional('Currency conversion to amount'),
  fxToCurrency: optional('Currency (Currency conversion to amount)'),
};

/**
 * Kolumny, bez których plik nie jest rozpoznawany jako T212 (trafia do importu
 * uniwersalnego). Brak pozostałych kolumn rdzenia zgłasza strażnik układu.
 */
const DETECTION_KEYS: T212Key[] = [
  'action',
  'time',
  'isin',
  'ticker',
  'name',
  'shares',
  'price',
  'priceCurrency',
  'total',
  'totalCurrency',
];

/** Kwoty opcjonalne z własną kolumną `Currency (…)`. */
const PAIRED_COLUMNS = [
  ...FEE_COLUMNS,
  'withholding tax',
  'currency conversion from amount',
  'currency conversion to amount',
];

/** Kolumny informacyjne, których celowo nie czytamy. */
const IGNORED = [
  'result',
  'currency (result)',
  'merchant name',
  'merchant category',
  ...FEE_COLUMNS.flatMap((label) => [label, `currency (${label})`]),
];

export const T212_SPEC: TableSpec<T212Key> = {
  broker: 'Trading 212',
  columns: COLUMNS,
  ignored: IGNORED,
};

/**
 * Buduje mapę kolumn i ocenę układu albo zwraca `null`, gdy plik nie wygląda na
 * eksport T212. Rdzeń (`core`) występuje we wszystkich 14 wariantach nagłówka, także
 * w eksportach samych operacji gotówkowych.
 */
export function resolveT212Table(
  rawHeaders: string[],
  rows: string[][] = [],
): { cols: T212Columns; layout: LayoutReport } | null {
  const { col, layout } = resolveTable(T212_SPEC, rawHeaders, rows);
  if (DETECTION_KEYS.some((key) => col[key] < 0)) return null;

  const headers = rawHeaders.map((h) => normalizeForDetect(h ?? ''));
  // Opcjonalne kwoty chodzą w parze z walutą — połowa pary to zmieniona nazwa.
  for (const label of PAIRED_COLUMNS) {
    const amount = headers.indexOf(label);
    const currency = headers.indexOf(`currency (${label})`);
    if (amount < 0 && currency >= 0) markCritical(layout, `brakuje kolumny kwoty „${label}".`);
    if (currency < 0 && amount >= 0 && rows.some((r) => parseNumber(r[amount]) !== 0)) {
      markCritical(layout, `brakuje kolumny waluty dla „${label}".`);
    }
  }

  const fees: T212FeeColumn[] = [];
  for (const label of FEE_COLUMNS) {
    const amount = headers.indexOf(label);
    if (amount < 0) continue;
    fees.push({ label, amount, currency: headers.indexOf(`currency (${label})`) });
  }
  return { cols: { ...col, fees }, layout };
}

/** Sama mapa kolumn — do detekcji formatu. */
export function mapT212Columns(rawHeaders: string[]): T212Columns | null {
  return resolveT212Table(rawHeaders)?.cols ?? null;
}

/**
 * "2023-08-07 19:56:02" / "2025-03-24 07:24:24.095" → "2023-08-07T19:56:02".
 * Ułamki sekund odrzucamy (reszta aplikacji trzyma sekundy), a niepasujący
 * format zwraca `null` zamiast cichej daty-śmiecia.
 */
export function parseT212Time(value: string | undefined): string | null {
  if (!value) return null;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?/.exec(value.trim());
  return m ? `${m[1]}T${m[2]}` : null;
}
