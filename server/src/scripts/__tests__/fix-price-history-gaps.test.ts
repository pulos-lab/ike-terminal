import Database from 'better-sqlite3';
import { describe, it, expect } from 'vitest';
import { findHoles, insertCloses, planFill, sourceOf } from '../fix-price-history-gaps.js';

const day = (n: number) => `2026-04-${String(n).padStart(2, '0')}`;
const SINCE = '2026-01-01';
/** Sesje 1–3 i 20–24 kwietnia; pomiędzy dziura. */
const stored = [1, 2, 3, 20, 21, 22, 23, 24].map((n) => ({ date: day(n), close: 100 + n }));
const truth = [1, 2, 3, 7, 8, 9, 20, 21, 22, 23, 24].map((n) => ({ date: day(n), close: 100 + n }));
const holes = findHoles(
  stored.map((r) => r.date),
  SINCE,
);

describe('fix-price-history-gaps', () => {
  it('dziura to przerwa dłuższa niż święta', () => {
    expect(holes).toEqual([{ after: day(3), before: day(20) }]);
    expect(findHoles(['2026-12-23', '2026-12-28'], SINCE)).toEqual([]);
    expect(findHoles([day(3), day(20)], '2026-05-01')).toEqual([]);
  });

  it('dopisuje tylko sesje z wnętrza dziury', () => {
    expect(planFill(stored, holes, truth).rows.map((r) => r.date)).toEqual([
      day(7),
      day(8),
      day(9),
    ]);
  });

  it('źródło w innej skali niczego nie dopisuje', () => {
    const split = truth.map((r) => ({ ...r, close: r.close / 10 }));
    expect(planFill(stored, holes, split)).toEqual({ rows: [], rejected: 3 });
  });

  it('rozpoznaje źródło serii', () => {
    expect(sourceOf('S2B.WA')).toBe('yahoo');
    expect(sourceOf('ANET')).toBe('yahoo');
    expect(sourceOf('mns')).toBe('biznesradar');
    expect(sourceOf('wig20')).toBeNull();
    expect(sourceOf('CADPLN=X')).toBeNull();
    expect(sourceOf('ASTS271217P00025000')).toBeNull();
  });

  it('zapis nie nadpisuje istniejących wierszy', () => {
    const db = new Database(':memory:');
    db.exec(
      'CREATE TABLE price_history (ticker TEXT, date TEXT, close REAL, source TEXT, PRIMARY KEY (ticker, date))',
    );
    db.prepare("INSERT INTO price_history VALUES ('S2B.WA', ?, 55, 'yahoo')").run(day(7));
    const { rows } = planFill(stored, holes, truth);
    expect(insertCloses(db, new Map([['S2B.WA', { source: 'yahoo' as const, rows }]]))).toBe(2);
    expect(db.prepare('SELECT close FROM price_history ORDER BY date').pluck().all()).toEqual([
      55, 108, 109,
    ]);
  });
});
