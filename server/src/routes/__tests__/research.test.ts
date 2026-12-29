/** Trasy modułu Research: czyja lista, co wolno gościowi demo, co mówimy przy błędzie. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import type { Server } from 'http';
import { DEMO_USER_ID } from 'shared';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ike-test-research-'));
process.env.DATA_DIR = tmpDir;

const snapshotGet = vi.fn();
const loadPositions = vi.fn();
const portfolios = vi.fn();
vi.mock('../../services/valuation/company-snapshot.js', async (original) => ({
  ...(await original<object>()),
  getSnapshotService: () => ({ get: snapshotGet }),
}));
vi.mock('../../services/positions-memo.js', () => ({
  buildPositionsViewMemoized: (id: string) => loadPositions(id),
}));
vi.mock('../../db/portfolio-registry.js', () => ({
  getAllPortfolios: (id: string) => portfolios(id),
}));
vi.mock('../../services/yahoo-finance.js', () => ({
  fetchYahooPrice: async () => ({ price: 5, previousClose: 4, currency: 'USD' }),
  yahooAuthedJson: async () => ({
    status: 'ok',
    json: {
      chart: {
        result: [{ meta: {}, timestamp: [1_798_100_000], indicators: { quote: [{ close: [5] }] } }],
      },
    },
  }),
  fetchFxRate: vi.fn(),
  fetchYahooSplitHistory: vi.fn(),
}));

let server: Server;
let base: string;
let user = 'u1';
let closeDb: () => void;

beforeAll(async () => {
  const { default: router } = await import('../research.js');
  closeDb = (await import('../../auth.js')).closeAuthDb;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = user;
    next();
  });
  app.use('/r', router);
  await new Promise<void>((done) => {
    server = app.listen(0, '127.0.0.1', done);
  });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/r`;
});
afterAll(async () => {
  await new Promise((done) => server.close(done));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
beforeEach(() => {
  user = 'u1';
  portfolios.mockReturnValue([{ id: 'p1' }]);
  loadPositions.mockResolvedValue({
    positions: [
      { ticker: 'NVDA', paperName: 'NVIDIA', category: 'stock' },
      { ticker: 'VWCE.DE', paperName: 'Vanguard', category: 'etf' },
      { ticker: 'ABC', paperName: 'Obligacja', exchange: 'CATALYST' },
    ],
  });
  snapshotGet.mockResolvedValue({ status: 'ok', snapshot: { name: 'Apple' } });
});

const call = async (method: string, url: string, body?: object) => {
  const r = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
};
const symbols = async () =>
  (await call('GET', '/watchlist')).body.items.map((i: { symbol: string }) => i.symbol);

describe('watchlista', () => {
  it('łączy akcje z portfela z dodanymi, bez ETF-ów i obligacji', async () => {
    expect(await symbols()).toEqual(['NVDA']);
    expect((await call('POST', '/watchlist', { symbol: ' aapl ' })).status).toBe(201);
    expect((await call('GET', '/watchlist')).body.items).toEqual([
      { symbol: 'AAPL', name: 'Apple', owned: false, watched: true },
      { symbol: 'NVDA', name: 'NVIDIA', owned: true, watched: false },
    ]);
  });

  it('lista jednego użytkownika nie trafia do drugiego', async () => {
    user = 'u2';
    expect(await symbols()).toEqual(['NVDA']);
    await call('DELETE', '/watchlist/AAPL');
    user = 'u1';
    expect(await symbols()).toEqual(['AAPL', 'NVDA']);
    expect((await call('DELETE', '/watchlist/AAPL')).status).toBe(200);
    expect(await symbols()).toEqual(['NVDA']);
  });

  it('usunięta spółka z portfela nie wraca sama, a po dodaniu jest znów „z portfela”', async () => {
    user = 'ukrywa';
    await call('DELETE', '/watchlist/NVDA');
    expect(await symbols()).toEqual([]);
    snapshotGet.mockClear();
    expect((await call('POST', '/watchlist', { symbol: 'NVDA' })).status).toBe(201);
    expect(snapshotGet).not.toHaveBeenCalled();
    expect((await call('GET', '/watchlist')).body.items).toEqual([
      { symbol: 'NVDA', name: 'NVIDIA', owned: true, watched: false },
    ]);
  });

  it('usuniętą i sprzedaną spółkę da się dodać do obserwowanych', async () => {
    user = 'sprzedal';
    await call('DELETE', '/watchlist/NVDA');
    loadPositions.mockResolvedValue({ positions: [] });
    expect((await call('POST', '/watchlist', { symbol: 'NVDA' })).status).toBe(201);
    expect((await call('GET', '/watchlist')).body.items).toMatchObject([
      { symbol: 'NVDA', owned: false, watched: true },
    ]);
  });

  it('nie dodaje tego, czego nie umiemy pokazać, i mówi dlaczego', async () => {
    for (const [status, code] of [
      ['unknown', 404],
      ['unsupported', 422],
      ['unavailable', 503],
    ] as const) {
      snapshotGet.mockResolvedValue({ status });
      const r = await call('POST', '/watchlist', { symbol: 'SPY' });
      expect(r.status).toBe(code);
      expect(r.body.error).toMatch(/\.$/);
    }
    snapshotGet.mockClear();
    expect((await call('POST', '/watchlist', { symbol: '../x' })).status).toBe(400);
    expect(snapshotGet).not.toHaveBeenCalled();
    expect(await symbols()).toEqual(['NVDA']);
  });

  it('pilnuje limitu, ale pozwala ponowić dodanie obecnej spółki', async () => {
    user = 'full';
    for (let i = 0; i < 50; i++) await call('POST', '/watchlist', { symbol: `T${i}` });
    expect((await call('POST', '/watchlist', { symbol: 'NEW' })).status).toBe(409);
    expect((await call('POST', '/watchlist', { symbol: 'T7' })).status).toBe(201);
  });

  it('błąd jednego portfela nie zabiera reszty listy', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    portfolios.mockReturnValue([{ id: 'zly' }, { id: 'p1' }]);
    loadPositions.mockRejectedValueOnce(new Error('x'));
    const { body } = await call('GET', '/watchlist');
    expect(body).toMatchObject({ incomplete: true, items: [{ symbol: 'NVDA' }] });
    vi.restoreAllMocks();
  });
});

describe('zapis wyceny', () => {
  const url = '/company/AAPL/valuation';
  const body = { firstYearEnd: '2026-12-31', values: { 'margin.1': 0.3, 'exitPe.0': null } };
  const saved = async () => {
    const { getSavedValuation } = await import('../../db/valuation-repo.js');
    return getSavedValuation(user, 'AAPL');
  };

  it('wraca tylko do właściciela, a pusty zestaw go kasuje', async () => {
    expect((await call('PUT', url, body)).status).toBe(200);
    expect(await saved()).toEqual(body);
    user = 'u2';
    expect(await saved()).toBeNull();
    user = 'u1';
    await call('PUT', url, { ...body, values: {} });
    expect(await saved()).toBeNull();
  });

  it('odrzuca nieznane pola i złe daty', async () => {
    expect((await call('PUT', url, { ...body, values: { x: 1 } })).status).toBe(400);
    expect((await call('PUT', url, { ...body, firstYearEnd: '2026' })).status).toBe(400);
    expect((await call('PUT', url)).status).toBe(400);
    expect(await saved()).toBeNull();
  });
});

describe('gość demo', () => {
  it('zobaczy spółki z portfela demo, ale nie odpyta serwisów o dowolny symbol', async () => {
    user = DEMO_USER_ID;
    expect((await call('GET', '/company/NVDA/chart')).body.points).toHaveLength(1);
    snapshotGet.mockClear();
    expect((await call('GET', '/company/TSLA')).status).toBe(403);
    expect((await call('GET', '/company/TSLA/chart')).status).toBe(403);
    expect((await call('GET', '/company/TSLA/valuation')).status).toBe(403);
    expect(snapshotGet).not.toHaveBeenCalled();
  });
});
