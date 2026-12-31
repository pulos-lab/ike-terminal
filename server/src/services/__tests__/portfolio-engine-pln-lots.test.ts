import { describe, it, expect, vi } from 'vitest';
import type { Transaction, TickerMapEntry } from 'shared';

vi.mock('../yahoo-finance.js', async (original) => ({
  ...(await original<typeof import('../yahoo-finance.js')>()),
  fetchYahooPrice: vi.fn().mockResolvedValue({ price: 90, currency: 'USD' }),
  fetchYahooHistory: vi.fn().mockResolvedValue([]),
  fetchYahooSplitEvents: vi.fn().mockResolvedValue([]),
}));

import { computeOpenPositions, computeClosedTrades } from '../portfolio-engine.js';

/**
 * Bossa zapisuje akcje z USA kupione za złotówki w całości w PLN (cena przeliczona kursem
 * brokera), a notowanie mamy w USD.
 */
const NFLX: TickerMapEntry = {
  isin: 'US64110L1061',
  ticker: 'NFLX',
  name: 'Netflix, Inc.',
  exchange: 'NASDAQ',
  currency: 'USD',
  priceSource: 'yahoo',
};
const tx = (over: Partial<Transaction>): Transaction => ({
  id: 1,
  date: '2026-02-13T15:30:00',
  paperName: 'Netflix, Inc.',
  isin: NFLX.isin,
  quantity: 10,
  side: 'K',
  price: 280,
  value: 2800,
  commission: 14,
  total: 2814,
  currency: 'PLN',
  paymentCurrency: 'PLN',
  source: 'bossa',
  ...over,
});
const map = new Map([[NFLX.isin, NFLX]]);

describe('akcje z USA kupione za złotówki', () => {
  it('otwarta pozycja: wartość z kursu w USD, koszt i wynik w złotych', async () => {
    const { positions } = await computeOpenPositions(
      [tx({})],
      map,
      [],
      { PLN: 1, USD: 4 },
      { skipSplitDetection: true },
    );
    // 10 × 90 USD × 4,00 = 3600 zł; koszt z pliku 2800 zł, bez ponownego mnożenia przez kurs.
    expect(positions).toHaveLength(1);
    expect(positions[0]).toMatchObject({
      currency: 'USD',
      currentPrice: 90,
      currentValuePln: 3600,
      profitLossPln: 800,
      resultFx: 'included',
    });
    // Średnia cena w USD jest po DZISIEJSZYM kursie: 280 zł / 4,00.
    expect(positions[0].avgBuyPrice).toBeCloseTo(70);
  });

  it('sprzedaż w złotych: wynik wprost z kwot w PLN', () => {
    const sell = tx({ id: 2, date: '2026-05-13T15:30:00', side: 'S', price: 300, value: 3000 });
    const [closed] = computeClosedTrades([tx({}), { ...sell, total: 2986 }], map);
    expect(closed).toMatchObject({ currency: 'PLN', profitLoss: 3000 - 2800 - 28 });
  });
});
