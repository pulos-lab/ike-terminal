import Papa from 'papaparse';
import type { BrokerType, LayoutReport } from 'shared';
import {
  contradictsArithmetic,
  matchesName,
  resolveTable,
  type TableSpec,
} from './layout-guard.js';
import { locateTable, type LocatedTable } from './layout-probe.js';
import { isStrictNumber, normalizeForDetect, parseBrokerDate } from './utils.js';

/**
 * Łatka nagłówków — „kolumna X nazywa się teraz Y".
 *
 * Gdy broker zmieni nazwę kolumny, nie piszemy nowego mapowania całego pliku, tylko
 * przywracamy w nagłówku znaną nazwę i uruchamiamy TEN SAM parser. Logika dywidend,
 * splitów i opcji zostaje nietknięta, a wynik ocenia ten sam strażnik układu.
 * Propozycja może pochodzić od AI albo od użytkownika — obie przechodzą te same kontrole.
 */

/** Klucz brakującej kolumny → indeks kolumny w pliku; `null` = nie ma jej w pliku. */
export type HeaderPatch = Record<string, number | null>;

export interface PatchTask {
  broker: BrokerType;
  role: LocatedTable['role'];
  spec: TableSpec<string>;
  delimiter: string;
  headers: string[];
  /** Wiersze danych, bez nagłówka. */
  rows: string[][];
  /** Rozpoznane kolumny: klucz → indeks. */
  known: Record<string, number>;
  /** Brakujące kolumny, bez których import stoi. */
  missing: string[];
  /** Indeksy kolumn o nieznanych nazwach — jedyni kandydaci. */
  candidates: number[];
}

/** `null` = nie ma czego łatać: plik nieznany, układ poprawny albo zmiana innego rodzaju niż nazwa. */
export function findPatchTask(content: string, broker: BrokerType): PatchTask | null {
  const located = locateTable(content, broker);
  if (!located) return null;
  const { role, spec, delimiter } = located;
  const [headers, ...rows] = located.rows;
  const { col } = resolveTable(spec, headers, rows);

  const missing = Object.entries(spec.columns)
    .filter(([key, c]) => {
      if (col[key] >= 0 || c.role === 'variable') return false;
      // Kolumna zależna od brakującej wróci sama, gdy znajdzie się właściciel.
      return !(c.follows && col[c.follows] < 0);
    })
    .map(([key]) => key);

  const used = new Set(Object.values(col));
  const candidates = headers.flatMap((h, i) => {
    if (used.has(i) || matchesName(normalizeForDetect(h ?? ''), spec.ignored)) return [];
    return rows.some((r) => r[i]?.trim()) ? [i] : [];
  });
  if (missing.length === 0 || candidates.length === 0) return null;

  const known = Object.fromEntries(Object.entries(col).filter(([, i]) => i >= 0));
  return { broker, role, spec, delimiter, headers, rows, known, missing, candidates };
}

/** Nazwa, którą rozpozna strażnik („oplata transakcyjna*" → „oplata transakcyjna"). */
const canonicalName = (spec: TableSpec<string>, key: string): string =>
  spec.columns[key].names[0].replace(/\*$/, '');

/**
 * Słowa, które same mówią, że kolumna niesie INNĄ wielkość niż ta, której szukamy.
 * Rachunek nie wykryje daty rozliczenia ani waluty rachunku, a zapisane złe dane widać
 * dopiero w wynikach portfela, więc taką nazwę zawsze musi obejrzeć człowiek od formatu.
 */
const OTHER_MEANING: Array<[RegExp, RegExp]> = [
  [/^date$/, /rozlicz|settl|walut|value date|zlecen|order/],
  [/currency$/i, /rachun|kont[ao]|account|bazow|base/],
  [/^(price|rate|fxRate|exchangeRate)$/, /limit|sredni|average|odniesien|reference|zamknie/],
  [/^commission$/, /stawk|%|procent|percent|rate|podatek|tax/],
  [/^(amount|value|localValue|total)$/, /saldo|balance|podatek|tax/],
];

function namesOtherMeaning(task: PatchTask, key: string, index: number): boolean {
  const name = normalizeForDetect(task.headers[index]);
  return OTHER_MEANING.some(([field, words]) => field.test(key) && words.test(name));
}

