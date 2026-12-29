import { beforeEach, describe, expect, it, vi } from 'vitest';

const prime = vi.fn(async (_symbols: string[]) => ({ primed: 0, missed: [] }));
vi.mock('../../yahoo-quotes.js', () => ({
  primeYahooQuotes: (symbols: string[]) => prime(symbols),
  summarizeQuoteFreshness: () => ({ ttlSeconds: 900, asOf: null, marketOpen: true }),
}));
vi.mock('../../yahoo-finance.js', () => ({
  fetchYahooPrice: async () => ({ price: 5, currency: 'USD', previousClose: 4 }),
}));
const { getLiveQuote, quoteRefreshAt } = await import('../live-quote.js');

beforeEach(() => prime.mockClear());

describe('getLiveQuote', () => {
  it('spółki zapytane naraz idą do Yahoo jednym zapytaniem', async () => {
    const quotes = await Promise.all(['AAPL', 'MSFT', 'AAPL', 'CDR.WA'].map(getLiveQuote));
    expect(quotes.every((q) => q?.price === 5)).toBe(true);
    expect(prime.mock.calls).toEqual([[['AAPL', 'MSFT', 'CDR.WA']]]);
    await getLiveQuote('NVDA');
    expect(prime).toHaveBeenLastCalledWith(['NVDA']);
  });
});

describe('quoteRefreshAt', () => {
  it('wyrównuje termin do pełnej minuty, żeby kafle odświeżały się razem', () => {
    const a = quoteRefreshAt('AAPL', Date.parse('2026-01-05T15:00:02Z'));
    const b = quoteRefreshAt('MSFT', Date.parse('2026-01-05T15:00:41Z'));
    expect([a, b]).toEqual(Array(2).fill('2026-01-05T15:16:00.000Z'));
  });
});
