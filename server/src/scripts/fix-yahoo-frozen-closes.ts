/* eslint-disable no-console */
/**
 * Naprawa zamrożonych zamknięć GPW zapisanych w `price_history`.
 *
 * Skąd się wzięły: Yahoo oddaje dla brakujących sesji kopię ostatniego kursu,
 * a dawny kod zapisywał ją jako zamknięcie (opis i pomiary:
 * `services/yahoo-frozen-bars.ts`). Nowy kod takich słupków nie przyjmuje, ale
 * wierszy już zapisanych nie ruszy — cache uznaje je za komplet.
 *
 * Co robi: dla każdej serii `.WA` pobiera słupki z Yahoo od nowa i wskazuje dni
 * podejrzane: zamrożone w odpowiedzi albo zapisane u nas jako powtórzony kurs,
 * choć Yahoo ma tam dziś prawdziwe notowanie. Zamknięcie dla dnia zamrożonego
 * bierze z BiznesRadar, dla poprawionego przez Yahoo — z Yahoo. Zmienia wiersz
 * tylko wtedy, gdy źródło zgadza się z zapisaną serią w sąsiednich sesjach.
 *
 * NICZEGO NIE USUWA: święto i dzień bez obrotu niosą poprzednie zamknięcie, więc
 * wycena się od nich nie zmienia. Dzień bez potwierdzenia zostaje, jak był.
 *
 * Najpierw zbiera plan dla wszystkich serii, potem zapisuje całość w jednej
 * transakcji. Gdy BiznesRadar przestanie odpowiadać, przerywa bez zapisu. Ponowne uruchomienie po zapisie nie znajduje nic do zmiany.
 *
 * KOLEJNOŚĆ: po wdrożeniu poprawki pobierania, a po zapisie restart serwera —
 * historia siedzi też w cache'u w pamięci (12 h) i w memo wykresu.
 *
 * Run (podgląd):     npm run fix:yahoo-frozen-closes -w server
 * Run (zapis):       npm run fix:yahoo-frozen-closes -w server -- --apply
 * Wybrane serie:     … -- --ticker=PZU.WA,PKO.WA
 * Starszy zakres:    … -- --since=2024-01-01   (domyślnie ostatni rok)
 * Prod (podgląd):  cd /opt/ike-terminal/app/server && sudo -u ike-terminal DATA_DIR=/opt/ike-terminal/data node dist/scripts/fix-yahoo-frozen-closes.js
 * Prod (zapis):    ta sama komenda z --apply, potem restart usługi
 */

import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { config } from '../config.js';
import { fetchBiznesradarClosesDirect } from '../services/biznesradar.js';
import { mapWithConcurrency } from '../services/concurrency.js';
import { shiftIsoDays } from '../services/frozen-session-fill.js';
import { fetchYahooDailyBarsDirect } from '../services/yahoo-finance.js';
import {
  ANCHORS_PER_SIDE,
  closesFromSecondSource,
  splitFrozenBars,
  type DailyClose,
  type YahooDailyBar,
} from '../services/yahoo-frozen-bars.js';

/** Tyle serii naraz pobieramy z Yahoo. */
const YAHOO_PARALLEL = 3;
/**
 * BiznesRadar pytamy po kolei, z przerwą. To także źródło bieżących kursów
 * NewConnect, więc odcięcie serwera za zbyt gęste pytania kosztuje więcej niż
 * wolniejszy skrypt.
 */
const BIZNESRADAR_PAUSE_MS = 1000;
const DEFAULT_RANGE_DAYS = 365;
/** Zapas przed początkiem zakresu — sesje do porównania źródeł. */
const ANCHOR_LOOKBACK_DAYS = 60;
/** Względna różnica, od której zamknięcie uznajemy za inne. */
const SAME_CLOSE_EPS = 1e-4;

export interface StoredRow extends DailyClose {
  source: string;
}

export interface CloseFix {
  date: string;
  /** `null` = dnia nie było w bazie (nowy kod pominął zamrożony słupek). */
  before: number | null;
  after: number;
  source: 'yahoo' | 'biznesradar';
}

const differs = (a: number, b: number) => Math.abs(a / b - 1) > SAME_CLOSE_EPS;

