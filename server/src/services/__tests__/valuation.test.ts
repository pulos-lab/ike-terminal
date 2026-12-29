/** Wzór wyceny (`shared/src/valuation.ts`) — testy serwera, bo `shared` nie ma własnego zestawu. */
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { marginFromEps, valueCompany, type ValuationInputs } from 'shared';
import { checkCompanyData, toPriceCurrency, type CompanyData } from '../valuation/data-checks.js';

const same = (x: number): [number, number, number] => [x, x, x];

/** Arkusz wzorcowy: wyniki policzone poza aplikacją. */
const sheet = (i: 0 | 1 | 2): ValuationInputs => {
  const growth = [0, 0.05, 0.1][i];
  return {
    price: 14,
    shares: 469.95e6,
    taxRate: 0.25,
    netCash: 1485.3e6,
    lastRevenue: 2896e6,
    growth: [[-0.05, 0, 0.05][i], growth, growth],
    laterGrowth: growth,
    operatingMargin: same([0.2, 0.225, 0.25][i]),
    finalMargin: [0.2, 0.225, 0.25][i],
    exitPe: [13, 18, 23][i],
    cashYield: [0.061, 0.076, 0.091][i],
    years: 5,
    yearsToFirstYearEnd: 0,
  };
};

describe('valueCompany', () => {
  it.each([
    [0, 6.9],
    [1, 21.7],
    [2, 37.1],
  ] as const)('arkusz wzorcowy, wariant %i: %f%% rocznie', (i, expected) => {
    expect(valueCompany(sheet(i)).annualReturn! * 100).toBeCloseTo(expected, 1);
  });

  it('zgadza się z ręcznym rachunkiem krok po kroku', () => {
    const r = valueCompany({
      price: 10,
      shares: 100,
      taxRate: 0.2,
      netCash: 50,
      lastRevenue: 1000,
      growth: [0.1, 0.1, 0.1],
      laterGrowth: 0,
      operatingMargin: same(0.1),
      finalMargin: 0.1,
      exitPe: 20,
      cashYield: 0.01,
      years: 2,
      yearsToFirstYearEnd: 0,
    });
    expect(r.marketCap).toBe(1000);
    expect(r.revenue.map((x) => Math.round(x!))).toEqual([1100, 1210, 1331]);
    expect(r.netIncome[0]).toBeCloseTo(88, 9);
    expect(r.eps[0]).toBeCloseTo(0.88, 9);
    expect(r.pe).toBeCloseTo(1000 / 88, 9);
    // 1331 × 10% × 80% × 20 + 50
    expect(r.finalValue).toBeCloseTo(2179.6, 6);
    expect(r.finalPrice).toBeCloseTo(21.796, 6);
    expect(r.annualReturn).toBeCloseTo(Math.sqrt(2.1796) - 1 + 0.01, 9);
  });

  it('okres liczy od dziś, nie od końca pierwszego roku', () => {
    const now = valueCompany(sheet(1));
    const later = valueCompany({ ...sheet(1), yearsToFirstYearEnd: 0.5 });
    expect(later.finalValue).toBe(now.finalValue);
    expect(later.annualReturn).toBeCloseTo((1 + now.totalChange!) ** (1 / 5.5) - 1 + 0.076, 9);
  });

  it('ułamek roku liczy ułamek wzrostu', () => {
    const at = (years: number) => valueCompany({ ...sheet(2), years }).finalRevenue!;
    expect(at(1.5) / at(1)).toBeCloseTo(1.1 ** 0.5, 9);
    expect(at(2.5) / at(2)).toBeCloseTo(1.1 ** 0.5, 9);
  });

  it('puste założenie daje brak wyniku, nie zero', () => {
    const keys = ['price', 'shares', 'taxRate', 'netCash', 'lastRevenue', 'finalMargin'];
    for (const key of [...keys, 'exitPe', 'cashYield', 'years', 'laterGrowth']) {
      expect(valueCompany({ ...sheet(1), [key]: null }).annualReturn, key).toBeNull();
    }
    for (const i of [0, 1, 2]) {
      const growth = [...sheet(1).growth] as ValuationInputs['growth'];
      growth[i] = null;
      expect(valueCompany({ ...sheet(1), growth }).annualReturn).toBeNull();
    }
    expect(valueCompany({ ...sheet(1), price: NaN }).annualReturn).toBeNull();
  });

  it('nie wymaga założeń spoza wybranego okresu', () => {
    const r = valueCompany({ ...sheet(1), years: 2, laterGrowth: null });
    expect(r.annualReturn).not.toBeNull();
  });

  it('przy stracie na koniec nie podaje ceny ani zwrotu, tylko powód', () => {
    for (const finalMargin of [-0.1, -0.001, 0]) {
      const r = valueCompany({ ...sheet(1), finalMargin });
      expect(r).toMatchObject({
        problem: 'loss',
        finalValue: null,
        finalPrice: null,
        totalChange: null,
        annualReturn: null,
      });
    }
    const indebted = valueCompany({ ...sheet(1), netCash: -1e12 });
    expect(indebted).toMatchObject({ problem: 'debt', finalPrice: null, annualReturn: null });
    expect(valueCompany(sheet(1)).problem).toBeNull();
  });

  it('strata w pierwszych latach nie blokuje wyceny i nie ma od niej podatku', () => {
    const r = valueCompany({ ...sheet(1), operatingMargin: [-0.1, 0, 0.1] });
    expect(r.netIncome[0]).toBeCloseTo(-0.1 * 2896e6, 3);
    expect(r.netIncome[1]).toBe(0);
    expect(r.netIncome[2]).toBeCloseTo(r.revenue[2]! * 0.1 * 0.75, 3);
    expect(r.eps[0]).toBeLessThan(0);
    expect(r.pe).toBeNull();
    expect(r.annualReturn).toBe(valueCompany(sheet(1)).annualReturn);
  });

  it('spadek przychodów liczy się tak samo jak wzrost', () => {
    const r = valueCompany({ ...sheet(1), growth: [-0.2, -0.1, 0] });
    expect(r.revenue[1]).toBeCloseTo(2896e6 * 0.8 * 0.9, 3);
  });

  it('marża z ujemnego EPS odtwarza tę samą stratę', () => {
    const operatingMargin = marginFromEps({ eps: -2, shares: 100, taxRate: 0.2, revenue: 1000 })!;
    expect(operatingMargin).toBeCloseTo(-0.2, 9);
  });
});

