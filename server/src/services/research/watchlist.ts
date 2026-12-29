/** Watchlista = akcje z portfeli użytkownika bez tych, które usunął, + spółki dodane ręcznie. */
import type { PortfolioPositionsResponse, WatchlistItem } from 'shared';
import type { WatchedCompany } from '../../db/watchlist-repo.js';

/** Symbol Yahoo: `BRK-B`, `CDR.WA`, `7203.T`. Bez walut, indeksów i kontraktów. */
const SYMBOL = /^[A-Z0-9][A-Z0-9-]{0,11}(\.[A-Z]{1,3})?$/;

export function normalizeSymbol(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const symbol = raw.trim().toUpperCase();
  return SYMBOL.test(symbol) ? symbol : null;
}

/** Wskaźniki mają tylko spółki. NewConnect Yahoo notuje pod `.WA`, tak jak rynek główny. */
const isCompany = (p: PortfolioPositionsResponse['positions'][number]) =>
  (p.category ?? 'stock') === 'stock' && p.exchange !== 'CATALYST';

export async function buildWatchlist(
  portfolioIds: string[],
  watched: WatchedCompany[],
  loadPositions: (portfolioId: string) => Promise<PortfolioPositionsResponse>,
  hidden: ReadonlySet<string> = new Set(),
): Promise<{ items: WatchlistItem[]; incomplete: boolean }> {
  const views = await Promise.allSettled(portfolioIds.map((id) => loadPositions(id)));
  const items = new Map<string, WatchlistItem>();
  for (const view of views) {
    if (view.status === 'rejected') {
      console.warn('[research] pozycje portfela nieodczytane:', view.reason?.message);
      continue;
    }
    for (const position of view.value.positions) {
      const symbol = isCompany(position) ? normalizeSymbol(position.ticker) : null;
      if (!symbol || items.has(symbol) || hidden.has(symbol)) continue;
      items.set(symbol, { symbol, name: position.paperName, owned: true, watched: false });
    }
  }
  for (const { symbol, name } of watched) {
    items.set(symbol, { symbol, name, owned: items.has(symbol), watched: true });
  }
  return {
    items: [...items.values()].sort((a, b) => a.name.localeCompare(b.name, 'pl')),
    incomplete: views.some((v) => v.status === 'rejected'),
  };
}
