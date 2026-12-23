import { currencyBucket } from 'shared';
import Papa from 'papaparse';
import type { Transaction, ParseResult, SkippedRow } from 'shared';
import {
  normalizeForDetect,
  parseNumber,
  roundTo2,
  validateTradeFields,
  parseBrokerDate,
  detectColumnShift,
  columnShiftWarning,
  rawRowForWarning,
} from './utils.js';
import { resolveTable, RowEvidence, type TableSpec } from './layout-guard.js';

/**
 * Parse DEGIRO Transactions CSV.
 *
 * Supports two format variants:
 *
 * OLD format (19 columns, ~2021):
 *   Data,Czas,Produkt,ISIN,Giełda referenc,Miejsce wykonania,Liczba,Kurs,,
 *   Wartość lokalna,,Wartość,,Kurs wymian,Opłata transakcyjna,,Razem,,
 *   Identyfikator zlecenia
 *
 * NEW format (17-18 columns, ~2022+):
 *   Data,Czas,Produkt,ISIN,Giełda referencyjna,Miejsce wykonania,Liczba,Kurs,,
 *   Wartość lokalna,,Wartość EUR,Kurs wymiany,Opłaty AutoFX,
 *   Opłata transakcyjna DEGIRO i/lub opłata stron,Razem EUR,
 *   Identyfikator zlecenia,
 *
 * Kolumny czytamy po NAZWACH (`DEGIRO_TX_SPEC`); pozycje poniżej tylko dla orientacji:
 *   0  Data                    - date DD-MM-YYYY
 *   1  Czas                    - time HH:MM
 *   2  Produkt                 - product name
 *   3  ISIN                    - ISIN
 *   4  Giełda referenc(yjna)   - reference exchange
 *   5  Miejsce wykonania       - execution venue
 *   6  Liczba                  - quantity (negative=sell, positive=buy)
 *   7  Kurs                    - price per share
 *   8  (currency)              - currency of price
 *   9  Wartość lokalna         - local value (qty * price)
 *  10  (currency)              - currency of local value
 *
 * Fee column differs:
 *   OLD: col[14] = Opłata transakcyjna (value), col[15] = currency
 *   NEW: dynamically found by header name containing "opłata transakcyjna"
 *
 * Side detection:
 *   - Liczba > 0 → BUY (K)
 *   - Liczba < 0 → SELL (S) (includes short sells)
 */

export const DEGIRO_TX_SPEC = {
  broker: 'DEGIRO',
  columns: {
    date: { label: 'Data', names: ['data'], role: 'critical' },
    time: { label: 'Czas', names: ['czas'], role: 'critical' },
    product: { label: 'Produkt', names: ['produkt'], role: 'critical' },
    isin: { label: 'ISIN', names: ['isin'], role: 'critical' },
    quantity: { label: 'Liczba', names: ['liczba'], role: 'critical' },
    price: { label: 'Kurs', names: ['kurs'], role: 'critical' },
    priceCurrency: {
      label: 'waluta (za Kurs)',
      names: [''],
      role: 'critical',
      follows: 'price',
    },
    localValue: { label: 'Wartość lokalna', names: ['wartosc lokalna'], role: 'critical' },
    // Stary format ucina nagłówek do „Kurs wymian".
    fxRate: {
      label: 'Kurs wymiany',
      names: ['kurs wymiany', 'kurs wymian', 'exchange rate'],
      role: 'critical',
    },
    // Opłatę księgujemy z Account.csv — tu służy tylko do wykrycia przesunięcia kolumn.
    fee: { label: 'Opłata transakcyjna', names: ['oplata transakcyjna*'], role: 'variable' },
  },
  // Znak jest częścią dowodu: strona transakcji wynika ze znaku „Liczby".
  arithmetic: { value: 'localValue', valueSign: -1 },
  ignored: [
    'gielda referenc*',
    'miejsce wykonania',
    'wartosc', // stary format: „Wartość" + osobna kolumna waluty
    'wartosc ???', // nowy format: „Wartość EUR"
    'oplaty autofx',
    'razem',
    'razem ???',
    'identyfikator zlece*',
  ],
} as const satisfies TableSpec<string>;

