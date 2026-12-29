/* eslint-disable no-console */
/**
 * Uzupełnia dziury w środku serii `price_history`.
 *
 * Skąd się wzięły: gdy wykres zaczynał się później niż ostatni zapisany kurs,
 * dawny kod dociągał dane dopiero od początku wykresu. Sesje pomiędzy nie
 * trafiały do bazy, a kolejne pobrania ruszały już od nowego końca serii.
 * Wycena niosła przez tę dziurę stary kurs (S2B.WA: 42,69 od kwietnia do
 * sierpnia 2026 przy prawdziwych ok. 27).
 *
 * Co robi: szuka w seriach przerw dłuższych niż MIN_HOLE_DAYS, pyta źródło danej
 * serii (Yahoo albo BiznesRadar) o te dni i DOPISUJE brakujące sesje. Zapisanych
 * wierszy nie zmienia i nie usuwa. Dzień wchodzi tylko wtedy, gdy źródło zgadza
 * się z serią w sesjach wokół niego (`closesFromSecondSource`), a zamrożone
 * słupki Yahoo odpadają. Przerwa, w której źródło też nic nie ma (święto, brak
 * obrotu, zawieszenie), zostaje.
 *
 * Serie z BiznesRadaru (NewConnect, Catalyst) TYLKO wskazane przez --ticker:
 * rzadko handlowane spółki mają setki prawdziwych przerw, a po takiej serii pytań
 * strona przestaje odpowiadać (zmierzone 2026-12-29) i giną też bieżące kursy.
 *
 * Pomija opcje (kwotowania z natury rzadkie), waluty (mają własną ścieżkę,
 * fx-history.ts) i indeksy GPW (fix-index-closes.ts).
 *
 * Najpierw zbiera plan, potem zapisuje całość w jednej transakcji. Gdy
 * BiznesRadar przestaje odpowiadać, przerywa bez zapisu.
 *
 * KOLEJNOŚĆ: wdrożenie poprawki → podgląd → kopia bazy → --apply → restart
 * serwera (historia siedzi w cache'u w pamięci i w memo wykresu).
 *
 * Run (podgląd):   npm run fix:price-history-gaps -w server
 * Run (zapis):     npm run fix:price-history-gaps -w server -- --apply
 * Opcje:           --ticker=S2B.WA,mns   --since=2025-01-01 (domyślnie)
 * Prod (podgląd):  cd /opt/ike-terminal/app/server && sudo -u ike-terminal DATA_DIR=/opt/ike-terminal/data node dist/scripts/fix-price-history-gaps.js
 * Prod (zapis):    ta sama komenda z --apply, potem restart usługi
 */

import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { parseOccTicker } from 'shared';
import { config } from '../config.js';
import { isGpwIndex } from '../services/benchmark-updater.js';
import { fetchBiznesradarClosesDirect } from '../services/biznesradar.js';
import { mapWithConcurrency } from '../services/concurrency.js';
import { shiftIsoDays } from '../services/frozen-session-fill.js';
import { fetchYahooDailyClosesDirect } from '../services/yahoo-finance.js';
import { closesFromSecondSource, type DailyClose } from '../services/yahoo-frozen-bars.js';

const DEFAULT_SINCE = '2025-01-01';
/** Najdłuższa zwykła przerwa bez sesji to 5 dni (23.12 → 28.12, Wielkanoc). */
export const MIN_HOLE_DAYS = 5;
/** Zapas po obu stronach dziury — sesje do porównania źródła z serią. */
const ANCHOR_DAYS = 21;
const YAHOO_PARALLEL = 3;
/** BiznesRadar po jednym i z przerwą. */
const BIZNESRADAR_PAUSE_MS = 1000;

type Source = 'yahoo' | 'biznesradar';

export interface Hole {
  /** Ostatnia zapisana sesja przed dziurą i pierwsza po niej. */
  after: string;
  before: string;
}

/** Źródło serii; `null` = tej serii skrypt nie rusza. */
export function sourceOf(ticker: string): Source | null {
  if (parseOccTicker(ticker) || ticker.includes('=') || isGpwIndex(ticker)) return null;
  // Klucze BiznesRadaru (NewConnect, Catalyst) zapisujemy małymi literami bez sufiksu.
  return ticker === ticker.toLowerCase() ? 'biznesradar' : 'yahoo';
}

/** @param dates rosnąco */
export function findHoles(dates: string[], since: string): Hole[] {
  return dates.flatMap((before, i) => {
    const after = dates[i - 1];
    if (!after || before <= since) return [];
    return shiftIsoDays(after, MIN_HOLE_DAYS) < before ? [{ after, before }] : [];
  });
}

/**
 * Sesje do dopisania: są w źródle, brakuje ich w dziurach i skala się zgadza.
 * `rejected` = sesje, które źródło ma, ale w innej skali niż sąsiednie wiersze.
 */
export function planFill(
  stored: DailyClose[],
  holes: Hole[],
  source: DailyClose[],
): { rows: DailyClose[]; rejected: number } {
  const missing = source
    .map((r) => r.date)
    .filter((d) => holes.some((h) => d > h.after && d < h.before));
  const rows = closesFromSecondSource(missing, stored, source);
  return { rows, rejected: missing.length - rows.length };
}

/** Zapis w jednej transakcji; istniejącego wiersza nigdy nie nadpisuje. */
export function insertCloses(
  db: Database.Database,
  plans: Map<string, { source: Source; rows: DailyClose[] }>,
): number {
  const insert = db.prepare(
    'INSERT OR IGNORE INTO price_history (ticker, date, close, source) VALUES (?, ?, ?, ?)',
  );
  return db.transaction(() => {
    let written = 0;
    for (const [ticker, { source, rows }] of plans) {
      for (const r of rows) written += insert.run(ticker, r.date, r.close, source).changes;
    }
    return written;
  })();
}

