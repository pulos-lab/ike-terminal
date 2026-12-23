import {
  BROKER_LABELS,
  type BrokerType,
  type CashOperation,
  type ImportResult,
  type LayoutFileMatch,
  type LayoutFileRef,
  type LayoutMatchColumns,
  type LayoutMatchPreview,
  type LayoutMatchRecord,
  type LayoutMatchSuggestion,
  type LayoutMatchTask,
  type LayoutReport,
  type SkippedRow,
  type Transaction,
} from 'shared';
import { findLayoutMatches, recordLayoutMatch } from '../db/layout-matches-repo.js';
import { getAllOperations } from '../db/operations-repo.js';
import { getAllTransactions } from '../db/transactions-repo.js';
import { getApprovedAliasesForBroker } from '../db/type-aliases-repo.js';
import { amountGapsWarning, balanceWarning } from '../parsers/balance-check.js';
import { decodeCSVBuffer } from '../parsers/encoding.js';
import { findDataLoss, layoutWarning } from '../parsers/layout-guard.js';
import { applyPatch, findPatchTask, type PatchTask } from '../parsers/layout-patch.js';
import { PARSER_REGISTRY, detectBroker, detectCombinedBroker } from '../parsers/registry.js';
import { normalizeForDetect } from '../parsers/utils.js';
import { cleanLabel } from './layout-changes.js';
import { buildPatchPrompt, parsePatchAnswer, PATCH_JSON_SCHEMA } from './layout-patch-ai.js';
import { chatComplete, currentAiService } from './llm-client.js';
import { assignKnownIsins } from './paper-name-resolution.js';
import { computeCashBalances } from './portfolio-engine.js';

/**
 * Dopasowanie zmienionych nazw kolumn u znanego brokera: zadanie → podpowiedź AI albo
 * wybór ręczny → podgląd → import. Każde dopasowanie, także zatwierdzone przez admina,
 * przechodzi `applyPatch`, a potem strażnika układu w zwykłym imporcie.
 */

type UploadedFile = { buffer: Buffer; originalname: string };

const SAMPLES = 3;
const PREVIEW_ROWS = 8;
/** Od tylu zapisanych wierszy zerowa zgodność z plikiem jest podejrzana. */
const MIN_EXISTING = 3;

const taskFor = (buffer: Buffer, broker: BrokerType): PatchTask | null =>
  findPatchTask(decodeCSVBuffer(buffer), broker);

/** Zapisane nazwy → numery kolumn w tym pliku; `null`, gdy to inna zmiana. */
function resolveSaved(task: PatchTask, record: LayoutMatchRecord): LayoutMatchColumns | null {
  if (record.columns.length !== task.missing.length) return null;
  const columns: LayoutMatchColumns = {};
  for (const { key, header } of record.columns) {
    const name = normalizeForDetect(header);
    const found = task.candidates.filter((i) => normalizeForDetect(task.headers[i]) === name);
    if (!task.missing.includes(key) || found.length !== 1) return null;
    columns[key] = found[0];
  }
  return columns;
}

function savedMatch(task: PatchTask, userId?: string): LayoutMatchColumns | null {
  for (const record of findLayoutMatches(task.broker, task.role, userId)) {
    const columns = resolveSaved(task, record);
    if (columns) return columns;
  }
  return null;
}

/** `null` = zmiany nie da się naprawić wskazaniem kolumn. */
export function describeMatchTask(
  buffer: Buffer,
  broker: BrokerType,
  userId: string,
): LayoutMatchTask | null {
  const task = taskFor(buffer, broker);
  if (!task) return null;
  const aiService = currentAiService();
  return {
    fields: task.missing.map((key) => ({ key, label: task.spec.columns[key].label })),
    columns: task.candidates.map((index) => ({
      index,
      header: task.headers[index].trim(),
      samples: [...new Set(task.rows.map((r) => r[index]?.trim()).filter(Boolean))].slice(
        0,
        SAMPLES,
      ),
    })),
    saved: savedMatch(task, userId),
    aiService,
    aiInput: aiService && buildPatchPrompt(task).user,
  };
}

