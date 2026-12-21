import { describe, it, expect } from 'vitest';
import { formatChartPct } from '../formatters';

/** Osie i etykiety wykresów formatowały przez `toFixed` — kropka dziesiętna obok przecinków w reszcie aplikacji. */
describe('formatChartPct', () => {
  it('przecinek dziesiętny i domyślnie dwa miejsca', () => {
    expect(formatChartPct(90)).toBe('90,00%');
    expect(formatChartPct(12.345)).toBe('12,35%');
  });

  it('typograficzny minus, plus tylko na życzenie', () => {
    expect(formatChartPct(-10)).toBe('\u221210,00%');
    expect(formatChartPct(5.9, 1, true)).toBe('+5,9%');
    expect(formatChartPct(0, 1, true)).toBe('+0,0%');
  });

  it('bez separatora tysięcy — oś ma być wąska', () => {
    expect(formatChartPct(1234.5, 1)).toBe('1234,5%');
  });
});
