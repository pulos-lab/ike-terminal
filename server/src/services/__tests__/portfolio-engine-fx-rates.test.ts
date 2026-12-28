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

const CSU: TickerMapEntry = {
  isin: 'CA21037X1006',
  ticker: 'CSU.TO',
  name: 'Constellation',
  exchange: 'TSX',
  currency: 'CAD',
  priceSource: 'yahoo',
};
const cadBuy: Transaction = {
  date: `${START}T10:00:00`,
  paperName: 'CSU',
  isin: CSU.isin,
  quantity: 1,
  side: 'K',
  price: 100,
  value: 100,
  commission: 0,
  total: 100,
  currency: 'CAD',
  paymentCurrency: 'CAD',
  source: 'bossa',
} as Transaction;
const deposit = (amount: number, currency: string, date = START): CashOperation =>
  ({
    date: `${date}T00:00:00`,
    operationType: 'deposit',
    description: '',
    amount,
    currency,
  }) as CashOperation;

function run(
  txs: Transaction[],
  ops: CashOperation[],
  opts: { base?: string; benchmark?: string; start?: string } = {},
) {
  return computePortfolioHistory(
    txs,
    ops,
    new Map(txs.length > 0 ? [[CSU.isin, CSU]] : []),
    opts.benchmark ?? '',
    opts.benchmark ? 'yahoo' : 'none',
    undefined,
    END,
    [],
    opts.base ?? 'PLN',
  );
}

describe('computePortfolioHistory — kursy walut', () => {
  beforeEach(() => vi.clearAllMocks());

  it('waluta bez historii do PLN (CAD) jest liczona przez USD, nie po stałej 2,95', async () => {
    mockSeries({
      'CSU.TO': weekdays(() => 100),
      'CADUSD=X': weekdays(() => 0.75),
      'USDPLN=X': weekdays(() => 4),
    });
    const { history } = await run([cadBuy], [deposit(100, 'CAD')]);
    expect(history.at(-1)!.portfolioValue).toBeCloseTo(300, 6);
  });

  it('dziurawa seria bezpośrednia: punkty zostają, luki uzupełnia kurs przez USD', async () => {
    mockSeries({
      'CSU.TO': weekdays(() => 100),
      'CADPLN=X': [
        { date: START, close: 3.1 },
        { date: '2024-02-01', close: 3.2 },
      ],
      'CADUSD=X': weekdays(() => 0.75),
      'USDPLN=X': weekdays(() => 4),
    });
    const { history } = await run([cadBuy], [deposit(100, 'CAD')]);
    const at = (date: string) => history.find((p) => p.date === date)!.portfolioValue;
    expect(at('2024-02-01')).toBeCloseTo(320, 6);
    expect(at('2024-02-02')).toBeCloseTo(300, 6);
  });

  it('pełna seria bezpośrednia nie pyta o kurs przez USD', async () => {
    mockSeries({ 'CSU.TO': weekdays(() => 100), 'CADPLN=X': weekdays(() => 2.9) });
    const { history } = await run([cadBuy], [deposit(100, 'CAD')]);
    expect(history.at(-1)!.portfolioValue).toBeCloseTo(290, 6);
    const symbols = vi.mocked(yahoo.fetchYahooHistory).mock.calls.map(([symbol]) => symbol);
    expect(symbols).not.toContain('CADUSD=X');
  });

  it('waluta portfela spoza danych ma prawdziwy kurs, nie stałą', async () => {
    mockSeries({ 'EURPLN=X': weekdays(() => 5) });
    const { history } = await run([], [deposit(1000, 'PLN')], { base: 'EUR' });
    expect(history.at(-1)!.portfolioValue).toBeCloseTo(200, 6);
  });

  it('benchmark w USD przy portfelu tylko w PLN uwzględnia ruch dolara', async () => {
    mockSeries({
      '^GSPC': weekdays(() => 5000),
      'USDPLN=X': weekdays((date) => (date < '2024-02-15' ? 4 : 5)),
    });
    // Druga wpłata trzyma historię do marca (pusty portfel kończy ją na ostatniej operacji).
    const { history } = await run([], [deposit(1000, 'PLN'), deposit(1000, 'PLN', '2024-03-01')], {
      benchmark: '^GSPC',
    });
    // 1000 zł po 4,00 → 1250 zł po 5,00; do tego świeża wpłata 1000 zł.
    expect(history.at(-1)!.benchmarkValue).toBeCloseTo(2250, 6);
  });

  it('start w weekend bierze pierwszy znany kurs — bez skoku w poniedziałek', async () => {
    mockSeries({ 'USDPLN=X': weekdays(() => 3.6, '2024-01-08') });
    const { history } = await run([], [deposit(100, 'USD', '2024-01-06')]);
    expect(history[0].date).toBe('2024-01-06');
    expect(history[0].portfolioValue).toBeCloseTo(360, 6);
  });
});
