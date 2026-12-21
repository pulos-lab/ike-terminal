import { describe, it, expect } from 'vitest';
import { pluralPl } from '../formatters';

const p = (n: number) => `${n} ${pluralPl(n, 'pozycja', 'pozycje', 'pozycji')}`;

describe('pluralPl', () => {
  it('1 / 2–4 / 5+', () => {
    expect(p(1)).toBe('1 pozycja');
    expect(p(2)).toBe('2 pozycje');
    expect(p(4)).toBe('4 pozycje');
    expect(p(5)).toBe('5 pozycji');
    expect(p(0)).toBe('0 pozycji');
  });

  it('nastki zawsze w dopełniaczu, wyższe dziesiątki znów 2–4', () => {
    expect(p(12)).toBe('12 pozycji');
    expect(p(14)).toBe('14 pozycji');
    expect(p(22)).toBe('22 pozycje');
    expect(p(112)).toBe('112 pozycji');
    expect(p(21)).toBe('21 pozycji');
  });
});
