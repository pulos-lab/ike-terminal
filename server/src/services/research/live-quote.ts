/**
 * Kurs na teraz: Yahoo (jedno zapytanie na wszystkie spółki naraz), a gdy nie odpowie — BiznesRadar dla GPW i Nasdaq dla USA.
 * Zapas jest pytany wyłącznie po nieudanej próbie w Yahoo.
 */
import { fetchBiznesradarPrice } from '../biznesradar.js';
import { fetchYahooPrice } from '../yahoo-finance.js';
import { primeYahooQuotes, summarizeQuoteFreshness } from '../yahoo-quotes.js';
import { getSourceCache } from '../valuation/source-cache.js';
import { fetchNasdaqQuote } from '../valuation/sources/nasdaq.js';

/** Po nieudanej próbie Yahoo daje spokój temu symbolowi na tyle. */
const RETRY_MS = 5 * 60_000;
const NASDAQ_TTL_MS = 30 * 60_000;
const retryAt = new Map<string, number>();

export interface Quote {
  source: 'Yahoo Finance' | 'BiznesRadar' | 'Nasdaq';
  /** Tylko z Nasdaq: przydaje się, gdy Yahoo nie podało nazwy spółki. */
  name?: string;
  price: number;
  currency: string;
  previousClose: number | null;
  /** epoch ms; `null`, gdy źródło podaje kurs bez godziny. */
  quoteTime: number | null;
}

/** Watchlista pyta o każdą spółkę osobno; tyle czekamy, żeby zebrać je w jedno zapytanie. */
const COLLECT_MS = 25;
let waiting = new Set<string>();
let batch: Promise<unknown> | null = null;

function primeTogether(symbol: string): Promise<unknown> {
  waiting.add(symbol);
  batch ??= new Promise((done) => setTimeout(done, COLLECT_MS)).then(() => {
    const symbols = [...waiting];
    waiting = new Set();
    batch = null;
    return primeYahooQuotes(symbols);
  });
  return batch;
}

/**
 * Kiedy ekran ma zapytać ponownie: rytm portfela (15 min w sesji, rzadko po niej).
 * Pełna minuta sprawia, że kafle odświeżają się razem, czyli jednym zapytaniem.
 */
export function quoteRefreshAt(symbol: string, nowMs: number = Date.now()): string {
  const at = nowMs + summarizeQuoteFreshness([symbol], nowMs).ttlSeconds * 1000;
  return new Date(Math.ceil(at / 60_000) * 60_000).toISOString();
}

export async function getLiveQuote(symbol: string): Promise<Quote | null> {
  if (Date.now() >= (retryAt.get(symbol) ?? 0)) {
    await primeTogether(symbol);
    const quote = await fetchYahooPrice(symbol);
    if (quote) {
      retryAt.delete(symbol);
      const { price, currency, previousClose, quoteTime } = quote;
      return {
        source: 'Yahoo Finance',
        price,
        currency,
        previousClose,
        quoteTime: quoteTime ?? null,
      };
    }
    retryAt.set(symbol, Date.now() + RETRY_MS);
  }
  if (symbol.endsWith('.WA')) {
    const price = await fetchBiznesradarPrice(symbol);
    return price == null
      ? null
      : { source: 'BiznesRadar', price, currency: 'PLN', previousClose: null, quoteTime: null };
  }
  if (symbol.includes('.')) return null;
  const quote = await getSourceCache().read({
    source: 'nasdaq-quote',
    symbol,
    ttlMs: NASDAQ_TTL_MS,
    load: () => fetchNasdaqQuote(symbol),
  });
  return quote.status === 'ok'
    ? {
        source: 'Nasdaq',
        name: quote.data.name,
        price: quote.data.price,
        currency: 'USD',
        previousClose: null,
        quoteTime: Date.parse(`${quote.data.asOf}T12:00:00Z`),
      }
    : null;
}
