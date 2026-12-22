import Papa from 'papaparse';
import type { Transaction, SkippedRow, ParseResult } from 'shared';
import { applyIsinAlias, isBondInstrument } from 'shared';
import {
  normalizeForDetect,
  parseNumber,
  computeTotal,
  roundTo2,
  validateTradeFields,
  parseBrokerDate,
  detectColumnShift,
  columnShiftWarning,
  rawRowForWarning,
  normalizeQuantity,
} from './utils.js';
import { emptyLayout, resolveTable, RowEvidence, type TableSpec } from './layout-guard.js';
import type { ParserContext } from './registry.js';
import { unknownSideRow } from './alias-ops.js';

/** Kolejność kluczy = kolejność kolumn w wariancie bez nagłówka. */
const ING_TX_SPEC = {
  broker: 'ING',
  columns: {
    date: { label: 'Data transakcji', names: ['data transakcji'], role: 'critical' },
    orderId: { label: 'Numer zlecenia', names: ['numer zlecenia'], role: 'critical' },
    ticker: { label: 'Papier', names: ['papier'], role: 'critical' },
    side: { label: 'Kierunek', names: ['kierunek'], role: 'critical' },
    quantity: { label: 'Ilość', names: ['ilosc'], role: 'critical' },
    price: { label: 'Kurs', names: ['kurs'], role: 'critical' },
    value: { label: 'Wartość', names: ['wartosc'], role: 'critical' },
    commission: { label: 'Prowizja', names: ['prowizja'], role: 'critical' },
    total: { label: 'Wartość z prowizją', names: ['wartosc z prowizja'], role: 'critical' },
  },
  arithmetic: { value: 'value', exact: (cell) => !isBondInstrument(cell('ticker')) },
} as const satisfies TableSpec<string>;

type IngColumn = keyof typeof ING_TX_SPEC.columns;
const ING_POSITIONS = Object.fromEntries(
  Object.keys(ING_TX_SPEC.columns).map((key, i) => [key, i]),
) as Record<IngColumn, number>;

/**
 * Parse ING Biuro Maklerskie transaction CSV (historiaTransakcji_*.csv).
 *
 * Format: semicolon delimited, Windows-1250 (pre-decoded), 9 kolumn pozycyjnych:
 *   Data transakcji;Numer zlecenia;Papier;Kierunek;Ilość;Kurs;Wartość;Prowizja;Wartość z prowizją
 *
 * Świeże eksporty (2023+) NIE MAJĄ wiersza nagłówka — detekcja i parsowanie idą
 * po kształcie wiersza. Archiwalne eksporty (~2020, sampel public-samples/
 * pl-archiwum-2021/myfund__ING.csv) mają nagłówek ORAZ czas z myślnikami
 * (`09-00-00` zamiast `09:00:00`) — wspieramy obie odmiany.
 *
 * Pułapki formatu (zmierzone na realnym pliku):
 * - Kurs/Wartość: przecinek dziesiętny + NBSP (0xA0) jako separator tysięcy;
 *   Prowizja w TYM SAMYM wierszu ma KROPKĘ dziesiętną. parseNumber radzi sobie
 *   z oboma per pole (ostatni separator = dziesiętny).
 * - Fill częściowy = osobny wiersz z tym samym numerem zlecenia (legalny duplikat
 *   klucza dedupu przy identycznej cenie — dedup zliczeniowy w repo je zachowuje).
 * - Ticker to długi skrót GPW (PKNORLEN, CDPROJEKT) bez ISIN — zapisujemy
 *   pseudo-ISIN (isin = ticker, konwencja mBank); realny ISIN doszywa
 *   import-service joinem po numerze zlecenia z pliku historii finansowej.
 *
 * Waluta: ING wykonuje transakcje WYŁĄCZNIE w PLN (potwierdzone przez posiadacza
 * rachunku; waluty obce to tylko wpływy dywidend/wykupów na subkonta) —
 * currency i paymentCurrency = 'PLN' na sztywno, bez fxRate.
 */

