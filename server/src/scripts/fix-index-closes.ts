/* eslint-disable no-console */
/**
 * Naprawa zamknięć indeksów GPW (WIG, WIG20, mWIG40, sWIG80) w `price_history`.
 *
 * Skąd błędy: od 2026-04-15 dawny `benchmark-updater.ts` zapisywał kurs ze środka
 * sesji jako zamknięcie dnia. Nowy kod tego nie robi, ale zapisanych wierszy nie
 * rusza. Skrypt porównuje je z BiznesRadarem: różniące się poprawia, brakujące
 * sesje dopisuje, a dzisiejszy wiersz (sesja trwa) usuwa — jutro wejdzie zamknięcie.
 *
 * Zaczyna od ostatniego wiersza z pliku CSV włącznie: plik pobrano w trakcie
 * sesji 2026-04-14, więc i on ma kurs ze środka dnia.
 *
 * Bezpieczniki: sesje SPRZED zakresu muszą zgadzać się z BiznesRadarem (inna
 * skala albo zły indeks = pomijamy serię), a poprawka większa niż 5% też ją
 * pomija. Gdy BiznesRadar nie odpowiada, skrypt przerywa bez zapisu. Całość idzie
 * w jednej transakcji, ponowne uruchomienie nie znajduje nic do zmiany.
 *
 * KOLEJNOŚĆ: wdrożenie nowego kodu → podgląd → kopia bazy → --apply → restart
 * serwera (wykres siedzi w memo do końca dnia).
 *
 * Run (podgląd):   npm run fix:index-closes -w server
 * Run (zapis):     npm run fix:index-closes -w server -- --apply
 * Prod (podgląd):  cd /opt/ike-terminal/app/server && sudo -u ike-terminal DATA_DIR=/opt/ike-terminal/data node dist/scripts/fix-index-closes.js
 * Prod (zapis):    ta sama komenda z --apply, potem restart usługi
 */

import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { config } from '../config.js';
import { GPW_INDEX_TICKERS } from '../services/benchmark-updater.js';
import { fetchBiznesradarClosesDirect } from '../services/biznesradar.js';
import { shiftIsoDays } from '../services/frozen-session-fill.js';

/** Źródła, pod którymi dawny kod zapisywał kursy ze środka sesji. */
const LIVE_SOURCES = ['stooq-live', 'yahoo-live'];
/** Zapas przed zakresem — sesje potwierdzające, że to ten sam indeks. */
const ANCHOR_LOOKBACK_DAYS = 21;
const MIN_ANCHORS = 5;
/** Różnica, od której zamknięcie uznajemy za inne (indeksy mają 2 miejsca po przecinku). */
const SAME_CLOSE_EPS = 1e-5;
const MAX_FIX = 0.05;

export interface IndexRow {
  date: string;
  close: number;
  source: string;
}

export interface IndexFix {
  date: string;
  /** `null` = sesji nie było w bazie. */
  before: number | null;
  /** `null` = wiersz do usunięcia (trwająca sesja). */
  after: number | null;
}

const differs = (a: number, b: number) => Math.abs(a / b - 1) > SAME_CLOSE_EPS;

/** Od kiedy sprawdzamy: ostatni wiersz przed pierwszym kursem „live”; `null` = nie ma czego. */
export function firstSuspectDate(stored: IndexRow[]): string | null {
  const i = stored.findIndex((r) => LIVE_SOURCES.includes(r.source));
  return i < 0 ? null : stored[Math.max(0, i - 1)].date;
}

/** @param stored rosnąco po dacie; @returns zmiany albo powód pominięcia serii */
export function planIndexFixes(
  stored: IndexRow[],
  closes: Array<{ date: string; close: number }>,
  since: string,
  today: string,
): IndexFix[] | string {
  const byDate = new Map(stored.map((r) => [r.date, r]));
  const anchors = closes.filter((c) => c.date < since && byDate.has(c.date));
  if (anchors.length < MIN_ANCHORS) return 'za mało wspólnych sesji sprzed zakresu';
  if (anchors.some((c) => differs(byDate.get(c.date)!.close, c.close))) {
    return 'źródła różnią się już w sesjach sprzed zakresu';
  }

  const fixes: IndexFix[] = [];
  for (const { date, close } of closes) {
    if (date < since || date >= today) continue;
    const before = byDate.get(date)?.close ?? null;
    if (before !== null && Math.abs(before / close - 1) > MAX_FIX) {
      return `${date}: poprawka większa niż ${MAX_FIX * 100}% (${before} → ${close})`;
    }
    if (before === null || differs(before, close)) fixes.push({ date, before, after: close });
  }
  for (const r of stored) {
    if (r.date >= today && LIVE_SOURCES.includes(r.source)) {
      fixes.push({ date: r.date, before: r.close, after: null });
    }
  }
  return fixes.sort((a, b) => a.date.localeCompare(b.date));
}

