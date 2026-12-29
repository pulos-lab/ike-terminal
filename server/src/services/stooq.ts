import { getCached, setCached } from './price-cache.js';
import {
  storeHistoricalPrices,
  loadHistoricalPrices,
  getLastCachedDate,
  getFirstCachedDate,
} from './history-cache.js';
import { config } from '../config.js';
import {
  STOOQ_USER_AGENT,
  isStooqBlocked,
  parseStooqCsvHeaders,
  parseStooqLiveCsv,
  stripTickerSuffix,
} from './stooq-utils.js';
import { createConcurrencyLimiter } from './concurrency.js';
import { lastWeekdayIso, pickPreviousClose } from './day-change.js';
import { isGpwIndex, refreshIndexCloses } from './benchmark-updater.js';
import { getHistoryTailStatus, noteHistoryTailChecked } from './history-tail-freshness.js';

const withStooqLimit = createConcurrencyLimiter(3);
const FETCH_TIMEOUT = 15_000; // 15 seconds (Stooq can be slow)

// Tickers that have a different symbol on Stooq than on Bossa/GPW
const STOOQ_TICKER_ALIASES: Record<string, string> = {
  big: 'bcs', // BigCheese Studio → BCS on Stooq
  cyb: 'cbf', // CyberFolks → CBF on Stooq
};

// Tickers that should NOT be fetched from Stooq (wrong company or no data)
const STOOQ_TICKER_BLACKLIST = new Set([
  'wod', // WOD on Stooq is a different company than Woodpecker (WOD.WA)
]);

function resolveStooqTicker(ticker: string): string | null {
  const raw = stripTickerSuffix(ticker).toLowerCase();
  if (STOOQ_TICKER_BLACKLIST.has(raw)) return null;
  return STOOQ_TICKER_ALIASES[raw] || raw;
}

/**
 * Fetch current price from Stooq for Polish stocks
 * Ticker format for Stooq: lowercase without .WA (e.g., "crj" for CRJ.WA)
 */
export async function fetchStooqPrice(ticker: string): Promise<number | null> {
  const stooqTicker = resolveStooqTicker(ticker);
  if (!stooqTicker) return null;
  const cacheKey = `stooq_live_${stooqTicker}`;
  const cached = getCached<number>(cacheKey);
  if (cached !== undefined) return cached;

  return withStooqLimit(async () => {
    try {
      const url = `https://stooq.pl/q/l/?s=${stooqTicker}&f=sd2t2ohlcv&h&e=csv`;
      const response = await fetch(url, {
        headers: { 'User-Agent': STOOQ_USER_AGENT },
        signal: AbortSignal.timeout(FETCH_TIMEOUT),
      });
      if (!response.ok) throw new Error(`Stooq HTTP ${response.status}`);
      const text = await response.text();
      const result = parseStooqLiveCsv(text);
      if (!result) return null;

      setCached(cacheKey, result.close, config.cache.stooqLiveTtl);
      return result.close;
    } catch (error) {
      console.error(`Stooq price fetch failed for ${ticker}:`, error);
      return null;
    }
  });
}

/**
 * Fetch previous close from Stooq (for daily change calculation)
 */