/** Udział komórek o złej treści, od którego kolumna na pewno nie jest tą, której szukamy. */
const MAX_BAD_SHARE = 0.1;

/** Czy treść kolumny w ogóle może być datą, walutą, stroną lub liczbą. */
function contentProblem(task: PatchTask, key: string, index: number): string | null {
  const isValid: Array<[RegExp, string, (v: string) => boolean]> = [
    [/currency$/i, 'kodów walut', (v) => /^[A-Z]{3}$/.test(v)],
    [/^date$/, 'dat', (v) => parseBrokerDate(v) !== null],
    [/^side$/, 'oznaczeń kupna i sprzedaży', (v) => !isStrictNumber(v)],
    [
      /^(quantity|shares|price|value|localValue|total|commission|amount)$/,
      'liczb',
      (v) => isStrictNumber(v),
    ],
  ];
  const rule = isValid.find(([re]) => re.test(key));
  if (!rule) return null;
  const cells = task.rows.map((r) => r[index]?.trim() ?? '').filter(Boolean);
  const bad = cells.filter((v) => !rule[2](v)).length;
  if (cells.length > 0 && bad / cells.length <= MAX_BAD_SHARE) return null;
  return `kolumna „${task.headers[index]}" nie zawiera ${rule[1]}`;
}

export type PatchResult =
  | { ok: true; content: string; layout: LayoutReport }
  | { ok: false; problems: string[] };

/**
 * Sprawdza łatkę i zwraca treść pliku ze znanymi nazwami kolumn. Łatka niepełna,
 * wskazująca rozpoznaną kolumnę albo taka, po której strażnik nadal widzi
 * nieznany układ, jest odrzucana w całości.
 */
export function applyPatch(content: string, task: PatchTask, patch: HeaderPatch): PatchResult {
  const problems: string[] = [];
  const taken = new Set<number>();
  const headers = [...task.headers];

  for (const key of Object.keys(patch)) {
    if (!task.missing.includes(key)) problems.push(`nieoczekiwana kolumna „${key}"`);
  }
  for (const key of task.missing) {
    const { label } = task.spec.columns[key];
    const index = patch[key];
    if (index === null || index === undefined) {
      problems.push(`w pliku nie ma kolumny „${label}"`);
      continue;
    }
    if (!task.candidates.includes(index) || taken.has(index)) {
      problems.push(`kolumna wskazana jako „${label}" jest już używana albo nie istnieje`);
      continue;
    }
    const problem = contentProblem(task, key, index);
    if (problem) problems.push(problem);
    if (namesOtherMeaning(task, key, index)) {
      problems.push(`„${headers[index]}" to inna wielkość niż „${label}"`);
    }
    taken.add(index);
    headers[index] = canonicalName(task.spec, key);
  }
  if (problems.length > 0) return { ok: false, problems };

  const { col, layout } = resolveTable(task.spec, headers, task.rows);
  if (layout.status === 'critical') return { ok: false, problems: layout.problems };
  if (contradictsArithmetic(task.spec, col, task.rows, MAX_BAD_SHARE)) {
    return { ok: false, problems: ['ilość, cena i kwoty nie zgadzają się po dopasowaniu kolumn'] };
  }

  const patched = replaceHeaderLine(content, task, headers);
  return patched === null
    ? { ok: false, problems: ['nie udało się odnaleźć wiersza nagłówka'] }
    : { ok: true, content: patched, layout };
}

/** Podmienia samą linię nagłówka; wiersze danych zostają bajt w bajt. */
function replaceHeaderLine(content: string, task: PatchTask, headers: string[]): string | null {
  const wanted = JSON.stringify(task.headers.map((h) => h.trim()));
  const lines = content.split('\n');
  const at = lines.findIndex((line) => {
    const cells = Papa.parse<string[]>(line.trim(), { delimiter: task.delimiter }).data[0] ?? [];
    return JSON.stringify(cells.map((h) => h.trim())) === wanted;
  });
  if (at < 0) return null;
  const eol = lines[at].endsWith('\r') ? '\r' : '';
  lines[at] = Papa.unparse([headers], { delimiter: task.delimiter }) + eol;
  return lines.join('\n');
}
