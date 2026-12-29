/**
 * Uzupełnianie sesji, których Yahoo nie ma (patrz `yahoo-frozen-bars.ts`),
 * zamknięciami z BiznesRadar. Tylko GPW — dla innych giełd nie mamy drugiego
 * źródła i luka zostaje luką (wykres i tak niesie ostatnie zamknięcie).
 *
 * Gdy BiznesRadar nie odpowiada, daty czekają w `price_history_gaps`. Bez tego
 * luka zostawałaby na zawsze: gdy Yahoo wznowi notowania, dociąganie zaczyna się
 * od ostatniej zapisanej daty i do dziury w środku już nie wraca.
 */
import Database from 'better-sqlite3';
import path from 'path';
import { config } from '../config.js';
import { fetchBiznesradarClosesDirect } from './biznesradar.js';
import { ANCHORS_PER_SIDE, closesFromSecondSource, type DailyClose } from './yahoo-frozen-bars.js';

/** Starszych dni nie uzupełniamy w żądaniu: każde 50 sesji to osobna strona. */
const MAX_AGE_DAYS = 365;
/** Tyle czekamy, aż BiznesRadar opublikuje sesję nowszą niż jego ostatnia. */
const UNPUBLISHED_DAYS = 7;

let db: Database.Database | null = null;

function getDb(): Database.Database {
  if (!db) {
    // Pod vitestem pamięć — jak w yahoo-history-dead-ends.ts.
    db = new Database(
      process.env.VITEST ? ':memory:' : path.join(config.dataDir, 'price_history.db'),
    );
    db.pragma('journal_mode = WAL');
    db.exec(`
      CREATE TABLE IF NOT EXISTS price_history_gaps (
        ticker TEXT NOT NULL,
        date   TEXT NOT NULL,
        PRIMARY KEY (ticker, date)
      );
    `);
  }
  return db;
}

/** Sesje czekające na zamknięcie z drugiego źródła, rosnąco. */
export function getPriceGaps(ticker: string): string[] {
  try {
    return getDb()
      .prepare('SELECT date FROM price_history_gaps WHERE ticker = ? ORDER BY date')
      .pluck()
      .all(ticker) as string[];
  } catch (err) {
    console.warn(`[price-gaps] odczyt ${ticker} nieudany:`, (err as Error).message);
    return [];
  }
}

/** Dopisuje `pending`, a pozostałe daty z `checked` zdejmuje z listy. */
export function updatePriceGaps(ticker: string, checked: string[], pending: string[]): void {
  if (checked.length === 0) return;
  try {
    const conn = getDb();
    const remove = conn.prepare('DELETE FROM price_history_gaps WHERE ticker = ? AND date = ?');
    const add = conn.prepare(
      'INSERT OR IGNORE INTO price_history_gaps (ticker, date) VALUES (?, ?)',
    );
    conn.transaction(() => {
      for (const date of checked) remove.run(ticker, date);
      for (const date of pending) add.run(ticker, date);
    })();
  } catch (err) {
    console.warn(`[price-gaps] zapis ${ticker} nieudany:`, (err as Error).message);
  }
}

export function hasSecondSource(ticker: string): boolean {
  return /\.WA$/i.test(ticker);
}

export function shiftIsoDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface SessionFill {
  filled: DailyClose[];
  /** Źródło nie odpowiedziało albo nie ma jeszcze tej sesji — spytać ponownie. */
  pending: string[];
  /** Źródło odpowiedziało i tego dnia nie notuje (święto, brak obrotu). */
  noSession: string[];
}

/**
 * @param missing daty bez zamknięcia, rosnąco
 * @param own nasza seria bez tych dat, rosnąco
 * @param today bieżąca data UTC (YYYY-MM-DD)
 */
export async function fillFrozenSessions(
  ticker: string,
  missing: string[],
  own: DailyClose[],
  today: string,
): Promise<SessionFill> {
  const none: SessionFill = { filled: [], pending: [], noSession: [] };
  if (!hasSecondSource(ticker)) return none;
  const recent = missing.filter((d) => d >= shiftIsoDays(today, -MAX_AGE_DAYS));
  if (recent.length === 0) return none;

  const from = own.filter((r) => r.date < recent[0]).at(-ANCHORS_PER_SIDE)?.date ?? recent[0];
  const other = await fetchBiznesradarClosesDirect(ticker, from);
  if (other.status === 'failed') return { ...none, pending: recent };
  if (other.status === 'unknown') return none;

  const dates = new Set(other.rows.map((r) => r.date));
  const newest = other.rows.reduce((max, r) => (r.date > max ? r.date : max), '');
  return {
    filled: closesFromSecondSource(recent, own, other.rows),
    pending: recent.filter((d) => d > newest && d >= shiftIsoDays(today, -UNPUBLISHED_DAYS)),
    noSession: recent.filter((d) => d <= newest && !dates.has(d)),
  };
}
