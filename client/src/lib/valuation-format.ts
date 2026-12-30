import {
  currentValue,
  KNOWN_FIELDS,
  type ScenarioField,
  type SheetKey,
  type SheetValues,
  type ValuationSheet,
} from 'shared';
import { formatNumber } from './formatters';

const MONTHS = 'sty lut mar kwi maj cze lip sie wrz paź lis gru'.split(' ');

/** „2026”, a gdy rok obrotowy nie kończy się w grudniu: „FY2026”. */
export function yearLabel(end: string, add = 0): string {
  const [year, month] = end.split('-');
  return `${month === '12' ? '' : 'FY'}${Number(year) + add}`;
}

/** „gru 2026” */
export function monthLabel(end: string, add = 0): string {
  const [year, month] = end.split('-');
  return `${MONTHS[Number(month) - 1]} ${Number(year) + add}`;
}

/** „1 rok”, „3 lata”, „5 lat”, „4,5 roku” */
export function yearsText(years: number): string {
  const whole = Math.round(years);
  if (Math.abs(years - whole) >= 0.05) return `${formatNumber(years, 1)} roku`;
  const few = whole % 10 >= 2 && whole % 10 <= 4 && !(whole % 100 >= 12 && whole % 100 <= 14);
  return `${whole} ${whole === 1 ? 'rok' : few ? 'lata' : 'lat'}`;
}

/** Jedna jednostka na cały arkusz, żeby liczby dało się porównywać w pionie. */
export function sheetUnit({ lastRevenue, known }: ValuationSheet): { size: number; name: string } {
  const marketCap = (known.price ?? 0) * (known.shares ?? 0);
  return lastRevenue >= 2e10 || marketCap >= 1e12
    ? { size: 1e9, name: 'mld' }
    : { size: 1e6, name: 'mln' };
}

/** „1 234,5”, „−3,2%”, „12.5” → liczba; `null` = to nie jest liczba. */
export function parseDecimal(text: string): number | null {
  const clean = text
    .replace(/[\s%×]/g, '')
    .replace('\u2212', '-')
    .replace(',', '.');
  return /^-?(\d+\.?\d*|\.\d+)$/.test(clean) ? Number(clean) : null;
}

const PERCENT: readonly string[] = [
  'growth1',
  'growth2',
  'growth3',
  'margin1',
  'margin2',
  'margin3',
  'margin',
  'laterGrowth',
  'cashYield',
  'taxRate',
] satisfies (ScenarioField | 'taxRate')[];

/** Przez ile dzielimy wartość pola na ekranie i ile miejsc po przecinku pokazujemy. */
export function fieldFormat(key: SheetKey, unit: number): { divisor: number; decimals: number } {
  const field = key.split('.')[0];
  if (PERCENT.includes(field)) return { divisor: 0.01, decimals: 1 };
  if (field === 'shares') return { divisor: 1e6, decimals: 1 };
  if (field === 'netCash') return { divisor: unit, decimals: 1 };
  if (field === 'price') return { divisor: 1, decimals: 2 };
  return { divisor: 1, decimals: field === 'years' ? 0 : 1 };
}

/** Wpisane 5,25 zostaje 5,25: pole nie może pokazywać innej liczby niż ta, z której liczymy. */
export function formatOwn(value: number, decimals: number): string {
  for (let d = decimals; d < 4; d++) {
    if (Math.abs(value - Number(value.toFixed(d))) < 1e-9) return formatNumber(value, d);
  }
  return formatNumber(value, 4);
}

/** Wartość pola tak, jak widać ją w arkuszu; puste pole = pusty tekst. */
export function fieldText(
  sheet: ValuationSheet,
  values: SheetValues,
  key: SheetKey,
  unit: number,
): string {
  const { divisor, decimals } = fieldFormat(key, unit);
  const value = currentValue(sheet, values, key);
  if (value == null) return '';
  return values[key] != null
    ? formatOwn(value / divisor, decimals)
    : formatNumber(value / divisor, decimals);
}

/** Arkusz bez własnej wartości w tym polu. */
export function withoutOwn(values: SheetValues, key: SheetKey): SheetValues {
  const next = { ...values };
  delete next[key];
  return next;
}

export const isKnownField = (key: string): boolean =>
  (KNOWN_FIELDS as readonly string[]).includes(key);

/** Zapis zmiany; wartość równa propozycji albo danym przestaje być „własna”. */
export function withValue(
  sheet: ValuationSheet,
  values: SheetValues,
  key: SheetKey,
  value: number | null,
): SheetValues {
  const next = { ...values };
  delete next[key];
  const base = currentValue(sheet, next, key);
  const same = value === base || (value != null && base != null && Math.abs(value - base) < 1e-9);
  if (!same && !(value === null && isKnownField(key))) next[key] = value;
  return next;
}
