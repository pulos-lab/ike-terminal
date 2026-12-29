import { Router, type Request, type Response } from 'express';
import {
  DEMO_USER_ID,
  parseSheetValues,
  type ResearchChart,
  type ResearchCompany,
  type ValuationResponse,
  type WatchlistResponse,
} from 'shared';
import { asyncHandler } from '../middleware/async-handler.js';
import { getAllPortfolios } from '../db/portfolio-registry.js';
import {
  addToWatchlist,
  getHiddenCompanies,
  getWatchlist,
  removeFromWatchlist,
  unhideCompany,
  WATCHLIST_LIMIT,
} from '../db/watchlist-repo.js';
import { getSavedValuation, saveValuation } from '../db/valuation-repo.js';
import { buildPositionsViewMemoized } from '../services/positions-memo.js';
import { computeCompanyMetrics } from '../services/research/company-metrics.js';
import { getLiveQuote, quoteRefreshAt } from '../services/research/live-quote.js';
import { fetchPriceChart, withLiveQuote } from '../services/research/price-chart.js';
import { buildValuationSheet } from '../services/research/valuation-sheet.js';
import { buildWatchlist, normalizeSymbol } from '../services/research/watchlist.js';
import { getSnapshotService } from '../services/valuation/company-snapshot.js';

const router = Router();

/**
 * Ile czekać na źródła inne niż Yahoo. Kafel pokazujemy od razu, a reszta dochodzi po
 * chwili (`loading`). Wycena bierze z nich propozycje, więc woli poczekać dłużej.
 */
const TILE_WAIT_MS = 1000;
const SHEET_WAIT_MS = 8000;

const PROBLEMS = {
  unknown: [404, 'Nie znaleźliśmy takiej spółki.'],
  unsupported: [422, 'To nie jest spółka. Watchlista obsługuje tylko akcje.'],
  unavailable: [503, 'Źródło danych chwilowo nie odpowiada. Spróbuj za kilka minut.'],
} as const;

const list = (userId: string) =>
  buildWatchlist(
    getAllPortfolios(userId).map((p) => p.id),
    userId === DEMO_USER_ID ? [] : getWatchlist(userId),
    (id) => buildPositionsViewMemoized(id),
    getHiddenCompanies(userId),
  );

/**
 * Symbol z adresu. Gość demo może pytać tylko o spółki z portfela demo — inaczej
 * anonimowy ruch mógłby bez końca odpytywać zewnętrzne serwisy w naszym imieniu.
 */
async function allowedSymbol(req: Request, res: Response): Promise<string | null> {
  const symbol = normalizeSymbol(req.params.symbol);
  if (!symbol) {
    res.status(400).json({ error: 'Nieprawidłowy symbol.' });
    return null;
  }
  if (req.userId === DEMO_USER_ID) {
    const { items } = await list(DEMO_USER_ID);
    if (!items.some((i) => i.symbol === symbol)) {
      res.status(403).json({ error: 'demo_read_only' });
      return null;
    }
  }
  return symbol;
}

// GET /api/research/watchlist
router.get(
  '/watchlist',
  asyncHandler(async (req, res) => {
    const body: WatchlistResponse = { ...(await list(req.userId!)), limit: WATCHLIST_LIMIT };
    res.json(body);
  }),
);

// POST /api/research/watchlist { symbol }
router.post(
  '/watchlist',
  asyncHandler(async (req, res) => {
    const symbol = normalizeSymbol(req.body?.symbol);
    if (!symbol) return res.status(400).json({ error: 'Nieprawidłowy symbol.' });
    // Usunięta spółka z portfela wraca sama, bez zajmowania miejsca wśród dodanych.
    if (unhideCompany(req.userId!, symbol)) {
      const { items } = await list(req.userId!);
      if (items.some((i) => i.symbol === symbol)) return res.status(201).json({ symbol });
    }
    // Do dodania wystarczy nazwa, resztę dociągnie kafel.
    const result = await getSnapshotService().get(symbol, { waitMs: 0 });
    if (result.status !== 'ok') {
      const [status, error] = PROBLEMS[result.status];
      return res.status(status).json({ error });
    }
    if (!addToWatchlist(req.userId!, { symbol, name: result.snapshot.name || symbol })) {
      return res
        .status(409)
        .json({ error: `Na liście jest już ${WATCHLIST_LIMIT} spółek. Usuń którąś, aby dodać.` });
    }
    res.status(201).json({ symbol });
  }),
);

