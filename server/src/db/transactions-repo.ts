import { getDb } from './connection.js';
import { bumpPortfolioDataVersion } from './data-version.js';
import { isIsinShape } from 'shared';
import type { Transaction, SkippedRow, OrphanedSell } from 'shared';

// Każda funkcja zapisu bumpuje wersję danych portfela (data-version.ts) —
// to unieważnia memo computePortfolioHistory dla wszystkich ścieżek zapisu
// (routes + import-service) bez dotykania callerów.

export function insertTransactions(
  transactions: Transaction[],
  portfolioId: string = 'default',
): number {
  const db = getDb(portfolioId);
  const stmt = db.prepare(`
    INSERT INTO transactions (date, paper_name, isin, quantity, side, price, value, commission, total, currency, payment_currency, fx_rate, category, source, import_batch, swap, rollover, cfd_position_id, cfd_gross_profit, synthetic_origin, option_event)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertMany = db.transaction((txs: Transaction[]) => {
    let count = 0;
    for (const tx of txs) {
      stmt.run(
        tx.date,
        tx.paperName,
        tx.isin,
        tx.quantity,
        tx.side,
        tx.price,
        tx.value,
        tx.commission,
        tx.total,
        tx.currency,
        tx.paymentCurrency ?? tx.currency,
        tx.fxRate ?? null,
        tx.category || 'stock',
        tx.source,
        tx.importBatch,
        tx.swap ?? null,
        tx.rollover ?? null,
        tx.cfdPositionId ?? null,
        tx.cfdGrossProfit ?? null,
        tx.syntheticOrigin ?? null,
        tx.optionEvent ?? null,
      );
      count++;
    }
    return count;
  });

  const count = insertMany(transactions);
  if (count > 0) bumpPortfolioDataVersion(portfolioId);
  return count;
}

export interface InsertWithDedupResult {
  inserted: number;
  duplicates: SkippedRow[];
}

/** Źródła, które NIE rozróżniają brokera w kluczu dedup: import uniwersalny
 *  (ten sam plik bywa wgrany profilem i parserem wbudowanym), ręczne wpisy
 *  (edycja zaimportowanej transakcji zmienia jej source na 'manual') i wiersze
 *  sprzed kolumny source. Pasują do każdego źródła — jak przed zmianą klucza. */
const SOURCE_WILDCARDS = ['generic', 'manual'];

/**
 * `isin`, pod którym portfel JUŻ trzyma transakcje papieru o danej nazwie.
 *
 * Dla plików bez ISIN-ów `isin` powstaje z nazwy i z bieżącej zawartości
 * `ticker_map`, a ta zmienia się między importami (nowy wpis, dograna nazwa).
 * Klucz dedup zawiera `isin`, więc każda taka zmiana dublowała całą historię
 * papieru — dlatego raz zapisany `isin` wygrywa z ponownym rozpoznaniem.
 *
 * Kolejność: `isin` identycznej transakcji → `isin` z pliku, jeśli papier jest pod
 * nim zapisany → `isin` z największą liczbą transakcji. Źródła zgodne jak w dedupie
 * (SOURCE_WILDCARDS). `excludeBatches` = partie, które ten import zaraz skasuje.
 */
export function createStoredIsinLookup(
  portfolioId: string = 'default',
  excludeBatches: readonly string[] = [],
): (tx: Transaction) => string | null {
  type Row = Pick<Transaction, 'date' | 'side' | 'quantity' | 'price' | 'isin'> & {
    paper_name: string;
    source: string | null;
    import_batch: string | null;
  };
  const byName = new Map<string, Row[]>();
  const rows = getDb(portfolioId)
    .prepare(
      'SELECT paper_name, isin, date, side, quantity, price, source, import_batch FROM transactions',
    )
    .all() as Row[];
  for (const row of rows) {
    if (row.import_batch && excludeBatches.includes(row.import_batch)) continue;
    const list = byName.get(row.paper_name);
    if (list) list.push(row);
    else byName.set(row.paper_name, [row]);
  }

  const isWildcard = (source: string | null | undefined) =>
    !source || SOURCE_WILDCARDS.includes(source);

  return (tx) => {
    const stored = (byName.get(tx.paperName) ?? []).filter(
      (r) => isWildcard(tx.source) || isWildcard(r.source) || r.source === tx.source,
    );
    if (stored.length === 0) return null;

    const identical = stored.filter(
      (r) =>
        r.date === tx.date &&
        r.side === tx.side &&
        r.quantity === tx.quantity &&
        r.price === tx.price,
    );
    // Prawdziwy ISIN z pliku jest pewniejszy niż nazwa (dwa ETF-y miewają tę samą).
    if (identical.length === 0 && isIsinShape(tx.isin)) return null;

    const pool = identical.length > 0 ? identical : stored;
    if (pool.some((r) => r.isin === tx.isin)) return tx.isin;
    const counts = new Map<string, number>();
    for (const r of pool) counts.set(r.isin, (counts.get(r.isin) ?? 0) + 1);
    return [...counts].sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1))[0][0];
  };
}

/** Insert transactions with duplicate detection (count-based).
 *
 * Dedup strategy:
 *  - Standard transactions: grouped + counted by (date, isin, side, quantity, price)
 *    W OBRĘBIE tego samego brokera (source). Dwa różne parsery wbudowane w jednym
 *    portfelu (np. mBank + Bossa) z identycznym zleceniem to dwie realne
 *    transakcje — wcześniej druga ginęła jako „duplikat". Nakładające się pliki
 *    TEGO SAMEGO brokera dalej się deduplikują (celowo — patrz bulk-import-dedup).
 *    `generic`/`manual`/NULL pasują do każdego źródła (SOURCE_WILDCARDS).
 *  - CFD transactions with cfd_position_id: grouped + counted by
 *    (cfd_position_id, side, date). CFD positions carry a broker-unique
 *    Position ID that identifies the trade regardless of price/volume
 *    rounding; reimporting the same Closed Positions sheet will no longer
 *    duplicate them.
 */
export function insertTransactionsWithDedup(
  transactions: Transaction[],
  portfolioId: string = 'default',
): InsertWithDedupResult {
  const db = getDb(portfolioId);

  const wildcardList = SOURCE_WILDCARDS.map((s) => `'${s}'`).join(', ');
  const countStmt = db.prepare(`
    SELECT COUNT(*) as cnt FROM transactions
    WHERE date = @date AND isin = @isin AND side = @side AND quantity = @quantity AND price = @price
      AND (@source IS NULL OR @source IN (${wildcardList})
           OR source IS NULL OR source IN (${wildcardList}) OR source = @source)
  `);
  const countCfdStmt = db.prepare(`
    SELECT COUNT(*) as cnt FROM transactions
    WHERE cfd_position_id = ? AND side = ? AND date = ?
  `);
  const insertStmt = db.prepare(`
    INSERT INTO transactions (date, paper_name, isin, quantity, side, price, value, commission, total, currency, payment_currency, fx_rate, category, source, import_batch, swap, rollover, cfd_position_id, cfd_gross_profit, synthetic_origin, option_event)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  type Group = { txs: Transaction[]; isCfd: boolean };
  const groups = new Map<string, Group>();
  for (const tx of transactions) {
    // CFD transactions with a broker Position ID are deduped by that ID + side + date
    // to tolerate reimporting the same Closed Positions sheet.
    const isCfd = !!tx.cfdPositionId;
    const key = isCfd
      ? `CFD|${tx.cfdPositionId}|${tx.side}|${tx.date}`
      : `${tx.date}|${tx.isin}|${tx.side}|${tx.quantity}|${tx.price}|${tx.source ?? ''}`;
    const group = groups.get(key);
    if (group) group.txs.push(tx);
    else groups.set(key, { txs: [tx], isCfd });
  }

  const duplicates: SkippedRow[] = [];
  let inserted = 0;

  db.transaction(() => {
    for (const [, { txs: txGroup, isCfd }] of groups) {
      const sample = txGroup[0];
      const { cnt: existingCount } = isCfd
        ? (countCfdStmt.get(sample.cfdPositionId, sample.side, sample.date) as { cnt: number })
        : (countStmt.get({
            date: sample.date,
            isin: sample.isin,
            side: sample.side,
            quantity: sample.quantity,
            price: sample.price,
            source: sample.source ?? null,
          }) as { cnt: number });

      const toInsert = Math.max(0, txGroup.length - existingCount);

      for (let i = 0; i < toInsert; i++) {
        const tx = txGroup[i];
        insertStmt.run(
          tx.date,
          tx.paperName,
          tx.isin,
          tx.quantity,
          tx.side,
          tx.price,
          tx.value,
          tx.commission,
          tx.total,
          tx.currency,
          tx.paymentCurrency ?? tx.currency,
          tx.fxRate ?? null,
          tx.category || 'stock',
          tx.source,
          tx.importBatch,
          tx.swap ?? null,
          tx.rollover ?? null,
          tx.cfdPositionId ?? null,
          tx.cfdGrossProfit ?? null,
          tx.syntheticOrigin ?? null,
          tx.optionEvent ?? null,
        );
        inserted++;
      }

      for (let i = toInsert; i < txGroup.length; i++) {
        duplicates.push({ row: 0, reason: 'duplicate', paperName: txGroup[i].paperName });
      }
    }
  })();

  if (inserted > 0) bumpPortfolioDataVersion(portfolioId);
  return { inserted, duplicates };
}

export function getAllTransactions(portfolioId: string = 'default'): Transaction[] {
  const db = getDb(portfolioId);
  const rows = db.prepare('SELECT * FROM transactions ORDER BY date DESC').all() as any[];
  return rows.map(mapRow);
}

export function getTransactionsByIsin(
  isin: string,
  portfolioId: string = 'default',
): Transaction[] {
  const db = getDb(portfolioId);
  const rows = db
    .prepare('SELECT * FROM transactions WHERE isin = ? ORDER BY date ASC')
    .all(isin) as any[];
  return rows.map(mapRow);
}

export function getTransactionsCount(portfolioId: string = 'default'): number {
  const db = getDb(portfolioId);
  const row = db.prepare('SELECT COUNT(*) as count FROM transactions').get() as any;
  return row.count;
}

export function clearTransactions(portfolioId: string = 'default'): void {
  const db = getDb(portfolioId);
  db.prepare('DELETE FROM transactions').run();
  bumpPortfolioDataVersion(portfolioId);
}

/** Usuwa wyłącznie wiersze z importów (import_batch ustawiony) — ręczne wpisy zostają. */
export function clearImportedTransactions(portfolioId: string = 'default'): void {
  const db = getDb(portfolioId);
  db.prepare('DELETE FROM transactions WHERE import_batch IS NOT NULL').run();
  bumpPortfolioDataVersion(portfolioId);
}

/** Usuwa wiersze jednego batcha — re-import generyczny po korekcie profilu. */
export function deleteTransactionsByBatch(importBatch: string, portfolioId: string): number {
  const db = getDb(portfolioId);
  const r = db.prepare('DELETE FROM transactions WHERE import_batch = ?').run(importBatch);
  if (r.changes > 0) bumpPortfolioDataVersion(portfolioId);
  return r.changes;
}

/**
 * Rejestruje doliczenie podatku transakcyjnego (Degiro stamp duty / FTT) do prowizji.
 * Zwraca false, gdy identyczny podatek (isin, data+czas, opis, kwota) był już
 * doliczony wcześniej — caller MUSI wtedy pominąć aktualizację prowizji
 * (idempotencja reimportu tego samego Account.csv).
 */
export function recordAppliedTransactionTax(
  tax: {
    transactionId: number;
    isin: string;
    taxDate: string;
    description: string;
    amount: number;
  },
  portfolioId: string = 'default',
): boolean {
  const db = getDb(portfolioId);
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO applied_transaction_taxes
        (transaction_id, isin, tax_date, description, amount)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(tax.transactionId, tax.isin, tax.taxDate, tax.description, tax.amount);
  return result.changes > 0;
}

/** Purge ALL data from a portfolio database (transactions, operations, ticker map, snapshots, etc.) */
export function purgeAllData(portfolioId: string = 'default'): void {
  const db = getDb(portfolioId);
  db.transaction(() => {
    db.prepare('DELETE FROM transactions').run();
    db.prepare('DELETE FROM cash_operations').run();
    db.prepare('DELETE FROM ticker_map').run();
    db.prepare('DELETE FROM portfolio_snapshots').run();
    db.prepare('DELETE FROM manual_positions').run();
    db.prepare('DELETE FROM price_cache').run();
  })();
  bumpPortfolioDataVersion(portfolioId);
}

export function getTransactionById(
  id: number,
  portfolioId: string = 'default',
): Transaction | null {
  const db = getDb(portfolioId);
  const row = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id) as any;
  return row ? mapRow(row) : null;
}