/** Dni do sprawdzenia w jednej serii; `stored` i `bars` rosnąco po dacie. */
export function findSuspectDays(
  stored: StoredRow[],
  bars: YahooDailyBar[],
  since: string,
): { frozen: string[]; restated: string[]; yahoo: DailyClose[] } {
  const { real, frozen } = splitFrozenBars(bars);
  const byDate = new Map(stored.map((r) => [r.date, r]));
  const first = stored[0]?.date ?? '';
  const last = stored.at(-1)?.date ?? '';
  const inScope = (date: string) => date >= since && date >= first && date <= last;

  const realCloses = new Map(real.map((r) => [r.date, r.close]));
  const restated = stored.filter((r, i) => {
    const now = realCloses.get(r.date);
    return (
      inScope(r.date) &&
      r.source === 'yahoo' &&
      i > 0 &&
      r.close === stored[i - 1].close &&
      now !== undefined &&
      differs(now, r.close)
    );
  });
  return {
    // Wiersz z innego źródła jest już uzupełniony; wiersz Yahoo o innym kursie
    // niż zamrożona kopia pochodzi sprzed awarii i jest prawdziwy.
    frozen: frozen
      .filter(({ date, close }) => {
        const row = byDate.get(date);
        return inScope(date) && (!row || (row.source === 'yahoo' && !differs(row.close, close)));
      })
      .map((r) => r.date),
    restated: restated.map((r) => r.date),
    yahoo: real,
  };
}

