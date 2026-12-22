import Papa from 'papaparse';
import type { AliasedRow, CashOperation, ParseResult, SkippedRow } from 'shared';
import {
  normalizeForDetect,
  parseNumber,
  roundTo2,
  parseBrokerDate,
  detectColumnShift,
  columnShiftWarning,
  rawRowForWarning,
  netDividendAmount,
} from './utils.js';
import { resolveTable, RowEvidence, type TableSpec } from './layout-guard.js';
import type { ParserContext } from './registry.js';
import { routeUnknownOperation } from './alias-ops.js';
import { CashTally, changeFromRunningBalance } from './balance-check.js';

/** Nagłówek „Zmiana" stoi nad WALUTĄ, a kwota jest w bezimiennej kolumnie za nim (tak samo Saldo). */
export const DEGIRO_OPS_SPEC = {
  broker: 'DEGIRO',
  columns: {
    // Pierwsza „Data" = data operacji; druga (po czasie) = data waluty, nieczytana.
    date: { label: 'Data', names: ['data'], role: 'critical' },
    time: { label: 'Czas (za Data)', names: ['czas'], role: 'critical', follows: 'date' },
    product: { label: 'Produkt', names: ['produkt'], role: 'critical' },
    isin: { label: 'ISIN', names: ['isin'], role: 'critical' },
    description: { label: 'Opis', names: ['opis'], role: 'critical' },
    rate: { label: 'Kurs', names: ['kurs'], role: 'critical' },
    currency: { label: 'Zmiana', names: ['zmiana'], role: 'critical' },
    amount: { label: 'kwota (za Zmiana)', names: [''], role: 'critical', follows: 'currency' },
    balanceCurrency: { label: 'Saldo', names: ['saldo'], role: 'variable' },
    balance: {
      label: 'kwota (za Saldo)',
      names: [''],
      role: 'variable',
      follows: 'balanceCurrency',
    },
    orderId: {
      label: 'Identyfikator zlecenia',
      names: ['identyfikator zlece*'],
      role: 'critical',
    },
  },
  ignored: ['data'],
} as const satisfies TableSpec<string>;

/**
 * Parse DEGIRO Account CSV (cash operations).
 *
 * Format: comma-delimited, UTF-8 encoding, Polish locale.
 *
 * Headers:
 *   Data,Czas,Data,Produkt,ISIN,Opis,Kurs,Zmiana,(currency),Saldo,(currency),Identyfikator zlecenia
 *
 * Column layout (0-indexed):
 *   0  Data                    - transaction date DD-MM-YYYY
 *   1  Czas                    - time HH:MM
 *   2  Data                    - value date DD-MM-YYYY
 *   3  Produkt                 - product name or currency pair (e.g. "EUR/PLN")
 *   4  ISIN                    - ISIN code (for dividend rows)
 *   5  Opis                    - operation description
 *   6  Kurs                    - exchange rate (for FX operations)
 *   7  Zmiana                  - currency of change
 *   8  (unnamed)               - amount change (comma decimal)
 *   9  (currency)              - currency of balance
 *  10  Saldo                   - balance after operation
 *  11  Identyfikator zlecenia  - order ID (present for trade-related FX)
 *
 * Supported operations:
 *   - Dywidenda + Podatek Dywidendowy → paired into single dividend (net amount)
 *   - Depozyt / Depozyt Trustly / Sofort → deposit
 *   - Wypłata → withdrawal
 *   - FX Credit + FX Withdrawal → paired into fx_exchange (all rows, including trade-linked)
 *
 * Wiersze spoza wszystkich list trafiają do skrzynki "Do wyjaśnienia"
 * (unknown_operation_type + raw) — NIE są księgowane, bo Account.csv zawiera
 * też wiersze czysto informacyjne, które zepsułyby saldo. Wyjątek: znana
 * wewnętrzna księgowość DEGIRO (INTERNAL_ROW_PATTERNS) pomijana bez śladu.
 */

