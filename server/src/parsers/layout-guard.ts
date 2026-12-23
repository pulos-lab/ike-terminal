import type { LayoutReport, SkipReason, SkippedRow } from 'shared';
import { isStrictNumber, normalizeForDetect, parseNumber, roundTo2 } from './utils.js';

/**
 * Strażnik układu eksportu — jeden kontrakt dla wszystkich brokerów.
 *
 * Problem, który rozwiązuje: broker zmienia nazwę, usuwa albo przestawia kolumnę,
 * parser czyta wtedy pustkę lub cudzą kolumnę, a import kończy się „sukcesem"
 * z błędnymi danymi (brak `waluta` w Bossie = zakup w USD zapisany jako PLN).
 *
 * Parser deklaruje znane kolumny (`TableSpec`), a `resolveTable` zwraca JEDNOCZEŚNIE
 * indeksy do czytania i ocenę układu. Parser nie może więc czytać kolumny, której
 * strażnik nie sprawdził. O zatrzymaniu importu decyduje import-service po
 * `layout.status === 'critical'` — parser mimo to oddaje, co odczytał.
 */

/**
 * - `critical` — bez tej kolumny dane byłyby błędne → brak zatrzymuje import;
 * - `expected` — istnieje znany wariant pliku bez niej, więc sam brak jest OK, ale
 *   brak RAZEM z nieznaną kolumną wygląda na zmianę nazwy → zatrzymuje import;
 * - `variable` — bywa lub nie bywa (np. podatki w Trading 212); brak bez znaczenia.
 */
export type ColumnRole = 'critical' | 'expected' | 'variable';

export interface ColumnSpec {
  /** Nazwa do komunikatu, tak jak widzi ją użytkownik w pliku. */
  label: string;
  /**
   * Akceptowane nazwy po `normalizeForDetect`; '' = kolumna bez nazwy, `abc*` =
   * początek nazwy, `abc ???` = z kodem waluty („Wartość EUR").
   */
  names: readonly string[];
  role: ColumnRole;
  /**
   * Kolumna rozpoznawana po sąsiedzie: musi stać BEZPOŚREDNIO za wskazaną (klucz
   * z tej samej specyfikacji). Dla powtarzalnych i pustych nagłówków: trzy kolumny
   * „Waluta" w mBanku, bezimienna waluta za „Kurs" w DEGIRO.
   */
  follows?: string;
}

export interface TableSpec<K extends string> {
  broker: string;
  columns: Record<K, ColumnSpec>;
  /** Znane kolumny, których parser celowo nie czyta — nie są zgłaszane jako nowe. */
  ignored?: readonly string[];
  arithmetic?: ArithmeticSpec;
}

/**
 * Rachunek, którym wiersz pliku potwierdza znaczenie kolumny o nieznanej nazwie.
 * Korzysta z kluczy `date`, `quantity`, `price` oraz — jeśli parser je deklaruje —
 * `side`, `commission` i `total` (kwota po prowizji).
 */
export interface ArithmeticSpec {
  /** Klucz kolumny równej ilość × cena. */
  value: string;
  /** −1, gdy wartość ma znak przeciwny do ilości (DEGIRO: kupno = ujemna wartość). */
  valueSign?: 1 | -1;
  /** Czy w TYM wierszu wartość musi równać się ilość × cena (jedna waluta, nie obligacja). */
  exact?: (cell: (key: string) => string) => boolean;
}

export interface ResolvedTable<K extends string> {
  /** Indeks kolumny w wierszu; −1 = nie ma jej w pliku. */
  col: Record<K, number>;
  layout: LayoutReport;
}

/** Czy znormalizowany nagłówek pasuje do którejś z zadeklarowanych nazw. */
export function matchesName(header: string, names: readonly string[] = []): boolean {
  return names.some((n) => {
    if (n.endsWith('*')) return header.startsWith(n.slice(0, -1));
    if (n.endsWith('???'))
      return /^[a-z]{3}$/.test(header.slice(n.length - 3)) && header.startsWith(n.slice(0, -3));
    return header === n;
  });
}

