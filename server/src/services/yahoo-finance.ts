import { getCached, setCached } from './price-cache.js';
import {
  storeHistoricalPrices,
  loadHistoricalPrices,
  getLastCachedDate,
  getFirstCachedDate,
} from './history-cache.js';
import { isSettledYahooBar, yahooBarDate } from './yahoo-bar-date.js';
import { getYahooAuth, invalidateYahooAuth } from './yahoo-auth.js';
import { detectYahooBlock, getYahooGuard, withYahooLimit } from './yahoo-guard.js';
import { normalizeMarketState, quoteTtlSeconds, type CachedLiveQuote } from './yahoo-quotes.js';
import { getLiveQuoteStore } from './live-quote-store.js';
import { getHistoryTailStatus, noteHistoryTailChecked } from './history-tail-freshness.js';
import {
  createSplitEventsService,
  createSplitEventsStore,
  type SplitEventsService,
  type SplitHistoryFetchResult,
} from './split-events-store.js';
import {
  clearYahooHistoryNotFound,
  getYahooHistoryFloor,
  isLongExpiredOption,
  isYahooHistoryNotFound,
  noteYahooHistoryFloor,
  noteYahooHistoryNotFound,
} from './yahoo-history-dead-ends.js';
import {
  isIdleBar,
  splitFrozenBars,
  type DailyClose,
  type YahooDailyBar,
} from './yahoo-frozen-bars.js';
import {
  fillFrozenSessions,
  getPriceGaps,
  hasSecondSource,
  shiftIsoDays,
  updatePriceGaps,
} from './frozen-session-fill.js';

const YAHOO_BASE = 'https://query1.finance.yahoo.com/v8/finance/chart';
const YAHOO_V10_BASE = 'https://query2.finance.yahoo.com/v10/finance/quoteSummary';
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36';
const HEADERS = {
  'User-Agent': USER_AGENT,
};
const FETCH_TIMEOUT = 10_000; // 10 seconds

// ============ v10 quoteSummary ============

/**
 * Wynik zapytania z autoryzacją. `not_found` (Yahoo nie zna symbolu) i `failed`
 * (sieć, blokada, brak crumba) są rozdzielone, bo pierwsze jest odpowiedzią,
 * a drugie jej brakiem.
 */
export type YahooJsonResult =
  | { status: 'ok'; json: any }
  | { status: 'not_found' }
  | { status: 'failed' };

/** GET z parą cookie+crumb, wspólnym guardem i limiterem; jedno ponowienie po 401/403. */
export async function yahooAuthedJson(
  url: string,
  params: Record<string, string>,
  guardKey: string,
): Promise<YahooJsonResult> {
  const guard = getYahooGuard();
  if (guard.isBlocked()) return { status: 'failed' };

  const request = (auth: { crumb: string; cookies: string }) =>
    withYahooLimit(() =>
      fetch(`${url}?${new URLSearchParams({ ...params, crumb: auth.crumb })}`, {
        headers: { 'User-Agent': USER_AGENT, Cookie: auth.cookies },
        signal: AbortSignal.timeout(FETCH_TIMEOUT),
      }),
    );

  const auth = await getYahooAuth();
  if (!auth) return { status: 'failed' };
  let resp = await request(auth);
  let retried = false;

  if (resp.status === 401 || resp.status === 403) {
    // Crumb expired — refresh and retry once
    invalidateYahooAuth(auth.crumb);
    const auth2 = await getYahooAuth();
    if (!auth2) return { status: 'failed' };
    resp = await request(auth2);
    retried = true;
  }

  if (!resp.ok) {
    const body = await resp.text().catch(() => '');
    // Świeży crumb i dalej odmowa → to nie rotacja klucza, tylko odcięcie.
    const refused = retried && (resp.status === 401 || resp.status === 403);
    if (refused || detectYahooBlock(resp.status, body)) guard.registerBlock();
    return { status: resp.status === 404 ? 'not_found' : 'failed' };
  }
  const json = await resp.json();
  guard.registerSuccess(guardKey);
  return { status: 'ok', json };
}

async function yahooQuoteSummary(ticker: string, modules: string[]): Promise<any> {
  const result = await yahooAuthedJson(
    `${YAHOO_V10_BASE}/${encodeURIComponent(ticker)}`,
    { modules: modules.join(',') },
    ticker,
  );
  return result.status === 'ok' ? (result.json?.quoteSummary?.result?.[0] ?? null) : null;
}

// ============ Dividend Calendar (v10) ============

