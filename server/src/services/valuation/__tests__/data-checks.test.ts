/**
 * Dwie grupy testów:
 *  1. Prawdziwe spółki, na których realnie trafiliśmy na błąd danych (publiczne
 *     liczby z grudnia 2026, okrojone do pól używanych przez kontrole).
 *  2. Celowo zepsute dane zdrowej spółki — każda usterka musi zostać zgłoszona.
 */
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  agreeingSources,
  checkCompanyData,
  toPriceCurrency,
  type CheckId,
  type CheckLevel,
  type CompanyData,
} from '../data-checks.js';

const companies = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, 'fixtures/companies.json'), 'utf8'),
) as Record<string, CompanyData>;

const company = (symbol: string): CompanyData => structuredClone(companies[symbol]);
const levels = (data: CompanyData): Partial<Record<CheckId, CheckLevel>> =>
  Object.fromEntries(checkCompanyData(data).findings.map((f) => [f.id, f.level]));

describe('prawdziwe spółki', () => {
  const expected: Record<string, [string, Partial<Record<CheckId, CheckLevel>>]> = {
    NFLX: ['ok', {}],
    // Split 8:1 po dacie bilansu.
    SNDK: [
      'warn',
      { shares: 'info', 'fiscal-year': 'info', 'estimate-spread': 'warn', 'margin-swings': 'warn' },
    ],
    // ADR 5:1, sprawozdania w TWD, EPS analityków w USD.
    // Bez raportów kwartalnych w SEC, więc porównywalności TTM nie sprawdzimy.
    TSM: ['warn', { currency: 'info', shares: 'info', 'quarters-unchecked': 'warn' }],
    // ADR 8:1, choć EPS analityków różni się od sprawozdania o 37%.
    BABA: [
      'warn',
      {
        currency: 'info',
        shares: 'info',
        'eps-definition': 'warn',
        'fiscal-year': 'info',
        revenue: 'info',
        'quarters-unchecked': 'warn',
        'eps-second-source': 'warn',
      },
    ],
    // Zaniżone pole przychodów i kilka klas akcji: rozbieżności wyjaśnione, więc bez ostrzeżenia.
    META: ['ok', { 'share-classes': 'info', revenue: 'info' }],
    RDDT: ['warn', { 'share-classes': 'info', revenue: 'info', 'margin-swings': 'warn' }],
    ONON: ['warn', { currency: 'info', 'share-classes': 'info', 'eps-second-source': 'warn' }],
    // Bilans z lipca mimo raportu za październik.
    NVDA: ['warn', { 'fiscal-year': 'info', 'balance-date': 'warn', 'margin-swings': 'warn' }],
    CELH: ['warn', { 'eps-definition': 'warn', 'margin-swings': 'warn' }],
    // Wydzielenie części firmy: dwie kwoty za ten sam okres.
    SPGI: ['warn', { restated: 'warn' }],
    KLAR: [
      'warn',
      {
        'eps-definition': 'warn',
        'quarters-unchecked': 'warn',
        analysts: 'warn',
        'eps-second-source': 'warn',
        'financial-company': 'warn',
        'margin-swings': 'warn',
      },
    ],
    SPCX: [
      'warn',
      {
        'eps-definition': 'warn',
        'share-classes': 'info',
        revenue: 'warn',
        'quarters-unchecked': 'warn',
        'estimate-spread': 'warn',
        'eps-second-source': 'warn',
      },
    ],
    'XTB.WA': [
      'warn',
      {
        'eps-definition': 'warn',
        revenue: 'info',
        analysts: 'warn',
        'financial-company': 'warn',
      },
    ],
    'PKN.WA': ['warn', { 'eps-definition': 'warn', 'revenue-history': 'warn' }],
    // Sprzedana część firmy: dane 2024 przeliczone, nietypowy 4. kwartał.
    'CDR.WA': [
      'warn',
      { 'revenue-history': 'warn', 'quarter-outlier': 'warn', 'balance-date': 'warn' },
    ],
  };

  it('obejmuje każdą spółkę z pliku', () => {
    expect(Object.keys(expected).sort()).toEqual(Object.keys(companies).sort());
  });

  it.each(Object.entries(expected))('%s', (symbol, [status, findings]) => {
    expect(levels(company(symbol))).toEqual(findings);
    expect(checkCompanyData(company(symbol)).status).toBe(status);
  });

  it('przelicza liczbę akcji z raportu o split i na ADR-y', () => {
    expect(checkCompanyData(company('SNDK')).use.shares! / 1e6).toBeCloseTo(1152, 1);
    expect(checkCompanyData(company('TSM')).use.shares! / 1e6).toBeCloseTo(5186.5, 1);
  });

  it('bierze przychody potwierdzone przez dwa źródła', () => {
    expect(checkCompanyData(company('META')).use.lastRevenue).toBe(200_966_000_000);
    expect(checkCompanyData(company('RDDT')).use.lastRevenue).toBe(2_202_500_000);
    expect(checkCompanyData(company('XTB.WA')).use.lastRevenue).toBe(2_142_900_000);
  });

  it('wyłącza TTM po wydzieleniu albo sprzedaży części firmy', () => {
    const allowed = Object.keys(companies).filter((s) => checkCompanyData(company(s)).use.ttm);
    expect(Object.keys(companies).filter((s) => !allowed.includes(s))).toEqual(['SPGI', 'CDR.WA']);
  });

  it('nie wstawia sam gotówki spółek finansowych', () => {
    expect(checkCompanyData(company('KLAR')).use.netCash).toBe(false);
    expect(checkCompanyData(company('XTB.WA')).use.netCash).toBe(false);
    expect(checkCompanyData(company('NFLX')).use.netCash).toBe(true);
  });
});