const quote = (labels: string[]): string => labels.map((l) => `„${l}"`).join(', ');

export function emptyLayout(headers: string[] = []): LayoutReport {
  return {
    status: 'ok',
    problems: [],
    missing: [],
    extra: [],
    unreadAmounts: [],
    renamed: [],
    amountGaps: [],
    headers,
  };
}

/** Dopisuje powód zatrzymania importu. */
export function markCritical(layout: LayoutReport, problem: string): void {
  layout.status = 'critical';
  layout.problems.push(problem);
}

/**
 * Dopasowuje nagłówek pliku do specyfikacji brokera.
 * `rows` (wiersze danych) służą do sprawdzenia, czy w nieznanej kolumnie są liczby
 * i czy rachunek potwierdza jej znaczenie.
 */
export function resolveTable<K extends string>(
  spec: TableSpec<K>,
  rawHeaders: string[],
  rows: string[][] = [],
): ResolvedTable<K> {
  const table = matchHeaders(spec, rawHeaders, rows);
  if (table.layout.status !== 'critical' || !spec.arithmetic) return table;
  return resolveProvenRename(spec, spec.arithmetic, rawHeaders, rows, table) ?? table;
}

function matchHeaders<K extends string>(
  spec: TableSpec<K>,
  rawHeaders: string[],
  rows: string[][],
): ResolvedTable<K> {
  const headers = rawHeaders.map((h) => normalizeForDetect(h ?? ''));
  const layout = emptyLayout(rawHeaders.map((h) => (h ?? '').replace(/^\uFEFF/, '').trim()));
  const col = {} as Record<K, number>;
  const keys = Object.keys(spec.columns) as K[];
  const used = new Set<number>();

  const ambiguous: string[] = [];
  for (const key of keys) {
    const c = spec.columns[key];
    if (c.follows) continue;
    const hits = headers.flatMap((h, i) => (matchesName(h, c.names) ? [i] : []));
    col[key] = hits[0] ?? -1;
    if (hits.length > 0) used.add(hits[0]);
    const isKnownRepeat = hits.slice(1).every((i) => matchesName(headers[i], spec.ignored));
    if (hits.length > 1 && c.role !== 'variable' && !isKnownRepeat) ambiguous.push(c.label);
  }
  for (const key of keys) {
    const c = spec.columns[key];
    if (!c.follows) continue;
    const owner = col[c.follows as K];
    const idx = owner >= 0 ? owner + 1 : -1;
    const fits =
      idx > 0 && idx < headers.length && !used.has(idx) && matchesName(headers[idx], c.names);
    col[key] = fits ? idx : -1;
    if (fits) used.add(idx);
  }

  const isMissing = (key: K): boolean => {
    if (col[key] >= 0) return false;
    // Brak właściciela zgłaszamy raz, przy właścicielu.
    const owner = spec.columns[key].follows as K | undefined;
    return !(owner && col[owner] < 0);
  };
  const missingWith = (role: ColumnRole) =>
    keys.filter((k) => spec.columns[k].role === role && isMissing(k));

  headers.forEach((h, i) => {
    if (used.has(i) || matchesName(h, spec.ignored)) return;
    const hasAmounts = rows.some((r) => {
      const v = r?.[i]?.trim();
      return !!v && isStrictNumber(v) && parseNumber(v) !== 0;
    });
    if (h === '' && !hasAmounts) return; // separator na końcu wiersza nagłówka
    const label = layout.headers[i] || `kolumna ${i + 1} bez nazwy`;
    layout.extra.push(label);
    if (hasAmounts) layout.unreadAmounts.push(label);
  });
  if (layout.extra.length > 0) layout.status = 'extra';

  const missing = missingWith('critical').map((k) => spec.columns[k].label);
  const renamed = layout.extra.length > 0 ? missingWith('expected') : [];
  layout.missing = [...missing, ...renamed.map((k) => spec.columns[k].label)];

  if (layout.missing.length > 0) {
    const hint = layout.extra.length > 0 ? ` Nowe kolumny w pliku: ${quote(layout.extra)}.` : '';
    markCritical(layout, `brakuje kolumn: ${quote(layout.missing)}.${hint}`);
  }
  if (ambiguous.length > 0) {
    markCritical(layout, `kolumny występują więcej niż raz: ${quote(ambiguous)}.`);
  }
  return { col, layout };
}

