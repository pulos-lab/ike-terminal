/**
 * Prognozy domu maklerskiego z raportu GPW. Układy tabel są różne, dlatego ufamy tylko
 * takiej, w której wynik za zakończony rok zgadza się z naszymi danymi. Ten sam test
 * mówi, czy kwoty są w tysiącach, czy w milionach.
 */
import { addYears } from 'shared';
import type { ForecastTable } from './sources/gpw-reports.js';

export interface KnownYear {
  end: string;
  /** Przychody ze wszystkich źródeł, jakie mamy. */
  revenue: number[];
  netIncome: number | null;
}

export interface ForecastYear {
  end: string;
  revenue: number;
  netIncome: number;
}

const REVENUE_TOLERANCE = 0.01;
/** Zysk bywa podany z udziałami mniejszości albo bez nich. */
const INCOME_TOLERANCE = 0.03;
/** Przy marży bliskiej zera 3% zysku to grosze, więc patrzymy też na różnicę w marży. */
const MARGIN_TOLERANCE = 0.001;
/** Liczba zaokrąglona mocniej niż o tyle niczego nie potwierdza („0,1 mln”). */
const MAX_ROUNDING = 0.05;
const MAX_YEARS = 3;

type Row = ForecastTable['rows'][number];

/** `tolerance` w tych samych jednostkach co `known`. */
function confirms(row: Row, at: number, unit: number, known: number | null, tolerance: number) {
  const value = row.values[at];
  if (value == null || known == null || known === 0) return false;
  const rounding = (row.step * unit) / 2;
  if (rounding > Math.max(MAX_ROUNDING * Math.abs(known), tolerance)) return false;
  return Math.abs(value * unit - known) <= Math.max(tolerance, rounding * 1.01);
}

/** Do trzech lat po ostatnim zakończonym; `null`, gdy żadna tabela się nie potwierdza. */
export function pickForecast(tables: ForecastTable[], known: KnownYear[]): ForecastYear[] | null {
  const lastEnd = known.at(-1)?.end;
  if (!lastEnd) return null;
  for (const { columns, rows } of tables) {
    const at = columns.findIndex((c) => c.forecast) - 1;
    // Rok obrotowy 2025 kończący się w 2026 roku bywa zapisany jako „2025”.
    for (const shift of [0, 1]) {
      const year = known.find((k) => Number(k.end.slice(0, 4)) === columns[at].year + shift);
      if (!year) continue;
      for (const unit of [1e6, 1e3]) {
        const revenue = rows.find(
          (r) =>
            r.kind === 'revenue' &&
            year.revenue.some((v) => confirms(r, at, unit, v, REVENUE_TOLERANCE * v)),
        );
        if (!revenue) continue;
        const allowed = Math.max(
          INCOME_TOLERANCE * Math.abs(year.netIncome ?? 0),
          MARGIN_TOLERANCE * revenue.values[at]! * unit,
        );
        const income = rows.find(
          (r) => r.kind === 'netIncome' && confirms(r, at, unit, year.netIncome, allowed),
        );
        if (!income) continue;
        const years: ForecastYear[] = [];
        for (let i = at + 1; i < columns.length && years.length < MAX_YEARS; i++) {
          const end = addYears(year.end, i - at);
          // Raport sprzed ostatnich wyników: ten rok już znamy.
          if (end <= lastEnd) continue;
          const [r, n] = [revenue.values[i], income.values[i]];
          if (r == null || n == null || r <= 0) break;
          years.push({ end, revenue: r * unit, netIncome: n * unit });
        }
        if (years.length > 0) return years;
      }
    }
  }
  return null;
}

/** „Dom Maklerski Banku Ochrony Środowiska S.A.” → „DM BOŚ”. */
export const shortBroker = (name: string): string =>
  name
    .replace(/\s+S\.\s?A\.?$/, '')
    .replace('Dom Maklerski', 'DM')
    .replace('Biuro Maklerskie', 'BM')
    .replace('Banku Ochrony Środowiska', 'BOŚ')
    .replace('Banku Pekao', 'Pekao')
    .trim();