describe('zgodność z EPS analityków', () => {
  const companies = JSON.parse(
    fs.readFileSync(
      path.join(import.meta.dirname, '../valuation/__tests__/fixtures/companies.json'),
      'utf8',
    ),
  ) as Record<string, CompanyData>;

  it.each(Object.keys(companies))('%s: marża z EPS odtwarza ten sam EPS', (symbol) => {
    const data = companies[symbol];
    const { shares, lastRevenue } = checkCompanyData(data).use;
    const [next] = data.estimates;
    const eps = toPriceCurrency(data, next.eps.avg, next.eps.currency)!;
    const revenue = toPriceCurrency(data, next.revenue.avg, next.revenue.currency)!;
    const last = toPriceCurrency(data, lastRevenue!, data.reportingCurrency)!;
    const margin = marginFromEps({ eps, shares: shares!, taxRate: 0.2, revenue })!;
    // Zła liczba akcji, waluta albo skala wypycha marżę poza ten zakres.
    expect(margin).toBeGreaterThan(-0.05);
    expect(margin).toBeLessThan(0.9);
    const r = valueCompany({
      ...sheet(1),
      price: data.price.value,
      shares,
      taxRate: 0.2,
      lastRevenue: last,
      growth: [revenue / last - 1, 0, 0],
      operatingMargin: same(margin),
      finalMargin: margin,
    });
    expect(r.eps[0]).toBeCloseTo(eps, 6);
  });
});
