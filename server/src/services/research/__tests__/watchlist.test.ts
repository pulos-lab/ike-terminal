import { describe, expect, it } from 'vitest';
import type { PortfolioPositionsResponse } from 'shared';
import { buildWatchlist } from '../watchlist.js';

const position = (ticker: string, exchange: string, category = 'stock') => ({
  ticker,
  exchange,
  category,
  paperName: ticker,
});

describe('buildWatchlist', () => {
  it('bierze spółki z GPW i NewConnect, a pomija obligacje i ETF-y', async () => {
    const positions = [
      position('CDR.WA', 'GPW'),
      position('4MB.WA', 'NC'),
      position('FPC0733', 'CATALYST'),
      position('VWCE.DE', 'XETRA', 'etf'),
    ];
    const { items } = await buildWatchlist(
      ['p1'],
      [],
      async () => ({ positions }) as unknown as PortfolioPositionsResponse,
    );
    expect(items.map((i) => i.symbol)).toEqual(['4MB.WA', 'CDR.WA']);
  });
});
