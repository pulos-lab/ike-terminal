import { getAuthDb } from '../auth.js';

/**
 * Spółki dodane ręcznie do watchlisty (tabela research_watchlist w auth.db).
 * Lista należy do użytkownika, nie do portfela, dlatego nie żyje w bazach portfeli.
 */
export interface WatchedCompany {
  symbol: string;
  name: string;
}

export const WATCHLIST_LIMIT = 50;

export function getWatchlist(userId: string): WatchedCompany[] {
  return getAuthDb()
    .prepare('SELECT symbol, name FROM research_watchlist WHERE userId = ? ORDER BY name, symbol')
    .all(userId) as WatchedCompany[];
}

/** `false`, gdy lista jest pełna. Ponowne dodanie tej samej spółki nic nie zmienia. */
export function addToWatchlist(userId: string, company: WatchedCompany): boolean {
  const db = getAuthDb();
  return db.transaction(() => {
    const { count, present } = db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(symbol = ?), 0) AS present
         FROM research_watchlist WHERE userId = ?`,
      )
      .get(company.symbol, userId) as { count: number; present: number };
    if (present) return true;
    if (count >= WATCHLIST_LIMIT) return false;
    db.prepare('INSERT INTO research_watchlist (userId, symbol, name) VALUES (?, ?, ?)').run(
      userId,
      company.symbol,
      company.name,
    );
    return true;
  })();
}

/**
 * Usuwa spółkę z listy. Spółka z portfela wróciłaby przy następnym odczycie,
 * bo portfel jest źródłem listy, więc zapamiętujemy, że ma się nie pokazywać.
 */
export function removeFromWatchlist(userId: string, symbol: string, owned: boolean): void {
  const db = getAuthDb();
  db.transaction(() => {
    db.prepare('DELETE FROM research_watchlist WHERE userId = ? AND symbol = ?').run(
      userId,
      symbol,
    );
    if (owned) {
      db.prepare(
        'INSERT OR IGNORE INTO research_watchlist_hidden (userId, symbol) VALUES (?, ?)',
      ).run(userId, symbol);
    }
  })();
}

/** Spółki z portfela, które użytkownik usunął z listy. */
export function getHiddenCompanies(userId: string): Set<string> {
  const rows = getAuthDb()
    .prepare('SELECT symbol FROM research_watchlist_hidden WHERE userId = ?')
    .all(userId) as { symbol: string }[];
  return new Set(rows.map((r) => r.symbol));
}

/** `true`, gdy spółka była ukryta. */
export function unhideCompany(userId: string, symbol: string): boolean {
  return (
    getAuthDb()
      .prepare('DELETE FROM research_watchlist_hidden WHERE userId = ? AND symbol = ?')
      .run(userId, symbol).changes > 0
  );
}
