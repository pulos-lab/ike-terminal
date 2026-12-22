import type { Transaction } from 'shared';
import { findIsinByName } from '../db/ticker-map-repo.js';
import { createStoredIsinLookup } from '../db/transactions-repo.js';

/**
 * Nadaje `isin` transakcjom z plików, które go nie mają (mBank, PKO, ING bez
 * historii finansowej, XTB, profile z `needsNameResolution`). Wspólne dla ścieżki
 * CSV, combined i importu uniwersalnego.
 *
 * Papier zapisany już w portfelu zostaje przy swoim `isin` — inaczej ponowny import
 * tego samego pliku omijałby dedup. Dopiero nowy papier idzie przez `ticker_map`,
 * a nierozpoznany zostaje przy pseudo-ISIN-ie z parsera.
 */
export function assignKnownIsins(
  transactions: Transaction[],
  portfolioId: string,
  excludeBatches: readonly string[] = [],
): void {
  if (transactions.length === 0) return;
  const storedIsin = createStoredIsinLookup(portfolioId, excludeBatches);
  const byName = new Map<string, string | null>();
  for (const tx of transactions) {
    const stored = storedIsin(tx);
    if (stored) {
      tx.isin = stored;
      continue;
    }
    let known = byName.get(tx.paperName);
    if (known === undefined) {
      known = findIsinByName(tx.paperName, portfolioId)?.isin ?? null;
      byName.set(tx.paperName, known);
    }
    if (known) tx.isin = known;
  }
}
