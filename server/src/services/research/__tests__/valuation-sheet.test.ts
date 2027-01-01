/** Arkusz wyceny: skąd się biorą propozycje i czego celowo nie proponujemy. */
import { describe, expect, it } from 'vitest';
import { valueScenarios } from 'shared';
import { toSnapshot, type CollectedCompany } from '../../valuation/company-snapshot.js';
import { buildValuationSheet } from '../valuation-sheet.js';

const TODAY = '2026-12-28';
const range = (
  low: number,
  avg: number,
  high: number,
  yearAgo: number | null,
  currency = 'USD',
) => ({
  low,
  avg,
  high,
  analysts: 10,
  yearAgo,
  currency,
});
const year = (end: number, revenue: number, operatingIncome: number, netIncome: number) => ({
  end: `${end}-12-31`,
  revenue: { Yahoo: revenue, SEC: revenue },
  operatingIncome,
  netIncome,
});

/** Spółka: 1 mln akcji po 100 USD, przychody 50 mln, marża 14%, podatek 20%. */
function collected(change: (c: CollectedCompany) => void = () => {}): CollectedCompany {
  const c = {
    name: 'Spółka',
    sources: { Yahoo: 'ok', SEC: 'ok', Nasdaq: 'ok', BiznesRadar: 'not-applicable' },
    data: {
      symbol: 'ABC',
      price: { value: 100, currency: 'USD', asOf: '2026-12-24' },
      marketCap: 100e6,
      reportingCurrency: 'USD',
      fx: {},
      shares: { balance: 1e6, asOf: '2026-09-30' },
      splits: [],
      annual: [
        year(2022, 40e6, 5e6, 4e6),
        year(2023, 43e6, 5.6e6, 4.4e6),
        year(2024, 46e6, 6.2e6, 4.8e6),
        year(2025, 50e6, 7e6, 5.6e6),
      ],
      estimates: [
        { end: '2026-12-31', revenue: range(54e6, 55e6, 57e6, 50e6), eps: range(5.8, 6, 6.6, 5.6) },
        { end: '2027-12-31', revenue: range(56e6, 60e6, 65e6, null), eps: range(6, 7, 8, null) },
      ],
      epsSecondSource: [],
      reportedPeriods: [],
      balance: { cashAsOf: '2026-09-30', debtAsOf: '2026-09-30' },
      lastReportEnd: '2026-09-30',
      isFinancial: false,
      failedSources: [],
    },
    facts: {
      cash: { end: '2026-09-30', value: 3e6, source: 'Yahoo' },
      debt: { end: '2026-09-30', value: 1e6, source: 'Yahoo' },
      taxRates: [2022, 2023, 2024, 2025].map((y) => ({ end: `${y}-12-31`, value: 0.2 })),
      freeCashFlow: [
        { end: '2024-12-31', value: 2.4e6 },
        { end: '2025-12-31', value: 2.8e6 },
      ],
      brokerForecast: null,
      companyReport: null,
      estimatesFromBroker: false,
      priceTarget: { low: 80, avg: 120, high: 150, analysts: 7 },
      epsOutlook: [
        { end: '2027-12-31', low: 5, avg: 7, high: 8, analysts: 5, currency: 'USD' },
        { end: '2028-12-31', low: 6, avg: 7.7, high: 10, analysts: 3, currency: 'USD' },
      ],
      ttm: [],
      commonEquity: null,
      freeCashFlowTtm: null,
      quarterlyNetIncome: {},
      quarterlyRevenue: {},
      quarters: null,
      stats: { dividend: null },
    },
  } as unknown as CollectedCompany;
  change(c);
  return c;
}
const build = (change?: (c: CollectedCompany) => void, price?: number) =>
  buildValuationSheet(
    'ABC',
    toSnapshot(collected(change), TODAY, 0),
    price == null ? null : { price },
    TODAY,
  );

