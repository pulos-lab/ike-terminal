import { Router } from 'express';
import { DEFAULT_FX_PLN } from 'shared';
import type {
  FxChartPair,
  FxPairHistoryResponse,
  InstrumentHistoryResponse,
  LiveFxRates,
  LiveFxRatesResponse,
  LivePrice,
  LivePricesResponse,
} from 'shared';
import { fetchYahooPrice, fetchFxRate, fetchYahooHistory } from '../services/yahoo-finance.js';
import { primeYahooQuotes } from '../services/yahoo-quotes.js';
import { fetchStooqPrice, fetchStooqHistory } from '../services/stooq.js';
import { fetchBiznesradarPrice, fetchBiznesradarHistory } from '../services/biznesradar.js';
import { fetchStockwatchBondPrice } from '../services/stockwatch-bonds.js';
import { getAllTickers, getTickerByIsin } from '../db/ticker-map-repo.js';
import { getTransactionsByIsin } from '../db/transactions-repo.js';
import { getAllOperations } from '../db/operations-repo.js';
import { extractFxExchanges } from '../services/portfolio-engine.js';
import { crossRateSeries } from '../services/fx-cross-rate.js';
import { asyncHandler } from '../middleware/async-handler.js';
import { mapWithConcurrency } from '../services/concurrency.js';
import { getBenchmarkDayChange, isBenchmarkKey } from '../services/benchmark-day.js';

const router = Router();

/** Symbole Yahoo par, które serwer wysyła klientowi (kolejność = pola `LiveFxRates`). */
const LIVE_FX_SYMBOLS = ['USDPLN=X', 'CADPLN=X', 'EURPLN=X', 'GBPPLN=X'] as const;

/**
 * Bieżące kursy walut: jedno zbiorcze żądanie v7 (pomija pary już siedzące
 * w cache), a dla pary, której batch nie dał, `fetchFxRate` schodzi na v8.
 * Brak kursu → stała z `DEFAULT_FX_PLN`, jak dotąd w /live.
 *
 * GBPPLN jest w zestawie, bo dialogi FX/transakcji pre-fillują kurs GBP
 * (wcześniej fx.GBPPLN nigdy nie istniało i pre-fill milcząco nie działał).
 */
async function loadLiveFxRates(): Promise<LiveFxRates> {
  await primeYahooQuotes([...LIVE_FX_SYMBOLS]);
  const [usdPln, cadPln, eurPln, gbpPln] = await Promise.all([
    fetchFxRate('USDPLN').then((r) => r || DEFAULT_FX_PLN.USD),
    fetchFxRate('CADPLN').then((r) => r || DEFAULT_FX_PLN.CAD),
    fetchFxRate('EURPLN').then((r) => r || DEFAULT_FX_PLN.EUR),
    fetchFxRate('GBPPLN').then((r) => r || DEFAULT_FX_PLN.GBP),
  ]);
  return { USDPLN: usdPln, CADPLN: cadPln, EURPLN: eurPln, GBPPLN: gbpPln };
}

// GET /api/prices/fx — same kursy walut. Kafle kursów na stronie Waluty
// i podpowiedzi kursu w dialogach brały je wcześniej z /live, czyli czekały na
// ceny WSZYSTKICH wpisów ticker_map (z zamkniętymi pozycjami i wygasłymi
// opcjami, które zwracają 404 i nie są cache'owane): na portfelu ze 180 wpisami
// ≥1,3 s przy każdym wejściu i 8–12 s po restarcie serwera. Tu: 4 pary, jedno
// żądanie zbiorcze albo czysty cache. Nie zależy od portfela.
router.get(
  '/fx',
  asyncHandler(async (_req, res) => {
    const payload: LiveFxRatesResponse = {
      fx: await loadLiveFxRates(),
      timestamp: new Date().toISOString(),
    };
    res.json(payload);
  }),
);

