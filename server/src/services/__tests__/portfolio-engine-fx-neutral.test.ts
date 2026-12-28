import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Transaction, CashOperation, TickerMapEntry } from 'shared';

vi.mock('../stooq.js', () => ({
  fetchStooqPrice: vi.fn().mockResolvedValue(null),
  fetchStooqPreviousClose: vi.fn().mockResolvedValue(null),
  fetchStooqHistory: vi.fn().mockResolvedValue([]),
}));
vi.mock('../yahoo-finance.js', () => ({
  fetchYahooPrice: vi.fn().mockResolvedValue(null),
  fetchFxRate: vi.fn().mockResolvedValue(null),
  fetchYahooHistory: vi.fn(),
  fetchYahooHistoryDirect: vi.fn().mockResolvedValue(null),
  fetchYahooSplitEvents: vi.fn().mockResolvedValue([]),
}));

import { computePortfolioHistory } from '../portfolio-engine.js';
import * as yahoo from '../yahoo-finance.js';

type Point = { date: string; close: number };
const START = '2024-01-02';
const END = '2024-03-29';

/** Seria dni roboczych od START do END; `close` może zależeć od daty. */
function weekdays(close: (date: string) => number, from = START): Point[] {
  const out: Point[] = [];
  const cur = new Date(`${from}T00:00:00Z`);
  while (cur.toISOString().slice(0, 10) <= END) {
    const day = cur.getUTCDay();
    const date = cur.toISOString().slice(0, 10);
    if (day !== 0 && day !== 6) out.push({ date, close: close(date) });
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
}

function mockSeries(series: Record<string, Point[]>) {
  vi.mocked(yahoo.fetchYahooHistory).mockImplementation(async (symbol) => series[symbol] ?? []);
}

const AAPL: TickerMapEntry = {
  isin: 'US0378331005',
  ticker: 'AAPL',
  name: 'Apple',
  exchange: 'NASDAQ',
  currency: 'USD',
  priceSource: 'yahoo',
};
/** Kupno 10 × 100 USD; `paymentCurrency: 'PLN'` = broker przewalutowuje po swoim kursie. */
function buy(date: string, overrides: Partial<Transaction> = {}): Transaction {
  return {
    date: `${date}T10:00:00`,
    paperName: 'AAPL',
    isin: AAPL.isin,
    quantity: 10,
    side: 'K',
    price: 100,
    value: 1000,
    commission: 0,
    total: 1000,
    currency: 'USD',
    paymentCurrency: 'USD',
    source: 'bossa',
    ...overrides,
  } as Transaction;
}
const deposit = (amount: number, currency: string, date = START): CashOperation =>
  ({
    date: `${date}T00:00:00`,
    operationType: 'deposit',
    description: '',
    amount,
    currency,
  }) as CashOperation;

async function last(txs: Transaction[], ops: CashOperation[], base = 'PLN') {
  const { history } = await computePortfolioHistory(
    txs,
    ops,
    new Map([[AAPL.isin, AAPL]]),
    '',
    'none',
    undefined,
    END,
    [],
    base,
  );
  return history.at(-1)!;
}

const CHANGE = '2024-02-15';
const step = (before: number, after: number) =>
  weekdays((date) => (date < CHANGE ? before : after));

describe('computePortfolioHistory — zwrot bez wpływu walut', () => {
  beforeEach(() => vi.clearAllMocks());

  it('sam ruch kursu: zwykły zwrot +25%, bez walut 0%', async () => {
    mockSeries({ AAPL: step(100, 100), 'USDPLN=X': step(4, 5) });
    const p = await last([buy(START)], [deposit(1000, 'USD')]);
    expect(p.returnPct).toBeCloseTo(25, 6);
    expect(p.returnPctFxNeutral).toBeCloseTo(0, 6);
    expect(p.twrPct).toBeCloseTo(25, 6);
    expect(p.twrPctFxNeutral).toBeCloseTo(0, 6);
  });

  it('sam ruch ceny przy stałym kursie: oba zwroty takie same', async () => {
    mockSeries({ AAPL: step(100, 110), 'USDPLN=X': step(4, 4) });
    const p = await last([buy(START)], [deposit(1000, 'USD')]);
    expect(p.returnPct).toBeCloseTo(10, 6);
    expect(p.returnPctFxNeutral).toBeCloseTo(10, 6);
    expect(p.twrPctFxNeutral).toBeCloseTo(10, 6);
  });

  it('gotówka w walucie też jest ekspozycją', async () => {
    mockSeries({ AAPL: step(100, 100), 'USDPLN=X': step(4, 5) });
    const p = await last([buy(START)], [deposit(3000, 'USD')]);
    expect(p.returnPct).toBeCloseTo(25, 6);
    expect(p.returnPctFxNeutral).toBeCloseTo(0, 6);
  });

  it('zakup w dniu skoku kursu nie dostaje jego efektu', async () => {
    mockSeries({ AAPL: step(100, 100), 'USDPLN=X': step(4, 5) });
    const p = await last(
      [buy(CHANGE, { paymentCurrency: 'PLN', fxRate: 5 })],
      [deposit(5000, 'PLN')],
    );
    expect(p.returnPct).toBeCloseTo(0, 6);
    expect(p.returnPctFxNeutral).toBeCloseTo(0, 6);
    expect(p.twrPctFxNeutral).toBeCloseTo(0, 6);
  });

  it('odniesieniem jest waluta portfela: portfel w USD z akcjami w USD nie ma efektu', async () => {
    mockSeries({ AAPL: step(100, 110), 'USDPLN=X': step(4, 5) });
    const p = await last([buy(START)], [deposit(1000, 'USD')], 'USD');
    expect(p.returnPct).toBeCloseTo(10, 6);
    expect(p).not.toHaveProperty('returnPctFxNeutral');
    expect(p).not.toHaveProperty('twrPctFxNeutral');
  });
});
