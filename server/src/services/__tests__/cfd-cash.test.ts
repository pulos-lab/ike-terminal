import { describe, it, expect } from 'vitest';
import type { Transaction } from 'shared';
import { settleCfdCash } from '../cfd-cash.js';
import { computeCashBalances } from '../portfolio-engine.js';
import { buildCashDeltas } from '../interest-scanner.js';

const leg = (side: 'K' | 'S', total: number, extra: Partial<Transaction> = {}): Transaction => ({
  date: side === 'K' ? '2024-01-03T11:00:00' : '2024-01-04T11:00:00',
  paperName: 'GOLD',
  isin: 'GOLD',
  quantity: 1,
  side,
  price: total,
  value: total,
  commission: 0,
  total,
  currency: 'PLN',
  paymentCurrency: 'PLN',
  category: 'cfd',
  source: 'xtb',
  cfdPositionId: '502',
  ...extra,
});
const cash = (txs: Transaction[]) => computeCashBalances(txs, []).PLN ?? 0;

describe('settleCfdCash — gotówka z CFD = wynik netto brokera', () => {
  it('long: wynik minus prowizja, swap i rollover, nie różnica cen nóg', () => {
    const close = leg('S', 201, { cfdGrossProfit: 400, commission: 4, swap: 6, rollover: 3 });
    expect(cash([leg('K', 200), close])).toBe(387);
  });

  it('short ze stratą: noga zamykająca to kupno', () => {
    const open = leg('S', 200);
    const close = leg('K', 210, { cfdGrossProfit: -500, swap: 5 });
    expect(cash([open, close])).toBe(-505);
  });

  it('pozycja zamykana w częściach: każda dostaje swój udział nogi otwarcia', () => {
    const txs = [
      leg('K', 200, { quantity: 4 }),
      leg('S', 51, { quantity: 1, cfdGrossProfit: 100 }),
      leg('S', 156, { quantity: 3, cfdGrossProfit: 300 }),
    ];
    expect(settleCfdCash(txs).map((t) => t.total)).toEqual([200, 150, 450]);
    expect(cash(txs)).toBe(400);
  });

  it('otwarta pozycja, brak wyniku z pliku, brak nogi otwarcia i akcje zostają bez zmian', () => {
    const share = leg('S', 70, { category: 'stock', cfdPositionId: undefined });
    for (const txs of [
      [leg('K', 200)],
      [leg('K', 200), leg('S', 201)],
      [leg('S', 201, { cfdGrossProfit: 400 })],
      [share],
    ]) {
      expect(settleCfdCash(txs)).toEqual(txs);
    }
  });

  it('nie zmienia zapisanych transakcji, a odsetki od gotówki liczą się od tego samego salda', () => {
    const txs = [leg('K', 200), leg('S', 201, { cfdGrossProfit: 400 })];
    const deltas = buildCashDeltas(txs, []);
    expect(deltas.reduce((s, d) => s + d.amount, 0)).toBe(cash(txs));
    expect(txs[1].total).toBe(201);
  });
});
