import Database from 'better-sqlite3';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  applyFixes,
  findSuspectDays,
  planFrozenFixes,
  type CloseFix,
  type StoredRow,
} from '../fix-yahoo-frozen-closes.js';
import type { YahooDailyBar } from '../../services/yahoo-frozen-bars.js';

const SINCE = '2026-10-01';
const DAYS = ['01', '02', '05', '06', '07', '08', '09'].map((d) => `2026-10-${d}`);
/** Prawdziwe zamknięcia; w Yahoo 5 i 6 października są kopią kursu z 2.10. */
const TRUE = [70.14, 69.82, 71.4, 71.9, 71.5, 72.22, 71.76];
const FROZEN = ['2026-10-05', '2026-10-06'];

const truth = DAYS.map((date, i) => ({ date, close: TRUE[i] }));
const bars = (): YahooDailyBar[] =>
  truth.map((r) =>
    FROZEN.includes(r.date) ? { ...r, close: 69.82, idle: true } : { ...r, idle: false },
  );
const stored = (): StoredRow[] =>
  bars().map(({ date, close }) => ({ date, close, source: 'yahoo' }));

const plan = (rows: StoredRow[], yahoo = bars(), other = truth) =>
  planFrozenFixes(rows, findSuspectDays(rows, yahoo, SINCE), other);

describe('planFrozenFixes', () => {
  it('zamrożone dni dostają zamknięcia z BiznesRadar, reszta zostaje', () => {
    expect(plan(stored())).toEqual([
      { date: '2026-10-05', before: 69.82, after: 71.4, source: 'biznesradar' },
      { date: '2026-10-06', before: 69.82, after: 71.9, source: 'biznesradar' },
    ]);
  });

  it('dzień pominięty przez nowy kod jest dopisywany', () => {
    const rows = stored().filter((r) => r.date !== '2026-10-05');
    expect(plan(rows)[0]).toEqual({
      date: '2026-10-05',
      before: null,
      after: 71.4,
      source: 'biznesradar',
    });
  });

  it('Yahoo poprawiło serię po fakcie: kurs bierzemy z Yahoo', () => {
    const healed = truth.map((r) => ({ ...r, idle: false }));
    expect(plan(stored(), healed, [])).toEqual([
      { date: '2026-10-05', before: 69.82, after: 71.4, source: 'yahoo' },
      { date: '2026-10-06', before: 69.82, after: 71.9, source: 'yahoo' },
    ]);
  });

  it('święto (brak dnia w BiznesRadar) niczego nie zmienia ani nie usuwa', () => {
    expect(
      plan(
        stored(),
        bars(),
        truth.filter((r) => !FROZEN.includes(r.date)),
      ),
    ).toEqual([]);
  });

  it('inna skala źródeł: bez zmian', () => {
    const scaled = truth.map((r) => ({ ...r, close: r.close * 5 }));
    expect(plan(stored(), bars(), scaled)).toEqual([]);
  });

  it('po naprawie nie ma już nic do zrobienia', () => {
    const fixed = truth.map((r) => ({
      ...r,
      source: FROZEN.includes(r.date) ? 'biznesradar' : 'yahoo',
    }));
    expect(findSuspectDays(fixed, bars(), SINCE).frozen).toEqual([]);
    expect(plan(fixed)).toEqual([]);
  });

  it('dni sprzed zakresu są pomijane', () => {
    expect(findSuspectDays(stored(), bars(), '2026-10-06').frozen).toEqual(['2026-10-06']);
  });
});

describe('applyFixes', () => {
  let db: Database.Database;
  const all = () => db.prepare('SELECT date, close, source FROM price_history ORDER BY date').all();

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(`CREATE TABLE price_history (
      ticker TEXT NOT NULL, date TEXT NOT NULL, close REAL NOT NULL,
      source TEXT NOT NULL DEFAULT 'unknown', PRIMARY KEY (ticker, date))`);
    const insert = db.prepare("INSERT INTO price_history VALUES ('TST.WA', ?, ?, 'yahoo')");
    for (const r of stored()) insert.run(r.date, r.close);
  });
  afterEach(() => db.close());

  it('zapisuje plan, nie ruszając pozostałych wierszy', () => {
    expect(applyFixes(db, new Map([['TST.WA', plan(stored())]]))).toBe(2);
    expect(all()).toEqual(
      truth.map((r) => ({ ...r, source: FROZEN.includes(r.date) ? 'biznesradar' : 'yahoo' })),
    );
  });

  it('wiersz zmieniony w międzyczasie przez serwer zostaje', () => {
    const fixes = plan(stored());
    db.prepare("UPDATE price_history SET close = 71.39 WHERE date = '2026-10-05'").run();
    expect(applyFixes(db, new Map([['TST.WA', fixes]]))).toBe(1);
    expect(all()[2]).toEqual({ date: '2026-10-05', close: 71.39, source: 'yahoo' });
  });

  it('błąd w trakcie wycofuje całość', () => {
    const before = all();
    const broken = { date: '2026-10-12', before: null, after: null, source: 'yahoo' };
    const plans = new Map<string, CloseFix[]>([
      ['TST.WA', [...plan(stored()), broken as unknown as CloseFix]],
    ]);
    // INSERT OR IGNORE przepuszcza NOT NULL, więc błąd wymuszamy wyzwalaczem.
    db.exec(`CREATE TRIGGER stop BEFORE INSERT ON price_history
             BEGIN SELECT RAISE(ABORT, 'stop'); END`);
    expect(() => applyFixes(db, plans)).toThrow('stop');
    expect(all()).toEqual(before);
  });
});
