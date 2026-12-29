import { parseSheetValues, type SavedValuation } from 'shared';
import { getAuthDb } from '../auth.js';

/** Założenia wpisane przez użytkownika w arkuszu wyceny (tabela research_valuation w auth.db). */

/** Bezpiecznik, nie funkcja: arkuszy bywa tyle co spółek na watchliście i w portfelach. */
export const VALUATION_LIMIT = 500;

export function getSavedValuation(userId: string, symbol: string): SavedValuation | null {
  const row = getAuthDb()
    .prepare(
      'SELECT firstYearEnd, valuesJson FROM research_valuation WHERE userId = ? AND symbol = ?',
    )
    .get(userId, symbol) as { firstYearEnd: string; valuesJson: string } | undefined;
  if (!row) return null;
  try {
    const values = parseSheetValues(JSON.parse(row.valuesJson));
    return values && { firstYearEnd: row.firstYearEnd, values };
  } catch {
    return null;
  }
}

/** Pusty zestaw kasuje zapis. `false`, gdy użytkownik ma już za dużo arkuszy. */
export function saveValuation(userId: string, symbol: string, saved: SavedValuation): boolean {
  const db = getAuthDb();
  if (Object.keys(saved.values).length === 0) {
    db.prepare('DELETE FROM research_valuation WHERE userId = ? AND symbol = ?').run(
      userId,
      symbol,
    );
    return true;
  }
  return db.transaction(() => {
    const { others } = db
      .prepare('SELECT COUNT(*) AS others FROM research_valuation WHERE userId = ? AND symbol <> ?')
      .get(userId, symbol) as { others: number };
    if (others >= VALUATION_LIMIT) return false;
    db.prepare(
      `INSERT INTO research_valuation (userId, symbol, firstYearEnd, valuesJson)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(userId, symbol) DO UPDATE SET firstYearEnd = excluded.firstYearEnd,
         valuesJson = excluded.valuesJson, updatedAt = datetime('now')`,
    ).run(userId, symbol, saved.firstYearEnd, JSON.stringify(saved.values));
    return true;
  })();
}
