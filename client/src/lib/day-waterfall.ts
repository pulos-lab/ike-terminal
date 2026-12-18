import type { DayContribution } from '@/lib/day-contributions';

/**
 * Kolumna wykresu kaskadowego „Co złożyło się na wynik".
 *
 * Kolumna pozycji „wisi" między sumą narastającą przed nią (`start`) i po niej
 * (`end`); kolumna wyniku stoi na zerze. Wszystkie kwoty w walucie portfela —
 * tylko takie da się dodawać.
 */
export type WaterfallStep =
  | { kind: 'position'; key: string; row: DayContribution; start: number; end: number }
  | { kind: 'rest'; key: 'rest'; amount: number; count: number; start: number; end: number }
  | { kind: 'total'; key: 'total'; start: 0; end: number };

export interface Waterfall {
  steps: WaterfallStep[];
  /** Zakres osi: obejmuje zero i każdą sumę narastającą. */
  min: number;
  max: number;
}

/**
 * Kolejność schodków: wzrosty od największego, potem spadki od największego,
 * „Reszta" i na końcu wynik. Kaskada najpierw się wspina, potem schodzi —
 * w kolejności „po wartości bezwzględnej" schodki skakałyby w górę i w dół
 * i oko gubiłoby, ile zabrały spadki.
 */
export function buildWaterfall(
  rows: DayContribution[],
  rest: { amount: number; count: number } | null,
): Waterfall {
  const gains = rows.filter((r) => r.amount >= 0).sort((a, b) => b.amount - a.amount);
  const losses = rows.filter((r) => r.amount < 0).sort((a, b) => a.amount - b.amount);

  const steps: WaterfallStep[] = [];
  let cum = 0;
  let min = 0;
  let max = 0;
  const track = (value: number) => {
    min = Math.min(min, value);
    max = Math.max(max, value);
  };

  for (const row of [...gains, ...losses]) {
    const start = cum;
    cum += row.amount;
    track(cum);
    steps.push({ kind: 'position', key: row.isin, row, start, end: cum });
  }
  if (rest && rest.amount !== 0) {
    const start = cum;
    cum += rest.amount;
    track(cum);
    steps.push({
      kind: 'rest',
      key: 'rest',
      amount: rest.amount,
      count: rest.count,
      start,
      end: cum,
    });
  }
  steps.push({ kind: 'total', key: 'total', start: 0, end: cum });

  return { steps, min, max };
}