const argValue = (argv: string[], name: string) =>
  argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

/** Największy błąd kursu niesionego przez dziury, względem dopisanych zamknięć. */
function worstCarried(stored: DailyClose[], rows: DailyClose[]): number {
  return rows.reduce((max, r) => {
    const carried = stored.filter((s) => s.date < r.date).at(-1)!.close;
    const err = carried / r.close - 1;
    return Math.abs(err) > Math.abs(max) ? err : max;
  }, 0);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const only = argValue(argv, 'ticker')?.split(',');
  const since = argValue(argv, 'since') ?? DEFAULT_SINCE;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error(`Zła data --since: ${since}`);
  const dbPath = path.join(config.dataDir, 'price_history.db');
  if (!fs.existsSync(dbPath)) throw new Error(`Brak ${dbPath} — ustaw DATA_DIR na katalog danych`);

  const db = new Database(dbPath);
  const tickers = db
    .prepare(
      'SELECT ticker FROM price_history GROUP BY ticker HAVING MAX(date) > ? ORDER BY ticker',
    )
    .pluck()
    .all(since) as string[];
  const load = db.prepare(
    'SELECT date, close FROM price_history WHERE ticker = ? AND date >= ? ORDER BY date',
  );
  const lookback = shiftIsoDays(since, -365);
  const work = tickers
    .filter((t) => !only || only.includes(t))
    .flatMap((ticker) => {
      const source = sourceOf(ticker);
      if (!source || (source === 'biznesradar' && !only)) return [];
      const stored = load.all(ticker, lookback) as DailyClose[];
      const holes = findHoles(
        stored.map((r) => r.date),
        since,
      );
      return holes.length > 0 ? [{ ticker, source, stored, holes }] : [];
    });
  const count = (s: Source) => work.filter((w) => w.source === s).length;
  console.log(
    `${apply ? 'ZAPIS' : 'PODGLĄD (bez zapisu)'} — ${dbPath}\n` +
      `Serie z przerwą > ${MIN_HOLE_DAYS} dni od ${since}: ` +
      `Yahoo ${count('yahoo')}, BiznesRadar ${count('biznesradar')}\n`,
  );

  const plans = new Map<string, { source: Source; rows: DailyClose[] }>();
  const failed: string[] = [];
  const mismatched: string[] = [];
  const report = (w: (typeof work)[number], closes: DailyClose[]) => {
    const { rows, rejected } = planFill(w.stored, w.holes, closes);
    if (rejected > 0) mismatched.push(`${w.ticker} (${rejected})`);
    if (rows.length > 0) plans.set(w.ticker, { source: w.source, rows });
  };

  const yahoo = work.filter((w) => w.source === 'yahoo');
  await mapWithConcurrency(yahoo, YAHOO_PARALLEL, async (w) => {
    try {
      const closes = await fetchYahooDailyClosesDirect(
        w.ticker,
        shiftIsoDays(w.holes[0].after, -ANCHOR_DAYS),
        shiftIsoDays(w.holes.at(-1)!.before, ANCHOR_DAYS),
      );
      if (closes) report(w, closes);
      else failed.push(`${w.ticker} (Yahoo nie zna serii)`);
    } catch (err) {
      failed.push(`${w.ticker} (${(err as Error).message})`);
    }
  });
  for (const w of work.filter((x) => x.source === 'biznesradar')) {
    const answer = await fetchBiznesradarClosesDirect(
      w.ticker,
      shiftIsoDays(w.holes[0].after, -ANCHOR_DAYS),
    );
    if (answer.status === 'failed') {
      throw new Error(`BiznesRadar nie odpowiada (${w.ticker}) — przerywam bez zapisu`);
    }
    if (answer.status === 'ok') report(w, answer.rows);
    else failed.push(`${w.ticker} (BiznesRadar nie zna serii)`);
    await new Promise((r) => setTimeout(r, BIZNESRADAR_PAUSE_MS));
  }

  let planned = 0;
  for (const { ticker, stored } of work) {
    const plan = plans.get(ticker);
    if (!plan) continue;
    planned += plan.rows.length;
    console.log(
      `  ${ticker.padEnd(14)} +${String(plan.rows.length).padEnd(4)} ` +
        `${plan.rows[0].date} … ${plan.rows.at(-1)!.date}  ` +
        `niesiony kurs mylił się do ${(worstCarried(stored, plan.rows) * 100).toFixed(1)}%`,
    );
  }
  if (mismatched.length > 0) {
    console.log(
      `\nSesje pominięte (inna skala albo za mało sesji do porównania): ${mismatched.join(', ')}`,
    );
  }
  if (failed.length > 0) console.log(`\nBez odpowiedzi (${failed.length}): ${failed.join(', ')}`);
  console.log(
    `\nDo dopisania: ${planned} sesji w ${plans.size} seriach (sprawdzone: ${work.length}).`,
  );
  if (planned > 0 && !apply) console.log('Uruchom ponownie z --apply, żeby zapisać.');
  if (planned > 0 && apply) {
    console.log(`Zapisano ${insertCloses(db, plans)} z ${planned}. Zrestartuj serwer.`);
  }
  db.close();
}

// Uruchamiamy TYLKO przy bezpośrednim wywołaniu — testy importują z tego pliku
// czyste helpery i nie mogą przy okazji odpalić naprawy na realnej bazie.
const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  main().catch((err) => {
    console.error('Uzupełnianie kursów nie powiodło się:', err);
    process.exit(1);
  });
}
