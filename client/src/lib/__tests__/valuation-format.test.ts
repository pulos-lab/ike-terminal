import { describe, expect, it } from 'vitest';
import { formatOwn, monthLabel, parseDecimal, yearLabel, yearsText } from '../valuation-format';

describe('valuation-format', () => {
  it.each([
    ['5,25', 5.25],
    ['1\u00a0234,5', 1234.5],
    ['−3,2%', -3.2],
    ['.5', 0.5],
    ['-', null],
    ['1,2,3', null],
    ['abc', null],
    ['1e5', null],
  ])('czyta „%s”', (text, value) => expect(parseDecimal(text)).toBe(value));

  it('pokazuje dokładnie to, co wpisano', () => {
    expect(formatOwn(5, 1)).toBe('5,0');
    expect(formatOwn(0.0525 * 100, 1)).toBe('5,25');
  });

  it('odmienia lata i oznacza rok obrotowy', () => {
    expect([1, 2, 5, 12, 22, 4.5].map(yearsText)).toEqual([
      '1 rok',
      '2 lata',
      '5 lat',
      '12 lat',
      '22 lata',
      '4,5 roku',
    ]);
    expect([yearLabel('2026-12-31', 1), yearLabel('2027-01-31')]).toEqual(['2027', 'FY2027']);
    expect(monthLabel('2027-01-31', 5)).toBe('sty 2032');
  });
});
