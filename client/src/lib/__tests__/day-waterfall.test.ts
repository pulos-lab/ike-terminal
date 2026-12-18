import { describe, it, expect } from 'vitest';
import type { DayContribution } from '../day-contributions';
import { buildWaterfall } from '../day-waterfall';

const row = (ticker: string, amount: number): DayContribution => ({
  isin: `ISIN_${ticker}`,
  ticker,
  name: ticker,
  amount,
  nativeAmount: amount,
  currency: 'PLN',
  pct: amount / 100,
  share: 0,
  linkable: true,
});

describe('buildWaterfall', () => {
  it('wzrosty od największego, potem spadki od największego, reszta i wynik', () => {
    const w = buildWaterfall(
      [row('SMALL', 50), row('LOSS', -300), row('BIG', 900), row('TINY_LOSS', -20)],
      { amount: 70, count: 4 },
    );
    expect(w.steps.map((s) => (s.kind === 'position' ? s.row.ticker : s.kind))).toEqual([
      'BIG',
      'SMALL',
      'LOSS',
      'TINY_LOSS',
      'rest',
      'total',
    ]);
  });

  it('każda kolumna zaczyna się tam, gdzie skończyła poprzednia; wynik = suma od zera', () => {
    const w = buildWaterfall([row('A', 900), row('B', -300)], { amount: 100, count: 2 });
    expect(w.steps.map((s) => [s.start, s.end])).toEqual([
      [0, 900],
      [900, 600],
      [600, 700],
      [0, 700],
    ]);
    expect(w.min).toBe(0);
    expect(w.max).toBe(900);
  });

  it('dzień na minusie — oś schodzi poniżej zera', () => {
    const w = buildWaterfall([row('A', 100), row('B', -400)], null);
    expect(w.steps.at(-1)).toMatchObject({ kind: 'total', start: 0, end: -300 });
    expect(w.min).toBe(-300);
    expect(w.max).toBe(100);
  });

  it('reszta równa zero nie dostaje kolumny', () => {
    const w = buildWaterfall([row('A', 10)], { amount: 0, count: 3 });
    expect(w.steps.map((s) => s.kind)).toEqual(['position', 'total']);
  });
});
