import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { BiznesradarCloses } from '../biznesradar.js';
import type { PriceReview } from '../price-review.js';

// Izolacja bazy: DATA_DIR przed dynamicznym importem (patrz CLAUDE.md).
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'price-review-'));
process.env.DATA_DIR = dataDir;

const { reviewGpwCloses, reviewSlot, runWeeklyPriceReview } = await import('../price-review.js');
const { storeHistoricalPrices } = await import('../history-cache.js');
const { updatePriceGaps } = await import('../frozen-session-fill.js');
const { createMemoryGuardStore } = await import('../source-guard.js');
const { default: Database } = await import('better-sqlite3');

const TODAY = '2026-12-26';
const DAYS = ['2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23'];
const series = (closes: number[], days = DAYS) =>
  days.map((date, i) => ({ date, close: closes[i] }));
const REAL = [65, 65.5, 66.3, 67, 67.6];

const pauses: number[] = [];
const sleep = async (ms: number) => void pauses.push(ms);

/** BiznesRadar z pamięci; ticker spoza listy = 404. */
function source(answers: Record<string, BiznesradarCloses>) {
  return vi.fn(async (ticker: string): Promise<BiznesradarCloses> => {
    return answers[ticker] ?? { status: 'unknown' };
  });
}
const ok = (rows: Array<{ date: string; close: number }>): BiznesradarCloses => ({
  status: 'ok',
  rows,
});

beforeEach(() => {
  pauses.length = 0;
  storeHistoricalPrices('INIT', [{ date: '2026-12-01', close: 1 }], 'yahoo');
  const db = new Database(path.join(dataDir, 'price_history.db'));
  db.exec('DELETE FROM price_history');
  db.close();
  for (const t of ['AAA.WA', 'BBB.WA', 'CCC.WA']) updatePriceGaps(t, DAYS, []);
});

afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

describe('reviewGpwCloses', () => {
  it('zgodna seria nie trafia na listę, drobna różnica źródeł też nie', async () => {
    storeHistoricalPrices('AAA.WA', series(REAL.map((c) => c * 1.005)), 'yahoo');
    const review = await reviewGpwCloses(TODAY, source({ 'AAA.WA': ok(series(REAL)) }), sleep);
    expect(review).toEqual({ completed: true, checked: 1, issues: [], unchecked: [] });
  });

  it('kurs stojący w miejscu wychodzi z datą i oboma kursami', async () => {
    storeHistoricalPrices('AAA.WA', series([65, 65, 65, 65, 65]), 'yahoo');
    const { issues } = await reviewGpwCloses(TODAY, source({ 'AAA.WA': ok(series(REAL)) }), sleep);
    expect(issues).toEqual([
      {
        ticker: 'AAA.WA',
        days: [
          { date: '2026-12-21', ours: 65, biznesradar: 66.3 },
          { date: '2026-12-22', ours: 65, biznesradar: 67 },
          { date: '2026-12-23', ours: 65, biznesradar: 67.6 },
        ],
      },
    ]);
  });

  it('brak sesji w środku serii i sesja z listy oczekujących to rozjazd, nieodświeżony koniec nie', async () => {
    const own = series(REAL).filter((r) => r.date !== '2026-12-18' && r.date < '2026-12-22');
    storeHistoricalPrices('AAA.WA', own, 'yahoo');
    storeHistoricalPrices('BBB.WA', own, 'yahoo');
    updatePriceGaps('BBB.WA', DAYS, ['2026-12-22']);
    const { issues } = await reviewGpwCloses(
      TODAY,
      source({ 'AAA.WA': ok(series(REAL)), 'BBB.WA': ok(series(REAL)) }),
      sleep,
    );
    expect(issues.map((i) => [i.ticker, i.days.map((d) => d.date)])).toEqual([
      ['AAA.WA', ['2026-12-18']],
      ['BBB.WA', ['2026-12-18', '2026-12-22']],
    ]);
  });

  it('dzisiejsza, niedokończona sesja nie jest porównywana', async () => {
    const days = [...DAYS.slice(0, 4), TODAY];
    storeHistoricalPrices('AAA.WA', series(REAL, days), 'yahoo');
    const other = series([...REAL.slice(0, 4), 99], days);
    const { issues } = await reviewGpwCloses(TODAY, source({ 'AAA.WA': ok(other) }), sleep);
    expect(issues).toEqual([]);
  });

  it('pyta tylko o odświeżane serie GPW, po kolei i z przerwą', async () => {
    storeHistoricalPrices('AAA.WA', series(REAL), 'yahoo');
    storeHistoricalPrices('BBB.WA', series(REAL), 'yahoo');
    storeHistoricalPrices('AAPL', series(REAL), 'yahoo');
    storeHistoricalPrices('CCC.WA', [{ date: '2026-11-20', close: 5 }], 'yahoo');
    const fetchCloses = source({ 'AAA.WA': ok(series(REAL)), 'BBB.WA': ok(series(REAL)) });
    await reviewGpwCloses(TODAY, fetchCloses, sleep);
    expect(fetchCloses.mock.calls.map(([t]) => t)).toEqual(['AAA.WA', 'BBB.WA']);
    expect(pauses).toEqual([5000]);
  });

  it('pojedynczy błąd nie przerywa przeglądu', async () => {
    for (const t of ['AAA.WA', 'BBB.WA', 'CCC.WA']) storeHistoricalPrices(t, series(REAL), 'yahoo');
    const review = await reviewGpwCloses(
      TODAY,
      source({ 'AAA.WA': { status: 'failed' }, 'CCC.WA': ok(series(REAL)) }),
      sleep,
    );
    expect(review).toMatchObject({ completed: true, checked: 1, unchecked: ['AAA.WA', 'BBB.WA'] });
  });

  it('trzy błędy z rzędu przerywają: dalej już nie pytamy', async () => {
    for (const t of ['A', 'B', 'C', 'D', 'E'])
      storeHistoricalPrices(`${t}.WA`, series(REAL), 'yahoo');
    const fetchCloses = vi.fn(async (): Promise<BiznesradarCloses> => ({ status: 'failed' }));
    const review = await reviewGpwCloses(TODAY, fetchCloses, sleep);
    expect(review.completed).toBe(false);
    expect(fetchCloses).toHaveBeenCalledTimes(3);
  });

  it('odpowiedzi bez żadnej wspólnej sesji nie udają udanego przeglądu', async () => {
    storeHistoricalPrices('AAA.WA', series(REAL), 'yahoo');
    const review = await reviewGpwCloses(TODAY, source({ 'AAA.WA': ok([]) }), sleep);
    expect(review.completed).toBe(false);
  });
});

