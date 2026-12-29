/** Zapis założeń: co przyjmujemy i co się dzieje, gdy mija rok obrotowy. */
import { describe, expect, it } from 'vitest';
import { alignSaved, currentValue, parseSheetValues, type ValuationSheet } from 'shared';

describe('parseSheetValues', () => {
  it('przyjmuje znane pola, także celowo puste', () => {
    const values = { 'growth1.0': -0.05, 'margin.2': null, years: 7, netCash: -1e9 };
    expect(parseSheetValues(values)).toEqual(values);
  });

  it.each([
    [{ hack: 1 }],
    [{ 'growth1.3': 0.1 }],
    [{ __proto__x: 1 }],
    [{ years: 31 }],
    [{ years: 0 }],
    [{ price: '100' }],
    [{ taxRate: 1 }],
    [[1]],
    [null],
    ['x'],
  ])('odrzuca %j', (raw) => expect(parseSheetValues(raw)).toBeNull());
});

describe('alignSaved', () => {
  const saved = {
    firstYearEnd: '2026-12-31',
    values: { 'growth1.1': 0.1, 'growth2.1': 0.2, 'growth3.1': 0.3, 'exitPe.1': 15, years: 5 },
  };

  it('ten sam rok niczego nie zmienia, nawet przy innym dniu końca', () => {
    expect(alignSaved(saved, '2026-12-27')).toEqual({ values: saved.values, shifted: 0 });
  });

  it('wzrost wpisany na 2027 zostaje przy 2027, a koniec inwestycji się nie przesuwa', () => {
    expect(alignSaved(saved, '2027-12-31')).toEqual({
      values: { 'growth1.1': 0.2, 'growth2.1': 0.3, 'exitPe.1': 15, years: 4 },
      shifted: 1,
    });
  });

  it('marża z roku, który minął, dalej obowiązuje w latach, które z niej korzystały', () => {
    const margins = { ...saved, values: { 'margin1.1': -0.1, 'margin3.1': 0.2 } };
    expect(alignSaved(margins, '2027-12-31').values).toEqual({
      'margin1.1': -0.1,
      'margin2.1': 0.2,
      'margin.1': 0.2,
    });
  });

  it('gdy okres się skończył, wraca domyślny', () => {
    expect(alignSaved(saved, '2031-12-31').values).toEqual({ 'exitPe.1': 15 });
  });
});

describe('marża na kolejne lata', () => {
  const sheet = {
    known: {},
    suggested: {
      margin1: [null, 0.1, null],
      margin2: [null, 0.1, null],
      margin3: [null, 0.1, null],
      margin: [null, 0.1, null],
    },
  } as unknown as ValuationSheet;
  const margins = (values: Parameters<typeof currentValue>[1], i: 0 | 1 | 2 = 1) =>
    (['margin1', 'margin2', 'margin3', 'margin'] as const).map((f) =>
      currentValue(sheet, values, `${f}.${i}`),
    );

  it('następny rok bierze ostatnią wpisaną, inne warianty zostają bez zmian', () => {
    expect(margins({})).toEqual([0.1, 0.1, 0.1, 0.1]);
    expect(margins({ 'margin1.1': -0.2 })).toEqual([-0.2, -0.2, -0.2, -0.2]);
    expect(margins({ 'margin1.1': -0.2, 'margin3.1': 0.15 })).toEqual([-0.2, -0.2, 0.15, 0.15]);
    expect(margins({ 'margin1.1': -0.2 }, 0)).toEqual([null, null, null, null]);
  });

  it('wyczyszczone pole zostaje puste, a późniejsze lata wracają do propozycji', () => {
    expect(margins({ 'margin1.1': null })).toEqual([null, 0.1, 0.1, 0.1]);
  });

  it('po wyczyszczeniu arkusza wystarczy wpisać jeden rok', () => {
    const cleared = { 'margin1.1': null, 'margin2.1': null, 'margin3.1': null, 'margin.1': null };
    expect(margins(cleared)).toEqual([null, null, null, null]);
    expect(margins({ ...cleared, 'margin2.1': 0.05 })).toEqual([null, 0.05, 0.05, 0.05]);
  });
});
