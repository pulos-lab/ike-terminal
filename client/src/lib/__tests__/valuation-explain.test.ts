import { describe, expect, it } from 'vitest';
import type { ValuationSheet } from 'shared';
import { explainProposals } from '../valuation-explain';

const row = (growth: number) => ({ growth: [0, growth, 0] });
const sheet = (hints: object = {}, over: object = {}) =>
  ({
    firstYearEnd: '2026-12-31',
    forecasts: { revenue: [row(0.1), row(0.09)] },
    suggested: {
      growth3: [0.03, 0.08, 0.13],
      margin: [0.28, 0.3, 0.32],
      exitPe: [15, 20, 25],
      cashYield: [0.01, 0.02, 0.03],
      laterGrowth: [0.03, 0.08, 0.13],
    },
    hints: {
      salesGrowth: { value: 0.07, years: 3 },
      openEnded: false,
      replacedTaxRate: null,
      isFinancial: false,
      ...hints,
    },
    ...over,
  }) as unknown as ValuationSheet;
const text = (s: ValuationSheet) =>
  Object.fromEntries(explainProposals(s).map((x) => [x.what, x.how]));

describe('explainProposals', () => {
  it('przy raporcie z GPW mówi, czyja to prognoza', () => {
    const base = sheet();
    const t = text({
      ...base,
      forecasts: {
        ...base.forecasts,
        revenueThirdYear: row(0.2),
        broker: { name: 'DM A', date: '2026-11-30', url: '', only: true },
      },
      suggested: { ...base.suggested, growth3: [0.15, 0.2, 0.25] },
    } as unknown as ValuationSheet);
    expect(t['Wzrost 2026 i 2027']).toContain('jednego raportu: DM A, 30.11.2026');
    expect(t['Wzrost 2028']).toMatch(/^20,0% według raportu DM A/);
    expect(t['Wzrost w dalszych latach']).toMatch(/^8,0% rocznie/);
  });

  it('tłumaczy każdą propozycję liczbami spółki', () => {
    const t = text(sheet());
    expect(Object.keys(t)).toEqual([
      'Wzrost 2026 i 2027',
      'Wzrost 2028 i później',
      'Marża operacyjna',
      'P/E na koniec',
      'Wolna gotówka',
    ]);
    expect(t['Wzrost 2028 i później']).toMatch(/^8,0% rocznie.*7,0% rocznie, a .*9,0% w 2027/);
    expect(t['P/E na koniec']).toContain('tyle, co dziś');
  });

  it('mówi, kiedy średnią przycięliśmy do 15% albo do zera', () => {
    const years = 'Wzrost 2028 i później';
    const growth3 = (x: number) => ({ suggested: { ...sheet().suggested, growth3: [0, x, 0] } });
    const fast = { forecasts: { revenue: [row(0.1), row(0.6)] }, ...growth3(0.15) };
    const falling = { salesGrowth: { value: -0.03, years: 3 } };
    expect(text(sheet(falling, fast))[years]).toMatch(/spadały .* o 3,0%.*nie zakładamy ponad 15%/);
    const down = { forecasts: { revenue: [] }, ...growth3(0) };
    expect(text(sheet(falling, down))[years]).toContain('To spadek, a spadku');
  });

  it('mówi, dlaczego zamiast niskiej średniej wstawiliśmy stawkę CIT', () => {
    const t = text(sheet({ replacedTaxRate: 0.072 }, { known: { taxRate: 0.19 } }));
    expect(t.Podatek).toMatch(/^19,0%, czyli zwykła stawka CIT.*tylko 7,2%/);
    expect(text(sheet()).Podatek).toBeUndefined();
  });

  it('nie opisuje marży ani P/E, których nie proponujemy', () => {
    const t = text(sheet({ openEnded: true }));
    expect(t['Marża i P/E na koniec']).toContain('Wpisz własne');
    expect(t['Marża operacyjna']).toBeUndefined();
  });

  it('bez prognoz mówi tylko o tym, na czym się oparliśmy', () => {
    const t = text(sheet({}, { forecasts: { revenue: [] } }));
    expect(t['Wzrost 2026 i 2027']).toBeUndefined();
    expect(t['Wzrost 2028 i później']).not.toContain('analitycy');
  });
});