// DELETE /api/research/watchlist/:symbol
router.delete(
  '/watchlist/:symbol',
  asyncHandler(async (req, res) => {
    const symbol = normalizeSymbol(req.params.symbol);
    if (!symbol) return res.status(400).json({ error: 'Nieprawidłowy symbol.' });
    const { items } = await list(req.userId!);
    const owned = items.some((i) => i.symbol === symbol && i.owned);
    removeFromWatchlist(req.userId!, symbol, owned);
    res.json({ success: true });
  }),
);

// GET /api/research/company/:symbol — wszystko na kafel i jego rozwinięcie
router.get(
  '/company/:symbol',
  asyncHandler(async (req, res) => {
    const symbol = await allowedSymbol(req, res);
    if (!symbol) return;
    const [result, chart, quote] = await Promise.all([
      getSnapshotService().get(symbol, { waitMs: TILE_WAIT_MS }),
      fetchPriceChart(symbol),
      getLiveQuote(symbol),
    ]);
    if (result.status !== 'ok') {
      const [status, error] = PROBLEMS[result.status];
      return res.status(status).json({ error });
    }
    const today = new Date().toISOString().slice(0, 10);
    const body: ResearchCompany = {
      ...computeCompanyMetrics(
        symbol,
        result.snapshot,
        chart.status === 'ok' ? chart.data : null,
        quote,
        today,
      ),
      quoteRefreshAt: quoteRefreshAt(symbol),
    };
    res.json(body);
  }),
);

// GET /api/research/company/:symbol/chart — pięć lat zamknięć, na końcu bieżący kurs
router.get(
  '/company/:symbol/chart',
  asyncHandler(async (req, res) => {
    const symbol = await allowedSymbol(req, res);
    if (!symbol) return;
    const [chart, quote] = await Promise.all([fetchPriceChart(symbol), getLiveQuote(symbol)]);
    if (chart.status !== 'ok') {
      const [status, error] = PROBLEMS[chart.status === 'missing' ? 'unknown' : 'unavailable'];
      return res.status(status).json({ error });
    }
    const body: ResearchChart = {
      symbol,
      currency: quote?.currency ?? '',
      points: withLiveQuote(chart.data, quote).map(({ date, close }) => ({ date, close })),
      quoteRefreshAt: quoteRefreshAt(symbol),
    };
    res.json(body);
  }),
);

// GET /api/research/company/:symbol/valuation — arkusz wyceny i zapisane założenia
router.get(
  '/company/:symbol/valuation',
  asyncHandler(async (req, res) => {
    const symbol = await allowedSymbol(req, res);
    if (!symbol) return;
    const [result, quote] = await Promise.all([
      getSnapshotService().get(symbol, { waitMs: SHEET_WAIT_MS }),
      getLiveQuote(symbol),
    ]);
    if (result.status !== 'ok') {
      const [status, error] = PROBLEMS[result.status];
      return res.status(status).json({ error });
    }
    const body: ValuationResponse = {
      ...buildValuationSheet(symbol, result.snapshot, quote, new Date().toISOString().slice(0, 10)),
      saved: req.userId === DEMO_USER_ID ? null : getSavedValuation(req.userId!, symbol),
      quoteRefreshAt: quoteRefreshAt(symbol),
    };
    res.json(body);
  }),
);

// PUT /api/research/company/:symbol/valuation { firstYearEnd, values } — puste `values` kasuje
router.put('/company/:symbol/valuation', (req, res) => {
  const symbol = normalizeSymbol(req.params.symbol);
  const { firstYearEnd } = req.body ?? {};
  const values = parseSheetValues(req.body?.values);
  if (
    !symbol ||
    !values ||
    typeof firstYearEnd !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(firstYearEnd) ||
    Number.isNaN(Date.parse(firstYearEnd))
  ) {
    return res.status(400).json({ error: 'Nieprawidłowe założenia.' });
  }
  if (!saveValuation(req.userId!, symbol, { firstYearEnd, values })) {
    return res.status(409).json({ error: 'Masz już zapisane wyceny zbyt wielu spółek.' });
  }
  res.json({ success: true });
});

export default router;