// ── Nowa nazwa potwierdzona rachunkiem ───────────────────────────────────────

/** Ile RÓŻNYCH transakcji musi potwierdzić znaczenie kolumny. */
const MIN_PROOFS = 3;
/** Największa niepewność rachunku, przy której wiersz odróżnia wartość od wartości z prowizją. */
const TIGHT_SHARE = 0.0005;

/**
 * Zmiana nazwy JEDNEJ kolumny liczbowej, której znaczenie wynika z rachunku
 * (ilość × cena = wartość, wartość ± prowizja = kwota po prowizji). Sprawdzamy
 * hipotezę „nowa nazwa = brakująca kolumna": po podmianie nagłówek musi być w całości
 * znany, kolumna stać w tym samym miejscu, a rachunek zgadzać się w KAŻDYM wierszu.
 * Waluty, statusu i daty rachunek nie potwierdza, więc ich zmiana zawsze zatrzymuje import.
 */
function resolveProvenRename<K extends string>(
  spec: TableSpec<K>,
  arithmetic: ArithmeticSpec,
  rawHeaders: string[],
  rows: string[][],
  original: ResolvedTable<K>,
): ResolvedTable<K> | null {
  const specs = Object.values(spec.columns) as ColumnSpec[];
  const keys = (Object.keys(spec.columns) as K[]).filter(
    (k) =>
      original.col[k] < 0 &&
      ['quantity', 'price', 'commission', 'total', arithmetic.value].includes(k),
  );
  for (const key of keys) {
    for (let i = 0; i < rawHeaders.length; i++) {
      const header = normalizeForDetect(rawHeaders[i] ?? '');
      const isKnown =
        matchesName(header, spec.ignored) || specs.some((c) => matchesName(header, c.names));
      if (!header || isKnown) continue;

      const table = matchHeaders(
        spec,
        rawHeaders.map((h, j) => (j === i ? spec.columns[key].names[0] : h)),
        rows,
      );
      if (table.layout.status !== 'ok' || !keepsPlace(spec, key, table.col)) continue;
      if (!isProven(arithmetic, key, table.col, rows)) continue;

      const { headers } = original.layout;
      const renamed = [{ from: spec.columns[key].label, to: headers[i] }];
      return { col: table.col, layout: { ...table.layout, status: 'extra', renamed, headers } };
    }
  }
  return null;
}

/** Czy kolumnę poprzedza w pliku ta sama czytana kolumna co w specyfikacji. */
function keepsPlace<K extends string>(spec: TableSpec<K>, key: K, col: Record<K, number>): boolean {
  const present = (Object.keys(spec.columns) as K[]).filter((k) => col[k] >= 0);
  const inFile = [...present].sort((a, b) => col[a] - col[b]);
  return present[present.indexOf(key) - 1] === inFile[inFile.indexOf(key) - 1];
}

