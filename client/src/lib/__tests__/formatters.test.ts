import { describe, expect, it } from 'vitest';
import {
  formatAxisAmount,
  formatCurrency,
  formatCurrencyShort,
  formatDate,
  formatNumber,
  formatPercent,
  formatPLN,
  formatSignedAmount,
  formatTimestampLocal,
  formatWeight,
} from '../formatters';

describe('formatDate', () => {
  it('formatuje datę kalendarzową YYYY-MM-DD jako DD.MM.YYYY', () => {
    expect(formatDate('2024-05-03')).toBe('03.05.2024');
    expect(formatDate('2024-12-31')).toBe('31.12.2024');
    expect(formatDate('2024-01-01')).toBe('01.01.2024');
  });

  it('formatuje ISO datetime po dacie kalendarzowej (bez przesunięcia strefy)', () => {
    expect(formatDate('2024-05-03T00:00:00')).toBe('03.05.2024');
    expect(formatDate('2024-05-03T23:59:59Z')).toBe('03.05.2024');
    expect(formatDate('2024-05-03 10:15:00')).toBe('03.05.2024');
  });

  it('jest niezależny od strefy czasowej (czysty string slicing, bez Date)', () => {
    // Regresja: new Date('2024-05-03') = UTC midnight → na zachód od UTC
    // toLocaleDateString pokazywało 02.05.2024. String slicing nie ma tego problemu —
    // wynik jest identyczny niezależnie od TZ procesu.
    expect(formatDate('2024-05-03')).toBe('03.05.2024');
    expect(formatDate('2024-05-03T00:00:00Z')).toBe('03.05.2024');
  });

  it('przepuszcza nierozpoznany input bez zmian', () => {
    expect(formatDate('')).toBe('');
    expect(formatDate('nie-data')).toBe('nie-data');
    expect(formatDate('03.05.2024')).toBe('03.05.2024');
    expect(formatDate('2024-5-3')).toBe('2024-5-3');
  });
});

describe('formatTimestampLocal', () => {
  it('interpretuje SQLite UTC timestamp i pokazuje lokalną datę', () => {
    // Oczekiwanie budowane tym samym mechanizmem (Date + lokalna strefa),
    // więc test przechodzi w każdej strefie czasowej.
    const expected = new Date('2026-01-05T14:30:00Z').toLocaleDateString('pl-PL', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
    expect(formatTimestampLocal('2026-01-05 14:30:00')).toBe(expected);
  });

  it('nie dokleja drugiego Z gdy timestamp ma już strefę', () => {
    const expected = new Date('2026-01-05T14:30:00Z').toLocaleDateString('pl-PL', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
    expect(formatTimestampLocal('2026-01-05T14:30:00Z')).toBe(expected);
    expect(formatTimestampLocal('2026-01-05T15:30:00+01:00')).toBe(expected);
  });

  it('przepuszcza nieparsowalny input bez zmian', () => {
    expect(formatTimestampLocal('nie-timestamp')).toBe('nie-timestamp');
    expect(formatTimestampLocal('')).toBe('');
  });
});

// Intl wstawia twardą spację (U+00A0) jako separator tysięcy i przed walutą.
const nb = (s: string) => s.replace(/ /g, ' ');

describe('formatPercent', () => {
  it('polski przecinek, znak i minus typograficzny', () => {
    expect(formatPercent(41.8)).toBe('+41,80%');
    expect(formatPercent(-0.98)).toBe('−0,98%');
    expect(formatPercent(0)).toBe('0,00%');
    expect(formatPercent(1234.5)).toBe(nb('+1 234,50%'));
  });

  it('brak wartości → kreska', () => {
    expect(formatPercent(null)).toBe('—');
    expect(formatPercent(undefined)).toBe('—');
    expect(formatPercent(NaN)).toBe('—');
  });
});

describe('grupowanie tysięcy', () => {
  // pl-PL domyślnie nie grupuje liczb czterocyfrowych — w kolumnach rozjeżdżało to cyfry.
  it('grupuje także liczby czterocyfrowe', () => {
    expect(formatNumber(4465.66)).toBe(nb('4 465,66'));
    expect(formatPLN(8920)).toBe(nb('8 920,00 zł'));
    expect(formatCurrency(4465.66, 'EUR')).toBe(nb('4 465,66 €'));
  });
});

describe('kwoty ujemne', () => {
  // Ten sam minus typograficzny co w procentach obok („−278,67 zł · −2,88%”).
  it('formatPLN i formatCurrency piszą U+2212, nie łącznik', () => {
    expect(formatPLN(-278.67)).toBe(nb('−278,67 zł'));
    expect(formatCurrency(-12.5, 'EUR')).toBe(nb('−12,50 €'));
  });
});

describe('formatSignedAmount', () => {
  it('liczba ze znakiem osobno od kodu waluty', () => {
    expect(formatSignedAmount(4465.66, 'EUR')).toEqual({ number: nb('+4 465,66'), code: 'EUR' });
    expect(formatSignedAmount(-39.2, 'usd')).toEqual({ number: '−39,20', code: 'USD' });
    expect(formatSignedAmount(0, 'PLN')).toEqual({ number: '0,00', code: 'PLN' });
  });
});

describe('formatWeight', () => {
  it('jedno miejsce po przecinku, bez plusa', () => {
    expect(formatWeight(31.4)).toBe('31,4%');
    expect(formatWeight(7.64)).toBe('7,6%');
    expect(formatWeight(null)).toBe('—');
  });
});

describe('formatAxisAmount', () => {
  it('ułamek poniżej zera to „0 zł”, nie „−0 zł”', () => {
    expect(formatAxisAmount(-0.004)).toBe('0 zł');
    expect(formatAxisAmount(-0.6)).toBe('\u22121 zł');
  });

  it('polskie skróty na osi zamiast „275k PLN”', () => {
    expect(formatAxisAmount(275_000)).toBe('275 tys. zł');
    expect(formatAxisAmount(1_250_000)).toBe('1,3 mln zł');
    expect(formatAxisAmount(800)).toBe('800 zł');
    expect(formatAxisAmount(0)).toBe('0 zł');
  });
  it('inna waluta zostaje kodem, minus typograficzny', () => {
    expect(formatAxisAmount(12_000, 'USD')).toBe('12 tys. USD');
    expect(formatAxisAmount(-25_000)).toBe('−25 tys. zł');
  });
});

describe('formatCurrencyShort', () => {
  it('od tysiąca bez groszy, niżej dokładnie', () => {
    expect(formatCurrencyShort(223094.95, 'PLN')).toMatch(/^223\s095\szł$/);
    expect(formatCurrencyShort(584.12, 'PLN')).toMatch(/^584,12\szł$/);
    expect(formatCurrencyShort(1500.4, 'USD')).toMatch(/^1\s500\sUSD$/);
  });
  it('ze znakiem: plus przy zysku, typograficzny minus przy stracie, zero bez znaku', () => {
    expect(formatCurrencyShort(1110.83, 'PLN', true)).toMatch(/^\+1\s111\szł$/);
    expect(formatCurrencyShort(-500, 'PLN', true)).toMatch(/^\u2212500,00\szł$/);
    expect(formatCurrencyShort(0, 'PLN', true)).toMatch(/^0,00\szł$/);
  });
});
