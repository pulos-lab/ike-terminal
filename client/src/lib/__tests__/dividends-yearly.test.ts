import { describe, it, expect } from 'vitest';
import {
  groupDividendsByMonthAndCurrency,
  groupDividendsByYearAndCurrency,
} from '../dividends-yearly';

describe('groupDividendsByYearAndCurrency', () => {
  it('zwraca pusty wynik dla braku danych', () => {
    expect(groupDividendsByYearAndCurrency([])).toEqual({ rows: [], currencies: [] });
  });

  it('słupek w PLN po kursie z dnia wypłaty, segmenty per waluta pochodzenia', () => {
    const result = groupDividendsByYearAndCurrency([
      { date: '2024-03-01', amount: 100, currency: 'PLN', amountPln: 100 },
      { date: '2024-05-01', amount: 30, currency: 'USD', amountPln: 120.6 },
      { date: '2024-08-01', amount: 50, currency: 'PLN', amountPln: 50 },
    ]);
    expect(result.rows).toEqual([
      {
        year: '2024',
        pln: { PLN: 150, USD: 120.6 },
        original: { PLN: 150, USD: 30 },
        unconverted: {},
        totalPln: 270.6,
        approx: false,
      },
    ]);
    expect(result.currencies).toEqual(['PLN', 'USD']);
  });

  it('mieszane waluty: surowe 6,35 USD NIE są dodawane do złotówek', () => {
    const result = groupDividendsByYearAndCurrency([
      { date: '2025-06-01', amount: 1341, currency: 'PLN', amountPln: 1341 },
      { date: '2025-09-01', amount: 6.35, currency: 'USD', amountPln: 25.4 },
    ]);
    const [row] = result.rows;
    expect(row.totalPln).toBe(1366.4);
    expect(row.pln.USD).toBe(25.4);
    expect(row.original.USD).toBe(6.35);
  });

  it('wypłata bez kursu: poza słupkiem, w `unconverted`, okres oznaczony jako przybliżony', () => {
    const result = groupDividendsByYearAndCurrency([
      { date: '2026-02-01', amount: 4, currency: 'USD', amountPln: 16 },
      { date: '2026-05-01', amount: 2.5, currency: 'USD', amountPln: null },
      { date: '2026-07-01', amount: 3, currency: 'EUR' }, // brak anotacji = brak kursu
    ]);
    expect(result.rows).toEqual([
      {
        year: '2026',
        pln: { USD: 16 },
        original: { USD: 4 },
        unconverted: { USD: 2.5, EUR: 3 },
        totalPln: 16,
        approx: true,
      },
    ]);
    // EUR bez żadnego przeliczenia nie ma segmentu — nie trafia do legendy
    expect(result.currencies).toEqual(['USD']);
  });

  it('PLN bez anotacji `amountPln` liczy się 1:1 (złotówki nie potrzebują kursu)', () => {
    const result = groupDividendsByYearAndCurrency([
      { date: '2024-06-01', amount: 10, currency: 'PLN' },
    ]);
    expect(result.rows[0]).toMatchObject({ pln: { PLN: 10 }, totalPln: 10, approx: false });
  });

  it('sortuje lata rosnąco', () => {
    const result = groupDividendsByYearAndCurrency([
      { date: '2025-01-01', amount: 1, currency: 'PLN' },
      { date: '2023-01-01', amount: 2, currency: 'PLN' },
      { date: '2024-01-01', amount: 3, currency: 'PLN' },
    ]);
    expect(result.rows.map((r) => r.year)).toEqual(['2023', '2024', '2025']);
  });

  it('PLN zawsze pierwsza w liście walut, reszta alfabetycznie', () => {
    const result = groupDividendsByYearAndCurrency([
      { date: '2024-01-01', amount: 1, currency: 'USD', amountPln: 4 },
      { date: '2024-02-01', amount: 1, currency: 'EUR', amountPln: 4.3 },
      { date: '2024-03-01', amount: 1, currency: 'PLN', amountPln: 1 },
      { date: '2024-04-01', amount: 1, currency: 'GBP', amountPln: 5 },
    ]);
    expect(result.currencies).toEqual(['PLN', 'EUR', 'GBP', 'USD']);
  });

  it('rok bez danej waluty nie ma klucza tej waluty (recharts pominie segment)', () => {
    const result = groupDividendsByYearAndCurrency([
      { date: '2023-06-01', amount: 10, currency: 'PLN', amountPln: 10 },
      { date: '2024-06-01', amount: 5, currency: 'USD', amountPln: 20 },
    ]);
    expect(result.rows.map((r) => r.pln)).toEqual([{ PLN: 10 }, { USD: 20 }]);
  });

  it('pusta waluta traktowana jako PLN', () => {
    const result = groupDividendsByYearAndCurrency([
      { date: '2024-06-01', amount: 10, currency: '' },
    ]);
    expect(result.rows[0].pln).toEqual({ PLN: 10 });
    expect(result.currencies).toEqual(['PLN']);
  });

  it('suma okresu zaokrąglona do groszy (bez ogona 0.1+0.2)', () => {
    const result = groupDividendsByYearAndCurrency([
      { date: '2024-01-01', amount: 0.1, currency: 'PLN', amountPln: 0.1 },
      { date: '2024-02-01', amount: 0.2, currency: 'PLN', amountPln: 0.2 },
    ]);
    expect(result.rows[0].totalPln).toBe(0.3);
  });
});