/** Podpowiedź AI; `null` = plik bez zadania albo odpowiedź nie do użycia. */
export async function suggestMatch(
  buffer: Buffer,
  broker: BrokerType,
): Promise<LayoutMatchSuggestion | null> {
  const task = taskFor(buffer, broker);
  if (!task) return null;
  const { content } = await chatComplete({
    ...buildPatchPrompt(task),
    jsonSchema: PATCH_JSON_SCHEMA,
    schemaName: 'layout_match',
    strictSchema: true,
  });
  const answer = parsePatchAnswer(content);
  if (!answer) return null;
  // Kolumny spoza listy model mógł zmyślić; użytkownik wybierze sam.
  const columns = Object.fromEntries(
    task.missing.map((key) => {
      const index = answer.patch[key];
      return [key, index != null && task.candidates.includes(index) ? index : null];
    }),
  );
  const reasons = Object.fromEntries(
    task.missing.flatMap((key) => (answer.reasons[key] ? [[key, answer.reasons[key]]] : [])),
  );
  return { columns, reasons };
}

// ── Podgląd ──────────────────────────────────────────────────────────────────

interface Parsed {
  transactions: Transaction[];
  operations: CashOperation[];
  skipped: SkippedRow[];
  problems: string[];
  warnings: string[];
}

/** Czyta plik tak samo jak import, ale niczego nie zapisuje. */
async function parsePatched(content: string, fileName: string, pid: string): Promise<Parsed> {
  const buffer = Buffer.from(content, 'utf-8');
  const ctx = (broker: BrokerType) => ({ typeAliases: getApprovedAliasesForBroker(broker) });
  const collect = (
    broker: BrokerType,
    layout: LayoutReport | undefined,
    tx: { data: Transaction[]; skipped: SkippedRow[] } | null,
    ops: {
      data: CashOperation[];
      skipped: SkippedRow[];
      cashFromBalances?: Map<string, number>;
    } | null,
  ): Parsed => {
    const label = BROKER_LABELS[broker];
    const transactions = tx?.data ?? [];
    const operations = ops?.data ?? [];
    const losses = [tx, ops].flatMap((p) => (p && findDataLoss(p)?.problem) || []);
    return {
      transactions,
      operations,
      skipped: [...(tx?.skipped ?? []), ...(ops?.skipped ?? [])],
      problems: layout?.status === 'critical' ? layout.problems : losses,
      warnings: [
        layoutWarning(label, fileName, layout),
        amountGapsWarning(label, fileName, layout),
        balanceWarning(
          label,
          fileName,
          ops?.cashFromBalances,
          computeCashBalances(transactions, operations),
        ),
      ].filter((w) => w !== null),
    };
  };

  const combined = await detectCombinedBroker(buffer, fileName);
  if (combined) {
    const out = await combined.parse(buffer, 'preview', fileName, ctx(combined.id));
    return collect(combined.id, out.layout, out.transactions, out.operations);
  }
  const opsParser = PARSER_REGISTRY.find((p) => p.detectOperations?.(content));
  if (opsParser?.parseOperations) {
    const out = opsParser.parseOperations(content, 'preview', ctx(opsParser.id));
    return collect(opsParser.id, out.layout, null, out);
  }
  const txParser = detectBroker(content);
  if (!txParser) {
    const problems = ['Po dopasowaniu nadal nie rozpoznajemy tego pliku.'];
    return { transactions: [], operations: [], skipped: [], problems, warnings: [] };
  }
  const out = txParser.parse(content, 'preview', ctx(txParser.id));
  if (txParser.needsNameResolution) assignKnownIsins(out.data, pid);
  return collect(txParser.id, out.layout, out, null);
}

