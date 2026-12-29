import Database from 'better-sqlite3';
import { describe, it, expect } from 'vitest';
import {
  applyIndexFixes,
  firstSuspectDate,
  planIndexFixes,
  type IndexRow,
} from '../fix-index-closes.js';

const csv: IndexRow[] = ['07', '08', '09', '10', '13'].map((d, i) => ({
  date: `2026-04-${d}`,
  close: 1000 + i,
  source: 'stooq-csv',
}));
const stored: IndexRow[] = [
  ...csv,
  { date: '2026-04-14', close: 1010, source: 'stooq-csv' }, // plik pobrany w trakcie sesji
  { date: '2026-04-15', close: 1020, source: 'stooq-live' },
  { date: '2026-04-17', close: 1040, source: 'yahoo-live' }, // zgodny z zamknięciem
  { date: '2026-04-20', close: 1050, source: 'yahoo-live' }, // „dziś”
];
const closes = [
  ...csv.map(({ date, close }) => ({ date, close })),
  { date: '2026-04-14', close: 1011 },
  { date: '2026-04-15', close: 1025 },
  { date: '2026-04-16', close: 1030 },
  { date: '2026-04-17', close: 1040 },
];
const TODAY = '2026-04-20';

describe('fix-index-closes', () => {
  it('zaczyna od ostatniego wiersza sprzed kursów live', () => {
    expect(firstSuspectDate(stored)).toBe('2026-04-14');
    expect(firstSuspectDate(csv)).toBeNull();
  });

  it('poprawia różniące się, dopisuje brakujące, usuwa trwającą sesję', () => {
    expect(planIndexFixes(stored, closes, '2026-04-14', TODAY)).toEqual([
      { date: '2026-04-14', before: 1010, after: 1011 },
      { date: '2026-04-15', before: 1020, after: 1025 },
      { date: '2026-04-16', before: null, after: 1030 },
      { date: '2026-04-20', before: 1050, after: null },
    ]);
  });

  it('pomija serię, gdy źródła nie zgadzają się przed zakresem', () => {
    const other = closes.map((c) => ({ ...c, close: c.close * 1.01 }));
    expect(planIndexFixes(stored, other, '2026-04-14', TODAY)).toMatch(/różnią się/);
    expect(planIndexFixes(stored, closes.slice(3), '2026-04-14', TODAY)).toMatch(/za mało/);
  });

  it('pomija serię, gdy poprawka jest nieprawdopodobnie duża', () => {
    const jump = closes.map((c) => (c.date === '2026-04-15' ? { ...c, close: 1100 } : c));
    expect(planIndexFixes(stored, jump, '2026-04-14', TODAY)).toMatch(/2026-04-15/);
  });

  it('zapis daje serię zamknięć, a drugi przebieg nie ma nic do zrobienia', () => {
    const db = new Database(':memory:');
    db.exec(
      'CREATE TABLE price_history (ticker TEXT, date TEXT, close REAL, source TEXT, PRIMARY KEY (ticker, date))',
    );
    const ins = db.prepare('INSERT INTO price_history VALUES (?, ?, ?, ?)');
    for (const r of stored) ins.run('wig', r.date, r.close, r.source);
    ins.run('wig20', '2026-04-15', 1020, 'stooq-live');

    const plan = planIndexFixes(stored, closes, '2026-04-14', TODAY);
    expect(applyIndexFixes(db, new Map([['wig', plan as never]]))).toBe(4);

    const rows = db
      .prepare("SELECT date, close, source FROM price_history WHERE ticker = 'wig' ORDER BY date")
      .all() as IndexRow[];
    expect(rows.map(({ date, close }) => ({ date, close }))).toEqual(closes);
    expect(planIndexFixes(rows, closes, '2026-04-14', TODAY)).toEqual([]);
    // Inne serie nietknięte.
    expect(db.prepare("SELECT close FROM price_history WHERE ticker = 'wig20'").pluck().get()).toBe(
      1020,
    );
  });
});