export function insertTransaction(tx: Transaction, portfolioId: string = 'default'): number {
  const db = getDb(portfolioId);
  const result = db
    .prepare(
      `
    INSERT INTO transactions (date, paper_name, isin, quantity, side, price, value, commission, total, currency, payment_currency, fx_rate, category, source, import_batch, swap, rollover, cfd_position_id, cfd_gross_profit, synthetic_origin, option_event)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
    )
    .run(
      tx.date,
      tx.paperName,
      tx.isin,
      tx.quantity,
      tx.side,
      tx.price,
      tx.value,
      tx.commission,
      tx.total,
      tx.currency,
      tx.paymentCurrency ?? tx.currency,
      tx.fxRate ?? null,
      tx.category || 'stock',
      tx.source,
      tx.importBatch || null,
      tx.swap ?? null,
      tx.rollover ?? null,
      tx.cfdPositionId ?? null,
      tx.cfdGrossProfit ?? null,
      tx.syntheticOrigin ?? null,
      tx.optionEvent ?? null,
    );
  bumpPortfolioDataVersion(portfolioId);
  return Number(result.lastInsertRowid);
}

export function updateTransaction(
  id: number,
  updates: Partial<Transaction>,
  portfolioId: string = 'default',
): boolean {
  const db = getDb(portfolioId);
  const existing = getTransactionById(id, portfolioId);
  if (!existing) return false;

  const merged = { ...existing, ...updates };
  const result = db
    .prepare(
      `
    UPDATE transactions SET date = ?, paper_name = ?, isin = ?, quantity = ?, side = ?, price = ?, value = ?, commission = ?, total = ?, currency = ?, payment_currency = ?, fx_rate = ?, category = ?, source = ?
    WHERE id = ?
  `,
    )
    .run(
      merged.date,
      merged.paperName,
      merged.isin,
      merged.quantity,
      merged.side,
      merged.price,
      merged.value,
      merged.commission,
      merged.total,
      merged.currency,
      merged.paymentCurrency ?? merged.currency,
      merged.fxRate ?? null,
      merged.category || 'stock',
      merged.source,
      id,
    );
  if (result.changes > 0) bumpPortfolioDataVersion(portfolioId);
  return result.changes > 0;
}

export function deleteTransaction(id: number, portfolioId: string = 'default'): boolean {
  const db = getDb(portfolioId);
  const result = db.prepare('DELETE FROM transactions WHERE id = ?').run(id);
  if (result.changes > 0) bumpPortfolioDataVersion(portfolioId);
  return result.changes > 0;
}

/** Atomic bulk delete — albo wszystkie ID, albo żadne. Używane przez multi-select
 *  dialog w UI (usuń 1 transakcję + powiązane FIFO-matched S/K). */
export function deleteTransactions(ids: number[], portfolioId: string = 'default'): number {
  if (ids.length === 0) return 0;
  const db = getDb(portfolioId);
  const stmt = db.prepare('DELETE FROM transactions WHERE id = ?');
  const deleteMany = db.transaction((idList: number[]) => {
    let count = 0;
    for (const id of idList) {
      const result = stmt.run(id);
      count += result.changes;
    }
    return count;
  });
  const deleted = deleteMany(ids);
  if (deleted > 0) bumpPortfolioDataVersion(portfolioId);
  return deleted;
}

/** Zwraca transakcje po liście ID (używane w smart-delete preview). */
export function getTransactionsByIds(
  ids: number[],
  portfolioId: string = 'default',
): Transaction[] {
  if (ids.length === 0) return [];
  const db = getDb(portfolioId);
  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT * FROM transactions WHERE id IN (${placeholders})`)
    .all(...ids) as any[];
  return rows.map(mapRow);
}