/** Opisy podatków transakcyjnych — konsumuje je parseDegiroTransactionTaxes
 * (doliczane do prowizji transakcji), więc pass operacji ma je uznać za
 * obsłużone, a nie zgłaszać jako nieznane. */
const TRANSACTION_TAX_DESCRIPTIONS = [
  'Francuski podatek od transakcji',
  'London/Dublin Stamp Duty',
  'Hong Kong Stamp Duty',
];

/** Wiersze Account.csv celowo pomijane BEZ śladu — obsłużone gdzie indziej albo
 * czysto wewnętrzna księgowość DEGIRO (zweryfikowane na realnych eksportach,
 * ~400 wierszy na plik — jako tickety zalałyby skrzynkę, jako skipy listę
 * ostrzeżeń):
 *  - nogi gotówkowe transakcji („Kupno 4 11 Bit Studios SA@451 PLN (ISIN)") —
 *    transakcje wchodzą z Transactions.csv, zaksięgowanie nogi = podwójny koszt;
 *  - nogi FUZJI — para Kupno+Sprzedaż po tej samej cenie, netto 0;
 *  - fundusz gotówkowy (konwersje jednostek, zmiana ceny) — informacyjne;
 *  - „Degiro Cash Sweep Transfer" — przelew DEGIRO↔FLATEX BANKACCOUNT, obie
 *    kieszenie to w aplikacji jedna pula gotówki;
 *  - „Processed Flatex Withdrawal" — para rezerwacja+rewers (netto 0) obok
 *    księgowanej „flatex Withdrawal". */
const INTERNAL_ROW_PATTERNS: RegExp[] = [
  /^(?:Kupno|Sprzedaż)\s+\d/,
  /^FUZJA:/,
  /^Konwersja funduszu gotówkowego/,
  /^Zmiana ceny funduszu gotówkowego/,
  /^Degiro Cash Sweep Transfer$/,
  /^Processed Flatex Withdrawal$/,
];

const CASH_SWEEP_RE = /^Degiro Cash Sweep Transfer$/;

const normalizeRowCurrency = (currency: string) => (currency === 'NO' ? 'NOK' : currency);

interface AccountRow {
  rowNum: number;
  date: string; // DD-MM-YYYY
  time: string; // HH:MM
  isoDate: string;
  product: string;
  isin: string;
  description: string;
  rate: number; // Kurs
  amount: number; // Zmiana
  currency: string;
  orderId: string;
}