describe('zepsute dane', () => {
  type Case = [string, string, (d: CompanyData) => void, CheckId, CheckLevel];
  const split = { date: '2026-12-01', ratio: 10 };
  const cases: Case[] = [
    ['kapitalizacja sprzed splitu', 'NFLX', (d) => (d.price.value /= 10), 'shares', 'block'],
    [
      'split po bilansie, a kurs i liczba akcji jeszcze stare',
      'NFLX',
      (d) => d.splits!.push(split),
      'shares',
      'block',
    ],
    [
      'EPS analityków sprzed splitu',
      'NFLX',
      (d) => {
        d.splits!.push(split);
        d.shares.balance! /= 10;
        d.estimates[0].eps.yearAgo! *= 10;
      },
      'eps-units',
      'block',
    ],
    ['ADR bez obcej waluty sprawozdań', 'NFLX', (d) => (d.shares.balance! *= 5), 'shares', 'block'],
    ['akcje w tysiącach', 'NFLX', (d) => (d.shares.balance! /= 1000), 'shares', 'block'],
    ['emisja 6% po bilansie', 'NFLX', (d) => (d.shares.balance! *= 0.94), 'shares', 'warn'],
    ['brak liczby akcji z bilansu', 'NFLX', (d) => (d.shares.balance = null), 'shares', 'warn'],
    ['brak kursu waluty', 'TSM', (d) => (d.fx = {}), 'currency', 'block'],
    ['odwrócony kurs waluty', 'TSM', (d) => (d.fx.TWD = 1 / d.fx.TWD), 'eps-units', 'block'],
    [
      'EPS bez podanej waluty',
      'TSM',
      (d) => (d.estimates[0].eps.currency = null),
      'currency',
      'block',
    ],
    [
      'przychody w tysiącach w jednym źródle',
      'PKN.WA',
      (d) => (d.annual.at(-1)!.revenue.Yahoo /= 1000),
      'revenue',
      'block',
    ],
    [
      'trzy źródła, trzy różne kwoty',
      'NFLX',
      (d) => {
        d.annual.at(-1)!.revenue.SEC *= 1.02;
        d.estimates[0].revenue.yearAgo! *= 0.98;
      },
      'revenue',
      'block',
    ],
    ['pusta historia', 'NFLX', (d) => (d.annual = []), 'fiscal-year', 'block'],
    [
      'prognoza przesunięta o rok',
      'NVDA',
      (d) => (d.estimates = d.estimates.slice(1)),
      'fiscal-year',
      'block',
    ],
    [
      'prognoza na rok już opisany raportem',
      'NVDA',
      (d) => (d.estimates[0].end = d.annual.at(-1)!.end),
      'fiscal-year',
      'block',
    ],
    ['dane sprzed roku', 'NFLX', (d) => (d.today = '2027-12-28'), 'fiscal-year', 'block'],
    [
      'martwy kurs po zmianie tickera',
      'NFLX',
      (d) => (d.price.asOf = '2026-11-30'),
      'price-date',
      'block',
    ],
    ['nieczytelna data kursu', 'NFLX', (d) => (d.price.asOf = ''), 'price-date', 'block'],
    [
      'zamienione minimum i maksimum',
      'NFLX',
      (d) => (d.estimates[1].eps.low = d.estimates[1].eps.high * 2),
      'estimate-spread',
      'block',
    ],
    [
      'EPS bez baz do porównania',
      'NFLX',
      (d) => (d.estimates[0].eps.yearAgo = null),
      'eps-definition',
      'warn',
    ],
    [
      'drugie źródło EPS w nieznanej walucie',
      'NFLX',
      (d) => (d.epsSecondSource![0].currency = 'XYZ'),
      'eps-second-source',
      'warn',
    ],
    [
      'źródło nie odpowiedziało',
      'NFLX',
      (d) => (d.failedSources = ['SEC']),
      'source-unavailable',
      'warn',
    ],
    ['nieznane splity', 'NFLX', (d) => (d.splits = null), 'shares', 'warn'],
    ['brak prognoz analityków', 'NFLX', (d) => (d.estimates = []), 'analysts', 'warn'],
    ['nieznana branża', 'NFLX', (d) => (d.isFinancial = null), 'financial-company', 'warn'],
    ['brak długu', 'NFLX', (d) => (d.balance.debtAsOf = null), 'balance-date', 'warn'],
    ['nieznana data raportu', 'NFLX', (d) => (d.lastReportEnd = null), 'balance-date', 'warn'],
  ];

  it.each(cases)('%s (%s)', (_name, symbol, breakIt, id, level) => {
    const data = company(symbol);
    breakIt(data);
    const report = checkCompanyData(data);
    expect(report.findings.filter((f) => f.id === id).map((f) => f.level)).toContain(level);
    expect(report.status).toBe(level === 'block' ? 'blocked' : 'warn');
  });

  it('nie oddaje liczby akcji ani przychodów, których nie potwierdził', () => {
    const shares = company('NFLX');
    shares.shares.balance! *= 5;
    expect(checkCompanyData(shares).use.shares).toBeNull();
    const revenue = company('PKN.WA');
    revenue.annual.at(-1)!.revenue.Yahoo /= 1000;
    expect(checkCompanyData(revenue).use.lastRevenue).toBeNull();
  });

  it('korekta kursu po wydzieleniu (1,057) nie jest splitem', () => {
    const data = company('NFLX');
    data.splits!.push({ date: '2026-12-01', ratio: 1.057 });
    expect(checkCompanyData(data).status).toBe('ok');
  });

  it('silny 4. kwartał nie wyłącza TTM, gdy raporty w SEC są spójne', () => {
    const data = company('SNDK');
    expect(checkCompanyData(data).use.ttm).toBe(true);
    delete data.reportedPeriods;
    expect(checkCompanyData(data).use.ttm).toBe(false);
  });

  it('ADR nie przechodzi, gdy EPS wskazuje na zwykłe akcje', () => {
    const data = company('BABA');
    data.estimates[0].eps.yearAgo! /= 8;
    expect(checkCompanyData(data).status).toBe('blocked');
  });

  it('dawne przekształcenie danych nie wyłącza TTM', () => {
    const data = company('NFLX');
    data.reportedPeriods = [{ end: '2023-09-30', values: [1e9, 2e9] }];
    expect(checkCompanyData(data).use.ttm).toBe(true);
  });
});

