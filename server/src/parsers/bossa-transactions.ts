import Papa from 'papaparse';
import type { Transaction, ParseResult, SkippedRow } from 'shared';
import { applyIsinAlias, isBondInstrument, findBondByTicker, inferBondNominal } from 'shared';
import {
  normalizeForDetect,
  parseNumber,
  validateTradeFields,
  parseBrokerDate,
  detectColumnShift,
  columnShiftWarning,
  rawRowForWarning,
  roundTo2,
  computeTotal,
  normalizeQuantity,
} from './utils.js';
import { resolveTable, RowEvidence, type TableSpec } from './layout-guard.js';
import { assumedPlnWarning, guardMissingCurrency, hasForeignPapersOnly } from './bossa-currency.js';
import type { ParserContext } from './registry.js';
import { unknownSideRow } from './alias-ops.js';

/** Kolumny hisPW.csv — poza walutą obecne w każdym znanym eksporcie. */
export const BOSSA_TX_SPEC = {
  broker: 'Bossa',
  columns: {
    date: { label: 'data', names: ['data'], role: 'critical' },
    paper: { label: 'papier', names: ['papier'], role: 'critical' },
    isin: { label: 'isin', names: ['isin'], role: 'critical' },
    quantity: { label: 'ilość', names: ['ilosc'], role: 'critical' },
    side: { label: '-', names: ['-'], role: 'critical' },
    price: { label: 'cena', names: ['cena'], role: 'critical' },
    value: { label: 'wartość', names: ['wartosc'], role: 'critical' },
    commission: { label: 'prowizja', names: ['prowizja'], role: 'critical' },
    total: { label: 'po prowizji', names: ['po prowizji'], role: 'critical' },
    // Bywa eksport bez waluty — o przyjęciu PLN decyduje `guardMissingCurrency`.
    currency: { label: 'waluta', names: ['waluta'], role: 'expected' },
  },
  arithmetic: {
    value: 'value',
    exact: (cell) => !isBondInstrument(cell('paper'), cell('isin')),
  },
} as const satisfies TableSpec<string>;

/**
 * Bossa sufiksuje tickery instrumentów nietypowych:
 * - `-C` — certyfikat strukturyzowany (np. `4MASS-C`, `HUUUGE-C`)
 * - `-NC-FIX` — NewConnect z ceną fix (`ROBSGROUP-NC-FIX`, `DUALITY-NC-FIX`)
 * - `-NC` — zwykły NewConnect (`PLATIGE-NC`)
 * - `_IPO` — ticker pre-IPO (`HUUUGE_IPO`)
 *
 * Usuwamy sufiks, żeby resolver (Yahoo/Stooq) mógł trafić na realnie notowany papier.
 * Oryginalny paperName zachowujemy w polu `paperName` transakcji — jest to ticker brokera
 * wyświetlany w UI. Kanoniczny ticker idzie do resolvera pośrednio przez `paperName`,
 * po stripowaniu sufiksów.
 *
 * UWAGA: NIE stripujemy dla zwykłych tickerów (nie mają tych sufiksów) — regex musi być ścisły.
 */
/**
 * Parse Bossa transaction CSV (hisPW.csv / hisPW-2.csv format)
 * Format: semicolon delimited, windows-1250 encoding (pre-decoded), comma decimals
 * Columns: data;papier;isin;ilość;-;cena;wartość;prowizja;po prowizji;waluta
 * Date format: DD.MM.YYYY HH:MM:SS
 */
/**
 * Detect Bossa CSV format by checking for characteristic headers: data, papier, isin.
 * Pierwsza linia splitowana średnikiem (delimiter Bossy) — wymagamy FAKTYCZNYCH nazw
 * kolumn, nie luźnych substringów (żeby np. linia metadanych zawierająca te słowa
 * nie klasyfikowała pliku jako Bossa).
 */
export function isBossaFormat(csvContent: string): boolean {
  const headerCols = (csvContent.split('\n')[0] || '').split(';').map(normalizeForDetect);
  return (
    headerCols.includes('data') && headerCols.includes('papier') && headerCols.includes('isin')
  );
}