export interface DividendCalendar {
  exDividendDate: string | null;
  paymentDate: string | null;
  dividendRate: number | null;
  dividendYield: number | null;
}

/**
 * Fetch upcoming dividend info from Yahoo v10 quoteSummary.
 * Returns ex-dividend date, payment date, annual dividend rate and yield.
 */
export async function fetchDividendCalendar(ticker: string): Promise<DividendCalendar | null> {
  const cacheKey = `yahoo_divcal_${ticker}`;
  const cached = getCached<DividendCalendar>(cacheKey);
  if (cached) return cached;

  try {
    const result = await yahooQuoteSummary(ticker, ['calendarEvents', 'summaryDetail']);
    if (!result) return null;

    const ce = result.calendarEvents;
    const sd = result.summaryDetail;

    const toDate = (obj: any): string | null => {
      if (!obj?.raw) return null;
      return new Date(obj.raw * 1000).toISOString().split('T')[0];
    };

    const cal: DividendCalendar = {
      exDividendDate: toDate(ce?.exDividendDate) || toDate(sd?.exDividendDate),
      paymentDate: toDate(ce?.dividendDate),
      dividendRate: sd?.dividendRate?.raw ?? null,
      dividendYield: sd?.dividendYield?.raw ?? null,
    };

    // Cache for 12h
    setCached(cacheKey, cal, 12 * 3600);
    return cal;
  } catch (error) {
    console.error(`Yahoo dividend calendar fetch failed for ${ticker}:`, error);
    return null;
  }
}

// ============ Earnings Calendar (v10) ============

export interface YahooEarningsDate {
  /** YYYY-MM-DD — data z kalendarza Yahoo. */
  date: string;
  /**
   * true, gdy Yahoo podał WIDEŁKI dat (dwa wpisy) albo oznaczył datę jako szacunkową.
   * Widełki to sygnał, że spółka jeszcze nie ogłosiła terminu — Yahoo interpoluje
   * go z historycznego rytmu raportowania.
   */
  isEstimate: boolean;
}

/**
 * Najbliższy termin publikacji wyników z Yahoo v10 quoteSummary.
 *
 * Używany dla giełd, których nie pokrywa kalendarz Nasdaq (XETRA, TSX), oraz jako
 * zapas dla USA, gdy Nasdaq nie odpowiada — na co dzień lepszy jest Nasdaq, bo podaje
 * porę sesji. Yahoo bywa rate-limitowane (429);
 * traktujemy to jako brak danych, nie błąd.
 */
export async function fetchEarningsCalendar(ticker: string): Promise<YahooEarningsDate | null> {
  const cacheKey = `yahoo_earncal_${ticker}`;
  const cached = getCached<YahooEarningsDate | null>(cacheKey);
  if (cached !== undefined) return cached;

  try {
    const result = await yahooQuoteSummary(ticker, ['calendarEvents']);
    const raw = result?.calendarEvents?.earnings;
    if (!raw) {
      setCached(cacheKey, null, 6 * 3600);
      return null;
    }

    const dates: number[] = (raw.earningsDate ?? [])
      .map((d: any) => d?.raw)
      .filter((n: unknown): n is number => typeof n === 'number' && Number.isFinite(n));
    if (dates.length === 0) {
      setCached(cacheKey, null, 6 * 3600);
      return null;
    }

    const earliest = Math.min(...dates);
    const value: YahooEarningsDate = {
      date: new Date(earliest * 1000).toISOString().split('T')[0],
      isEstimate: dates.length > 1 || raw.isEarningsDateEstimate === true,
    };
    setCached(cacheKey, value, 24 * 3600);
    return value;
  } catch (error) {
    console.warn(`Yahoo earnings calendar fetch failed for ${ticker}:`, error);
    return null;
  }
}

// ============ Asset Profile (v10) ============

export interface AssetProfile {
  sector: string | null;
  industry: string | null;
  /** Kraj siedziby (EN, np. "United States"); null dla ETF-ów/futures. */
  country: string | null;
}

/**
 * Fetch sector/industry classification from Yahoo v10 quoteSummary.
 * Działa dla akcji (assetProfile.sector) i ETF-ów (fundProfile.categoryName
 * jako pseudo-sektor). Dla futures/FX/crypto Yahoo nie zwraca sensownego
 * profilu — wtedy null i caller zna statyczną mapę (CFD_TICKER_MAP dla CFD).
 *
 * Cache: 7 dni — sektor/industry nie zmieniają się często.
 */