describe('buildValuationSheet', () => {
  it('propozycje odtwarzają prognozy analityków', () => {
    const sheet = build().sheet!;
    expect(sheet.suggested.growth1).toEqual([0.08, 0.1, 0.14]);
    expect(sheet.known).toEqual({ price: 100, shares: 1e6, taxRate: 0.2, netCash: 2e6 });
    const results = valueScenarios(sheet, {});
    results.forEach((r, i) => {
      expect(r.eps[0]).toBeCloseTo([5.8, 6, 6.6][i], 1);
      expect(r.annualReturn).not.toBeNull();
    });
    // CAGR 7,7% i drugi rok 9,1% → 8%, a warianty ±5 punktów.
    expect(sheet.suggested.laterGrowth).toEqual([0.03, 0.08, 0.13]);
    // Dzisiejsze P/E 16,7.
    expect(sheet.suggested.exitPe).toEqual([13, 17, 21]);
    // Połowa zysku zostaje w wolnych przepływach: 6 mln × 0,5 / 100 mln.
    expect(sheet.suggested.cashYield[1]).toBeCloseTo(0.03);
    expect(sheet.forecasts.epsThirdYear?.growth[1]).toBeCloseTo(0.1);
  });

  it('polskiej spółce z przypadkowo niskim podatkiem proponuje stawkę CIT', () => {
    const withTax = (symbol: string, rates: number[], currency = 'PLN') => {
      const c = collected((x) => {
        x.data.symbol = symbol;
        x.data.price.currency = currency;
        x.data.reportingCurrency = currency;
        x.data.fx = { USD: 1 };
        x.facts.taxRates = rates.map((value, i) => ({ end: `${2021 + i}-12-31`, value }));
      });
      const { sheet } = buildValuationSheet(symbol, toSnapshot(c, TODAY, 0), null, TODAY);
      return [sheet!.known.taxRate, sheet!.hints.replacedTaxRate];
    };
    // Sevenet: trzy lata z ujemnym podatkiem i dwa z niskim.
    expect(withTax('SEV.WA', [-0.469, -0.218, 0.017, -0.269, 0.126])).toEqual([0.19, 0.072]);
    // CD Projekt płaci mało co roku (IP Box), więc to jego prawdziwa stawka.
    expect(withTax('CDR.WA', [0.047, 0.117, 0.107, -0.093, 0.032])).toEqual([0.076, null]);
    expect(withTax('XTB.WA', [0.18, 0.17])).toEqual([0.175, null]);
    expect(withTax('ABC', [0.02, 0.1], 'USD')).toEqual([0.06, null]);
  });

  it('ceny docelowe domów maklerskich stoją osobno, także bez prognoz', () => {
    const rec = (broker: string, target: number | null) => ({
      date: '2026-11-29',
      broker,
      rating: 'Kupuj',
      target,
      priceAtIssue: 90,
    });
    const { sheet } = build((c) => {
      c.data.price.currency = 'PLN';
      c.data.reportingCurrency = 'PLN';
      c.data.fx = { USD: 1 };
      c.facts.recommendations = {
        source: 'Bankier',
        url: 'https://example.test',
        items: [rec('A', 120), rec('B', null), rec('C', 90)],
      };
    });
    expect(sheet!.forecasts.brokerTarget).toMatchObject({
      values: [90, 105, 120],
      brokers: 2,
      latest: '2026-11-29',
      items: [
        { broker: 'A', target: 120 },
        { broker: 'C', target: 90 },
      ],
    });
    expect(build().sheet!.forecasts.brokerTarget).toBeNull();
  });

  it('bierze bieżący kurs, nie ten sprzed kilku godzin', () => {
    const sheet = build(undefined, 50).sheet!;
    expect(sheet.known.price).toBe(50);
    expect(sheet.suggested.exitPe[1]).toBe(8.5);
  });

  it('kurs w pensach, sprawozdania w dolarach: wszystko wychodzi w funtach', () => {
    const { sheet } = build((c) => {
      c.data.price = { value: 8000, currency: 'GBp', asOf: '2026-12-24' };
      c.data.marketCap = 80e6;
      c.data.fx = { USD: 1.25 };
      c.facts.priceTarget = { low: 7000, avg: 9000, high: 9900, analysts: 5 };
    });
    expect(sheet).toMatchObject({
      currency: 'GBP',
      lastRevenue: 40e6,
      known: { price: 80, shares: 1e6, netCash: 1.6e6 },
      forecasts: { priceTarget: { values: [70, 90, 99] } },
    });
    expect(valueScenarios(sheet!, {})[1].eps[0]).toBeCloseTo(6 / 1.25, 1);
  });

  it('nie podpowiada marży i P/E, gdy zysku nie było albo dopiero skoczył', () => {
    const loss = build((c) => (c.data.annual[3].netIncome = -1e6)).sheet!;
    const jump = build((c) => (c.data.annual[3].operatingIncome = 25e6)).sheet!;
    for (const sheet of [loss, jump]) {
      expect(sheet.hints.openEnded).toBe(true);
      expect(sheet.suggested.margin).toEqual([null, null, null]);
      expect(sheet.suggested.exitPe).toEqual([null, null, null]);
      expect(sheet.hints.analystMargins[0]).toBeGreaterThan(0);
      expect(valueScenarios(sheet, {})[1].annualReturn).toBeNull();
    }
  });

  it('spółka finansowa: bez gotówki klientów, wypłaty według dywidendy', () => {
    const sheet = build((c) => {
      c.data.isFinancial = true;
      c.facts.stats.dividend = 2.8;
    }).sheet!;
    expect(sheet.known.netCash).toBe(0);
    expect(sheet.hints.cashYield).toEqual({ value: 0.028, from: 'dividend' });
    expect(sheet.suggested.cashYield[1]).toBeCloseTo(0.03);
  });

  it('nieznany dług zostaje pusty, a nie zerowy', () => {
    const sheet = build((c) => {
      c.facts.debt = null;
      c.data.balance.debtAsOf = null;
    }).sheet!;
    expect(sheet.known.netCash).toBeNull();
    expect(valueScenarios(sheet, {})[1].annualReturn).toBeNull();
  });

  it('jeden analityk: warianty marży rozsuwamy o 10%', () => {
    const [low, base, high] = build((c) => {
      c.data.estimates[0].eps = { ...range(6, 6, 6, 5.6), analysts: 1 };
    }).sheet!.suggested.margin;
    expect(low! / base!).toBeCloseTo(0.9, 1);
    expect(high! / base!).toBeCloseTo(1.1, 1);
  });

  describe('raport GPW', () => {
    const forecast = {
      broker: 'DM A',
      date: '2026-11-30',
      url: 'https://example.test',
      years: [
        { end: '2026-12-31', revenue: 54e6, netIncome: 5.5e6 },
        { end: '2027-12-31', revenue: 60e6, netIncome: 6.5e6 },
        { end: '2028-12-31', revenue: 72e6, netIncome: 7.8e6 },
      ],
    };

    it('obok Yahoo pokazuje swoje liczby i daje trzeci rok', () => {
      const { forecasts, suggested } = build((c) => {
        c.facts.brokerForecast = forecast;
        c.facts.epsOutlook = [];
      }).sheet!;
      expect(forecasts.revenue.map((r) => r.broker)).toEqual([54e6, 60e6]);
      expect(forecasts.eps.map((r) => r.broker)).toEqual([5.5, 6.5]);
      expect(forecasts.revenueThirdYear).toMatchObject({ end: '2028-12-31', analysts: 1 });
      expect(forecasts.epsThirdYear).toMatchObject({ from: 'broker', values: [7.8, 7.8, 7.8] });
      expect(forecasts.broker).toMatchObject({ name: 'DM A', only: false });
      expect(suggested.growth1[1]).toBeCloseTo(0.1);
      // 72/60, a dalej już zwykły trend.
      expect(suggested.growth3).toEqual([0.15, 0.2, 0.25]);
      expect(suggested.laterGrowth).toEqual([0.03, 0.08, 0.13]);
    });

    it('jako jedyna prognoza nie powtarza się w dopiskach', () => {
      const { forecasts } = build((c) => {
        c.facts.brokerForecast = forecast;
        c.facts.estimatesFromBroker = true;
      }).sheet!;
      expect(forecasts.revenue.map((r) => r.broker)).toEqual([null, null]);
      expect(forecasts.broker?.only).toBe(true);
      expect(forecasts.epsThirdYear?.from).toBe('nasdaq');
    });
  });

  it('bez prognoz zostaje historia i puste założenia', () => {
    const { sheet } = build((c) => (c.data.estimates = []));
    expect(sheet).toMatchObject({ firstYearEnd: '2026-12-31', forecasts: { revenue: [] } });
    expect(sheet!.suggested.growth1).toEqual([null, null, null]);
    expect(sheet!.suggested.growth3[1]).toBeCloseTo(0.08);
  });

  it('zablokowane dane nie dają arkusza, tylko powód z polską datą', () => {
    const result = build((c) => (c.data.price.asOf = '2026-10-01'));
    expect(result.sheet).toBeNull();
    expect(result.findings.find((f) => f.level === 'block')?.message).toContain('01.10.2026');
  });
});
