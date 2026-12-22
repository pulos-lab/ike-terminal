import { getDb } from './connection.js';
import { bumpPortfolioDataVersion } from './data-version.js';
import { TICKER_MAP, NAME_ALIASES } from 'shared';
import type { TickerMapEntry } from 'shared';
import { pickByPaperName, rightsKind } from '../services/paper-name-match.js';

// Zapisy w ticker_map bumpują wersję danych portfela (data-version.ts) —
// zmiana resolvera (ticker/giełda/waluta/sektor) wpływa na wynik
// computePortfolioHistory, więc memo musi zostać unieważnione.

export function seedTickerMap(portfolioId: string = 'default'): void {
  const db = getDb(portfolioId);
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO ticker_map (isin, ticker, name, exchange, currency, price_source, sector, supersector, country)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const seedAll = db.transaction(() => {
    for (const entry of TICKER_MAP) {
      stmt.run(
        entry.isin,
        entry.ticker,
        entry.name,
        entry.exchange,
        entry.currency,
        entry.priceSource,
        entry.sector || null,
        entry.supersector || null,
        entry.country || null,
      );
    }
  });

  seedAll();
}

export function getTickerByIsin(
  isin: string,
  portfolioId: string = 'default',
): TickerMapEntry | null {
  const db = getDb(portfolioId);
  const row = db.prepare('SELECT * FROM ticker_map WHERE isin = ?').get(isin) as any;
  if (!row) return null;
  return {
    isin: row.isin,
    ticker: row.ticker,
    name: row.name,
    exchange: row.exchange,
    currency: row.currency,
    priceSource: row.price_source,
    sector: row.sector || undefined,
    supersector: row.supersector || undefined,
    country: row.country || undefined,
  };
}

export function getAllTickers(portfolioId: string = 'default'): TickerMapEntry[] {
  const db = getDb(portfolioId);
  const rows = db.prepare('SELECT * FROM ticker_map ORDER BY name').all() as any[];
  return rows.map((row) => ({
    isin: row.isin,
    ticker: row.ticker,
    name: row.name,
    exchange: row.exchange,
    currency: row.currency,
    priceSource: row.price_source,
    sector: row.sector || undefined,
    supersector: row.supersector || undefined,
    country: row.country || undefined,
  }));
}

export function getTickerMap(portfolioId: string = 'default'): Map<string, TickerMapEntry> {
  const entries = getAllTickers(portfolioId);
  return new Map(entries.map((e) => [e.isin, e]));
}

export function getTickerBySymbol(
  ticker: string,
  portfolioId: string = 'default',
): TickerMapEntry | null {
  const db = getDb(portfolioId);
  const row = db.prepare('SELECT * FROM ticker_map WHERE ticker = ?').get(ticker) as any;
  if (!row) return null;
  return {
    isin: row.isin,
    ticker: row.ticker,
    name: row.name,
    exchange: row.exchange,
    currency: row.currency,
    priceSource: row.price_source,
    sector: row.sector || undefined,
    supersector: row.supersector || undefined,
    country: row.country || undefined,
  };
}

/**
 * Wpis `ticker_map` dla nazwy papieru z pliku bez ISIN-ów (np. „PKOBP" z mBanku).
 *
 * Kolejność od najpewniejszego: alias rebrandingu → pseudo-ISIN równy nazwie →
 * dokładna nazwa → kod tickera (`CDR` → `CDR.WA`) → fragment nazwy. Ostatni krok
 * łączy skrót brokera z pełną nazwą z resolvera („KGHM" → „KGHM Polska Miedz S.A."),
 * ale nie zgaduje: patrz `pickByPaperName`. Prawo poboru i PDA nie odpowiadają
 * akcjom w ŻADNYM kroku — resolver potrafi dać im nazwę i ticker akcji.
 *
 * To rozpoznanie dla papieru, którego portfel jeszcze nie ma. Papier już zapisany
 * trzyma swój `isin` niezależnie od `ticker_map` — patrz `assignKnownIsins`.
 */
export function findIsinByName(
  tickerName: string,
  portfolioId: string = 'default',
): TickerMapEntry | null {
  const raw = tickerName.toUpperCase().trim();
  const upper = raw
    .replace(/-NC(?:-FIX)?$/, '')
    .replace(/-C$/, '')
    .trim();
  if (!upper) return null;
  // Rebranding (LIVECHAT → Text, ONCOARENDI → Molecure): ISIN zostaje ten sam.
  const aliasIsin = NAME_ALIASES[upper];
  if (aliasIsin) {
    const entry = getTickerByIsin(aliasIsin, portfolioId);
    if (entry) return entry;
  }

  const kind = rightsKind(raw);
  const rows = getDb(portfolioId).prepare('SELECT * FROM ticker_map').all() as any[];
  const entries = rows
    .map(mapTickerRow)
    .filter((e) => (rightsKind(e.isin) ?? rightsKind(e.name) ?? rightsKind(e.ticker)) === kind);

  return (
    entries.find((e) => e.isin.toUpperCase() === raw) ??
    entries.find((e) => e.isin.toUpperCase() === upper) ??
    entries.find((e) => e.name?.toUpperCase() === upper) ??
    entries.find((e) => e.ticker.toUpperCase().startsWith(`${upper}.`)) ??
    pickByPaperName(upper, entries)
  );
}