export async function fetchStooqPreviousClose(ticker: string): Promise<number | null> {
  const stooqTicker = resolveStooqTicker(ticker);
  if (!stooqTicker) return null;
  const cacheKey = `stooq_prevclose_${stooqTicker}`;
  const cached = getCached<number>(cacheKey);
  if (cached !== undefined) return cached;

  return withStooqLimit(async () => {
    try {
      const end = new Date();
      const start = new Date();
      start.setDate(start.getDate() - 10); // 10 days back to handle weekends/holidays
      const d1 = start.toISOString().slice(0, 10).replace(/-/g, '');
      const d2 = end.toISOString().slice(0, 10).replace(/-/g, '');
      const url = `https://stooq.pl/q/d/l/?s=${stooqTicker}&i=d&d1=${d1}&d2=${d2}`;
      const response = await fetch(url, {
        headers: { 'User-Agent': STOOQ_USER_AGENT },
        signal: AbortSignal.timeout(FETCH_TIMEOUT),
      });
      if (!response.ok) throw new Error(`Stooq HTTP ${response.status}`);
      const text = await response.text();
      if (isStooqBlocked(text)) {
        // Fallback to SQLite cache
        const tenDaysAgo = new Date();
        tenDaysAgo.setDate(tenDaysAgo.getDate() - 10);
        const cachedRows = loadHistoricalPrices(
          stooqTicker,
          tenDaysAgo.toISOString().split('T')[0],
        );
        // Ostatnie zamknięcie SPRZED dnia sesji i nie starsze niż tydzień —
        // „przedostatni wiersz” przy dziurze w cache'u dawał zmianę kilkudniową.
        const prevCloseVal = pickPreviousClose(cachedRows, lastWeekdayIso(end));
        if (prevCloseVal !== null) {
          setCached(cacheKey, prevCloseVal, config.cache.stooqLiveTtl);
          return prevCloseVal;
        }
        return null;
      }
      const lines = text.trim().split('\n');
      if (lines.length < 3) {
        // Not enough data from API — fallback to SQLite cache
        const tenDaysAgo = new Date();
        tenDaysAgo.setDate(tenDaysAgo.getDate() - 10);
        const cachedRows = loadHistoricalPrices(
          stooqTicker,
          tenDaysAgo.toISOString().split('T')[0],
        );
        // Ostatnie zamknięcie SPRZED dnia sesji i nie starsze niż tydzień —
        // „przedostatni wiersz” przy dziurze w cache'u dawał zmianę kilkudniową.
        const prevCloseVal = pickPreviousClose(cachedRows, lastWeekdayIso(end));
        if (prevCloseVal !== null) {
          setCached(cacheKey, prevCloseVal, config.cache.stooqLiveTtl);
          return prevCloseVal;
        }
        return null;
      }

      const { dateIdx, closeIdx } = parseStooqCsvHeaders(lines[0]);
      if (closeIdx === -1) return null;

      // Parse all rows; poprzednie zamknięcie wybiera pickPreviousClose
      const rows: { date: string; close: number }[] = [];
      for (let i = 1; i < lines.length; i++) {
        const vals = lines[i].split(',');
        const date = dateIdx >= 0 ? vals[dateIdx] : '';
        const close = parseFloat(vals[closeIdx]);
        if (!isNaN(close) && date) rows.push({ date, close });
      }
      // Ta sama reguła co w zapasie z cache'u: kurs sprzed dnia sesji, nie
      // „przedostatni wiersz” (CSV nie zawsze zawiera już dzisiejszą sesję).
      const prevClose = pickPreviousClose(rows, lastWeekdayIso(end));
      if (prevClose === null) return null;
      setCached(cacheKey, prevClose, config.cache.stooqLiveTtl);
      return prevClose;
    } catch (error) {
      console.error(`Stooq previous close fetch failed for ${ticker}:`, error);
      return null;
    }
  });
}

/** Ostatnie notowanie ze Stooqa, gdy jego historia jest zablokowana. */
async function fetchLiveClose(
  stooqTicker: string,
): Promise<{ date: string; close: number } | null> {
  try {
    const url = `https://stooq.pl/q/l/?s=${stooqTicker}&f=sd2t2ohlcv&h&e=csv`;
    const response = await fetch(url, {
      headers: { 'User-Agent': STOOQ_USER_AGENT },
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
    });
    if (!response.ok) return null;
    return parseStooqLiveCsv(await response.text());
  } catch {
    return null;
  }
}

/**
 * Fetch historical daily data from Stooq
 */
