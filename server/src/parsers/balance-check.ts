import type { LayoutReport, SkippedRow } from 'shared';
import { QUARANTINE_REASONS } from 'shared';
import { roundTo2 } from './utils.js';

/**
 * Kontrola sald: czy gotówka zaksięgowana z pliku zgadza się z saldami, które broker w nim
 * podał. Łapie to, czego nie widać w nagłówku ani w pojedynczym wierszu — pominięty wiersz,
 * zgubiony znak, wycięty fragment historii. Wynik jest OSTRZEŻENIEM, nie blokadą: import
 * z niewielką luką jest dla użytkownika więcej wart niż żaden.
 */

/** Zmierzone na prawdziwych plikach: zaokrąglenia dają najwyżej 0,11 na setkach transakcji. */
const TOLERANCE = 1;

/** Suma kwot per waluta, bez niespodzianek zmiennoprzecinkowych. */
export class CashTally {
  readonly totals = new Map<string, number>();

  add(currency: string, amount: number): void {
    this.totals.set(currency, roundTo2((this.totals.get(currency) ?? 0) + amount));
  }
}

/** Wiersz nie jest księgowany celowo: czeka w skrzynce albo ma alias „nieistotny". */
export function isAwaitingOrIgnored(s: SkippedRow): boolean {
  return s.reason === 'aliased_ignore' || (s.raw !== undefined && QUARANTINE_REASONS.has(s.reason));
}

/**
 * Zmiana salda z kolejnych wierszy „kwota + saldo po operacji". Pliki bywają od
 * najnowszych albo od najstarszych — kierunek poznajemy po tym, w którym saldo
 * faktycznie wynika z poprzedniego. `null`, gdy w żadnym (saldo znaczy coś innego).
 */
export function changeFromRunningBalance(
  rows: Array<{ amount: number; balance: number }>,
): number | null {
  if (rows.length === 0) return null;
  const continuity = (list: typeof rows) =>
    list.filter((r, i) => i > 0 && Math.abs(list[i - 1].balance + r.amount - r.balance) < 0.015)
      .length;
  const reversed = [...rows].reverse();
  const [asIs, backwards] = [continuity(rows), continuity(reversed)];
  if (rows.length > 1 && Math.max(asIs, backwards) < (rows.length - 1) / 2) return null;
  const chronological = asIs > backwards ? rows : reversed;
  const first = chronological[0];
  return roundTo2(chronological[chronological.length - 1].balance - (first.balance - first.amount));
}

export const formatAmount = (amount: number, currency: string) =>
  `${new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount)} ${currency}`.trim();

/**
 * Ostrzeżenie z kwotą albo `null`, gdy salda się zgadzają (lub plik ich nie podaje).
 * `booked` = gotówka z zaimportowanych wierszy, liczona tą samą funkcją co saldo portfela.
 */
export function balanceWarning(
  broker: string,
  fileName: string,
  expected: Map<string, number> | undefined,
  booked: Record<string, number>,
): string | null {
  if (!expected) return null;
  const gaps: string[] = [];
  for (const currency of new Set([...expected.keys(), ...Object.keys(booked)])) {
    const fromFile = expected.get(currency) ?? 0;
    const gap = roundTo2((booked[currency] ?? 0) - fromFile);
    if (Math.abs(gap) <= TOLERANCE) continue;
    gaps.push(
      `według sald z pliku gotówka powinna zmienić się o ${formatAmount(fromFile, currency)}, ` +
        `a zaimportowane wiersze dają ${formatAmount(booked[currency] ?? 0, currency)} ` +
        `(różnica ${formatAmount(gap, currency)})`,
    );
  }
  if (gaps.length === 0) return null;
  return (
    `${broker}, plik "${fileName}": ${gaps.join('; ')}. Dane zaimportowano — sprawdź, czy ` +
    `w pliku nie brakuje wierszy i czy żaden nie został pominięty.`
  );
}

const MAX_LISTED_ROWS = 5;

/** Kontrola brokerów bez sald w pliku: kwota wiersza kontra ilość × cena ± prowizja. */
export function amountGapsWarning(
  broker: string,
  fileName: string,
  layout: LayoutReport | undefined,
): string | null {
  const gaps = layout?.amountGaps ?? [];
  if (gaps.length === 0) return null;
  // Suma modułów: rozjazdy w przeciwne strony nie mogą się nawzajem ukryć.
  const sums = new CashTally();
  for (const { currency, gap } of gaps) sums.add(currency, Math.abs(gap));
  const listed = gaps.slice(0, MAX_LISTED_ROWS).map((g) => g.row);
  const more = gaps.length - listed.length;
  return (
    `${broker}, plik "${fileName}": liczba transakcji, w których ilość × cena ± prowizja nie ` +
    `daje kwoty z pliku: ${gaps.length} (wiersze ${listed.join(', ')}${more > 0 ? ` i ${more} innych` : ''}), ` +
    `łączna różnica ${[...sums.totals].map(([c, a]) => formatAmount(a, c)).join(' i ')}. ` +
    `Dane zaimportowano — sprawdź te transakcje.`
  );
}