export async function fetchAssetProfile(ticker: string): Promise<AssetProfile | null> {
  // v2: + country — bump klucza unieważnia wpisy z czasów bez tego pola
  const cacheKey = `yahoo_profile_v2_${ticker}`;
  const cached = getCached<AssetProfile>(cacheKey);
  if (cached) return cached;

  try {
    const result = await yahooQuoteSummary(ticker, ['assetProfile', 'fundProfile']);
    if (!result) return null;

    // Stocks: assetProfile.sector / industry
    const ap = result.assetProfile;
    // ETFs / mutual funds: fundProfile.categoryName
    const fp = result.fundProfile;

    const profile: AssetProfile = {
      sector: ap?.sector || fp?.categoryName || null,
      industry: ap?.industry || null,
      country: ap?.country || null,
    };

    // Cache for 7 days
    setCached(cacheKey, profile, 7 * 24 * 3600);
    return profile;
  } catch (error) {
    console.error(`Yahoo asset profile fetch failed for ${ticker}:`, error);
    return null;
  }
}

// ============ v8 Chart API ============

/**
 * Nie-2xx z v8 chart. Komunikat jak dawniej (`Yahoo HTTP 404`), a `status`
 * pozwala odróżnić „symbolu nie ma" (404) od błędu przejściowego bez
 * parsowania tekstu.
 */
export class YahooHttpError extends Error {
  constructor(public readonly status: number) {
    super(`Yahoo HTTP ${status}`);
    this.name = 'YahooHttpError';
  }
}

async function yahooChart(ticker: string, params: Record<string, string>): Promise<any> {
  const guard = getYahooGuard();
  // Bezpiecznik otwarty → nie dobijamy Yahoo. `null` jest tu poprawnym wynikiem:
  // to ten sam kształt, co „brak danych dla symbolu", więc wszyscy wołający już
  // go obsługują (ceny → fallback, historia → cache/pusta seria).
  if (guard.isBlocked()) return null;

  const qs = new URLSearchParams(params).toString();
  const url = `${YAHOO_BASE}/${encodeURIComponent(ticker)}?${qs}`;
  const resp = await withYahooLimit(() =>
    fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(FETCH_TIMEOUT) }),
  );
  if (!resp.ok) {
    // Ciało czytamy TYLKO dla nie-2xx (kilkaset bajtów) — detektor odróżnia
    // odcięcie (429/999) od zwykłego 404 nieznanego tickera.
    const body = await resp.text().catch(() => '');
    if (detectYahooBlock(resp.status, body)) guard.registerBlock();
    throw new YahooHttpError(resp.status);
  }
  const json = await resp.json();
  const result = json?.chart?.result?.[0] ?? null;
  // 200 OK bez wyniku to zwykle nieznany/delisted symbol — dopiero wiele RÓŻNYCH
  // tickerów bez świeżego sukcesu podnosi podejrzenie zmiany kształtu API
  // (regułę liczy sam guard).
  if (result) guard.registerSuccess(ticker);
  else guard.registerParseMiss(ticker);
  return result;
}

// In-flight request deduplication — prevents duplicate Yahoo API calls for the same ticker
type YahooPriceResult = CachedLiveQuote | null;
const inFlightPrices = new Map<string, Promise<YahooPriceResult>>();

/**
 * Fetch current price from Yahoo Finance (v8 chart API).
 *
 * Ścieżka pojedynczego tickera — po wprowadzeniu batcha (`primeYahooQuotes`)
 * służy głównie jako FALLBACK dla symboli, których v7 nie pokrył, oraz dla
 * wołających spoza silnika. Klucz cache'u jest wspólny z batchem, więc po
 * prime'ie ta funkcja trafia w cache i nie rusza sieci.
 */
export async function fetchYahooPrice(ticker: string): Promise<YahooPriceResult> {
  const cacheKey = `yahoo_live_${ticker}`;
  const cached = getCached<CachedLiveQuote>(cacheKey);
  if (cached) return cached;

  const existing = inFlightPrices.get(ticker);
  if (existing) return existing;

  const promise = (async (): Promise<YahooPriceResult> => {
    try {
      const result = await yahooChart(ticker, { interval: '1d', range: '1d' });
      if (!result?.meta?.regularMarketPrice) return null;

      // v8 chart bywa bez `marketState` — wtedy TTL spada do zachowawczej
      // godziny (quoteTtl.unknown), czyli dotychczasowego zachowania.
      const marketState = normalizeMarketState(result.meta.marketState);
      const rawTime = result.meta.regularMarketTime;
      const data: CachedLiveQuote = {
        price: result.meta.regularMarketPrice,
        currency: result.meta.currency || 'USD',
        previousClose: result.meta.chartPreviousClose ?? result.meta.previousClose ?? null,
        marketState,
        quoteTime: typeof rawTime === 'number' && Number.isFinite(rawTime) ? rawTime * 1000 : null,
      };
      setCached(cacheKey, data, quoteTtlSeconds(marketState));
      getLiveQuoteStore().upsert([{ ticker, source: 'yahoo-v8', ...data }]);
      return data;
    } catch (error) {
      console.error(`Yahoo price fetch failed for ${ticker}:`, error);
      return null;
    } finally {
      inFlightPrices.delete(ticker);
    }
  })();

  inFlightPrices.set(ticker, promise);
  return promise;
}