/**
 * Wiersz danych ING: "29-08-2023 14:25:33;843790613;ETFSP500;Kupno;35;190,20;…"
 * Anchory trzymają fałszywe trafienia z daleka: pełny timestamp (DEGIRO ma datę
 * bez czasu), wielocyfrowy numer zlecenia i dosłowny token Kierunku.
 */
const ING_ROW_RE = /^\d{2}-\d{2}-\d{4} \d{2}[:-]\d{2}[:-]\d{2};\d{6,};[^;]+;(?:Kupno|Sprzeda[żz]);/;

/** Liczba kolumn formatu ING. */
const ING_COLUMNS = 9;

/** Ile pierwszych niepustych linii musi pasować do ING_ROW_RE w wariancie bezgłówkowym. */
const DETECT_SAMPLE_LINES = 5;

function isIngHeaderLine(line: string): boolean {
  const cols = line.split(';').map(normalizeForDetect);
  return (
    cols.includes('data transakcji') && cols.includes('numer zlecenia') && cols.includes('kierunek')
  );
}

/**
 * Detect ING transaction CSV — wariant z nagłówkiem (archiwum 2021) po nazwach
 * kolumn, wariant bezgłówkowy (bieżące eksporty) po kształcie pierwszych wierszy.
 */
export function isIngFormat(csvContent: string): boolean {
  const lines = csvContent.split('\n').filter((l) => l.trim() !== '');
  if (lines.length === 0) return false;

  if (isIngHeaderLine(lines[0])) return true;

  const sample = lines.slice(0, DETECT_SAMPLE_LINES);
  return sample.every((line) => ING_ROW_RE.test(line) && line.split(';').length === ING_COLUMNS);
}