/** Zapis w jednej transakcji; wiersz zmieniony w międzyczasie przez serwer zostaje. */
export function applyIndexFixes(db: Database.Database, plans: Map<string, IndexFix[]>): number {
  const update = db.prepare(
    `UPDATE price_history SET close = ?, source = 'biznesradar'
     WHERE ticker = ? AND date = ? AND close = ?`,
  );
  const insert = db.prepare(
    `INSERT OR IGNORE INTO price_history (ticker, date, close, source)
     VALUES (?, ?, ?, 'biznesradar')`,
  );
  const remove = db.prepare(
    'DELETE FROM price_history WHERE ticker = ? AND date = ? AND close = ?',
  );
  return db.transaction(() => {
    let written = 0;
    for (const [ticker, fixes] of plans) {
      for (const { date, before, after } of fixes) {
        if (after === null) written += remove.run(ticker, date, before).changes;
        else if (before === null) written += insert.run(ticker, date, after).changes;
        else written += update.run(after, ticker, date, before).changes;
      }
    }
    return written;
  })();
}

function printPlan(ticker: string, fixes: IndexFix[]): void {
  const updated = fixes.filter((f) => f.before !== null && f.after !== null);
  const added = fixes.filter((f) => f.before === null);
  const removed = fixes.filter((f) => f.after === null);
  const max = updated.reduce((m, f) => Math.max(m, Math.abs(f.before! / f.after! - 1)), 0);
  console.log(
    `  ${ticker.padEnd(7)} poprawione ${updated.length} (najwięcej ${(max * 100).toFixed(2)}%), ` +
      `dopisane ${added.length}, usunięte ${removed.length}`,
  );
  for (const f of fixes.length > 6 ? [...fixes.slice(0, 2), ...fixes.slice(-4)] : fixes) {
    console.log(`      ${f.date}: ${f.before ?? 'brak'} → ${f.after ?? 'usunięty'}`);
  }
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const today = new Date().toISOString().split('T')[0];
  const dbPath = path.join(config.dataDir, 'price_history.db');
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Brak ${dbPath} — ustaw DATA_DIR na katalog danych`);
  }
  const db = new Database(dbPath);
  const load = db.prepare(
    'SELECT date, close, source FROM price_history WHERE ticker = ? ORDER BY date',
  );
  console.log(`${apply ? 'ZAPIS' : 'PODGLĄD (bez zapisu)'} — ${dbPath}\n`);

  const plans = new Map<string, IndexFix[]>();
  for (const ticker of GPW_INDEX_TICKERS) {
    const stored = load.all(ticker) as IndexRow[];
    const since = firstSuspectDate(stored);
    if (!since) {
      console.log(`  ${ticker.padEnd(7)} bez zmian`);
      continue;
    }
    const answer = await fetchBiznesradarClosesDirect(
      ticker,
      shiftIsoDays(since, -ANCHOR_LOOKBACK_DAYS),
    );
    if (answer.status !== 'ok') {
      throw new Error(`BiznesRadar nie oddał ${ticker} (${answer.status}) — przerywam bez zapisu`);
    }
    const plan = planIndexFixes(stored, answer.rows, since, today);
    if (typeof plan === 'string') {
      console.log(`  ${ticker.padEnd(7)} POMIJAM — ${plan}`);
      continue;
    }
    if (plan.length === 0) {
      console.log(`  ${ticker.padEnd(7)} bez zmian`);
      continue;
    }
    printPlan(ticker, plan);
    plans.set(ticker, plan);
  }

  const planned = [...plans.values()].reduce((n, f) => n + f.length, 0);
  console.log(`\nWierszy do zmiany: ${planned}.`);
  if (planned > 0 && !apply) console.log('Uruchom ponownie z --apply, żeby zapisać.');
  if (planned > 0 && apply) {
    console.log(`Zapisano ${applyIndexFixes(db, plans)} z ${planned}. Zrestartuj serwer.`);
  }
  db.close();
}

// Uruchamiamy TYLKO przy bezpośrednim wywołaniu — testy importują z tego pliku
// czyste helpery i nie mogą przy okazji odpalić naprawy na realnej bazie.
const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  main().catch((err) => {
    console.error('Naprawa zamknięć indeksów nie powiodła się:', err);
    process.exit(1);
  });
}