// In-flight request deduplication for history — two concurrent dashboard requests
// for the same ticker/range share one fetch instead of double-fetching Yahoo and
// double-writing the SQLite cache.
const inFlightHistory = new Map<string, Promise<Array<{ date: string; close: number }>>>();

/**
 * Fetch historical daily data from Yahoo Finance (v8 chart API)
 */
export async function fetchYahooHistory(
  ticker: string,
  startDate: string,
  endDate?: string,
): Promise<Array<{ date: string; close: number }>> {
  const end = endDate || new Date().toISOString().split('T')[0];
  const cacheKey = `yahoo_history_${ticker}_${startDate}_${end}`;
  const cached = getCached<Array<{ date: string; close: number }>>(cacheKey);
  if (cached) return cached;

  const inFlightKey = `${ticker}_${startDate}_${end}`;
  const existing = inFlightHistory.get(inFlightKey);
  if (existing) return existing;

  const promise = fetchYahooHistoryUncached(ticker, startDate, end, cacheKey).finally(() => {
    inFlightHistory.delete(inFlightKey);
  });
  inFlightHistory.set(inFlightKey, promise);
  return promise;
}

/** Z luką czekającą na drugie źródło serii nie trzymamy 12 godzin. */
const GAP_RETRY_TTL_SECONDS = 3600;
/** Zakres sięgający wstecz po sesje do porównania, gdy seria zaczyna się zamrożona. */
const ANCHOR_LOOKBACK_DAYS = 120;

/**
 * Zakończone sesje z odpowiedzi v8 chart, rosnąco po dacie.
 *
 * Data SESJI w strefie giełdy, nie data UTC stempla: latem słupek pary walutowej
 * ma stempel 23:00 UTC dnia poprzedniego (yahoo-bar-date.ts). Słupek z DZISIAJ
 * jest częściowy: `close` to cena śróddzienna, nie zamknięcie. Zapisany do
 * price_history uchodziłby nazajutrz za komplet (history-tail-freshness.ts), więc
 * nikt by go nie poprawił i wchodziłby w łańcuch TWR oraz na wykres. Cena bieżąca
 * ma własną ścieżkę (live_quotes).
 */