describe('agreeingSources', () => {
  it('wybiera większość i wskazuje odstające źródło', () => {
    expect(agreeingSources({ a: 100, b: 90, c: 100.2 })).toEqual({
      value: 100,
      sources: ['a', 'c'],
      outliers: ['b'],
    });
  });
  it('nie rozstrzyga remisu ani braku zgody', () => {
    expect(agreeingSources({ a: 100, b: 100, c: 90, d: 90 })).toBeNull();
    expect(agreeingSources({ a: 100, b: 90 })).toBeNull();
    expect(agreeingSources({ a: 100 })).toBeNull();
  });
});

describe('toPriceCurrency', () => {
  const inPence = { price: { value: 500, currency: 'GBp', asOf: '' }, fx: { USD: 1.25 } };
  it('odróżnia pensy od funtów', () => {
    expect(toPriceCurrency(inPence, 250, 'GBp')).toBe(2.5);
    expect(toPriceCurrency(inPence, 250, 'GBP')).toBe(250);
    expect(toPriceCurrency(inPence, 250, 'USD')).toBe(200);
  });
  it('bez waluty albo kursu nie zgaduje', () => {
    expect(toPriceCurrency(inPence, 250, null)).toBeNull();
    expect(toPriceCurrency(inPence, 250, 'EUR')).toBeNull();
  });
});