describe('groupDividendsByMonthAndCurrency', () => {
  it('grupuje po miesiącu (klucz YYYY-MM) i sumuje w obrębie miesiąca w PLN', () => {
    const result = groupDividendsByMonthAndCurrency([
      { date: '2026-03-05', amount: 100, currency: 'PLN', amountPln: 100 },
      { date: '2026-03-28', amount: 50, currency: 'PLN', amountPln: 50 },
      { date: '2026-04-10', amount: 30, currency: 'USD', amountPln: 110 },
    ]);
    expect(result.rows.map((r) => [r.year, r.pln, r.totalPln])).toEqual([
      ['2026-03', { PLN: 150 }, 150],
      ['2026-04', { USD: 110 }, 110],
    ]);
  });

  it('uzupełnia miesiące bez wypłat pustymi słupkami (sezonowość widoczna)', () => {
    const result = groupDividendsByMonthAndCurrency([
      { date: '2026-01-15', amount: 10, currency: 'PLN' },
      { date: '2026-04-15', amount: 20, currency: 'PLN' },
    ]);
    expect(result.rows.map((r) => [r.year, r.totalPln])).toEqual([
      ['2026-01', 10],
      ['2026-02', 0],
      ['2026-03', 0],
      ['2026-04', 20],
    ]);
    expect(result.rows[1]).toEqual({
      year: '2026-02',
      pln: {},
      original: {},
      unconverted: {},
      totalPln: 0,
      approx: false,
    });
  });

  it('uzupełnianie przechodzi przez granicę roku', () => {
    const result = groupDividendsByMonthAndCurrency([
      { date: '2025-11-15', amount: 10, currency: 'PLN' },
      { date: '2026-02-15', amount: 20, currency: 'PLN' },
    ]);
    expect(result.rows.map((r) => r.year)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
  });

  it('klucz z surowego stringa — data domenowa nie przechodzi przez strefę czasową', () => {
    // new Date('2026-07-01') to UTC-północ: w strefach na zachód od UTC dałoby '2026-06'
    const result = groupDividendsByMonthAndCurrency([
      { date: '2026-07-01', amount: 10, currency: 'PLN' },
    ]);
    expect(result.rows.map((r) => r.year)).toEqual(['2026-07']);
  });

  it('obsługuje datę z częścią czasową (rekordy brokerskie)', () => {
    const result = groupDividendsByMonthAndCurrency([
      { date: '2025-10-31T00:00:00', amount: 330, currency: 'PLN' },
    ]);
    expect(result.rows.map((r) => [r.year, r.totalPln])).toEqual([['2025-10', 330]]);
  });

  it('pusty wynik dla braku danych', () => {
    expect(groupDividendsByMonthAndCurrency([])).toEqual({ rows: [], currencies: [] });
  });
});