function isProven(
  arithmetic: ArithmeticSpec,
  key: string,
  col: Record<string, number>,
  rows: string[][],
): boolean {
  const usesTotal = col.total >= 0;
  const needsProduct = key !== 'commission' && key !== 'total';
  const needsSum = usesTotal && (!needsProduct || key === arithmetic.value);
  if (!needsProduct && !needsSum) return false;

  const proofs = new Set<string>();
  for (const row of rows) {
    const cell = (k: string): string => (col[k] >= 0 ? (row?.[col[k]]?.trim() ?? '') : '');
    const num = (k: string): number => (isStrictNumber(cell(k)) ? parseNumber(cell(k)) : NaN);
    if (!cell('date')) continue; // stopka sum — parser też jej nie księguje

    // NaN nie spełnia żadnego porównania, więc pusta lub tekstowa komórka obala dowód.
    const value = num(arithmetic.value);
    let confirms = value !== 0;
    if (needsProduct) {
      if (arithmetic.exact && !arithmetic.exact(cell)) return false;
      const quantity = num('quantity');
      const price = num('price');
      // Jedyna dopuszczalna różnica to zaokrąglenie ceny do cyfr widocznych w pliku.
      const decimals = /[.,](\d+)$/.exec(cell('price'))?.[1].length ?? 0;
      const tolerance = 0.011 + Math.abs(quantity) * 0.5 * 10 ** -decimals;
      const product = (arithmetic.valueSign ?? 1) * quantity * price;
      if (!(Math.abs(value - product) <= tolerance)) return false;
      if (key === arithmetic.value && !usesTotal) {
        confirms &&= tolerance <= Math.abs(value) * TIGHT_SHARE;
      }
    }
    if (needsSum) {
      const commission = num('commission');
      const sign = { k: 1, s: -1 }[cell('side').charAt(0).toLowerCase()] ?? NaN;
      if (!(Math.abs(num('total') - value - sign * commission) <= 0.011)) return false;
      confirms &&= commission !== 0;
    }
    if (confirms) {
      proofs.add(['quantity', 'price', arithmetic.value, 'commission'].map(cell).join('|'));
    }
  }
  return proofs.size >= MIN_PROOFS;
}

/**
 * Czy rachunek PRZECZY wskazanym kolumnom w wyraźnej części wierszy. Słabsze niż
 * `isProven` (nie wymaga dowodu), ale ostrzejsze niż `RowEvidence`: tu kolumnę ktoś
 * dopiero wskazał, więc drobna, stała różnica („kurs odniesienia" zamiast ceny) też liczy się
 * jako sprzeczność.
 */
export function contradictsArithmetic(
  spec: TableSpec<string>,
  col: Record<string, number>,
  rows: string[][],
  maxShare: number,
): boolean {
  if (!spec.arithmetic) return false;
  const { value: valueKey, valueSign = 1, exact } = spec.arithmetic;
  let checked = 0;
  let conflicts = 0;
  for (const row of rows) {
    const cell = (k: string): string => (col[k] >= 0 ? (row[col[k]]?.trim() ?? '') : '');
    const num = (k: string): number => (isStrictNumber(cell(k)) ? parseNumber(cell(k)) : NaN);
    const value = num(valueKey);
    const quantity = num('quantity');
    const price = num('price');
    if (!cell('date') || !value || !quantity || !price) continue;
    checked++;

    const decimals = /[.,](\d+)$/.exec(cell('price'))?.[1].length ?? 0;
    const tolerance = 0.011 + Math.abs(quantity) * 0.5 * 10 ** -decimals;
    const matches = Math.abs(value - valueSign * quantity * price) <= tolerance;
    const [quoted, settled] = [cell('priceCurrency'), cell('valueCurrency')];
    // Różne waluty, a iloczyn się zgadza = cena jest już przeliczona, a nie w walucie notowania.
    const isConverted = !!quoted && !!settled && quoted !== settled && matches;
    const isWrongProduct = (exact?.(cell) ?? true) && !matches;

    const sign = { k: 1, s: -1 }[cell('side').charAt(0).toLowerCase()];
    const gap = sign && num('total') - value - sign * num('commission');
    const isWrongTotal = !!gap && Math.abs(gap) > 0.011;
    if (isConverted || isWrongProduct || isWrongTotal) conflicts++;
  }
  return checked > 0 && conflicts / checked > maxShare;
}

// ── Kontrola wartości — zmiany, których nagłówek nie pokaże ──────────────────

/** Udział wierszy z niezrozumiałą datą, od którego winny jest format, a nie wiersz. */
const BAD_DATE_SHARE = 0.2;
/** Udział wierszy sprzecznych rachunkowo, od którego winny jest układ, a nie wiersz. */
const BAD_ROW_SHARE = 0.5;

/** Rozjazd ilość × cena z wartością, o którym ostrzegamy (stop dopiero przy 2% w większości wierszy). */
export const AMOUNT_GAP_SHARE = 0.005;