export function parseBossaTransactions(
  csvContent: string,
  importBatch: string,
  ctx?: ParserContext,
): ParseResult<Transaction> {
  const result = Papa.parse(csvContent.trim(), {
    delimiter: ';',
    header: false,
    skipEmptyLines: true,
  });

  // Validate that the CSV has expected headers — return empty array (not throw)
  const [header = [], ...rows] = result.data as string[][];
  const { col, layout } = resolveTable(BOSSA_TX_SPEC, header, rows);
  if (col.date < 0 || col.isin < 0) return { data: [], skipped: [] };

  const transactions: Transaction[] = [];
  const skipped: SkippedRow[] = [];
  const warnings: string[] = [];
  const evidence = new RowEvidence();
  let filledAmounts = 0;
  let blankCurrency = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rowNum = i + 2; // 1-based, +1 for header
    const dateStr = row[col.date]?.trim();
    const paperName = row[col.paper]?.trim();
    const isin = row[col.isin]?.trim();
    const quantity = parseNumber(row[col.quantity]);
    const side = row[col.side]?.trim();
    const price = parseNumber(row[col.price]);
    let value = parseNumber(row[col.value]);
    const commission = parseNumber(row[col.commission]);
    // Bossa podaje total wprost w kolumnie 'po prowizji' — ufamy CSV zamiast
    // przeliczać computeTotal() (broker jest źródłem prawdy dla rozliczenia).
    let total = parseNumber(row[col.total]);
    const valueMissing = !row[col.value]?.trim();
    const totalMissing = !row[col.total]?.trim();
    const currency = row[col.currency]?.trim();

    // Ochrona przed cichym przesunięciem kolumn (dodatkowy średnik w którymś polu):
    // sygnały treści, nie liczba kolumn — patrz utils.detectColumnShift.
    const shiftProblems = detectColumnShift([
      { label: 'data', value: dateStr, kind: 'date' },
      { label: 'ilość', value: row[col.quantity], kind: 'number' },
      { label: 'cena', value: row[col.price], kind: 'number' },
      { label: 'wartość', value: row[col.value], kind: 'number' },
      { label: 'prowizja', value: row[col.commission], kind: 'number' },
      { label: 'po prowizji', value: row[col.total], kind: 'number' },
      { label: 'waluta', value: currency, kind: 'currency' },
    ]);
    const isoDate = parseBrokerDate(dateStr);
    evidence.date(dateStr, isoDate);
    if (shiftProblems.length > 0) {
      skipped.push({ row: rowNum, reason: 'column_shift', paperName });
      warnings.push(columnShiftWarning(rowNum, shiftProblems, rawRowForWarning(row, ';')));
      continue;
    }

    // Wspólna walidacja pól (utils.validateTradeFields) — Bossa wymaga ISIN-u z CSV.
    const check = validateTradeFields({ date: dateStr, isin, side, quantity, price });
    if (!check.ok) {
      skipped.push(
        check.reason === 'invalid_side' && isoDate
          ? unknownSideRow(
              {
                row: rowNum,
                side: side,
                paperName: paperName,
                headers: header,
                cells: row,
                hint: {
                  date: isoDate.slice(0, 10),
                  amount: value || undefined,
                  currency: currency || undefined,
                  symbol: paperName,
                },
              },
              ctx,
            )
          : { row: rowNum, reason: check.reason, paperName },
      );
      continue;
    }

    if (!isoDate) {
      skipped.push({ row: rowNum, reason: 'invalid_date', paperName });
      continue;
    }

    // Zastosuj mapę aliasów ISIN jeśli (isin, paperName) to stary identyfikator papieru,
    // który zmienił ISIN/ticker w wyniku zdarzenia korporacyjnego (np. HUUUGE PL→US
    // redomiciliacja). Dzięki temu FIFO i ticker_map operują na jednym ISIN-ie.
    const { isin: canonicalIsin, paperName: canonicalPaperName } = applyIsinAlias(
      isin,
      paperName || '',
      isoDate,
    );

    // Obligacje Catalyst: kurs w % wartości nominalnej (np. 98,50 = 985 zł przy nominale
    // 1000 zł) — kategoria 'bond' mówi silnikowi, że wycena wymaga mnożnika nominal/100.
    // Sanity-check: `wartość` z CSV ≈ qty × kurs% × nominał + odsetki narosłe (potwierdzone
    // formularzem Bossy: FPC0235 23×101,78%×1000 + 21,70/szt = 23 908,50). Odsetki sięgają
    // maks. ~kuponu (≤ kilkanaście %), więc próg 20% nie strzela na legalnych zakupach,
    // a wyłapuje błędny nominał (pomyłka rzędu 10×). Saldo gotówki liczone z `po prowizji`
    // jest poprawne niezależnie od tego — warning jest informacyjny.
    const isBond = isBondInstrument(canonicalPaperName, canonicalIsin);

    // Pusta komórka kwoty dawała 0 → zakup „za darmo" i saldo gotówki bez obciążenia.
    // Akcje: wartość = ilość × kurs; obligacji tak nie odtworzymy (kurs w %, odsetki
    // narosłe), więc wiersz trafia do pominiętych.
    if (valueMissing) {
      if (isBond) {
        skipped.push({ row: rowNum, reason: 'invalid_price', paperName });
        warnings.push(
          `Wiersz ${rowNum}: obligacja ${canonicalPaperName} bez kolumny „wartość" — pominięto.`,
        );
        continue;
      }
      value = roundTo2(quantity * price);
      filledAmounts++;
    }
    if (totalMissing) {
      total = computeTotal(side as 'K' | 'S', value, commission);
      filledAmounts++;
    }

    if (!isBond) {
      evidence.trade({
        quantity,
        price,
        value,
        commission,
        total,
        side: side as 'K' | 'S',
        row: rowNum,
        currency: currency || 'PLN',
      });
    }
    if (!currency) blankCurrency++;

    if (isBond) {
      const nominal =
        findBondByTicker(canonicalPaperName)?.nominal ?? inferBondNominal(quantity, price, value);
      if (nominal && value > 0) {
        const expected = Math.round(quantity) * (price / 100) * nominal;
        if (Math.abs(value - expected) / value > 0.2) {
          warnings.push(
            `Wiersz ${rowNum}: wartość transakcji obligacji ${canonicalPaperName} ` +
              `(${value.toFixed(2)}) odbiega od kurs×nominał (${expected.toFixed(2)}) o ponad 20% — ` +
              `prawdopodobnie błędny nominał (przyjęto ${nominal}). Wycena pozycji może być ` +
              `przekłamana; saldo gotówki (kolumna 'po prowizji') pozostaje poprawne.`,
          );
        }
      }
    }

    transactions.push({
      date: isoDate,
      paperName: canonicalPaperName,
      isin: canonicalIsin,
      quantity: normalizeQuantity(quantity), // szum zmiennoprzecinkowy CSV, bez ucinania ułamków
      side: side as 'K' | 'S',
      price,
      value,
      commission,
      total,
      currency: currency || 'PLN', // quote — co CSV `waluta` mówi o tym trade'ie
      paymentCurrency: 'PLN', // default — faktyczna waluta rozliczenia wyliczana post-insert przez
      // reconcilePaymentCurrencies() (symulacja salda walut). Bossa IKE/IKZE
      // pozwala trzymać subkonta walutowe (USD/EUR), więc zakup US może iść
      // bezpośrednio z salda USD zamiast auto-FX z PLN.
      category: isBond ? 'bond' : undefined,
      source: 'bossa',
      importBatch,
    });
  }

  if (filledAmounts > 0) {
    warnings.push(
      `Bossa: ${filledAmounts} pustych komórek „wartość"/„po prowizji" — przeliczono z ilości, ` +
        `kursu i prowizji. Sprawdź saldo gotówki.`,
    );
  }
  if (blankCurrency > 0) {
    warnings.push(assumedPlnWarning(blankCurrency, 'transakcji', col.currency >= 0));
  }
  evidence.applyTo(layout);
  guardMissingCurrency(layout, col, rows, hasForeignPapersOnly(rows, col.paper, col.isin));
  return {
    data: transactions,
    skipped,
    warnings: warnings.length > 0 ? warnings : undefined,
    layout,
  };
}