// GET /api/prices/live - fetch live prices for all portfolio tickers
router.get(
  '/live',
  asyncHandler(async (req, res) => {
    const tickers = getAllTickers(req.portfolioId);
    const prices: Record<string, LivePrice> = {};

    // Jedno żądanie zbiorcze zamiast N pojedynczych: wypełnia ten sam cache,
    // z którego czytają fetchYahooPrice i fetchFxRate niżej. NC/CATALYST poza
    // batchem — Yahoo ich nie kwotuje.
    await primeYahooQuotes([
      ...tickers
        .filter((e) => e.exchange !== 'NC' && e.exchange !== 'CATALYST')
        .map((e) => e.ticker),
      ...LIVE_FX_SYMBOLS,
    ]);

    await mapWithConcurrency(tickers, 5, async (entry) => {
      if (entry.exchange === 'NC') {
        // biznesradar główne źródło NC (Stooq CSV endpoint padł ~03.2026); Stooq zapas.
        const price =
          (await fetchBiznesradarPrice(entry.ticker)) ?? (await fetchStooqPrice(entry.ticker));
        prices[entry.ticker] = { price, currency: entry.currency };
      } else if (entry.exchange === 'CATALYST') {
        // Obligacje: stockwatch (kurs w % nominału), Stooq zapas — wcześniej
        // szły do Yahoo, który ich nie zna, i zawsze wracał null.
        const sw = await fetchStockwatchBondPrice(entry.ticker);
        const price = sw?.price ?? (await fetchStooqPrice(entry.ticker));
        prices[entry.ticker] = { price, currency: entry.currency };
      } else {
        const result = await fetchYahooPrice(entry.ticker);
        let price = result?.price ?? null;
        // GPW: zapas biznesradar przy chybieniu Yahoo — jak w silniku pozycji.
        if (price === null && (entry.exchange === 'GPW' || entry.ticker.endsWith('.WA'))) {
          price = await fetchBiznesradarPrice(entry.ticker);
        }
        prices[entry.ticker] = { price, currency: result?.currency ?? entry.currency };
      }
    });

    // Kursy siedzą już w cache po prime wyżej — to ten sam helper co /fx.
    const payload: LivePricesResponse = {
      prices,
      fx: await loadLiveFxRates(),
      timestamp: new Date().toISOString(),
    };
    res.json(payload);
  }),
);

// GET /api/prices/benchmark-day?benchmark=sp500 — dzisiejsza zmiana indeksu do
// porównania z wynikiem dnia portfela. Nie zależy od portfela (indeks jest jeden
// dla wszystkich), a nieznany klucz to 400, nie „brak danych".
router.get(
  '/benchmark-day',
  asyncHandler(async (req, res) => {
    const benchmark = req.query.benchmark;
    if (!isBenchmarkKey(benchmark)) {
      res.status(400).json({ error: 'Nieznany benchmark' });
      return;
    }
    res.json(await getBenchmarkDayChange(benchmark));
  }),
);

// GET /api/prices/instrument-history?isin=...[&full=1] — historia kursu jednego
// instrumentu (wykres pozycji z markerami K/S). Zakres: od pierwszej transakcji
// minus 30 dni bufora (kontekst kursu sprzed wejścia w pozycję); z full=1 pełna
// dostępna historia notowań (preset ALL/3Y sięgający przed pierwszą transakcję).
router.get(
  '/instrument-history',
  asyncHandler(async (req, res) => {
    const isin = typeof req.query.isin === 'string' ? req.query.isin : '';
    if (!isin) {
      res.status(400).json({ error: 'Parametr isin jest wymagany' });
      return;
    }
    const entry = getTickerByIsin(isin, req.portfolioId);
    if (!entry) {
      res.status(404).json({ error: 'Nieznany instrument' });
      return;
    }

    let startDate: string;
    if (req.query.full === '1') {
      // Pełna historia — Yahoo utnie na faktycznym początku notowań; dla NC/Catalyst
      // ogranicznikiem jest cap stron biznesradar (dociąga przyrostowo).
      startDate = '1990-01-01';
    } else {
      const txs = getTransactionsByIsin(isin, req.portfolioId);
      const firstTxDate = txs.length ? txs[0].date.split('T')[0] : null;
      const start = new Date(firstTxDate ? `${firstTxDate}T00:00:00Z` : Date.now());
      start.setUTCDate(start.getUTCDate() - (firstTxDate ? 30 : 365));
      startDate = start.toISOString().split('T')[0];
    }

    // Routing źródeł jak przy historii dashboardu: NC/Catalyst → biznesradar → Stooq,
    // reszta → Yahoo → Stooq (gdy Yahoo zwróci szczątkowe dane).
    let points: Array<{ date: string; close: number }>;
    let source: string;
    if (entry.exchange === 'NC' || entry.exchange === 'CATALYST') {
      points = await fetchBiznesradarHistory(entry.ticker, startDate);
      source = 'biznesradar';
      if (points.length < 2) {
        points = await fetchStooqHistory(entry.ticker, startDate);
        source = 'stooq';
      }
    } else {
      points = await fetchYahooHistory(entry.ticker, startDate);
      source = 'yahoo';
      if (points.length < 10) {
        const fallback = await fetchStooqHistory(entry.ticker, startDate);
        if (fallback.length > points.length) {
          points = fallback;
          source = 'stooq';
        }
      }
    }

    const payload: InstrumentHistoryResponse = {
      isin,
      ticker: entry.ticker,
      name: entry.name,
      currency: entry.currency,
      source,
      points,
    };
    res.json(payload);
  }),
);

