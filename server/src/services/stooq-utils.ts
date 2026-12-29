/**
 * Shared Stooq utilities — constants, CSV parsing, block detection.
 * Used by stooq.ts and benchmark-updater.ts.
 */

export const STOOQ_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36';

/** Indeksy GPW: klucz w `price_history` → ticker Yahoo (zapas w benchmark-updater.ts) */
export const BENCHMARK_YAHOO_FALLBACK: Record<string, string> = {
  wig: 'WIG.WA',
  wig20: 'WIG20.WA',
  mwig40: 'MWIG40.WA',
  swig80: 'SWIG80.WA',
};

/**
 * Detect Stooq block/rate-limit responses (including new API key requirement).
 * Od ~07.2026 Stooq serwuje też challenge anti-bot (JS proof-of-work z POST na
 * /__verify) — bez tych markerów strona challenge była parsowana jako CSV
 * (0 wierszy) i fetch po cichu wracał do stale cache.
 */
export function isStooqBlocked(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    text.includes('Przekroczony') ||
    lower.includes('limit') ||
    text.includes('www@stooq.pl') ||
    lower.includes('apikey') ||
    lower.includes('requires javascript') ||
    lower.includes('verify your browser') ||
    text.includes('/__verify')
  );
}

/**
 * Parse Stooq CSV header line into column indices for date and close fields.
 * Handles both Polish (Data/Zamknięcie) and English (Date/Close) headers.
 */
export function parseStooqCsvHeaders(headerLine: string): { dateIdx: number; closeIdx: number } {
  const headers = headerLine.split(',');
  const dateIdx = headers.findIndex(
    (h) => h.toLowerCase() === 'data' || h.toLowerCase() === 'date',
  );
  const closeIdx = headers.findIndex(
    (h) => h.toLowerCase().includes('zamkni') || h.toLowerCase() === 'close',
  );
  return { dateIdx, closeIdx };
}

/**
 * Parse Stooq live quote CSV (single row) into { date, close }.
 * Returns null if blocked, malformed, or missing data.
 */
export function parseStooqLiveCsv(text: string): { date: string; close: number } | null {
  if (isStooqBlocked(text)) return null;

  const lines = text.trim().split('\n');
  if (lines.length < 2) return null;

  const values = lines[1].split(',');
  const { dateIdx, closeIdx } = parseStooqCsvHeaders(lines[0]);

  if (dateIdx === -1 || closeIdx === -1) return null;

  const date = values[dateIdx]?.trim();
  const close = parseFloat(values[closeIdx]?.trim());

  if (!date || isNaN(close)) return null;
  return { date, close };
}

/** Strip .WA/.NC exchange suffix from a Polish ticker. */
export function stripTickerSuffix(ticker: string): string {
  return ticker.replace(/\.(WA|NC)$/i, '');
}

/**
 * Normalizuje brokerową nazwę papieru Bossy do kanonicznego tickera notowania,
 * ścinając sufiksy specyficzne dla Bossy:
 *  - `-NC` / `-NC-FIX` — NewConnect (opcjonalnie z ceną fix)
 *  - `-FIX` — instrument z ceną fixowaną (np. `PLASTBOX-FIX`)
 *  - `-C` — certyfikat strukturyzowany (np. `4MASS-C`)
 *  - `.WA` — sufiks giełdy warszawskiej (import w starym formacie XTB)
 *
 * UWAGA: funkcja jest przeznaczona do dopasowań i lookupów resolvera, NIE do
 * nadpisywania `paperName` zapisywanego w bazie. Oryginalny sufiks pozostaje
 * w transakcji, bo detekcja NewConnect w resolverze (`isNewConnectPaperName`)
 * i golden-parity z parserem generycznym opierają się na obecności `-NC`.
 *
 * @example
 * normalizeBossaPaperName('PLASTBOX-FIX')   // 'PLASTBOX'
 * normalizeBossaPaperName('SEVENET-NC-FIX') // 'SEVENET'
 * normalizeBossaPaperName('CDR')            // 'CDR'
 * normalizeBossaPaperName('JSW.WA')         // 'JSW'
 */
export function normalizeBossaPaperName(name: string): string {
  return name
    .replace(/-NC(?:-FIX)?$/i, '')
    .replace(/-FIX$/i, '')
    .replace(/-C$/i, '')
    .replace(/\.WA$/i, '')
    .trim();
}

/** Czy nazwa papieru wskazuje na NewConnect (sufiks Bossy `-NC` / `-NC-FIX`). */
export function isNewConnectPaperName(name: string): boolean {
  return /-NC(?:-FIX)?$/i.test(name);
}