/**
 * Ile zapisanych już wierszy plik potwierdza. Porównujemy tylko te z okresu pliku i o tej
 * samej nazwie (papier, opis): Bossa i ING eksportują każdą walutę osobno, więc brak
 * reszty portfela w pliku niczego nie dowodzi.
 */
function countExisting<T extends { date: string; source?: string }>(
  parsed: T[],
  stored: T[],
  nameOf: (row: T) => string,
  keyOf: (row: T) => string,
): { inPeriod: number; matching: number } {
  if (parsed.length === 0) return { inPeriod: 0, matching: 0 };
  const days = parsed.map((r) => r.date.slice(0, 10)).sort();
  const names = new Set(parsed.map(nameOf));
  const { source } = parsed[0];
  const left = new Map<string, number>();
  for (const r of parsed) left.set(keyOf(r), (left.get(keyOf(r)) ?? 0) + 1);

  let inPeriod = 0;
  let matching = 0;
  for (const r of stored) {
    const day = r.date.slice(0, 10);
    if (r.source !== source || day < days[0] || day > days[days.length - 1]) continue;
    if (!names.has(nameOf(r))) continue;
    inPeriod++;
    const n = left.get(keyOf(r)) ?? 0;
    if (n > 0) {
      matching++;
      left.set(keyOf(r), n - 1);
    }
  }
  return { inPeriod, matching };
}

const emptyPreview = (problems: string[]): LayoutMatchPreview => ({
  problems,
  warnings: [],
  transactions: [],
  operations: [],
  transactionCount: 0,
  operationCount: 0,
  skippedCount: 0,
  existing: { inPeriod: 0, matching: 0 },
});

export async function previewMatch(
  file: UploadedFile,
  broker: BrokerType,
  columns: LayoutMatchColumns,
  pid: string,
): Promise<LayoutMatchPreview> {
  const content = decodeCSVBuffer(file.buffer);
  const task = findPatchTask(content, broker);
  if (!task) return emptyPreview(['W tym pliku nie ma kolumn do dopasowania.']);
  const patched = applyPatch(content, task, columns);
  if (!patched.ok) return emptyPreview(patched.problems);

  const parsed = await parsePatched(patched.content, file.originalname, pid);
  const { transactions, operations } = parsed;
  if (parsed.problems.length > 0) return emptyPreview(parsed.problems);
  if (transactions.length + operations.length === 0) {
    return emptyPreview(['Po dopasowaniu nie udało się odczytać żadnego wiersza.']);
  }

  const tx = countExisting(
    transactions,
    getAllTransactions(pid),
    (t) => t.paperName,
    (t) => `${t.date}|${t.side}|${t.quantity}|${t.price}|${t.currency}`,
  );
  const ops = countExisting(
    operations,
    getAllOperations(pid),
    (o) => o.description,
    (o) => `${o.date}|${o.amount}|${o.currency}`,
  );
  const existing = {
    inPeriod: tx.inPeriod + ops.inPeriod,
    matching: tx.matching + ops.matching,
  };
  const warnings = [...parsed.warnings];
  if (existing.inPeriod >= MIN_EXISTING && existing.matching === 0) {
    warnings.unshift(
      `Masz już zapisane wiersze z tego okresu (${existing.inPeriod}), ale żaden nie zgadza się ` +
        'z tym plikiem. Sprawdź, czy kolumny są dobrze wskazane.',
    );
  }
  return {
    problems: [],
    warnings,
    transactions: transactions.slice(0, PREVIEW_ROWS).map((t) => ({
      date: t.date,
      paperName: t.paperName,
      side: t.side,
      quantity: t.quantity,
      price: t.price,
      currency: t.currency,
      commission: t.commission,
      total: t.total,
    })),
    operations: operations.slice(0, PREVIEW_ROWS).map((o) => ({
      date: o.date,
      description: o.description,
      amount: o.amount,
      currency: o.currency,
    })),
    transactionCount: transactions.length,
    operationCount: operations.length,
    skippedCount: parsed.skipped.length,
    existing,
  };
}

