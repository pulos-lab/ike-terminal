import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import type { Server } from 'http';
import { DEFAULT_FX_PLN } from 'shared';
import type { LiveFxRatesResponse, LivePricesResponse } from 'shared';

// DATA_DIR przed importem modułów dotykających config
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ike-test-fx-rates-'));
process.env.DATA_DIR = tmpDir;

// Sieć zamockowana — test pilnuje kontraktu: /fx zwraca 4 pary (z fallbackiem
// na stałe) i NIE wycenia papierów portfela, bo właśnie to spowalniało kafle.
const fetchFxRate = vi.fn();
const fetchYahooPrice = vi.fn();
const primeYahooQuotes = vi.fn();

vi.mock('../../services/yahoo-finance.js', () => ({
  fetchYahooPrice: (...args: unknown[]) => fetchYahooPrice(...args),
  fetchFxRate: (...args: unknown[]) => fetchFxRate(...args),
  fetchYahooHistory: vi.fn(),
}));
vi.mock('../../services/yahoo-quotes.js', () => ({
  primeYahooQuotes: (...args: unknown[]) => primeYahooQuotes(...args),
}));
vi.mock('../../services/stooq.js', () => ({
  fetchStooqPrice: vi.fn(),
  fetchStooqHistory: vi.fn(),
}));
vi.mock('../../services/biznesradar.js', () => ({
  fetchBiznesradarPrice: vi.fn(),
  fetchBiznesradarHistory: vi.fn(),
}));
vi.mock('../../services/stockwatch-bonds.js', () => ({
  fetchStockwatchBondPrice: vi.fn(),
}));

let server: Server;
let baseUrl: string;

const RATES: Record<string, number> = {
  USDPLN: 3.61,
  CADPLN: 2.62,
  EURPLN: 4.21,
  GBPPLN: 4.83,
};

beforeAll(async () => {
  const { upsertTickerMapEntry } = await import('../../db/ticker-map-repo.js');
  // Jeden papier w portfelu — /live musiałby go wycenić, /fx nie może go dotknąć.
  upsertTickerMapEntry(
    {
      isin: 'US0378331005',
      ticker: 'AAPL',
      name: 'Apple Inc.',
      exchange: 'NASDAQ',
      currency: 'USD',
    },
    'default',
  );

  const { default: pricesRouter } = await import('../prices.js');
  const app = express();
  app.use((req, _res, next) => {
    req.portfolioId = 'default';
    next();
  });
  app.use('/api/prices', pricesRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Brak portu testowego');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  fetchFxRate.mockReset();
  fetchYahooPrice.mockReset();
  primeYahooQuotes.mockReset();
  primeYahooQuotes.mockResolvedValue({ primed: 0, missed: [] });
  fetchFxRate.mockImplementation(async (pair: string) => RATES[pair] ?? null);
  fetchYahooPrice.mockResolvedValue({ price: 250, currency: 'USD' });
});

describe('GET /prices/fx', () => {
  it('zwraca 4 kursy i nie wycenia papierów portfela', async () => {
    const res = await fetch(`${baseUrl}/api/prices/fx`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as LiveFxRatesResponse;

    expect(body.fx).toEqual(RATES);
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
    expect(fetchYahooPrice).not.toHaveBeenCalled();
    // Batch dostaje wyłącznie pary walutowe — żadnych tickerów portfela.
    expect(primeYahooQuotes).toHaveBeenCalledTimes(1);
    expect(primeYahooQuotes.mock.calls[0][0]).toEqual([
      'USDPLN=X',
      'CADPLN=X',
      'EURPLN=X',
      'GBPPLN=X',
    ]);
  });

  it('brak kursu ze źródła → stała z DEFAULT_FX_PLN', async () => {
    fetchFxRate.mockImplementation(async (pair: string) =>
      pair === 'GBPPLN' ? null : RATES[pair],
    );
    const body = (await (await fetch(`${baseUrl}/api/prices/fx`)).json()) as LiveFxRatesResponse;
    expect(body.fx.GBPPLN).toBe(DEFAULT_FX_PLN.GBP);
    expect(body.fx.USDPLN).toBe(RATES.USDPLN);
  });
});

describe('GET /prices/live', () => {
  it('nadal zwraca kursy tym samym kształtem co /fx', async () => {
    const res = await fetch(`${baseUrl}/api/prices/live`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as LivePricesResponse;
    expect(body.fx).toEqual(RATES);
    expect(body.prices.AAPL).toEqual({ price: 250, currency: 'USD' });
  });
});