export function parseDegiroOperations(
  csvContent: string,
  importBatch: string,
  ctx?: ParserContext,
): ParseResult<CashOperation> {
  const result = Papa.parse(csvContent.trim(), {
    delimiter: ',',
    header: false,
    skipEmptyLines: true,
  });

  const rows = result.data as string[][];
  if (rows.length < 2) return { data: [], skipped: [] };

  const header = rows[0];
  const { col, layout } = resolveTable(DEGIRO_OPS_SPEC, header, rows.slice(1));
  if (col.date < 0 || col.description < 0) return { data: [], skipped: [], layout };
  const evidence = new RowEvidence();

  // Parse all rows into structured format
  const parsed: AccountRow[] = [];
  const skipped: SkippedRow[] = [];
  const aliased: AliasedRow[] = [];
  const warnings: string[] = [];
  // Surowe komórki per wiersz — potrzebne dla skrzynki "Do wyjaśnienia".
  const rawCells = new Map<number, string[]>();

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const rowNum = i + 1;

    if (!row || row.length < 8) {
      skipped.push({ row: rowNum, reason: 'short_row' });
      continue;
    }

    const dateStr = row[col.date]?.trim();
    const time = row[col.time]?.trim() || '00:00';
    const product = row[col.product]?.trim() || '';
    const isin = row[col.isin]?.trim() || '';
    const description = row[col.description]?.trim() || '';
    const rate = parseNumber(row[col.rate]);
    const currency = row[col.currency]?.trim() || '';
    const amount = parseNumber(row[col.amount]);
    const orderId = row[col.orderId]?.trim() || '';

    if (!dateStr) {
      // DEGIRO łamie długi opis na dwa wiersze — drugi ma tylko resztę tekstu.
      const reason = row[col.amount]?.trim() ? 'missing_date' : 'continuation_row';
      skipped.push({ row: rowNum, reason });
      continue;
    }
    if (!description) {
      skipped.push({ row: rowNum, reason: 'missing_description' });
      continue;
    }

    // Ochrona przed cichym przesunięciem kolumn — dodatkowy
    // przecinek w polu (np. w opisie) przesuwa Zmianę do złych kolumn.
    // Sygnały treści, nie liczba kolumn; sprawdzamy WYŁĄCZNIE kolumny, które
    // parser konsumuje — kolumny Saldo po prawej mają warianty layoutu
    // między eksportami i nie wpływają na wynik importu.
    const shiftProblems = detectColumnShift([
      { label: 'Data', value: dateStr, kind: 'date' },
      { label: 'Kurs', value: row[col.rate], kind: 'number' },
      { label: 'waluta zmiany', value: row[col.currency], kind: 'currency' },
      { label: 'Zmiana', value: row[col.amount], kind: 'number' },
    ]);
    const isoDate = parseBrokerDate(dateStr, time);
    evidence.date(dateStr, isoDate);
    if (shiftProblems.length > 0) {
      skipped.push({ row: rowNum, reason: 'column_shift', paperName: description });
      warnings.push(columnShiftWarning(rowNum, shiftProblems, rawRowForWarning(row, ',')));
      continue;
    }

    if (!isoDate) {
      skipped.push({ row: rowNum, reason: 'invalid_date', paperName: description });
      continue;
    }

    const normalizedCurrency = normalizeRowCurrency(currency);
    rawCells.set(rowNum, row);
    parsed.push({
      rowNum,
      date: dateStr,
      time,
      isoDate,
      product,
      isin,
      description,
      rate,
      amount,
      currency: normalizedCurrency,
      orderId,
    });
  }

  const operations: CashOperation[] = [];

  // Wiersze pochłonięte przez którąkolwiek z list poniżej — reszta trafia do
  // catch-alla na końcu (wcześniej znikała bez śladu: bez skipped, bez warningu).
  const consumed = new Set<number>();
  const take = (pred: (r: AccountRow) => boolean): AccountRow[] => {
    const hits = parsed.filter(pred);
    for (const r of hits) consumed.add(r.rowNum);
    return hits;
  };

  // ── Dividends: pair gross + tax by ISIN + date + time ──
  // Każdy wiersz podatku może być sparowany TYLKO RAZ — dwie dywidendy tego
  // samego ISIN-u o tym samym timestampie (np. częściowe księgowania) nie mogą
  // odjąć tego samego podatku dwukrotnie.
  const dividendRows = take((r) => r.description === 'Dywidenda');
  const taxRows = take((r) => r.description === 'Podatek Dywidendowy');
  const usedTaxRows = new Set<number>();

  for (const div of dividendRows) {
    const tax = taxRows.find(
      (t) =>
        t.isin === div.isin &&
        t.date === div.date &&
        t.time === div.time &&
        !usedTaxRows.has(t.rowNum),
    );
    if (tax) usedTaxRows.add(tax.rowNum);
    // Ze znakiem: ujemna „Dywidenda" to korekta wcześniejszej wypłaty, dodatni
    // „Podatek Dywidendowy" to zwrot — abs() zamieniał je w dochód/koszt.
    const { net: netAmount, taxPct } = netDividendAmount(div.amount, tax?.amount);
    if (div.amount < 0) {
      warnings.push(
        `DEGIRO: ujemna dywidenda ${div.product} ${div.date} (${div.amount} ${div.currency}) — ` +
          `korekta wcześniejszej wypłaty, zaimportowano ze znakiem ujemnym`,
      );
    }
    const descParts = [div.product];
    if (taxPct > 0) descParts.push(`(podatek ${taxPct}%)`);

    operations.push({
      date: div.isoDate,
      operationType: 'dividend',
      description: descParts.join(' '),
      amount: netAmount,
      currency: div.currency,
      ticker: div.product || undefined,
      source: 'degiro',
      importBatch,
    });
  }

  // ── Unmatched dividend tax: standalone correction (wzorzec IBKR) ──
  // Podatek bez dywidendy o tym samym ISIN+timestampie (np. korekta WHT
  // z poprzedniego okresu) wcześniej znikał bez śladu i saldo dryfowało.
  for (const tax of taxRows) {
    if (usedTaxRows.has(tax.rowNum)) continue;
    if (tax.amount === 0) {
      skipped.push({ row: tax.rowNum, reason: 'zero_amount', paperName: tax.description });
      continue;
    }
    warnings.push(
      `DEGIRO: Podatek Dywidendowy ${tax.product} ${tax.date} bez pasującej dywidendy w pliku — ` +
        `zaimportowano jako samodzielną korektę`,
    );
    operations.push({
      date: tax.isoDate,
      operationType: 'dividend',
      description: `${tax.product} — korekta podatku od dywidendy`,
      amount: tax.amount, // ujemna kwota wprost z CSV
      currency: tax.currency,
      ticker: tax.product || undefined,
      source: 'degiro',
      importBatch,
    });
  }

  // ── Deposits ──
  const depositRows = take((r) => r.description.startsWith('Depozyt'));
  for (const dep of depositRows) {
    if (dep.amount === 0) {
      skipped.push({ row: dep.rowNum, reason: 'zero_amount', paperName: dep.description });
      continue;
    }

    operations.push({
      date: dep.isoDate,
      operationType: 'deposit',
      description: dep.description,
      // Ujemny „Depozyt" = korekta/zwrot wpłaty — znak z pliku, nie abs().
      amount: dep.amount,
      currency: dep.currency || 'PLN',
      source: 'degiro',
      importBatch,
    });
  }

  // ── Withdrawals ──
  const withdrawalRows = take(
    (r) => r.description === 'Wypłata' || r.description === 'flatex Withdrawal',
  );
  for (const wd of withdrawalRows) {
    if (wd.amount === 0) {
      skipped.push({ row: wd.rowNum, reason: 'zero_amount', paperName: wd.description });
      continue;
    }

    operations.push({
      date: wd.isoDate,
      operationType: 'withdrawal',
      description: wd.description,
      amount: -Math.abs(wd.amount),
      currency: wd.currency || 'PLN',
      source: 'degiro',
      importBatch,
    });
  }

  // ── FX exchanges: ALL rows (with and without orderId) ──
  // Trade-related FX (with orderId) represent auto-conversions when buying/selling
  // foreign stocks — they are real cash movements and must be imported.
  const allFxCredits = take((r) => r.description === 'FX Credit');
  const allFxWithdrawals = take((r) => r.description === 'FX Withdrawal');
  const matchedWithdrawals = new Set<number>();

  for (const credit of allFxCredits) {
    // Try to pair: by orderId first (trade-linked), then by date+time (manual)
    let withdrawal: AccountRow | undefined;

    if (credit.orderId) {
      withdrawal = allFxWithdrawals.find(
        (w) => w.orderId === credit.orderId && !matchedWithdrawals.has(w.rowNum),
      );
    }
    if (!withdrawal) {
      withdrawal = allFxWithdrawals.find(
        (w) =>
          w.date === credit.date && w.time === credit.time && !matchedWithdrawals.has(w.rowNum),
      );
    }

    if (withdrawal) {
      matchedWithdrawals.add(withdrawal.rowNum);

      const fxRate = credit.rate || withdrawal.rate;
      const currencyFrom = withdrawal.currency;
      const currencyTo = credit.currency;
      const fxPair = `${currencyFrom}/${currencyTo}`;

      // FX Withdrawal side — use raw amount (already has correct sign from CSV)
      operations.push({
        date: withdrawal.isoDate,
        operationType: 'fx_exchange',
        description: `Wymiana ${currencyFrom}/${currencyTo}`,
        amount: withdrawal.amount,
        currency: currencyFrom,
        fxRate: fxRate || undefined,
        fxPair,
        source: 'degiro',
        importBatch,
      });

      // FX Credit side — use raw amount (already has correct sign from CSV)
      operations.push({
        date: credit.isoDate,
        operationType: 'fx_exchange',
        description: `Wymiana ${currencyFrom}/${currencyTo}`,
        amount: credit.amount,
        currency: currencyTo,
        fxRate: fxRate || undefined,
        fxPair,
        source: 'degiro',
        importBatch,
      });
    } else {
      // Unmatched credit — still import for cash balance correctness
      operations.push({
        date: credit.isoDate,
        operationType: 'fx_exchange',
        description: `FX Credit ${credit.currency}`,
        amount: credit.amount,
        currency: credit.currency,
        source: 'degiro',
        importBatch,
      });
    }
  }

  // Import any unmatched withdrawals
  for (const wd of allFxWithdrawals) {
    if (!matchedWithdrawals.has(wd.rowNum)) {
      operations.push({
        date: wd.isoDate,
        operationType: 'fx_exchange',
        description: `FX Withdrawal ${wd.currency}`,
        amount: wd.amount,
        currency: wd.currency,
        source: 'degiro',
        importBatch,
      });
    }
  }

  // ── Fees / interest / payment charges / DEGIRO transaction fees ──
  const feeDescriptions = [
    'Odsetki',
    'Odsetki krótka sprzedaż',
    'Opłata za płatność Trustly-Sofort',
    'DEGIRO Opłata Transakcyjna i/lub opłata stron trzecich',
    'ADR/GDR Pass-Through Fee',
  ];
  const feeRows = take(
    (r) =>
      feeDescriptions.includes(r.description) ||
      r.description.startsWith('DEGIRO Exchange Connection Fee'),
  );
  for (const fee of feeRows) {
    if (fee.amount === 0) {
      skipped.push({ row: fee.rowNum, reason: 'zero_amount', paperName: fee.description });
      continue;
    }

    operations.push({
      date: fee.isoDate,
      operationType: 'fee',
      description: fee.description,
      amount: fee.amount, // keep negative sign
      currency: fee.currency || 'EUR',
      source: 'degiro',
      importBatch,
    });
  }

  // Podatki transakcyjne obsługuje parseDegiroTransactionTaxes (dolicza je do
  // prowizji transakcji) — dla passu operacji są "skonsumowane", nie nieznane.
  // `notBooked` = wiersze, które zmieniają saldo w pliku, ale nie są operacjami.
  const notBooked = take((r) => TRANSACTION_TAX_DESCRIPTIONS.includes(r.description));

  // ── Catch-all: wiersze spoza wszystkich allowlist ──
  // Wcześniej znikały bez śladu. NIE księgujemy ich na ślepo jako 'other'
  // (wiersze informacyjne zepsułyby saldo) — nieznany opis z kwotą ≠ 0 dostaje
  // ticket w skrzynce "Do wyjaśnienia": użytkownik klasyfikuje i dodaje wpis
  // ręcznie (flow resolve) albo ignoruje.
  for (const r of parsed) {
    if (consumed.has(r.rowNum)) continue;
    if (r.amount === 0) continue; // informacyjne (np. rezerwacje 0,00)
    if (INTERNAL_ROW_PATTERNS.some((re) => re.test(r.description))) {
      if (!CASH_SWEEP_RE.test(r.description)) notBooked.push(r);
      continue;
    }
    notBooked.push(r);
    routeUnknownOperation(
      {
        row: {
          row: r.rowNum,
          reason: 'unknown_operation_type',
          paperName: r.description,
          raw: {
            rawType: r.description.toLowerCase(),
            headers: header,
            cells: rawCells.get(r.rowNum) ?? [],
            hint: {
              date: r.isoDate.slice(0, 10),
              amount: r.amount,
              currency: r.currency || undefined,
              symbol: r.product || undefined,
              description: r.description,
            },
          },
        },
        date: r.isoDate,
        amount: r.amount,
        currency: r.currency || 'EUR',
        description: r.description,
        ticker: r.product || undefined,
        source: 'degiro',
        importBatch,
      },
      ctx,
      { operations, skipped, aliased },
    );
  }

  /** Zmiana sald z kolumny „Saldo" bez wierszy, których ten plik nie księguje. */
  const cashFromBalances = (): Map<string, number> | undefined => {
    if (col.balance < 0 || col.amount < 0) return undefined;
    const ledgers = new Map<string, Array<{ amount: number; balance: number }>>();
    // Z SUROWYCH wierszy, żeby wiersz odrzucony po drodze był widoczny jako różnica.
    for (const row of rows.slice(1)) {
      if (!row[col.amount]?.trim() || !row[col.balance]?.trim()) continue;
      // Przelew między kieszeniami DEGIRO↔flatex: saldo w pliku go nie uwzględnia.
      if (CASH_SWEEP_RE.test(row[col.description]?.trim() ?? '')) continue;
      const currency = normalizeRowCurrency(row[col.currency]?.trim() || '');
      const ledger = ledgers.get(currency) ?? [];
      ledger.push({ amount: parseNumber(row[col.amount]), balance: parseNumber(row[col.balance]) });
      ledgers.set(currency, ledger);
    }
    const cash = new CashTally();
    for (const [currency, ledger] of ledgers) {
      const change = changeFromRunningBalance(ledger);
      if (change === null) return undefined;
      cash.add(currency, change);
    }
    for (const r of notBooked) cash.add(r.currency, -r.amount);
    for (const { operation } of aliased) {
      if (operation) cash.add(operation.currency, operation.amount);
    }
    return cash.totals;
  };

  evidence.applyTo(layout);
  return {
    data: operations,
    skipped,
    warnings: warnings.length > 0 ? warnings : undefined,
    layout,
    aliased,
    cashFromBalances: cashFromBalances(),
  };
}