export function parseIngTransactions(
  csvContent: string,
  importBatch: string,
  ctx?: ParserContext,
): ParseResult<Transaction> {
  const result = Papa.parse(csvContent.trim(), {
    delimiter: ';',
    header: false,
    skipEmptyLines: true,
  });

  const rows = result.data as string[][];
  const transactions: Transaction[] = [];
  const skipped: SkippedRow[] = [];
  const warnings: string[] = [];
  /** Wiersze, w których „Wartość z prowizją" z pliku ≠ wartość ± prowizja. */
  let filledValues = 0;
  const evidence = new RowEvidence();

  const hasHeader = !!rows[0]?.some((c) => normalizeForDetect(c ?? '') === 'numer zlecenia');
  const { col, layout } = hasHeader
    ? resolveTable(ING_TX_SPEC, rows[0], rows.slice(1))
    : { col: ING_POSITIONS, layout: emptyLayout() };
  let totalMismatches = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rowNum = i + 1;

    // Wiersz nagłówka (archiwalny wariant) — pomijany bez śladu w skipped.
    if (i === 0 && hasHeader) continue;

    if (!row || row.length < ING_COLUMNS) {
      skipped.push({ row: rowNum, reason: 'short_row' });
      continue;
    }

    const at = (key: IngColumn): string => row[col[key]]?.trim() ?? '';
    const dateStr = at('date');
    const orderId = at('orderId');
    const ticker = at('ticker');
    const sideStr = at('side');
    const qtyStr = at('quantity');
    const priceStr = at('price');
    const valueStr = at('value');
    const commissionStr = at('commission');
    const totalStr = at('total');

    // Ochrona przed przesunięciem kolumn — sygnały treści, nie liczba kolumn.
    const shiftProblems = detectColumnShift([
      { label: 'Data transakcji', value: dateStr, kind: 'date' },
      { label: 'Ilość', value: qtyStr, kind: 'number' },
      { label: 'Kurs', value: priceStr, kind: 'number' },
      { label: 'Wartość', value: valueStr, kind: 'number' },
      { label: 'Prowizja', value: commissionStr, kind: 'number' },
      { label: 'Wartość z prowizją', value: totalStr, kind: 'number' },
    ]);
    const isoDate = parseBrokerDate(dateStr);
    evidence.date(dateStr, isoDate);
    if (shiftProblems.length > 0) {
      skipped.push({ row: rowNum, reason: 'column_shift', paperName: ticker });
      warnings.push(columnShiftWarning(rowNum, shiftProblems, rawRowForWarning(row, ';')));
      continue;
    }

    const sideNorm = normalizeForDetect(sideStr);
    const side: 'K' | 'S' | '' = sideNorm === 'kupno' ? 'K' : sideNorm === 'sprzedaz' ? 'S' : '';
    const quantity = parseNumber(qtyStr);
    const price = parseNumber(priceStr);

    const check = validateTradeFields({
      date: dateStr,
      paperName: ticker,
      side,
      quantity,
      price,
    });
    if (!check.ok) {
      skipped.push(
        check.reason === 'invalid_side' && isoDate
          ? unknownSideRow(
              {
                row: rowNum,
                side: sideStr,
                paperName: ticker,
                headers: hasHeader ? rows[0] : undefined,
                cells: row,
                hint: {
                  date: isoDate.slice(0, 10),
                  amount: parseNumber(valueStr) || undefined,
                  currency: 'PLN',
                  symbol: ticker,
                },
              },
              ctx,
            )
          : { row: rowNum, reason: check.reason, paperName: ticker },
      );
      continue;
    }

    if (!isoDate) {
      skipped.push({ row: rowNum, reason: 'invalid_date', paperName: ticker });
      continue;
    }
    // Pusta „Wartość" dawała 0 → total = sama prowizja (zakup prawie za darmo).
    const valueMissing = !valueStr?.trim();
    const value = valueMissing ? roundTo2(quantity * price) : parseNumber(valueStr);
    if (valueMissing) filledValues++;
    const commission = parseNumber(commissionStr);
    // Przeliczamy total z części (wzorzec mBank); kolumnę z pliku traktujemy jako
    // sumę kontrolną — rozjazd sygnalizujemy zbiorczo, ale nie odrzucamy wiersza.
    const total = computeTotal(side as 'K' | 'S', value, commission);
    const fileTotal = parseNumber(totalStr);
    if (fileTotal !== 0 && Math.abs(roundTo2(fileTotal) - total) > 0.01) {
      totalMismatches++;
    }

    evidence.trade({
      quantity,
      price,
      value: isBondInstrument(ticker) ? undefined : value,
      commission,
      total: fileTotal,
      side: side as 'K' | 'S',
      decimalQuantity: /[.,]\d{1,2}$/.test(qtyStr),
    });

    // Pseudo-ISIN = ticker (konwencja mBank); alias PDA→akcje (ZKA1→ZABKA) przed
    // zapisem, żeby obie nogi pozycji zbiegły do jednego papieru.
    const alias = applyIsinAlias(ticker, ticker, isoDate);

    transactions.push({
      date: isoDate,
      paperName: alias.paperName,
      isin: alias.isin,
      quantity: normalizeQuantity(quantity),
      side: side as 'K' | 'S',
      price,
      value,
      commission,
      total,
      currency: 'PLN',
      paymentCurrency: 'PLN',
      source: 'ing',
      importBatch,
      orderId: orderId || undefined,
    });
  }

  if (filledValues > 0) {
    warnings.push(`ING: ${filledValues} transakcji bez „Wartości" — przeliczono z ilości × kursu.`);
  }
  if (totalMismatches > 0) {
    warnings.push(
      `ING: w ${totalMismatches} wierszach „Wartość z prowizją" z pliku różni się od wyliczonej ` +
        `(wartość ± prowizja) o więcej niż 0,01 — zweryfikuj te transakcje w historii.`,
    );
  }

  evidence.applyTo(layout);
  return {
    data: transactions,
    skipped,
    warnings: warnings.length > 0 ? warnings : undefined,
    layout,
  };
}