export async function fetchStooqHistory(
  ticker: string,
  startDate?: string,
): Promise<Array<{ date: string; close: number }>> {
  const stooqTicker = resolveStooqTicker(ticker);
  if (!stooqTicker) return [];
  // Indeksy GPW mają własne źródło zamknięć (benchmark-updater.ts), nie Stooq.
  if (isGpwIndex(stooqTicker)) {
    await refreshIndexCloses(stooqTicker);
    return loadHistoricalPrices(stooqTicker, startDate);
  }
  // Dzień (UTC) w kluczu, jak w `fetchYahooHistory`: 12-godzinny wpis założony
  // wieczorem przeżywałby północ i rano serwował serię bez wczorajszego
  // zamknięcia — a z pierwszego porannego żądania liczy się memo historii na
  // cały dzień.
  const today = new Date().toISOString().split('T')[0];
  const cacheKey = `stooq_history_${stooqTicker}_${startDate || 'all'}_${today}`;
  const cached = getCached<Array<{ date: string; close: number }>>(cacheKey);
  if (cached) return cached;

  // Check persistent SQLite cache first
  const cachedData = loadHistoricalPrices(stooqTicker, startDate);
  const lastCached = getLastCachedDate(stooqTicker);
  const firstCached = getFirstCachedDate(stooqTicker);

  // Czy cache pokrywa żądany początek zakresu? (jak w yahoo-finance.ts — bez tego
  // dane sprzed pierwszej zakeszowanej daty nigdy nie byłyby dociągnięte)
  const cacheCoversStart = !startDate || (firstCached != null && firstCached <= startDate);

  // Cache pokrywa początek i sięga ostatniej zakończonej sesji → bez sieci
  // (reguła świeżości ogona: history-tail-freshness.ts).
  const tailKey = `stooq:${stooqTicker}`;
  const tail = getHistoryTailStatus(tailKey, lastCached);
  if (cachedData.length > 10 && tail.fresh && cacheCoversStart) {
    setCached(cacheKey, cachedData, tail.cacheTtlSeconds);
    return cachedData;
  }

  // Determine what ranges to fetch:
  // 1. Backfill: cache zaczyna się później niż żądany startDate → dociągnij wcześniejszą lukę
  // 2. Forward: cache nie pokrywa ostatnich dni → dociągnij od lastCached do dziś
  // `from === undefined` oznacza fetch pełnej historii (bez parametrów d1/d2).
  const fetchRanges: Array<{ from?: string; to: string }> = [];

  if (!cacheCoversStart && startDate) {
    const backfillEnd = firstCached && firstCached > startDate ? firstCached : today;
    fetchRanges.push({ from: startDate, to: backfillEnd });
  }

  if (!lastCached || lastCached < today) {
    // Od ostatniej zapisanej daty także przy późniejszym `startDate` — inaczej
    // zostaje dziura w środku serii (jak w yahoo-finance.ts).
    const forwardFrom = lastCached ?? startDate;
    // Avoid duplicate range if backfill already covers this
    if (fetchRanges.length === 0 || (forwardFrom && forwardFrom > fetchRanges[0].to)) {
      fetchRanges.push({ from: forwardFrom, to: today });
    }
  }

  if (fetchRanges.length === 0) {
    // Cache jest kompletny — zwróć go
    setCached(cacheKey, cachedData, 12 * 3600);
    return cachedData;
  }

  return withStooqLimit(async () => {
    try {
      const freshData: Array<{ date: string; close: number }> = [];

      for (const range of fetchRanges) {
        let url = `https://stooq.pl/q/d/l/?s=${stooqTicker}&i=d`;
        if (range.from) {
          const d1 = range.from.replace(/-/g, '');
          const d2 = range.to.replace(/-/g, '');
          url += `&d1=${d1}&d2=${d2}`;
        }

        const response = await fetch(url, {
          headers: { 'User-Agent': STOOQ_USER_AGENT },
          signal: AbortSignal.timeout(FETCH_TIMEOUT),
        });
        if (!response.ok) throw new Error(`Stooq HTTP ${response.status}`);
        const text = await response.text();
        if (isStooqBlocked(text)) {
          console.warn(`Stooq historical API blocked for ${stooqTicker}, trying live fallback`);
          // Try to supplement cache with today's live data point
          const liveData = await fetchLiveClose(stooqTicker);
          // Notowanie live odpowiedziało — nawet jeśli nie jest nowsze niż cache,
          // nic świeższego teraz nie dostaniemy.
          if (liveData) noteHistoryTailChecked(tailKey);
          // Notowanie z dziś to kurs ze środka sesji, nie zamknięcie — nie zapisujemy.
          if (liveData && liveData.date < today && (!lastCached || liveData.date > lastCached)) {
            storeHistoricalPrices(stooqTicker, [liveData], 'stooq-live');
            console.log(
              `[stooq] ${stooqTicker}: added live data point (${liveData.date}, close=${liveData.close})`,
            );
            // Reload merged data from cache
            const mergedData = loadHistoricalPrices(stooqTicker, startDate);
            mergedData.sort((a, b) => a.date.localeCompare(b.date));
            setCached(cacheKey, mergedData, 12 * 3600);
            return mergedData;
          }
          // Fall back to whatever we have in persistent cache
          if (cachedData.length > 0) {
            setCached(cacheKey, cachedData, 12 * 3600);
            return cachedData;
          }
          return [];
        }
        // Odpowiedź 200 bez blokady na zakres sięgający dziś = ogon sprawdzony.
        if (range.to === today) noteHistoryTailChecked(tailKey);
        const lines = text.trim().split('\n');
        if (lines.length < 2) {
          // No data from Stooq for this range — try remaining ranges
          continue;
        }

        const { dateIdx, closeIdx } = parseStooqCsvHeaders(lines[0]);
        if (dateIdx === -1 || closeIdx === -1) {
          continue;
        }

        for (let i = 1; i < lines.length; i++) {
          const values = lines[i].split(',');
          if (values.length <= Math.max(dateIdx, closeIdx)) continue;
          const date = values[dateIdx];
          const close = parseFloat(values[closeIdx]);
          if (date && !isNaN(close)) {
            freshData.push({ date, close });
          }
        }
      }

      if (freshData.length === 0) {
        // No data from Stooq, use persistent cache
        if (cachedData.length > 0) return cachedData;
        return [];
      }

      // Store fresh data in persistent cache
      storeHistoricalPrices(stooqTicker, freshData, 'stooq');

      // Merge in-memory instead of reloading full history from SQLite
      const existingDates = new Set(cachedData.map((d) => d.date));
      const mergedData = [...cachedData];
      for (const point of freshData) {
        if (!existingDates.has(point.date)) {
          mergedData.push(point);
          existingDates.add(point.date);
        }
      }
      mergedData.sort((a, b) => a.date.localeCompare(b.date));
      setCached(cacheKey, mergedData, 12 * 3600);
      return mergedData;
    } catch (error) {
      console.error(`Stooq history fetch failed for ${ticker}:`, error);
      // Fall back to persistent cache
      if (cachedData.length > 0) return cachedData;
      return [];
    }
  });
}