/** Zmiany w jednej serii. Dzień, którego źródło nie potwierdza, nie wchodzi. */
export function planFrozenFixes(
  stored: StoredRow[],
  suspects: ReturnType<typeof findSuspectDays>,
  biznesradar: DailyClose[],
): CloseFix[] {
  const suspect = new Set([...suspects.frozen, ...suspects.restated]);
  const trusted = stored.filter((r) => !suspect.has(r.date));
  const byDate = new Map(stored.map((r) => [r.date, r.close]));
  const fixes = (dates: string[], other: DailyClose[], source: CloseFix['source']) =>
    closesFromSecondSource(dates, trusted, other).flatMap(({ date, close }): CloseFix[] => {
      const before = byDate.get(date) ?? null;
      return before === null || differs(before, close)
        ? [{ date, before, after: close, source }]
        : [];
    });
  return [
    ...fixes(suspects.frozen, biznesradar, 'biznesradar'),
    ...fixes(suspects.restated, suspects.yahoo, 'yahoo'),
  ].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Zapisuje wszystkie zmiany w JEDNEJ transakcji. Wiersz zmieniony w międzyczasie
 * przez działający serwer zostaje, jak jest.
 * @returns liczba faktycznie zapisanych wierszy
 */
export function applyFixes(db: Database.Database, plans: Map<string, CloseFix[]>): number {
  const update = db.prepare(
    `UPDATE price_history SET close = ?, source = ?
     WHERE ticker = ? AND date = ? AND source = 'yahoo' AND close = ?`,
  );
  const insert = db.prepare(
    `INSERT OR IGNORE INTO price_history (ticker, date, close, source) VALUES (?, ?, ?, ?)`,
  );
  return db.transaction(() => {
    let written = 0;
    for (const [ticker, fixes] of plans) {
      for (const f of fixes) {
        written +=
          f.before === null
            ? insert.run(ticker, f.date, f.after, f.source).changes
            : update.run(f.after, f.source, ticker, f.date, f.before).changes;
      }
    }
    return written;
  })();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const argValue = (argv: string[], name: string) =>
  argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

/** Dalsze pytania nie mają sensu: plan byłby niepełny, a strona już nie odpowiada. */
class BiznesradarDownError extends Error {
  constructor() {
    super('BiznesRadar nie odpowiada — przerywam bez zapisu, spróbuj później');
  }
}

interface SeriesReport {
  fixes: CloseFix[];
  /** Powód pominięcia; brak = seria sprawdzona. */
  skipped?: string;
  /** Dni, w których BiznesRadar podaje inny kurs, ale skale obu serii się nie zgadzają. */
  unconfirmed: number;
}

const skip = (skipped: string): SeriesReport => ({ fixes: [], skipped, unconfirmed: 0 });

async function inspectSeries(
  ticker: string,
  stored: StoredRow[],
  bars: YahooDailyBar[],
  since: string,
): Promise<SeriesReport> {
  const suspects = findSuspectDays(stored, bars, since);
  let other: DailyClose[] = [];
  if (suspects.frozen.length > 0) {
    const [firstDay] = suspects.frozen;
    const from = stored.filter((r) => r.date < firstDay).at(-ANCHORS_PER_SIDE)?.date ?? firstDay;
    const answer = await fetchBiznesradarClosesDirect(ticker, from);
    await sleep(BIZNESRADAR_PAUSE_MS);
    if (answer.status === 'failed') throw new BiznesradarDownError();
    if (answer.status === 'ok') other = answer.rows;
    else if (suspects.restated.length === 0) return skip('BiznesRadar nie zna tickera');
  }

  const fixes = planFrozenFixes(stored, suspects, other);
  const handled = new Set(fixes.map((f) => f.date));
  const closes = new Map(stored.map((r) => [r.date, r.close]));
  const frozen = new Set(suspects.frozen);
  const unconfirmed = other.filter(({ date, close }) => {
    if (!frozen.has(date) || handled.has(date)) return false;
    const now = closes.get(date);
    return now === undefined || differs(now, close);
  }).length;
  return { fixes, unconfirmed };
}

function printReport(ticker: string, { fixes, skipped, unconfirmed }: SeriesReport): void {
  const label = `  ${ticker.padEnd(12)}`;
  const note = unconfirmed > 0 ? `; bez potwierdzenia, zostają: ${unconfirmed}` : '';
  if (skipped) console.log(`${label} POMIJAM — ${skipped}`);
  if (fixes.length === 0) {
    if (note) console.log(`${label} bez zmian${note}`);
    return;
  }
  const updated = fixes.filter((f) => f.before !== null);
  const max = updated.reduce((m, f) => Math.max(m, Math.abs(f.after / f.before! - 1)), 0);
  console.log(
    `${label} poprawione ${updated.length}, dopisane ${fixes.length - updated.length}; ` +
      `${fixes[0].date} … ${fixes.at(-1)!.date}; ` +
      `największa zmiana ${(max * 100).toFixed(2)}%${note}`,
  );
  for (const f of fixes.length > 4 ? [...fixes.slice(0, 2), ...fixes.slice(-2)] : fixes) {
    console.log(`      ${f.date}: ${f.before ?? 'brak'} → ${f.after} (${f.source})`);
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const only = argValue(argv, 'ticker')
    ?.split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  const today = new Date().toISOString().split('T')[0];
  const since = argValue(argv, 'since') ?? shiftIsoDays(today, -DEFAULT_RANGE_DAYS);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error(`Zła data --since: ${since}`);

  const dbPath = path.join(config.dataDir, 'price_history.db');
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Brak ${dbPath} — ustaw DATA_DIR na katalog danych`);
  }
  const db = new Database(dbPath);
  const tickers = (
    db
      .prepare(
        `SELECT ticker FROM price_history WHERE source = 'yahoo' AND ticker LIKE '%.WA'
         GROUP BY ticker HAVING MAX(date) >= ? ORDER BY ticker`,
      )
      .pluck()
      .all(since) as string[]
  ).filter((t) => !only || only.includes(t));
  const loadRows = db.prepare(
    'SELECT date, close, source FROM price_history WHERE ticker = ? AND date >= ? ORDER BY date',
  );

  console.log(
    `${apply ? 'ZAPIS' : 'PODGLĄD (bez zapisu)'} — ${dbPath}\n` +
      `Serii GPW: ${tickers.length}, zakres od ${since}\n`,
  );

  const from = shiftIsoDays(since, -ANCHOR_LOOKBACK_DAYS);
  const yahoo = new Map<string, YahooDailyBar[] | string>();
  await mapWithConcurrency(tickers, YAHOO_PARALLEL, async (ticker) => {
    try {
      const bars = await fetchYahooDailyBarsDirect(ticker, from, shiftIsoDays(today, 1), today);
      yahoo.set(ticker, bars ?? 'Yahoo nie oddało serii');
    } catch (err) {
      yahoo.set(ticker, `błąd Yahoo: ${(err as Error).message}`);
    }
  });

  const plans = new Map<string, CloseFix[]>();
  let skipped = 0;
  for (const ticker of tickers) {
    const bars = yahoo.get(ticker)!;
    const stored = loadRows.all(ticker, from) as StoredRow[];
    const report =
      typeof bars === 'string' ? skip(bars) : await inspectSeries(ticker, stored, bars, since);
    printReport(ticker, report);
    if (report.skipped) skipped += 1;
    if (report.fixes.length > 0) plans.set(ticker, report.fixes);
  }

  const planned = [...plans.values()].reduce((n, f) => n + f.length, 0);
  console.log(
    `\nSerii do zmiany: ${plans.size} (${planned} wierszy); ` +
      `bez zmian: ${tickers.length - plans.size - skipped}; pominięto: ${skipped}.`,
  );
  if (planned > 0 && !apply) console.log('Uruchom ponownie z --apply, żeby zapisać.');
  if (planned > 0 && apply) {
    console.log(`Zapisano ${applyFixes(db, plans)} z ${planned} wierszy.`);
    console.log('Zrestartuj serwer — historia siedzi też w cache w pamięci i w memo wykresu.');
  }
  db.close();
}

// Uruchamiamy TYLKO przy bezpośrednim wywołaniu — testy importują z tego pliku
// czyste helpery i nie mogą przy okazji odpalić naprawy na realnej bazie.
const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  main().catch((err) => {
    console.error('Naprawa zamrożonych zamknięć nie powiodła się:', err);
    process.exit(1);
  });
}