/**
 * Zbiera dowody z wierszy pliku i na końcu dopisuje je do oceny układu. Pojedynczy
 * uszkodzony wiersz nie zatrzymuje importu — robi to dopiero ich wyraźny udział.
 */
export class RowEvidence {
  private dates = 0;
  private badDates = 0;
  private badDateSample = '';
  private trades = 0;
  private contradictions = 0;
  private gaps: LayoutReport['amountGaps'] = [];

  date(raw: string | undefined, parsed: string | null): void {
    if (!raw?.trim()) return; // brak daty obsługuje walidacja pól
    this.dates++;
    if (parsed) return;
    this.badDates++;
    this.badDateSample ||= raw.trim();
  }

  /**
   * `value` podawać tylko wtedy, gdy z definicji równa się ilość × cena (ta sama
   * waluta, nie obligacja — ta jest notowana w % nominału). `total` = kwota po prowizji
   * z pliku, jeśli jest.
   */
  trade(t: {
    quantity: number;
    price: number;
    value?: number;
    commission?: number;
    total?: number;
    side?: 'K' | 'S';
    /** Zapis ilości w pliku ma część dziesiętną, choć ten broker podaje sztuki całkowite. */
    decimalQuantity?: boolean;
    /** Numer wiersza i waluta kwot — do ostrzeżenia o rozjeździe. */
    row: number;
    currency: string;
  }): void {
    this.trades++;
    // Wartość bywa liczona z niezaokrąglonego kursu, więc ma luźniejszy próg niż suma.
    const off = (a: number, b: number, share: number) =>
      Math.abs(a - b) > Math.max(0.05, Math.abs(b) * share);
    // Iloczyn nie zdradzi zamiany ilości z ceną — zdradza ją ułamkowa liczba sztuk
    // przy całkowitej cenie.
    const swapped =
      t.decimalQuantity ?? (!Number.isInteger(t.quantity) && Number.isInteger(t.price));
    const badValue = !!t.value && off(t.value, t.quantity * t.price, 0.02);
    const signed = t.side === 'S' ? -1 : 1;
    const badTotal =
      !!t.value &&
      !!t.total &&
      !!t.side &&
      off(t.total, t.value + signed * (t.commission ?? 0), 0.0001);
    if (swapped || badValue || badTotal) this.contradictions++;

    const expectedTotal = (t.value ?? 0) + signed * (t.commission ?? 0);
    if (t.value && off(t.value, t.quantity * t.price, AMOUNT_GAP_SHARE)) {
      this.amountGap(t.row, t.value - t.quantity * t.price, t.currency);
    } else if (badTotal) {
      this.amountGap(t.row, t.total! - expectedTotal, t.currency);
    }
  }

  /** Kwota z pliku różni się od zaksięgowanej, ale samo to nie zatrzymuje importu. */
  amountGap(row: number, gap: number, currency: string): void {
    this.gaps.push({ row, gap: roundTo2(gap), currency });
  }

  applyTo(layout: LayoutReport): void {
    layout.amountGaps = this.gaps;
    if (this.badDates > 0 && this.badDates / this.dates > BAD_DATE_SHARE) {
      markCritical(
        layout,
        `nieznany format daty („${this.badDateSample}") w ${this.badDates} z ${this.dates} wierszy.`,
      );
    }
    if (this.contradictions > 0 && this.contradictions / this.trades > BAD_ROW_SHARE) {
      markCritical(
        layout,
        `ilość, cena, wartość i prowizja nie zgadzają się ze sobą w ${this.contradictions} ` +
          `z ${this.trades} transakcji — prawdopodobnie kolumny zmieniły znaczenie.`,
      );
    }
  }
}

// ── Komunikaty ───────────────────────────────────────────────────────────────

/** Błąd importu dla układu krytycznego albo `null`, gdy import może iść dalej. */
export function layoutError(
  broker: string,
  fileName: string,
  layout: LayoutReport | undefined,
): string | null {
  if (layout?.status !== 'critical') return null;
  return (
    `Plik "${fileName}": układ eksportu ${broker} różni się od znanego — ` +
    `${layout.problems.join(' ')} Import zatrzymany, nic nie zostało zapisane.`
  );
}