function settledDailyBars(result: any, todayUtc: string): YahooDailyBar[] {
  const timestamps: number[] = result.timestamp || [];
  const quote = result.indicators?.quote?.[0] ?? {};
  const zone: string | undefined = result.meta?.exchangeTimezoneName;
  return timestamps
    .flatMap((ts, i): YahooDailyBar[] => {
      const close: number | null | undefined = quote.close?.[i];
      if (close == null || !isSettledYahooBar(ts, zone, todayUtc)) return [];
      const idle = isIdleBar(
        close,
        quote.open?.[i],
        quote.high?.[i],
        quote.low?.[i],
        quote.volume?.[i],
      );
      return [{ date: yahooBarDate(ts, zone), close, idle }];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Zapisuje świeżą odpowiedź Yahoo bez zamrożonych słupków, a ich sesje uzupełnia
 * z drugiego źródła (yahoo-frozen-bars.ts, frozen-session-fill.ts).
 */
async function storeYahooBars(ticker: string, bars: YahooDailyBar[], today: string): Promise<void> {
  if (bars.length === 0) return;
  const { real, frozen } = splitFrozenBars(bars);
  storeHistoricalPrices(ticker, real, 'yahoo');
  if (frozen.length === 0) return;

  // Zapisanego dnia nie ruszamy: zamrożona kopia nie jest lepsza od niczego.
  const stored = loadHistoricalPrices(ticker);
  const storedDates = new Set(stored.map((r) => r.date));
  const missing = frozen.map((r) => r.date).filter((d) => !storedDates.has(d));
  if (missing.length === 0) return;

  const startsFrozen = frozen[0].date === bars[0].date && !(stored[0]?.date < bars[0].date);
  const waiting = new Set(getPriceGaps(ticker));
  const own = stored.filter((r) => !waiting.has(r.date));
  if (startsFrozen && hasSecondSource(ticker)) {
    own.unshift(...(await realClosesBefore(ticker, bars[0].date, today)));
  }
  const fill = await fillFrozenSessions(ticker, missing, own, today);
  storeHistoricalPrices(ticker, fill.filled, 'biznesradar');
  updatePriceGaps(ticker, missing, fill.pending);

  // Seria zaczyna się zamrożona i nic tego dnia nie zastąpiło: powtórzony kurs to
  // jedyna znana cena sprzed pierwszej sesji, bez niego papier nie miałby żadnej.
  const first = frozen[0];
  if (
    startsFrozen &&
    !fill.noSession.includes(first.date) &&
    !fill.filled.some((r) => r.date === first.date)
  ) {
    storeHistoricalPrices(ticker, [first], 'yahoo');
  }
}

async function realClosesBefore(
  ticker: string,
  date: string,
  today: string,
): Promise<DailyClose[]> {
  try {
    const from = shiftIsoDays(date, -ANCHOR_LOOKBACK_DAYS);
    const bars = await fetchYahooDailyBarsDirect(ticker, from, date, today);
    return splitFrozenBars(bars ?? []).real.filter((r) => r.date < date);
  } catch {
    return []; // debiut w tym zakresie albo błąd — zostają sesje po luce
  }
}

/** Ponawia sesje, na które drugie źródło poprzednio nie odpowiedziało. */
async function retryPriceGaps(ticker: string, today: string): Promise<boolean> {
  const gaps = getPriceGaps(ticker);
  if (gaps.length === 0) return false;
  const waiting = new Set(gaps);
  const own = loadHistoricalPrices(ticker).filter((r) => !waiting.has(r.date));
  const fill = await fillFrozenSessions(ticker, gaps, own, today);
  storeHistoricalPrices(ticker, fill.filled, 'biznesradar');
  updatePriceGaps(ticker, gaps, fill.pending);
  return fill.pending.length > 0;
}

async function fetchYahooHistoryUncached(
  ticker: string,
  startDate: string,
  end: string,
  cacheKey: string,
): Promise<Array<{ date: string; close: number }>> {
  const today = new Date().toISOString().split('T')[0];
  const nowMs = Date.now();
  const gapsWaiting = await retryPriceGaps(ticker, today);
  const ttl = (seconds: number) =>
    gapsWaiting ? Math.min(seconds, GAP_RETRY_TTL_SECONDS) : seconds;

  // Check persistent SQLite cache first
  const cachedData = loadHistoricalPrices(ticker, startDate);
  const lastCached = getLastCachedDate(ticker);
  const firstCached = getFirstCachedDate(ticker);

  // Ślepe zaułki (yahoo-history-dead-ends.ts): wygasła opcja i świeże 404 —
  // Yahoo i tak nic nie odda, zostaje to, co mamy w trwałym cache'u.
  if (isLongExpiredOption(ticker, today) || isYahooHistoryNotFound(ticker, nowMs)) {
    setCached(cacheKey, cachedData, 12 * 3600);
    return cachedData;
  }

  // Cache pokrywa początek, gdy sięga daty startu ALBO gdy wiemy, że wcześniej
  // Yahoo nic nie ma (debiut po pierwszej transakcji portfela — bez tej
  // wiedzy pobieranie wstecz wracało przy każdym przeliczeniu z 400).
  const floor = firstCached != null ? getYahooHistoryFloor(ticker, nowMs) : null;
  const cacheCoversStart =
    firstCached != null && (firstCached <= startDate || (floor != null && firstCached <= floor));

  // Cache pokrywa początek i sięga ostatniej zakończonej sesji → bez sieci.
  // Reguła świeżości ogona (i powód odejścia od progu „≤3 dni") jest opisana
  // w history-tail-freshness.ts.
  const tailKey = `yahoo:${ticker}`;
  const tail = getHistoryTailStatus(tailKey, lastCached);
  if (cachedData.length > 10 && tail.fresh && cacheCoversStart) {
    setCached(cacheKey, cachedData, ttl(tail.cacheTtlSeconds));
    return cachedData;
  }

  // Determine what ranges to fetch
  // 1. Backfill: if cache starts later than requested startDate, fetch the gap
  // 2. Forward: if cache doesn't cover recent dates, fetch from lastCached to end
  const fetchRanges: Array<{ from: string; to: string; backfill: boolean }> = [];

  if (!cacheCoversStart) {
    // Need to backfill from startDate to firstCached (or end if no cache)
    const backfillEnd = firstCached && firstCached > startDate ? firstCached : end;
    fetchRanges.push({ from: startDate, to: backfillEnd, backfill: true });
  }

  if (!lastCached || lastCached < end) {
    // Zawsze od ostatniej zapisanej daty, także gdy żądany początek jest późniejszy:
    // start od `startDate` zostawiał między nimi dziurę, do której nic już nie
    // wracało (S2B.WA bez 83 sesji, naprawa danych: fix-price-history-gaps.ts).
    const forwardFrom = lastCached ?? startDate;
    // Avoid duplicate range if backfill already covers this
    if (fetchRanges.length === 0 || forwardFrom > fetchRanges[0].to) {
      fetchRanges.push({ from: forwardFrom, to: end, backfill: false });
    }
  }

  if (fetchRanges.length === 0) {
    // Cache is complete — return it
    const mergedData = loadHistoricalPrices(ticker, startDate);
    mergedData.sort((a, b) => a.date.localeCompare(b.date));
    setCached(cacheKey, mergedData, ttl(12 * 3600));
    return mergedData;
  }

  try {
    // Czy Yahoo ODPOWIEDZIAŁO na zakres sięgający dziś — tylko wtedy wolno
    // uznać ogon za sprawdzony (patrz history-tail-freshness.ts).
    let tailAnswered = false;

    for (const range of fetchRanges) {
      const period1 = String(Math.floor(new Date(range.from).getTime() / 1000));
      const period2 = String(Math.floor(new Date(range.to).getTime() / 1000));

      // `yahooChart` oddaje null w dwóch różnych sytuacjach: przy otwartym
      // bezpieczniku (do sieci nie poszliśmy) i przy odpowiedzi 200 bez wyniku
      // (papier nieznany/wycofany). Tylko druga jest odpowiedzią źródła, więc
      // stan bezpiecznika czytamy PRZED wywołaniem.
      const blockedBefore = getYahooGuard().isBlocked();
      // Pobieranie wstecz kończące się na pierwszej dacie z cache'u: tylko jego
      // pusta odpowiedź dowodzi „przed tą datą Yahoo nic nie ma".
      const floorProbe = range.backfill && firstCached != null ? firstCached : null;
      let result: any;
      try {
        result = await yahooChart(ticker, { interval: '1d', period1, period2 });
      } catch (error) {
        if (error instanceof YahooHttpError && error.status === 404) {
          // „No data found, symbol may be delisted" — dotyczy całego symbolu,
          // więc kolejny zakres dostałby to samo.
          noteYahooHistoryNotFound(ticker, Date.now());
          break;
        }
        if (error instanceof YahooHttpError && error.status === 400 && floorProbe) {
          // „Data doesn't exist for startDate…" — zakres w całości sprzed
          // debiutu. Pobranie do przodu (następny zakres) idzie dalej: dawniej
          // ten wyjątek przerywał całą pętlę.
          noteYahooHistoryFloor(ticker, floorProbe, Date.now());
          continue;
        }
        throw error;
      }
      if (range.to === end && !blockedBefore) tailAnswered = true;
      if (!result) {
        if (floorProbe && !blockedBefore) noteYahooHistoryFloor(ticker, floorProbe, Date.now());
        continue;
      }

      const freshData = settledDailyBars(result, today);
      if (freshData.length > 0) {
        await storeYahooBars(ticker, freshData, today);
        clearYahooHistoryNotFound(ticker);
      }
      if (floorProbe && !freshData.some((r) => r.date < floorProbe)) {
        noteYahooHistoryFloor(ticker, floorProbe, Date.now());
      }
    }

    if (tailAnswered) noteHistoryTailChecked(tailKey);

    // Merge: load full range from persistent cache (now includes fresh data)
    const mergedData = loadHistoricalPrices(ticker, startDate);
    mergedData.sort((a, b) => a.date.localeCompare(b.date));
    const stillWaiting = getPriceGaps(ticker).length > 0;
    setCached(cacheKey, mergedData, stillWaiting ? GAP_RETRY_TTL_SECONDS : 12 * 3600);
    return mergedData;
  } catch (error) {
    console.error(`Yahoo history fetch failed for ${ticker}:`, error);
    if (cachedData.length > 0) return cachedData;
    return [];
  }
}

/**
 * Fetch dividend events from Yahoo Finance (v8 chart API)
 * Returns per-share dividend amounts with ex-dividend dates
 */
export async function fetchYahooDividendEvents(
  ticker: string,
  startDate: string,
  endDate?: string,
): Promise<Array<{ date: string; amount: number }>> {
  const end = endDate || new Date().toISOString().split('T')[0];
  const cacheKey = `yahoo_divevents_${ticker}_${startDate}_${end}`;
  const cached = getCached<Array<{ date: string; amount: number }>>(cacheKey);
  if (cached) return cached;

  try {
    const period1 = String(Math.floor(new Date(startDate).getTime() / 1000));
    const period2 = String(Math.floor(new Date(end).getTime() / 1000));

    const result = await yahooChart(ticker, {
      interval: '1d',
      period1,
      period2,
      events: 'div',
    });

    if (!result?.events?.dividends) {
      setCached(cacheKey, [], 12 * 3600);
      return [];
    }

    const dividends: Record<string, { date: number; amount: number }> = result.events.dividends;
    const events = Object.values(dividends)
      .map((d) => ({
        date: new Date(d.date * 1000).toISOString().split('T')[0],
        amount: d.amount,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));

    setCached(cacheKey, events, 12 * 3600);
    return events;
  } catch (error) {
    console.error(`Yahoo dividend events fetch failed for ${ticker}:`, error);
    return [];
  }
}

/**
 * Fetch stock split events from Yahoo Finance (v8 chart API).
 * Returns real split dates + ratios (numerator/denominator), e.g. 10:1 split → ratio 10.
 * Used to assign REAL dates to heuristically detected splits — without them
 * adjustment of transactions cannot distinguish pre- from post-split buys.
 *
 * UWAGA na koniec okna: `endDate` to północ UTC tego dnia, więc domyślne „dziś"
 * NIE obejmuje zdarzeń z dnia bieżącego (Yahoo datuje split na otwarcie sesji ex).
 * Kto potrzebuje dzisiejszego zdarzenia, podaje jutrzejszą datę — i musi mieć pewność,
 * że historia providera jest już skorygowana (patrz `resolveSplitEventDates`).
 *
 * Źródłem jest trwały magazyn per ticker (`split-events-store.ts`): okno jest
 * przycinane w pamięci, a sieć idzie tylko przy braku wpisu, przy wpisie
 * nieaktualnym (w tle) albo przy oknie sięgającym poza dziś (dzień ex).
 */
export async function fetchYahooSplitEvents(
  ticker: string,
  startDate: string,
  endDate?: string,
): Promise<Array<{ date: string; ratio: number }>> {
  return getSplitEventsService().getEvents(ticker, startDate, endDate);
}

/**
 * CAŁA historia splitów tickera jednym zapytaniem (`range=max`, interwał
 * kwartalny — zdarzenia przychodzą niezależnie od interwału, a odpowiedź ma
 * ~30–40 KB). `null` = błąd przejściowy (sieć, otwarty bezpiecznik, 5xx/429) —
 * magazyn wtedy nic nie zapisuje. 404 oraz 200 bez wyniku = Yahoo symbolu nie zna.
 */
export async function fetchYahooSplitHistory(ticker: string): Promise<SplitHistoryFetchResult> {
  // Stan bezpiecznika PRZED wywołaniem: `yahooChart` oddaje null zarówno przy
  // otwartym bezpieczniku, jak i przy 200 bez wyniku — tylko to drugie jest
  // odpowiedzią źródła (wzorzec z fetchYahooHistory).
  if (getYahooGuard().isBlocked()) return null;
  let result: any;
  try {
    result = await yahooChart(ticker, { range: 'max', interval: '3mo', events: 'split' });
  } catch (error) {
    if (error instanceof YahooHttpError && error.status === 404) {
      return { status: 'not_found', events: [] };
    }
    console.error(`Yahoo split events fetch failed for ${ticker}:`, error);
    return null;
  }
  if (!result) return { status: 'not_found', events: [] };

  const splits: Record<string, { date: number; numerator: number; denominator: number }> =
    result.events?.splits ?? {};
  const events = Object.values(splits)
    .filter((s) => s.numerator > 0 && s.denominator > 0)
    .map((s) => ({
      date: new Date(s.date * 1000).toISOString().split('T')[0],
      ratio: s.numerator / s.denominator,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return { status: 'ok', events };
}

let splitEventsService: SplitEventsService | null = null;

/** Leniwy singleton — baza otwiera się dopiero przy pierwszym użyciu. */
function getSplitEventsService(): SplitEventsService {
  splitEventsService ??= createSplitEventsService({
    store: createSplitEventsStore(),
    fetchHistory: fetchYahooSplitHistory,
  });
  return splitEventsService;
}

/**
 * Fetch a single historical price directly from Yahoo, bypassing all caches.
 * Used for split detection — after a split, Yahoo retroactively adjusts historical
 * prices, but our persistent cache still holds old (pre-split) values.
 */
export async function fetchYahooHistoryDirect(
  ticker: string,
  date: string,
): Promise<number | null> {
  try {
    const period1 = String(Math.floor(new Date(date).getTime() / 1000));
    // Fetch a 5-day window to increase chance of hitting the exact date
    const endDate = new Date(date);
    endDate.setDate(endDate.getDate() + 5);
    const period2 = String(Math.floor(endDate.getTime() / 1000));

    const result = await yahooChart(ticker, { interval: '1d', period1, period2 });
    if (!result) return null;

    const timestamps: number[] = result.timestamp || [];
    const closes: (number | null)[] = result.indicators?.quote?.[0]?.close || [];

    for (let i = 0; i < timestamps.length; i++) {
      const d = yahooBarDate(timestamps[i], result.meta?.exchangeTimezoneName);
      if (d === date && closes[i] != null) return closes[i]!;
    }

    // If exact date not found, return first available close
    for (const c of closes) {
      if (c != null) return c;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Dzienne słupki prosto z Yahoo, z pominięciem WSZYSTKICH warstw cache — niczego
 * nie czyta i niczego nie zapisuje. Daty i odsiew słupka trwającej sesji idą tą
 * samą regułą co w `fetchYahooHistory`.
 *
 * Dla skryptów, które muszą najpierw ZOBACZYĆ serię, a dopiero potem zdecydować
 * o zapisie (`fix-yahoo-bar-dates.ts`, `fix-yahoo-frozen-closes.ts`).
 *
 * @param todayUtc bieżąca data UTC — wstrzykiwana, żeby testy nie czytały zegara
 * @returns `null`, gdy Yahoo nie zna symbolu albo bezpiecznik jest otwarty;
 *   błąd HTTP rzuca wyjątek (wołający sam decyduje, czy to przerywa pracę)
 */
export async function fetchYahooDailyBarsDirect(
  ticker: string,
  startDate: string,
  endDate: string,
  todayUtc: string = new Date().toISOString().split('T')[0],
): Promise<YahooDailyBar[] | null> {
  const period1 = String(Math.floor(new Date(startDate).getTime() / 1000));
  const period2 = String(Math.floor(new Date(endDate).getTime() / 1000));
  const result = await yahooChart(ticker, { interval: '1d', period1, period2 });
  return result ? settledDailyBars(result, todayUtc) : null;
}

/** Jak `fetchYahooDailyBarsDirect`, ale same zamknięcia, bez zamrożonych słupków. */
export async function fetchYahooDailyClosesDirect(
  ticker: string,
  startDate: string,
  endDate: string,
  todayUtc?: string,
): Promise<DailyClose[] | null> {
  const bars = await fetchYahooDailyBarsDirect(ticker, startDate, endDate, todayUtc);
  if (!bars) return null;
  // Yahoo potrafi oddać DWA słupki tej samej sesji (zamknięty, stemplowany jej
  // początkiem, i drugi ze stemplem ostatniego notowania — zmierzone na BHP.AX).
  // Mapa po dacie zostawia późniejszy, tak jak `INSERT OR REPLACE` w historii.
  const byDate = new Map(splitFrozenBars(bars).real.map((r) => [r.date, r.close]));
  return [...byDate].map(([date, close]) => ({ date, close }));
}

/**
 * Fetch FX rate from Yahoo Finance (v8 chart API)
 */
export async function fetchFxRate(pair: string): Promise<number | null> {
  const cacheKey = `fx_${pair}`;
  const cached = getCached<number>(cacheKey);
  if (cached !== undefined) return cached;

  try {
    const ticker = `${pair}=X`;
    const result = await yahooChart(ticker, { interval: '1d', range: '1d' });
    if (!result?.meta?.regularMarketPrice) return null;

    const rate = result.meta.regularMarketPrice;
    setCached(cacheKey, rate);
    return rate;
  } catch (error) {
    console.error(`FX rate fetch failed for ${pair}:`, error);
    return null;
  }
}
