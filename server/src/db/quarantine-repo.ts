import { createHash } from 'node:crypto';
import type {
  AliasedRow,
  CashOperation,
  QuarantineCounts,
  QuarantineRow,
  SkipReason,
  SkippedRow,
  TypeSuggestion,
} from 'shared';
import { QUARANTINE_REASONS } from 'shared';
import { getDb } from './connection.js';

// Skrzynka "Do wyjaśnienia": pominięte wiersze importu z surową treścią,
// zapisywane WYŁĄCZNIE w bazie portfela użytkownika (surowe pliki nie są
// trzymane na serwerze — to jedyne trwałe miejsce, gdzie user może wrócić
// do nieprzetworzonych wierszy). Do globalnej bazy zgłoszeń trafia dopiero
// zredagowana próbka za jawnym kliknięciem użytkownika.

/** Anty-spam: plik w całkowicie nieobsługiwanym formacie potrafi wygenerować
 * tysiące nieznanych wierszy — powyżej tego limitu nadwyżka NIE trafia do
 * skrzynki, tylko do zagregowanego warninga importu. */
export const MAX_QUARANTINE_PER_BATCH = 200;

/** Ochrona przed patologicznymi plikami — pojedyncza komórka jest ucinana. */
const MAX_CELL_LEN = 500;

export interface InsertQuarantineInput {
  importBatch: string;
  /** BrokerType lub 'generic'. */
  source: string;
  fileName?: string;
  skipped: SkippedRow[];
  /** Pozostały budżet batcha (multi-file: limit MAX_QUARANTINE_PER_BATCH liczy się
   * łącznie dla całego importu, nie per plik). Domyślnie pełny limit. */
  maxRows?: number;
}

export interface InsertQuarantineResult {
  inserted: number;
  /** Wiersze kwalifikujące się, ale odcięte limitem MAX_QUARANTINE_PER_BATCH. */
  overflow: number;
  /** Wiersze znane z wcześniejszego importu: mają już zgłoszenie albo są zaksięgowane. */
  known: number;
}

/** Hash po TREŚCI wiersza (nie po batch/row_num): re-import tego samego pliku
 * nie przywraca rozstrzygniętych wierszy, a kolizje row_num między plikami
 * multi-file batcha (IBKR) nie sklejają różnych wierszy. */
function rowHash(source: string, rawType: string | undefined, cellsJson: string): string {
  return createHash('sha1')
    .update(`${source}|${rawType ?? ''}|${cellsJson}`)
    .digest('hex');
}

/**
 * Hashe wierszy jednego pliku. Dwa IDENTYCZNE wiersze (np. dwie takie same opłaty tego
 * samego dnia) to dwie operacje, więc kolejne wystąpienie dostaje własny hash — bez tego
 * druga znikała. Pierwsze ma hash jak dawniej, żeby stare wpisy nadal się rozpoznawały.
 */
function contentHashes(source: string, rows: SkippedRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((s) => {
    const base = rowHash(source, s.raw!.rawType, JSON.stringify(clampCells(s.raw!.cells)));
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : createHash('sha1').update(`${base}|${n}`).digest('hex');
  });
}

/**
 * Ile operacji z importu tego brokera ma treść wiersza (dzień, kwota, waluta, opis).
 * Potrzebne, bo Bossa, mBank i ING księgowały dawniej nieznane typy jako `other`:
 * zgłoszenie do takiego wiersza kusiłoby, żeby dodać tę samą kwotę drugi raz.
 */
function countBooked(
  source: string,
  row: SkippedRow,
  portfolioId: string,
  exceptType?: CashOperation['operationType'],
): number {
  const { date, amount, currency, description } = row.raw?.hint ?? {};
  if (!date || amount === undefined || !currency || !description) return 0;
  const { n } = getDb(portfolioId)
    .prepare(
      `SELECT COUNT(*) AS n FROM cash_operations
       WHERE source = ? AND substr(date, 1, 10) = ? AND amount = ? AND currency = ?
         AND description = ? AND operation_type IS NOT ?`,
    )
    .get(source, date, amount, currency, description, exceptType ?? null) as { n: number };
  return n;
}

