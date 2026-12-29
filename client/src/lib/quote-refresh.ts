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