/** Ostrzeżenie o nowych nazwach oraz o kolumnach z liczbami, których parser nie czyta. */
export function layoutWarning(
  broker: string,
  fileName: string,
  layout: LayoutReport | undefined,
): string | null {
  if (!layout) return null;
  const notes = layout.renamed.map(
    ({ from, to }) =>
      `kolumna „${from}" nazywa się teraz „${to}". Kwoty zgadzają się we wszystkich ` +
      `transakcjach, więc dane zaimportowano.`,
  );
  if (layout.unreadAmounts.length > 0) {
    notes.push(
      `nowe kolumny z kwotami, których aplikacja jeszcze nie czyta: ` +
        `${quote(layout.unreadAmounts)}. Pozostałe dane zaimportowano — sprawdź, czy nie ` +
        `brakuje opłat lub podatków.`,
    );
  }
  return notes.length > 0 ? `${broker}, plik "${fileName}": ${notes.join(' ')}` : null;
}

// ── Utrata wierszy ───────────────────────────────────────────────────────────

/**
 * Powody, przez które wiersz pliku przepada. Celowe pominięcia (duplikat, stopka,
 * anulowane zlecenie, rozliczenie) i wiersze w skrzynce „Do wyjaśnienia" stratą nie są.
 */
const LOSS_LABELS: Partial<Record<SkipReason, string>> = {
  missing_date: 'brak daty',
  missing_isin: 'brak ISIN',
  missing_name: 'brak nazwy papieru',
  missing_currency: 'brak waluty',
  missing_description: 'brak opisu',
  invalid_date: 'nieznany zapis daty',
  invalid_quantity: 'nieprawidłowa ilość',
  invalid_price: 'nieprawidłowa cena',
  invalid_fx_rate: 'nieprawidłowy kurs wymiany',
  fx_currency_mismatch: 'waluta niezgodna z kontem',
  short_row: 'za mało kolumn',
  column_shift: 'wartości w złych kolumnach',
};

const MAX_LOSS_SHARE = 0.1;
/** Nieznany rodzaj trafia do skrzynki, ale gdy to duża część pliku, broker zmienił zapis. */
const MAX_UNKNOWN_SIDE_SHARE = 0.3;
const MIN_LOST_ROWS = 3;

/**
 * Zbyt duża część pliku przepadła → co i ile, albo `null`. Import części historii
 * kończył się dotąd „sukcesem", a brak widać było dopiero w pozycjach.
 */
export function findDataLoss(parsed: {
  data: unknown[];
  skipped: SkippedRow[];
}): { problem: string } | null {
  const lost = new Map<string, number>();
  let lostRows = 0;
  let unknownSides = 0;
  let inInbox = 0;
  for (const s of parsed.skipped) {
    const label = LOSS_LABELS[s.reason];
    if (label) {
      lost.set(label, (lost.get(label) ?? 0) + 1);
      lostRows++;
    } else if (s.reason === 'invalid_side') unknownSides++;
    else if (s.raw) inInbox++;
  }
  const total = parsed.data.length + lostRows + unknownSides + inInbox;
  const tooMany = (n: number, share: number) => n >= MIN_LOST_ROWS && n / total > share;

  if (tooMany(unknownSides, MAX_UNKNOWN_SIDE_SHARE)) {
    lost.set('ani kupno, ani sprzedaż', unknownSides);
    lostRows += unknownSides;
  } else if (!tooMany(lostRows, MAX_LOSS_SHARE)) return null;

  const reasons = [...lost].sort((a, b) => b[1] - a[1]).map(([label, n]) => `${label}: ${n}`);
  return {
    problem: `nie udało się odczytać ${lostRows} z ${total} wierszy (${reasons.join(', ')}).`,
  };
}

export function dataLossError(
  broker: string,
  fileName: string,
  parsed: { data: unknown[]; skipped: SkippedRow[] },
): string | null {
  const loss = findDataLoss(parsed);
  if (!loss) return null;
  return `Plik "${fileName}" (${broker}): ${loss.problem} Import zatrzymany, nic nie zostało zapisane.`;
}