function mapTickerRow(row: any): TickerMapEntry {
  return {
    isin: row.isin,
    ticker: row.ticker,
    name: row.name,
    exchange: row.exchange,
    currency: row.currency,
    priceSource: row.price_source,
    sector: row.sector || undefined,
    supersector: row.supersector || undefined,
    country: row.country || undefined,
  };
}

/**
 * One-time migration: switch GPW tickers from Stooq to Yahoo price source.
 * NewConnect (exchange='NC') stays on Stooq.
 * This reduces Stooq daily API usage by ~90%.
 */
export function migrateGpwToYahoo(portfolioId: string): number {
  const db = getDb(portfolioId);
  const result = db
    .prepare(
      `
    UPDATE ticker_map SET price_source = 'yahoo'
    WHERE exchange = 'GPW' AND price_source = 'stooq'
  `,
    )
    .run();
  return result.changes;
}

/** Provisional-stub detection.
 *
 * When an import can't resolve an ISIN yet (e.g. a freshly-listed debut absent
 * from every price source), the fallback paths write a placeholder ticker_map
 * row that reuses the broker paper name for BOTH `ticker` and `name` and carries
 * no exchange suffix. Real entries never look like this: Polish tickers carry a
 * `.WA`-style dot, and foreign tickers have a descriptive `name` distinct from
 * the symbol (e.g. ticker "AAPL" / name "Apple Inc.").
 *
 * Such stubs must stay re-resolvable: the anchor must NOT freeze them, and the
 * resolver re-attempts them on the next import so a debut self-heals once a
 * source finally lists it. (Same shape heuristic already used by the reconcile
 * self-heal in import-service.)
 */
export function isProvisionalStub(
  entry: Pick<TickerMapEntry, 'ticker' | 'name'> | null | undefined,
): boolean {
  return !!entry && !!entry.name && entry.ticker === entry.name;
}

/**
 * ISIN-y z transakcji, które czekają na rozpoznanie: BRAK wpisu w `ticker_map`
 * albo wpis będący prowizorycznym stubem. Dokładnie ten sam zbiór, który bierze
 * `resolveUnknownIsins` — tu liczony jednym zapytaniem, żeby lazy pass mógł tanio
 * sprawdzić „czy jest co robić" bez wczytywania wszystkich transakcji.
 *
 * DLACZEGO OBIE KLASY: stub powstaje wyłącznie w ścieżce CSV (Bossa/mBank/DEGIRO).
 * Import plików binarnych — XTB XLSX i IBKR HTML — idzie przez `importCombinedFiles`,
 * który stuba NIE zapisuje, więc nierozpoznany papier nie zostawia po sobie ŻADNEGO
 * wpisu. Pass oparty tylko na stubach nigdy takiego papieru nie zobaczy i XTB-owe
 * pozycje zostawały bez ceny na zawsze (zgłoszenie GOOGC.US, 2026-08-06).
 *
 * Warunek stuba musi być lustrem `isProvisionalStub`: ticker === name.
 *
 * SYMBOL Z SUFIKSEM GIEŁDY TEŻ SIĘ LICZY (dawniej wykluczany warunkiem „bez
 * kropki"). Nazwa równa tickerowi znaczy tylko tyle, że nikt tego papieru NIE
 * POTWIERDZIŁ — dla `SMSN.L` Yahoo oddawało cenę z chartu, ale wyszukiwarka
 * symbolu nie znała, więc wpis dostał nazwę „SMSN.L", cenę 4× niższą od
 * instrumentu z XTB i — jako „nie-stub" — zamarzał pod kotwicą na zawsze
 * (zgłoszenie 2026-08-23). Stub z sufiksem zapisuje też `buildProvisionalStub`
 * dla starego formatu XTB (`JSW.WA`), więc te wpisy też nigdy się nie goiły.
 */
export function getUnresolvedTickerIsins(portfolioId: string = 'default'): Set<string> {
  const db = getDb(portfolioId);
  const rows = db
    .prepare(
      `SELECT DISTINCT t.isin FROM transactions t
       LEFT JOIN ticker_map m ON m.isin = t.isin
       WHERE m.isin IS NULL
          OR (m.name IS NOT NULL AND m.name <> '' AND m.ticker = m.name)`,
    )
    .all() as Array<{ isin: string }>;
  return new Set(rows.map((r) => r.isin));
}