/** Pary wykresu walut: waluty składowe (do dopasowania wymian) + waluta kwotowania. */
const FX_CHART_PAIRS: Record<FxChartPair, { currencies: [string, string]; quoteIn: string }> = {
  USDPLN: { currencies: ['USD', 'PLN'], quoteIn: 'PLN' },
  EURPLN: { currencies: ['EUR', 'PLN'], quoteIn: 'PLN' },
  USDEUR: { currencies: ['USD', 'EUR'], quoteIn: 'EUR' },
};

// GET /api/prices/fx-pair-history?pair=USDPLN|EURPLN|USDEUR[&full=1] — historia
// kursu pary walutowej (wykres w zakładce Waluty z markerami wymian). Zakres: od
// najwcześniejszej wymiany danej pary minus 30 dni bufora; bez wymian — 1 rok;
// full=1 — pełna dostępna historia. USDEUR = iloraz USDPLN/EURPLN (Yahoo ma parę
// USDEUR=X, ale liczymy z par PLN-owych: spójność z kaflem USD/EUR na stronie +
// obie serie i tak siedzą w cache) — składanie z forward fillem w
// `crossRateSeries`, bo nogi cache'ują się niezależnie.
router.get(
  '/fx-pair-history',
  asyncHandler(async (req, res) => {
    const pair = typeof req.query.pair === 'string' ? req.query.pair : '';
    if (!(pair in FX_CHART_PAIRS)) {
      res.status(400).json({ error: 'Parametr pair: USDPLN, EURPLN lub USDEUR' });
      return;
    }
    const { currencies, quoteIn } = FX_CHART_PAIRS[pair as FxChartPair];

    let startDate: string;
    if (req.query.full === '1') {
      startDate = '1990-01-01';
    } else {
      // Najwcześniejsza wymiana tej pary — dopasowanie po ZBIORZE walut, nie po
      // stringu fx_pair (bossa pisze "PLN/USD", IBKR "USD/PLN").
      const exchanges = extractFxExchanges(getAllOperations(req.portfolioId));
      const [a, b] = currencies;
      let firstDate: string | null = null;
      for (const ex of exchanges) {
        const match =
          (ex.currencyFrom === a && ex.currencyTo === b) ||
          (ex.currencyFrom === b && ex.currencyTo === a);
        if (!match) continue;
        const d = ex.date.split('T')[0];
        if (!firstDate || d < firstDate) firstDate = d;
      }
      const start = new Date(firstDate ? `${firstDate}T00:00:00Z` : Date.now());
      start.setUTCDate(start.getUTCDate() - (firstDate ? 30 : 365));
      startDate = start.toISOString().split('T')[0];
    }

    let points: Array<{ date: string; close: number }>;
    if (pair === 'USDEUR') {
      const [usdPln, eurPln] = await Promise.all([
        fetchYahooHistory('USDPLN=X', startDate),
        fetchYahooHistory('EURPLN=X', startDate),
      ]);
      points = crossRateSeries(usdPln, eurPln);
    } else {
      points = await fetchYahooHistory(`${pair}=X`, startDate);
    }

    const payload: FxPairHistoryResponse = {
      pair: pair as FxChartPair,
      currency: quoteIn,
      points,
    };
    res.json(payload);
  }),
);

export default router;
