/**
 * Dzienne zamknięcia indeksów GPW (WIG, WIG20, mWIG40, sWIG80) w `price_history`.
 *
 * Zapisujemy WYŁĄCZNIE zakończone sesje (data < dziś UTC). Dawna wersja brała
 * kurs bieżący i zapisywała go jako zamknięcie, a potem uznawała dzień za
 * załatwiony — zostawała pierwsza wartość ze środka sesji, zwykle z rana.
 * Pomiar z produkcji (2026-12-29, WIG od 15 kwietnia): 172 ze 178 sesji
 * błędnych, średnio o 0,5%, najwięcej o 2,1%.
 *
 * Źródło: BiznesRadar. Gdy nie odpowiada — ostatnia ZAKOŃCZONA sesja z Yahoo
 * (dłuższej historii polskich indeksów Yahoo nie ma). Stooq nie działa od lipca
 * 2026 i potrafił zawiesić całą aktualizację, zanim doszło do zapasu.
 *
 * Wołane co 6 h z timera oraz z `fetchStooqHistory`, gdy ogon serii jest stary.
 */
import { fetchBiznesradarClosesDirect } from './biznesradar.js';
import { shiftIsoDays } from './frozen-session-fill.js';
import { getLastCachedDate, loadHistoricalPrices, storeHistoricalPrices } from './history-cache.js';
import { getHistoryTailStatus, noteHistoryTailChecked } from './history-tail-freshness.js';
import { STOOQ_USER_AGENT, BENCHMARK_YAHOO_FALLBACK } from './stooq-utils.js';
import { detectYahooBlock, getYahooGuard, withYahooLimit } from './yahoo-guard.js';

const FETCH_TIMEOUT = 10_000;
/**
 * Tyle wstecz sprawdzamy przy każdej aktualizacji, żeby dziura w środku serii
 * zasklepiła się sama. Mieści się w jednej stronie BiznesRadaru (50 sesji).
 */
const GAP_LOOKBACK_DAYS = 45;

export const GPW_INDEX_TICKERS = Object.keys(BENCHMARK_YAHOO_FALLBACK);

export function isGpwIndex(ticker: string): boolean {
  return GPW_INDEX_TICKERS.includes(ticker);
}

/** Ostatni słupek z Yahoo — może to być trwająca sesja, datę sprawdza wołający. */
async function fetchYahooLastBar(ticker: string): Promise<{ date: string; close: number } | null> {
  try {
    // Ten sam limiter/bezpiecznik co reszta ścieżek Yahoo — limit jest per IP,
    // nie per moduł, więc benchmarki nie mogą go omijać bokiem.
    if (getYahooGuard().isBlocked()) return null;
    const symbol = encodeURIComponent(BENCHMARK_YAHOO_FALLBACK[ticker]);
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=1d&range=1d`;
    const response = await withYahooLimit(() =>
      fetch(url, {
        headers: { 'User-Agent': STOOQ_USER_AGENT },
        signal: AbortSignal.timeout(FETCH_TIMEOUT),
      }),
    );
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      if (detectYahooBlock(response.status, body)) getYahooGuard().registerBlock();
      return null;
    }
    const json = (await response.json()) as any;
    const result = json.chart?.result?.[0];
    const ts = result?.timestamp?.at(-1);
    const close = result?.indicators?.quote?.[0]?.close?.at(-1);
    if (!ts || close == null || isNaN(close)) return null;
    return { date: new Date(ts * 1000).toISOString().split('T')[0], close };
  } catch {
    return null;
  }
}

async function refresh(ticker: string): Promise<void> {
  const lastDate = getLastCachedDate(ticker);
  if (!lastDate) {
    console.warn(`[benchmark-updater] ${ticker}: no seed data, skipping (run seed-benchmarks)`);
    return;
  }
  const tailKey = `index:${ticker}`;
  if (getHistoryTailStatus(tailKey, lastDate).fresh) return;

  const today = new Date().toISOString().split('T')[0];
  const lookback = shiftIsoDays(today, -GAP_LOOKBACK_DAYS);
  const from = lastDate < lookback ? lastDate : lookback;

  const answer = await fetchBiznesradarClosesDirect(ticker, from);
  if (answer.status === 'ok') {
    const known = new Set(loadHistoricalPrices(ticker, from).map((r) => r.date));
    const missing = answer.rows.filter((r) => r.date < today && !known.has(r.date));
    storeHistoricalPrices(ticker, missing, 'biznesradar');
    noteHistoryTailChecked(tailKey);
    if (missing.length > 0) {
      const dates = missing.map((r) => r.date).sort();
      console.log(`[benchmark-updater] ${ticker}: +${missing.length} (${dates.join(', ')})`);
    }
    return;
  }

  const bar = await fetchYahooLastBar(ticker);
  // Słupek z dziś to trwająca sesja: nie jest zamknięciem i nic nie mówi o wczoraj.
  if (!bar || bar.date >= today) {
    console.warn(`[benchmark-updater] ${ticker}: brak zamknięcia (BiznesRadar i Yahoo)`);
    return;
  }
  noteHistoryTailChecked(tailKey);
  if (bar.date > lastDate) {
    storeHistoricalPrices(ticker, [bar], 'yahoo-close');
    console.log(`[benchmark-updater] ${ticker}: +1 (${bar.date}) z Yahoo`);
  }
}

const inFlight = new Map<string, Promise<void>>();

/**
 * Dociąga brakujące zamknięcia indeksu; bez sieci, gdy seria jest aktualna.
 * Równoległe wywołania (jeden dashboard pyta kilka razy) dzielą jedno pobranie.
 */
export function refreshIndexCloses(ticker: string): Promise<void> {
  const running = inFlight.get(ticker);
  if (running) return running;
  const job = refresh(ticker).finally(() => inFlight.delete(ticker));
  inFlight.set(ticker, job);
  return job;
}

export async function updateBenchmarkPrices(): Promise<void> {
  for (const ticker of GPW_INDEX_TICKERS) {
    try {
      await refreshIndexCloses(ticker);
    } catch (error) {
      console.error(`[benchmark-updater] Failed to update ${ticker}:`, error);
    }
  }
}
