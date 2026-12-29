import type { QuarterlyResults, QuarterResult } from 'shared';

export type QuarterMeasure = 'revenue' | 'operatingIncome' | 'ebitda' | 'netIncome';

/** Linie w procentach; reszta miar to kwoty na słupkach. */
export type QuarterRatio = 'revenueGrowth' | 'operatingMargin';

export interface Quarter extends QuarterResult {
  /** Rok obrotowy: rok, w którym się kończy. */
  year: number;
  /** 1–4 w roku obrotowym. */
  number: number;
  /** EBIT / przychody. */
  operatingMargin: number | null;
}

const YEARS_SHOWN = 4;
/** Krótsza linia nie pokazuje żadnego trendu. */
const MIN_LINE_POINTS = 3;
const ROMAN = ['I', 'II', 'III', 'IV'];

/** Miesiąc końca okresu od roku 0. Rok 52-tygodniowy kończy się też 1–3 dnia następnego miesiąca. */
function monthOf(end: string): number {
  const day = new Date(`${end}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - 15);
  return day.getUTCFullYear() * 12 + day.getUTCMonth();
}

/** Kwartały z ostatnich 4 lat obrotowych, rosnąco. */
export function fiscalQuarters({ yearEnd, items }: QuarterlyResults): Quarter[] {
  const closing = monthOf(yearEnd);
  const quarters = items.map((item) => {
    const month = monthOf(item.end);
    const afterClosing = (((month - closing) % 12) + 12) % 12;
    const number = Math.ceil(afterClosing / 3) || 4;
    return {
      ...item,
      number,
      year: Math.floor((month + ((12 - afterClosing) % 12)) / 12),
      operatingMargin:
        item.operatingIncome != null && item.revenue != null && item.revenue > 0
          ? item.operatingIncome / item.revenue
          : null,
    };
  });
  const last = quarters.at(-1)?.year ?? 0;
  return quarters.filter((q) => q.year > last - YEARS_SHOWN);
}

export const isCalendarYear = ({ yearEnd }: QuarterlyResults): boolean =>
  monthOf(yearEnd) % 12 === 11;

export const quarterName = (number: number): string => `${ROMAN[number - 1]} kw.`;

/** Wiersz wykresu na kwartał: `{ number: 1, 2025: …, 2026: … }`. */
export function byQuarter(quarters: Quarter[], measure: QuarterMeasure) {
  return [1, 2, 3, 4].map((number) => ({
    number,
    ...Object.fromEntries(
      quarters.filter((q) => q.number === number).map((q) => [q.year, q[measure]]),
    ),
  }));
}

export const yearsOf = (quarters: Quarter[]): number[] => [...new Set(quarters.map((q) => q.year))];

/** Od pierwszej do ostatniej znanej wartości; luki w środku zostają lukami. */
export function linePoints(quarters: Quarter[], ratio: QuarterRatio): Quarter[] {
  const known = quarters.filter((q) => q[ratio] != null);
  return known.length < MIN_LINE_POINTS
    ? []
    : quarters.slice(quarters.indexOf(known[0]), quarters.indexOf(known.at(-1)!) + 1);
}

/** Które kwoty pokazać: spółka finansowa nie ma EBIT-u, a brak miary zastępuje zysk netto. */
export function measuresToShow(quarters: Quarter[], isFinancial: boolean): QuarterMeasure[] {
  const recent = quarters.slice(-4);
  const known = (m: QuarterMeasure) => recent.some((q) => q[m] != null);
  const operating = (['operatingIncome', 'ebitda'] as const).filter(
    (m) => !isFinancial && known(m),
  );
  const withNet = operating.length < 2 && known('netIncome');
  return ['revenue', ...operating, ...(withNet ? (['netIncome'] as const) : [])];
}

/** Jedna jednostka na cały wykres. */
export function chartUnit(values: (number | null)[]): { size: number; name: string } {
  const max = Math.max(0, ...values.map((v) => Math.abs(v ?? 0)));
  if (max >= 1e10) return { size: 1e9, name: 'mld' };
  return max >= 1e6 ? { size: 1e6, name: 'mln' } : { size: 1e3, name: 'tys.' };
}

/** Równe podziałki od zera obejmujące wszystkie wartości: co 1, 2, 2,5 albo 5 × 10ⁿ. */
export function niceTicks(values: (number | null)[], count = 5): number[] {
  const known = values.filter((v) => v != null);
  const [low, high] = [Math.min(0, ...known), Math.max(0, ...known)];
  if (low === high) return [0, 1];
  const power = 10 ** Math.floor(Math.log10((high - low) / count));
  const step = [1, 2, 2.5, 5, 10, 20]
    .map((x) => x * power)
    .find((s) => Math.ceil(high / s) - Math.floor(low / s) <= count)!;
  const [first, last] = [Math.floor(low / step), Math.ceil(high / step)];
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}

/** Tyle miejsc po przecinku, żeby podziałki nie były zaokrąglone. */
export function tickDecimals(ticks: number[]): number {
  const step = Math.abs(ticks[1] - ticks[0]);
  return [0, 1, 2].find((d) => Math.abs(step - Number(step.toFixed(d))) < step * 1e-6) ?? 3;
}