/** Wiersze, których nie ma jeszcze w portfelu — zaksięgowane odpadają co do sztuki. */
function notBookedYet<T>(
  items: T[],
  source: string,
  portfolioId: string,
  describe: (item: T) => { row: SkippedRow; exceptType?: CashOperation['operationType'] },
): T[] {
  const left = new Map<string, number>();
  return items.filter((item) => {
    const { row, exceptType } = describe(item);
    const { date, amount, currency, description } = row.raw?.hint ?? {};
    const key = JSON.stringify([date, amount, currency, description, exceptType]);
    if (!left.has(key)) left.set(key, countBooked(source, row, portfolioId, exceptType));
    const remaining = left.get(key)!;
    if (remaining === 0) return true;
    left.set(key, remaining - 1);
    return false;
  });
}

/**
 * Uzgadnia ze skrzynką wiersze rozstrzygnięte zatwierdzonym aliasem — wołać w transakcji
 * importu, PRZED zapisem operacji. Zwraca operacje, których NIE wolno zaksięgować:
 * użytkownik dodał je już ręcznie albo zignorował, albo są w portfelu pod innym typem.
 * Otwarte zgłoszenia do pozostałych zamyka.
 */
export function settleAliasedRows(
  aliased: AliasedRow[],
  source: string,
  portfolioId: string = 'default',
): Set<CashOperation> {
  const drop = new Set<CashOperation>();
  if (aliased.length === 0) return drop;

  const db = getDb(portfolioId);
  const findTicket = db.prepare('SELECT id, status FROM import_quarantine WHERE row_hash = ?');
  const hashes = contentHashes(
    source,
    aliased.map((a) => a.row),
  );
  const fresh = new Set(
    notBookedYet(aliased, source, portfolioId, (a) => ({
      row: a.row,
      exceptType: a.operation?.operationType,
    })),
  );

  aliased.forEach((a, i) => {
    const ticket = findTicket.get(hashes[i]) as { id: number; status: string } | undefined;
    const open = ticket?.status === 'pending' || ticket?.status === 'reported';
    if (!a.operation) {
      if (open) ignoreQuarantineRow(ticket!.id, undefined, portfolioId);
      return;
    }
    if ((ticket && !open) || !fresh.has(a)) drop.add(a.operation);
    if (open) resolveQuarantineRow(ticket!.id, { kind: 'cash_operation' }, portfolioId);
  });
  return drop;
}

function clampCells(cells: string[]): string[] {
  return cells.map((c) => (c.length > MAX_CELL_LEN ? c.slice(0, MAX_CELL_LEN) : c));
}

/** Filtr kwalifikacji — podwójny warunek: reason ∈ QUARANTINE_REASONS ORAZ
 * parser dołączył surową treść (patrz komentarz przy QUARANTINE_REASONS). */
export function isQuarantineEligible(s: SkippedRow): boolean {
  return s.raw !== undefined && QUARANTINE_REASONS.has(s.reason);
}

/** Ten sam typ operacji: broker, powód, nazwa typu i znak kwoty (opłata ≠ jej zwrot). */
const SAME_TYPE = `old.source = new.source AND old.reason = new.reason
  AND old.raw_type = new.raw_type
  AND sign(json_extract(old.hint_json, '$.amount')) IS sign(json_extract(new.hint_json, '$.amount'))`;

/** Zapisuje podpowiedź AI przy wszystkich wierszach tego samego typu co `id`. */
export function saveTypeSuggestion(
  id: number,
  suggestion: TypeSuggestion,
  portfolioId: string = 'default',
): void {
  getDb(portfolioId)
    .prepare(
      `UPDATE import_quarantine AS new SET ai_suggestion_json = ?
       WHERE EXISTS (SELECT 1 FROM import_quarantine AS old WHERE old.id = ? AND ${SAME_TYPE})`,
    )
    .run(JSON.stringify(suggestion), id);
}

