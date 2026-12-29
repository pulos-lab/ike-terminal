/** Podłoga: spóźniony termin nie może zamienić odświeżania w pętlę zapytań. */
const MIN_MS = 60_000;

/**
 * Za ile ms zapytać o kursy ponownie, wg terminu z serwera (zależy od stanu rynku).
 * Bez terminu `fallback`; `false` wyłącza odświeżanie.
 */
export function untilQuoteRefresh<T extends number | false>(
  refreshAt: string | undefined,
  fallback: T,
): number | T {
  const ms = refreshAt ? Date.parse(refreshAt) - Date.now() : NaN;
  return Number.isFinite(ms) ? Math.max(ms, MIN_MS) : fallback;
}

/** Kolejne zapytania o dane, których serwer jeszcze nie ma. */
const LOADING_MS = [5_000, 10_000, 20_000, 40_000];

/**
 * Jak `untilQuoteRefresh`, ale gdy serwer dopiero zbiera dane (`loading`), pyta wcześniej.
 * Coraz rzadziej, bo watchlista pyta o każdą spółkę osobno, a serwer liczy zapytania.
 */
export function untilResearchRefresh({
  state: { data, dataUpdateCount },
}: {
  state: { data?: { loading: boolean; quoteRefreshAt: string }; dataUpdateCount: number };
}): number | false {
  return data?.loading
    ? LOADING_MS[Math.min(Math.max(dataUpdateCount, 1), LOADING_MS.length) - 1]
    : untilQuoteRefresh(data?.quoteRefreshAt, false);
}