export function parseDegiroTransactions(
  csvContent: string,
  importBatch: string,
): ParseResult<Transaction> {
  const result = Papa.parse(csvContent.trim(), {
    delimiter: ',',
    header: false,
    skipEmptyLines: true,
  });

  const rows = result.data as string[][];
  if (rows.length < 2) return { data: [], skipped: [] };

  const header = rows[0];
  const { col, layout } = resolveTable(DEGIRO_TX_SPEC, header, rows.slice(1));
  if (col.date < 0 || col.product < 0 || col.isin < 0) return { data: [], skipped: [], layout };
  // W starym formacie kurs zostaje nieczytany (jak dotąd) — jego konwencji nie potwierdza
  // żadna próbka, a dopisanie zmieniłoby już zaimportowaną historię.
  const readsFxRate = normalizeForDetect(header[col.fxRate] ?? '') !== 'kurs wymian';

  const transactions: Transaction[] = [];
  const skipped: SkippedRow[] = [];
  const warnings: string[] = [];
  const evidence = new RowEvidence();
  let blankCurrency = 0;

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const rowNum = i + 1; // 1-based
    const product = row ? row[col.product]?.trim() : undefined;

    if (!row || row.length < 14) {
      skipped.push({ row: rowNum, reason: 'short_row', paperName: product });
      continue;
    }

    const dateStr = row[col.date]?.trim();
    const timeStr = row[col.time]?.trim();
    const isin = row[col.isin]?.trim();
    const liczba = parseNumber(row[col.quantity]);
    const price = parseNumber(row[col.price]);
    const priceCurrency = row[col.priceCurrency]?.trim();
    const localValue = parseNumber(row[col.localValue]);
    const fxRateRaw = readsFxRate ? parseNumber(row[col.fxRate]) : 0;

    // Ochrona przed cichym przesunięciem kolumn — dodatkowy przecinek
    // w polu przesuwa WSZYSTKIE dalsze wartości. Sygnały
    // treści (liczba w kolumnie waluty, tekst w liczbowej), nie liczba kolumn.
    const shiftProblems = detectColumnShift([
      { label: 'Data', value: dateStr, kind: 'date' },
      { label: 'Liczba', value: row[col.quantity], kind: 'number' },
      { label: 'Kurs', value: row[col.price], kind: 'number' },
      { label: 'waluta kursu', value: priceCurrency, kind: 'currency' },
      { label: 'Wartość lokalna', value: row[col.localValue], kind: 'number' },
      { label: 'Opłata transakcyjna', value: row[col.fee], kind: 'number' },
      ...(readsFxRate
        ? [{ label: 'Kurs wymiany', value: row[col.fxRate], kind: 'number' as const }]
        : []),
    ]);
    const isoDate = parseBrokerDate(dateStr, timeStr);
    evidence.date(dateStr, isoDate);
    if (shiftProblems.length > 0) {
      skipped.push({ row: rowNum, reason: 'column_shift', paperName: product || undefined });
      warnings.push(columnShiftWarning(rowNum, shiftProblems, rawRowForWarning(row, ',')));
      continue;
    }

    // Wspólna walidacja pól (utils.validateTradeFields). Strona (K/S) wynika ze znaku
    // Liczby, więc walidujemy |Liczba| zamiast side; cena sprawdzana niżej, bo
    // price === 0 może oznaczać corporate action, nie błędny wiersz.
    const check = validateTradeFields({
      date: dateStr,
      paperName: product,
      isin,
      quantity: Math.abs(liczba),
    });
    if (!check.ok) {
      skipped.push({ row: rowNum, reason: check.reason, paperName: product || undefined });
      continue;
    }

    if (!isoDate) {
      skipped.push({ row: rowNum, reason: 'invalid_date', paperName: product || undefined });
      continue;
    }

    // Skip corporate actions (e.g. SPAC mergers) where price is 0
    if (price === 0 && localValue !== 0) {
      skipped.push({ row: rowNum, reason: 'corporate_action', paperName: product });
      continue;
    }

    // Determine side from sign of Liczba
    const side: 'K' | 'S' = liczba > 0 ? 'K' : 'S';
    const quantity = Math.abs(liczba); // keep fractional shares
    const absPrice = Math.abs(price);

    if (absPrice <= 0) {
      skipped.push({ row: rowNum, reason: 'invalid_price', paperName: product });
      continue;
    }

    evidence.trade({
      quantity,
      price: absPrice,
      value: Math.abs(localValue),
      row: rowNum,
      currency: priceCurrency || 'EUR',
    });
    if (!priceCurrency) blankCurrency++;

    // Use the trade currency (from the price column), not the account EUR
    const currency = normalizeCurrency(priceCurrency || 'EUR');
    const isGbx = (priceCurrency || '').toUpperCase().trim() === 'GBX';

    // GBX prices are in pence — convert to GBP (÷100) for consistent cash balances.
    // Cena per-share zostaje w pełnej precyzji — zaokrąglenie jej przed mnożeniem
    // przenosiłoby błąd na value/total (np. 1234.5 GBX × 1000 szt. → £5 różnicy);
    // zaokrąglamy dopiero kwotę wynikową.
    const effectivePrice = isGbx ? absPrice / 100 : absPrice;
    const value = roundTo2(quantity * effectivePrice);

    // DEGIRO charges commission separately in EUR (via "DEGIRO Opłata Transakcyjna"
    // entries in Account.csv), NOT in the trade currency. Setting commission=0 here
    // prevents double-counting; the EUR fee is imported as a fee operation instead.
    const commission = 0;

    // Total = value only (commission is tracked separately in EUR)
    const total = value;

    transactions.push({
      date: isoDate,
      paperName: product!, // zwalidowane w validateTradeFields wyżej
      isin,
      quantity,
      side,
      price: effectivePrice,
      value,
      commission,
      total,
      currency, // quote — z kolumny 8 (priceCurrency)
      paymentCurrency: 'EUR', // default — DEGIRO base account EUR; faktyczna waluta
      // rozliczenia wyliczana post-insert przez
      // reconcilePaymentCurrencies() (symulacja salda walut).
      // Z wyłączonym auto-FX user może trzymać PLN/USD i płacić
      // bezpośrednio z salda danej waluty.
      // "Kurs wymiany" DEGIRO to quote-per-payment (np. 4.3127 PLN za 1 EUR) — odwrotność
      // kanonicznej konwencji fxRate (1 quote = fxRate × payment, patrz Transaction.fxRate).
      // Dla GBX kolumna jest w pensach za EUR (np. 87.04), a price/value konwertujemy do GBP,
      // więc kurs odwracamy z mnożnikiem ×100 (EUR za GBP), żeby total × fxRate = kwota EUR.
      fxRate: fxRateRaw > 0 ? (isGbx ? 100 : 1) / fxRateRaw : undefined,
      source: 'degiro',
      importBatch,
    });
  }

  if (blankCurrency > 0) {
    warnings.push(
      `DEGIRO: ${blankCurrency} transakcji bez podanej waluty — przyjęto EUR. Sprawdź je w historii.`,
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

/**
 * Detect if CSV content looks like DEGIRO Transactions format.
 * Supports both old and new header variants.
 */
export function isDegiroFormat(csvContent: string): boolean {
  const firstLine = csvContent.split('\n')[0] || '';
  const lower = normalizeForDetect(firstLine);
  // Must have DEGIRO-specific columns
  if (!lower.includes('produkt') || !lower.includes('isin')) return false;
  // Old format: "kurs wymian" (abbreviated), new format: "kurs wymiany" or "opłaty autofx"
  return lower.includes('kurs wymian') || lower.includes('oplaty autofx');
}

/**
 * Normalize currency codes.
 * GBX (pence) → GBP, NO → NOK.
 */
function normalizeCurrency(currency: string): string {
  const upper = currencyBucket(currency);
  if (upper === 'NO') return 'NOK';
  return upper || 'EUR';
}