/** Insert or update a ticker_map entry.
 *
 * Anchor behavior (default `force = false`): if a REAL entry already exists for
 * this ISIN, it is NOT overwritten. This protects against auto-resolve paths
 * silently flipping a ticker to a different Yahoo/Stooq symbol between runs
 * (which can cause historical price discontinuities and fake step-ups on the
 * portfolio chart). A provisional stub (see `isProvisionalStub`) is deliberately
 * NOT anchored — it stays overwritable so a later resolution can heal a debut.
 *
 * Pass `force: true` from explicitly user-initiated flows (UI ticker edit,
 * admin endpoint) that should intentionally overwrite the anchored entry.
 */
export function upsertTickerMapEntry(
  entry: TickerMapEntry,
  portfolioId: string = 'default',
  force: boolean = false,
): void {
  const db = getDb(portfolioId);
  if (!force) {
    const existing = getTickerByIsin(entry.isin, portfolioId);
    // Anchor only real entries; a provisional stub must stay overwritable.
    if (existing && !isProvisionalStub(existing)) return;
  }
  db.prepare(
    `
    INSERT OR REPLACE INTO ticker_map (isin, ticker, name, exchange, currency, price_source, sector, supersector, country)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
  ).run(
    entry.isin,
    entry.ticker,
    entry.name,
    entry.exchange,
    entry.currency,
    entry.priceSource,
    entry.sector || null,
    entry.supersector || null,
    entry.country || null,
  );
  bumpPortfolioDataVersion(portfolioId);
}

/** Usuń wpis z ticker_map dla danego ISIN-u. Używane do czyszczenia legacy-stubów
 *  które blokują resolverowi znalezienie prawdziwego Yahoo tickera. */
export function deleteTickerMapEntry(isin: string, portfolioId: string = 'default'): boolean {
  const db = getDb(portfolioId);
  const res = db.prepare('DELETE FROM ticker_map WHERE isin = ?').run(isin);
  if (res.changes > 0) bumpPortfolioDataVersion(portfolioId);
  return res.changes > 0;
}

/** Update obu pól `sector` (podsektor) i `supersector` dla danego ISIN-u.
 *  Preferowana metoda po wprowadzeniu hybrydy nadsektor+podsektor ze stockwatch/GICS. */
export function updateTickerSectors(
  isin: string,
  supersector: string | null,
  subsector: string | null,
  portfolioId: string = 'default',
  expect?: TickerMapSnapshot & { supersector: string | null },
): boolean {
  const db = getDb(portfolioId);
  const res = expect
    ? db
        .prepare(
          `UPDATE ticker_map SET sector = ?, supersector = ?
           WHERE isin = ? AND ticker = ? AND exchange = ?
             AND COALESCE(supersector, '') = COALESCE(?, '')`,
        )
        .run(subsector, supersector, isin, expect.ticker, expect.exchange, expect.supersector)
    : db
        .prepare('UPDATE ticker_map SET sector = ?, supersector = ? WHERE isin = ?')
        .run(subsector, supersector, isin);
  if (res.changes > 0) bumpPortfolioDataVersion(portfolioId);
  return res.changes > 0;
}

/**
 * Stan wpisu, na którym backfill policzył klasyfikację (compare-and-set).
 *
 * GENEZA (audyt 2026-11-06): backfill sektorów/kraju chodzi w tle na KOPII
 * wpisów sprzed sieciowych lookupów. TSM z Bossy był najpierw prowizorycznym
 * stubem z giełdą GPW, w międzyczasie samonaprawa przepisała go na NYSE — a
 * backfill dopisał krajowi „Poland" policzone dla starego stuba. Zapis z tym
 * parametrem przechodzi tylko, gdy wpis nadal wygląda tak jak w kopii.
 */
export interface TickerMapSnapshot {
  ticker: string;
  exchange: string;
}

/** Update kraju siedziby (Yahoo assetProfile.country / "Poland" dla GPW/NC/Catalyst).
 *  Osobno od updateTickerSectors, żeby backfill kraju nie nadpisywał ręcznie
 *  przypisanych sektorów. */
export function updateTickerCountry(
  isin: string,
  country: string,
  portfolioId: string = 'default',
  expect?: TickerMapSnapshot & { country: string | null },
): boolean {
  const db = getDb(portfolioId);
  const res = expect
    ? db
        .prepare(
          `UPDATE ticker_map SET country = ?
           WHERE isin = ? AND ticker = ? AND exchange = ?
             AND COALESCE(country, '') = COALESCE(?, '')`,
        )
        .run(country, isin, expect.ticker, expect.exchange, expect.country)
    : db.prepare('UPDATE ticker_map SET country = ? WHERE isin = ?').run(country, isin);
  if (res.changes > 0) bumpPortfolioDataVersion(portfolioId);
  return res.changes > 0;
}