/**
 * Extract transaction-specific taxes (Stamp Duty, French transaction tax)
 * from DEGIRO Account CSV. These should be added to the matching transaction's
 * commission rather than stored as separate operations.
 */
export interface TransactionTax {
  isin: string;
  date: string; // ISO 8601
  amount: number; // absolute value (always positive)
  description: string;
}

export function parseDegiroTransactionTaxes(csvContent: string): TransactionTax[] {
  const result = Papa.parse(csvContent.trim(), {
    delimiter: ',',
    header: false,
    skipEmptyLines: true,
  });

  const rows = result.data as string[][];
  if (rows.length < 2) return [];

  const header = rows[0];
  const { col } = resolveTable(DEGIRO_OPS_SPEC, header);
  if (col.date < 0 || col.description < 0 || col.amount < 0) return [];

  const taxDescriptions = TRANSACTION_TAX_DESCRIPTIONS;

  const taxes: TransactionTax[] = [];

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.length < 8) continue;

    const description = row[col.description]?.trim() || '';
    if (!taxDescriptions.includes(description)) continue;

    const date = parseBrokerDate(row[col.date], row[col.time]?.trim() || '00:00');
    const isin = row[col.isin]?.trim() || '';
    const amount = parseNumber(row[col.amount]);

    if (!date || !isin || amount === 0) continue;

    taxes.push({
      isin,
      date,
      amount: Math.abs(amount),
      description,
    });
  }

  return taxes;
}

/**
 * Detect if CSV content looks like DEGIRO Account format.
 * Distinguished from DEGIRO Transactions by having "Opis" column instead of "Kurs wymian".
 */
export function isDegiroAccountFormat(csvContent: string): boolean {
  const firstLine = csvContent.split('\n')[0] || '';
  const lower = normalizeForDetect(firstLine);
  return (
    lower.includes('produkt') &&
    lower.includes('isin') &&
    lower.includes('opis') &&
    !lower.includes('kurs wymian')
  ); // Transactions CSV has "Kurs wymian", Account does not
}