/** INSERT OR IGNORE po row_hash — idempotentny przy re-imporcie. Zwraca liczbę
 * faktycznie NOWYCH wpisów (duplikaty treści liczą się jako 0). */
export function insertQuarantineRows(
  input: InsertQuarantineInput,
  portfolioId: string = 'default',
): InsertQuarantineResult {
  const eligible = input.skipped.filter(isQuarantineEligible);
  const fresh = notBookedYet(eligible, input.source, portfolioId, (row) => ({ row }));
  const budget = Math.max(
    0,
    Math.min(MAX_QUARANTINE_PER_BATCH, input.maxRows ?? MAX_QUARANTINE_PER_BATCH),
  );
  const capped = fresh.slice(0, budget);
  const overflow = fresh.length - capped.length;
  const booked = eligible.length - fresh.length;
  if (capped.length === 0) return { inserted: 0, overflow, known: booked };

  const db = getDb(portfolioId);
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO import_quarantine
      (import_batch, source, file_name, row_num, reason, raw_type, headers_json, raw_cells_json, hint_json, row_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const hashes = contentHashes(input.source, capped);
  let inserted = 0;
  for (const [i, s] of capped.entries()) {
    const raw = s.raw!;
    const cellsJson = JSON.stringify(clampCells(raw.cells));
    const info = stmt.run(
      input.importBatch,
      input.source,
      input.fileName ?? null,
      s.row,
      s.reason,
      raw.rawType ?? null,
      raw.headers ? JSON.stringify(raw.headers) : null,
      cellsJson,
      raw.hint ? JSON.stringify(raw.hint) : null,
      hashes[i],
    );
    inserted += info.changes;
  }
  // Typ, o który użytkownik już pytał AI, ma podpowiedź od razu.
  db.prepare(
    `UPDATE import_quarantine AS new SET ai_suggestion_json = (
       SELECT old.ai_suggestion_json FROM import_quarantine AS old
       WHERE old.ai_suggestion_json IS NOT NULL AND ${SAME_TYPE} LIMIT 1)
     WHERE new.import_batch = ? AND new.ai_suggestion_json IS NULL`,
  ).run(input.importBatch);
  return { inserted, overflow, known: booked + capped.length - inserted };
}

interface QuarantineDbRow {
  id: number;
  import_batch: string;
  source: string;
  file_name: string | null;
  row_num: number;
  reason: string;
  raw_type: string | null;
  headers_json: string | null;
  raw_cells_json: string;
  hint_json: string | null;
  ai_suggestion_json: string | null;
  status: string;
  resolution_kind: string | null;
  resolved_ref_id: number | null;
  user_note: string | null;
  created_at: string;
  resolved_at: string | null;
}

function toQuarantineRow(r: QuarantineDbRow): QuarantineRow {
  return {
    id: r.id,
    importBatch: r.import_batch,
    source: r.source,
    fileName: r.file_name ?? undefined,
    rowNum: r.row_num,
    reason: r.reason as SkipReason,
    rawType: r.raw_type ?? undefined,
    headers: r.headers_json ? JSON.parse(r.headers_json) : undefined,
    cells: JSON.parse(r.raw_cells_json),
    hint: r.hint_json ? JSON.parse(r.hint_json) : undefined,
    aiSuggestion: r.ai_suggestion_json ? JSON.parse(r.ai_suggestion_json) : undefined,
    status: r.status as QuarantineRow['status'],
    resolutionKind: (r.resolution_kind as QuarantineRow['resolutionKind']) ?? undefined,
    resolvedRefId: r.resolved_ref_id ?? undefined,
    userNote: r.user_note ?? undefined,
    createdAt: r.created_at,
    resolvedAt: r.resolved_at ?? undefined,
  };
}

export function listQuarantineRows(
  status: QuarantineRow['status'] | undefined,
  portfolioId: string = 'default',
): QuarantineRow[] {
  const db = getDb(portfolioId);
  const rows = (
    status
      ? db
          .prepare(
            'SELECT * FROM import_quarantine WHERE status = ? ORDER BY created_at DESC, id DESC',
          )
          .all(status)
      : db.prepare('SELECT * FROM import_quarantine ORDER BY created_at DESC, id DESC').all()
  ) as QuarantineDbRow[];
  return rows.map(toQuarantineRow);
}

export function getQuarantineRow(
  id: number,
  portfolioId: string = 'default',
): QuarantineRow | null {
  const db = getDb(portfolioId);
  const row = db.prepare('SELECT * FROM import_quarantine WHERE id = ?').get(id) as
    | QuarantineDbRow
    | undefined;
  return row ? toQuarantineRow(row) : null;
}

export function countQuarantineByStatus(portfolioId: string = 'default'): QuarantineCounts {
  const db = getDb(portfolioId);
  const rows = db
    .prepare('SELECT status, COUNT(*) as n FROM import_quarantine GROUP BY status')
    .all() as Array<{ status: string; n: number }>;
  const counts: QuarantineCounts = { pending: 0, resolved: 0, ignored: 0, reported: 0 };
  for (const r of rows) {
    if (r.status in counts) counts[r.status as keyof QuarantineCounts] = r.n;
  }
  return counts;
}

export function ignoreQuarantineRow(
  id: number,
  note: string | undefined,
  portfolioId: string = 'default',
): boolean {
  const db = getDb(portfolioId);
  const info = db
    .prepare(
      `UPDATE import_quarantine
       SET status = 'ignored', user_note = COALESCE(?, user_note), resolved_at = datetime('now')
       WHERE id = ? AND status IN ('pending','reported')`,
    )
    .run(note ?? null, id);
  return info.changes > 0;
}

export interface ResolveQuarantineInput {
  kind: 'transaction' | 'cash_operation';
  /** Id wpisu w transactions/cash_operations; null np. dla pary FX (endpoint nie zwraca id nóg). */
  refId?: number;
  note?: string;
}

/** Oznacza wiersz jako rozstrzygnięty — wołane PO udanym zapisie wpisu przez
 * istniejący endpoint ręczny (dialogi dodawania). */
export function resolveQuarantineRow(
  id: number,
  input: ResolveQuarantineInput,
  portfolioId: string = 'default',
): boolean {
  const db = getDb(portfolioId);
  const info = db
    .prepare(
      `UPDATE import_quarantine
       SET status = 'resolved', resolution_kind = ?, resolved_ref_id = ?,
           user_note = COALESCE(?, user_note), resolved_at = datetime('now')
       WHERE id = ? AND status IN ('pending','reported')`,
    )
    .run(input.kind, input.refId ?? null, input.note ?? null, id);
  return info.changes > 0;
}

/** Oznacza wiersz jako zgłoszony do admina ("nie wiem / nieobsługiwane"). */
export function markQuarantineRowReported(
  id: number,
  portfolioId: string = 'default',
  note?: string,
): boolean {
  const db = getDb(portfolioId);
  const info = db
    .prepare(
      `UPDATE import_quarantine
       SET status = 'reported', user_note = COALESCE(?, user_note)
       WHERE id = ? AND status = 'pending'`,
    )
    .run(note ?? null, id);
  return info.changes > 0;
}

export function deleteQuarantineRow(id: number, portfolioId: string = 'default'): boolean {
  const db = getDb(portfolioId);
  return db.prepare('DELETE FROM import_quarantine WHERE id = ?').run(id).changes > 0;
}

/** Re-import batcha (generic, deletePreviousBatch): kasujemy tylko PENDING —
 * poprawiony profil może już rozpoznawać te wiersze (wciąż nieznane wrócą po
 * parsowaniu). Ignored/resolved/reported zostają: row_hash blokuje ich powrót,
 * więc decyzja użytkownika przeżywa re-import. */
export function deletePendingQuarantineByBatch(
  importBatch: string,
  portfolioId: string = 'default',
): number {
  const db = getDb(portfolioId);
  return db
    .prepare("DELETE FROM import_quarantine WHERE import_batch = ? AND status = 'pending'")
    .run(importBatch).changes;
}
