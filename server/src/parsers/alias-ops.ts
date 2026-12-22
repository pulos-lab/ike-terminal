import type {
  AliasedRow,
  CashOperation,
  CashOperationAliasTarget,
  OperationType,
  RecordSource,
  SkippedRow,
  SkippedRowHint,
} from 'shared';
import type { ParserContext } from './registry.js';

/** Dozwolone operationType dla aliasów cash_operation — bez typów specjalnych
 * (fx_exchange wymaga parowania nóg, corporate_action_pending logiki reconciliation). */
export const ALIAS_ALLOWED_OPERATION_TYPES = new Set<OperationType>([
  'deposit',
  'withdrawal',
  'dividend',
  'fee',
  'trade_fee',
  'commission_refund',
  'capital_return',
  'other',
]);

/**
 * Operacja gotówkowa z zatwierdzonego aliasu `cash_operation`. Zwraca null przy
 * nieparsowalnym/niedozwolonym targecie — wiersz spada wtedy do skrzynki.
 */
function buildAliasedCashOperation(
  row: {
    date: string;
    amount: number;
    currency: string;
    description: string;
    ticker?: string;
    source: RecordSource;
    importBatch: string;
  },
  targetJson: string,
): CashOperation | null {
  let target: CashOperationAliasTarget;
  try {
    target = JSON.parse(targetJson);
  } catch {
    return null;
  }
  if (!target?.operationType || !ALIAS_ALLOWED_OPERATION_TYPES.has(target.operationType)) {
    return null;
  }
  const sign = target.sign ?? 'file';
  const amount =
    sign === 'file' ? row.amount : sign === '+' ? Math.abs(row.amount) : -Math.abs(row.amount);
  return {
    date: row.date,
    operationType: target.operationType,
    subkind: (target.subkind as CashOperation['subkind']) ?? undefined,
    description: row.description,
    amount,
    currency: row.currency,
    ticker: row.ticker || undefined,
    source: row.source,
    importBatch: row.importBatch,
  };
}

/**
 * Klucz typu dla brokerów bez kolumny typu (Bossa, mBank — jest tylko wolny opis).
 * Liczby i ISIN-y stają się `#`: ten sam rodzaj operacji z innym numerem lub datą ma
 * jeden klucz, a do zgłoszenia nie trafia numer rachunku z opisu.
 */
export function operationTypeKey(description: string): string {
  return description
    .replace(/\b[A-Z]{2}[A-Z0-9]{9}\d\b/g, '#')
    .replace(/\d+(?:[.,:/-]\d+)*/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export interface UnknownOperation {
  /** Wiersz do skrzynki — z `raw`, na wypadek braku aliasu. */
  row: SkippedRow;
  /** Pełna data operacji (jak w pozostałych wierszach parsera) albo null. */
  date: string | null;
  amount: number;
  currency: string;
  description: string;
  ticker?: string;
  source: RecordSource;
  importBatch: string;
}

/**
 * Jedna droga dla wiersza nieznanego typu u wszystkich brokerów: zatwierdzony alias go
 * księguje albo pomija, a bez aliasu wiersz czeka w skrzynce „Do wyjaśnienia" i NIE jest
 * księgowany (zaksięgowany i czekający zarazem policzyłby się dwa razy).
 * Zwraca true, gdy wiersz obsłużył alias.
 */
export function routeUnknownOperation(
  unknown: UnknownOperation,
  ctx: ParserContext | undefined,
  out: { operations: CashOperation[]; skipped: SkippedRow[]; aliased: AliasedRow[] },
): boolean {
  const { row, date } = unknown;
  const alias = row.raw?.rawType ? ctx?.typeAliases?.get(row.raw.rawType) : undefined;
  if (alias?.kind === 'ignore') {
    out.skipped.push({ row: row.row, reason: 'aliased_ignore', paperName: row.paperName });
    out.aliased.push({ row });
    return true;
  }
  if (alias?.kind === 'cash_operation' && alias.value && date && unknown.amount !== 0) {
    const operation = buildAliasedCashOperation({ ...unknown, date }, alias.value);
    if (operation) {
      out.operations.push(operation);
      out.aliased.push({ row, operation });
      return true;
    }
  }
  out.skipped.push(row);
  return false;
}

/**
 * Transakcja, która nie jest ani kupnem, ani sprzedażą (np. nowy „Rodzaj" u brokera) →
 * skrzynka. Pusta strona to wada wiersza, a nie nowy typ, więc nie dostaje `raw`.
 */
export function unknownSideRow(
  input: {
    row: number;
    side: string | undefined;
    paperName?: string;
    headers?: string[];
    cells: string[];
    hint: SkippedRowHint;
  },
  ctx: ParserContext | undefined,
): SkippedRow {
  const { row, paperName, headers, cells } = input;
  const side = input.side?.trim();
  if (!side) return { row, reason: 'invalid_side', paperName };
  return ignoreIfAliased(
    {
      row,
      reason: 'invalid_side',
      paperName,
      raw: {
        rawType: `transakcja: ${operationTypeKey(side)}`,
        headers,
        cells,
        hint: { ...input.hint, description: `${side} ${paperName ?? ''}`.trim() },
      },
    },
    ctx,
  );
}

/** Alias `ignore` dla wierszy, które nie są operacją gotówkową (transakcje). */
export function ignoreIfAliased(row: SkippedRow, ctx: ParserContext | undefined): SkippedRow {
  const alias = row.raw?.rawType ? ctx?.typeAliases?.get(row.raw.rawType) : undefined;
  return alias?.kind === 'ignore'
    ? { row: row.row, reason: 'aliased_ignore', paperName: row.paperName }
    : row;
}