describe('reviewSlot', () => {
  it.each([
    ['2026-12-26T05:59:00Z', '2026-12-19T06:00:00.000Z'],
    ['2026-12-26T06:00:00Z', '2026-12-26T06:00:00.000Z'],
    ['2026-12-27T23:00:00Z', '2026-12-26T06:00:00.000Z'],
    ['2026-12-29T10:00:00Z', '2026-12-26T06:00:00.000Z'],
  ])('%s → %s', (now, slot) => {
    expect(reviewSlot(new Date(now))).toBe(slot);
  });
});

describe('runWeeklyPriceReview', () => {
  const clean: PriceReview = { completed: true, checked: 3, issues: [], unchecked: [] };
  const broken: PriceReview = { ...clean, completed: false };
  const withIssue: PriceReview = {
    ...clean,
    issues: [{ ticker: 'AAA.WA', days: [{ date: '2026-12-22', ours: 65, biznesradar: 67 }] }],
  };
  const setup = (result: PriceReview) => {
    const store = createMemoryGuardStore();
    const review = vi.fn(async (_today: string) => result);
    const notify = vi.fn(async (_review: PriceReview) => {});
    const at = (iso: string) => runWeeklyPriceReview({ now: new Date(iso), store, review, notify });
    return { review, notify, at };
  };

  it('raz w tygodniu, mimo pytania co godzinę; bez rozjazdów bez maila', async () => {
    const { review, notify, at } = setup(clean);
    await at('2026-12-26T06:30:00Z');
    await at('2026-12-26T07:30:00Z');
    await at('2026-12-30T07:30:00Z');
    expect(review).toHaveBeenCalledTimes(1);
    expect(review).toHaveBeenCalledWith('2026-12-26');
    await at('2027-01-02T06:30:00Z');
    expect(review).toHaveBeenCalledTimes(2);
    expect(notify).not.toHaveBeenCalled();
  });

  it('rozjazd = jeden mail', async () => {
    const { notify, at } = setup(withIssue);
    await at('2026-12-26T06:30:00Z');
    await at('2026-12-26T07:30:00Z');
    expect(notify.mock.calls).toEqual([[withIssue]]);
  });

  it('nieudany przegląd ponawia się co godzinę, a mail idzie raz, po dobie', async () => {
    const { review, notify, at } = setup(broken);
    await at('2026-12-26T06:30:00Z');
    await at('2026-12-27T05:30:00Z');
    expect(notify).not.toHaveBeenCalled();
    await at('2026-12-27T06:30:00Z');
    await at('2026-12-27T07:30:00Z');
    expect(review).toHaveBeenCalledTimes(4);
    expect(notify).toHaveBeenCalledTimes(1);

    review.mockResolvedValue(clean);
    await at('2026-12-27T08:30:00Z');
    await at('2026-12-27T09:30:00Z');
    expect(review).toHaveBeenCalledTimes(5);
  });

  it('dwa wywołania naraz to jeden przegląd', async () => {
    const { review, at } = setup(clean);
    await Promise.all([at('2026-12-26T06:30:00Z'), at('2026-12-26T06:30:01Z')]);
    expect(review).toHaveBeenCalledTimes(1);
  });
});