// ── Import ───────────────────────────────────────────────────────────────────

type Files = Record<LayoutFileRef['role'], UploadedFile[]>;
type UsedMatch = Pick<LayoutMatchRecord, 'broker' | 'role' | 'columns'>;

export interface PreparedFiles {
  files: Files;
  errors: string[];
  /** Zatwierdzone przez admina nazwy użyte bez pytania użytkownika. */
  warnings: string[];
  /** Dopasowania wskazane przez użytkownika — do zapisania po udanym imporcie. */
  used: UsedMatch[];
}

const namesOf = (task: PatchTask, columns: LayoutMatchColumns): UsedMatch['columns'] =>
  task.missing.map((key) => ({
    key,
    label: task.spec.columns[key].label,
    header: task.headers[columns[key]!].trim(),
  }));

/** Podstawia znane nazwy kolumn przed importem; plik bez dopasowania przechodzi bez zmian. */
export function prepareFiles(
  files: Files,
  broker: BrokerType | undefined,
  matches: LayoutFileMatch[],
): PreparedFiles {
  const errors: string[] = [];
  const warnings: string[] = [];
  const used: UsedMatch[] = [];

  const prepare = (role: LayoutFileRef['role']) => (file: UploadedFile, index: number) => {
    if (!broker) return file;
    const chosen = matches.find((m) => m.role === role && m.index === index);
    const task = taskFor(file.buffer, broker);
    if (!task) {
      if (chosen) errors.push(`Plik "${file.originalname}": nie ma w nim kolumn do dopasowania.`);
      return file;
    }
    const columns = chosen?.columns ?? savedMatch(task);
    if (!columns) return file;
    const patched = applyPatch(decodeCSVBuffer(file.buffer), task, columns);
    if (!patched.ok) {
      // Zatwierdzone dopasowanie, które tu nie pasuje, zostawia plik strażnikowi układu.
      if (chosen) errors.push(`Plik "${file.originalname}": ${patched.problems.join('; ')}.`);
      return file;
    }
    const names = namesOf(task, columns);
    if (chosen) used.push({ broker, role: task.role, columns: names });
    else {
      const list = names.map((n) => `„${n.label}" to teraz „${n.header}"`).join(', ');
      warnings.push(
        `${BROKER_LABELS[broker]} zmienił nazwy kolumn w pliku "${file.originalname}": ${list}. ` +
          'Użyliśmy sprawdzonego dopasowania.',
      );
    }
    return { ...file, buffer: Buffer.from(patched.content, 'utf-8') };
  };

  return {
    files: {
      transactions: files.transactions.map(prepare('transactions')),
      operations: files.operations.map(prepare('operations')),
    },
    errors,
    warnings,
    used,
  };
}

/** Zaznacza zmiany, które użytkownik może naprawić, wskazując kolumny. */
export function markMatchable(result: ImportResult, files: Files): void {
  const refs = (['transactions', 'operations'] as const).flatMap((role) =>
    files[role].map((file, index) => ({ role, index, file })),
  );
  for (const change of result.layoutChanges ?? []) {
    if (change.kind !== 'critical') continue;
    const at = refs.findIndex(
      ({ file }) =>
        file.originalname === change.fileName && taskFor(file.buffer, change.broker) !== null,
    );
    if (at < 0) continue;
    const [{ role, index }] = refs.splice(at, 1);
    change.matchable = { role, index };
  }
}

/** Nigdy nie rzuca — import już się udał. */
export function recordUsedMatches(used: UsedMatch[], userId: string): void {
  for (const match of used) {
    // Nazwa z długim ciągiem cyfr bywa numerem rachunku; takiej nie zapisujemy.
    if (match.columns.some((c) => cleanLabel(c.header) !== c.header)) continue;
    try {
      recordLayoutMatch(match, userId);
    } catch (err) {
      console.error('[layout-match] nie udało się zapisać dopasowania:', err);
    }
  }
}
