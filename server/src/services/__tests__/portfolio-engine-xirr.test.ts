import { describe, it, expect, vi } from 'vitest';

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

import { computeXirr } from '../portfolio-engine.js';

describe('computeXirr', () => {
  it('pusty portfel (brak wpłat, wartość 0) daje 0, nie punkt startowy 10%', () => {
    expect(computeXirr([], 0)).toBe(0);
  });

  it('zwykły przypadek nadal liczy stopę: 1000 zł wpłacone rok temu, dziś 1100 zł ≈ 10%', () => {
    const yearAgo = new Date(Date.now() - 365 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    expect(computeXirr([{ date: yearAgo, amount: 1000 }], 1100)).toBeCloseTo(0.1, 2);
  });
});