export function getLastImportDate(portfolioId: string = 'default'): string | null {
  const db = getDb(portfolioId);
  const row = db
    .prepare(
      'SELECT MAX(created_at) as last_import FROM transactions WHERE import_batch IS NOT NULL',
    )
    .get() as any;
  return row?.last_import || null;
}

/** Detect ISINs where total sold > total bought (excluding CFD and option positions —
 *  sprzedaż opcji bez wcześniejszego kupna to legalne otwarcie pozycji krótkiej). */
export function detectOrphanedSells(portfolioId: string = 'default'): OrphanedSell[] {
  const db = getDb(portfolioId);
  const rows = db
    .prepare(
      `
    SELECT t.paper_name, t.isin, t.currency,
      SUM(CASE WHEN t.side = 'K' THEN t.quantity ELSE 0 END) as bought,
      SUM(CASE WHEN t.side = 'S' THEN t.quantity ELSE 0 END) as sold,
      MIN(CASE WHEN t.side = 'S' THEN t.date END) as first_sell,
      tm.ticker
    FROM transactions t
    LEFT JOIN ticker_map tm ON t.isin = tm.isin
    WHERE t.category NOT IN ('cfd', 'option')
    GROUP BY t.isin
    HAVING sold > bought + 0.001
  `,
    )
    .all() as any[];
  return rows.map((r) => ({
    paperName: r.paper_name,
    isin: r.isin,
    ticker: r.ticker || r.isin,
    missingQuantity: Math.round((r.sold - r.bought) * 10000) / 10000,
    firstSellDate: r.first_sell,
    currency: r.currency,
  }));
}

function mapRow(row: any): Transaction {
  return {
    id: row.id,
    date: row.date,
    paperName: row.paper_name,
    isin: row.isin,
    quantity: row.quantity,
    side: row.side,
    price: row.price,
    value: row.value,
    commission: row.commission,
    total: row.total,
    currency: row.currency,
    paymentCurrency: row.payment_currency ?? row.currency,
    fxRate: row.fx_rate ?? undefined,
    category: row.category || 'stock',
    source: row.source,
    importBatch: row.import_batch,
    swap: row.swap || undefined,
    rollover: row.rollover || undefined,
    cfdPositionId: row.cfd_position_id || undefined,
    cfdGrossProfit: row.cfd_gross_profit ?? undefined,
    syntheticOrigin: row.synthetic_origin ?? undefined,
    optionEvent: row.option_event ?? undefined,
  };
}
