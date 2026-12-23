import Papa from 'papaparse';
import type { AliasedRow, CashOperation, ParseResult, SkippedRow } from 'shared';
import {
  normalizeForDetect,
  parseNumber,
  isStrictNumber,
  parseBrokerDate,
  detectColumnShift,
  columnShiftWarning,
  rawRowForWarning,
} from './utils.js';
import { resolveTable, RowEvidence, type TableSpec } from './layout-guard.js';
import type { ParserContext } from './registry.js';
import { operationTypeKey, routeUnknownOperation } from './alias-ops.js';

export const MBANK_OPS_SPEC = {
  broker: 'mBank eMakler',
  columns: {
    date: { label: 'Data', names: ['data'], role: 'critical' },
    description: { label: 'Opis', names: ['opis'], role: 'critical' },
    amount: { label: 'Kwota', names: ['kwota'], role: 'critical' },
  },
} as const satisfies TableSpec<string>;

/**
 * Parse mBank eMakler financial history CSV (eMAKLER_historia_finansowa.Csv).
 *
 * Format: comma or semicolon delimited, Windows-1250 encoding (pre-decoded).
 * Columns: Data, Opis, Kwota
 *
 * Plik nie ma kolumny waluty, a operacje księgujemy jako PLN. To jest poprawne
 * dla eMaklera, który rozlicza się wyłącznie w złotych (patrz komentarz
 * w mbank-transactions.ts), ale NIE byłoby poprawne dla rachunku w BM mBanku
 * (mInwestor) z subkontami EUR/USD/GBP. Gdyby kiedyś pojawił się plik z mDM,
 * walutę trzeba będzie wziąć skądinąd — tu nie ma jej z czego odczytać.
 *
 * Operation types classified from the Opis (description) column:
 *   - "Dywidenda z N PW: ISIN ..."         → dividend
 *   - "WYC.BK: ..."                        → deposit (bank transfer in)
 *   - "WYP.BK: ..."                        → withdrawal (bank transfer out)
 *   - "Uzn. konta podst. …" / "Przelew z r-ku …" / "PRZELEW NA IKZE …" /
 *     "ZASILENIE IKZE" / "DOPŁATA DO LIMITU IKZE …" / "IKZE 2025"
 *                                          → deposit albo withdrawal wg znaku kwoty
 *   - "IKE/IKZE WYPELNIONY LIMIT"          → skipped (wiersz informacyjny, kwota = limit roczny)
 *   - "Blokada środków ..."                → skipped (internal order blocking)
 *   - "Odblokowanie środków ..."           → skipped (internal order unblocking)
 *   - "WYC: ... PW: ISIN"                 → skipped (T+2 transaction settlement)
 *   - other                                → other
 */

// ── Regex patterns for operation classification ──

/** Dividend: "Dywidenda z 4 PW: US5951121038 DP: 2026-03-30 stawka brutto w wal.: 0.15 stawka pod.: 15% kurs przewalutowania: 3.590368 |DVCA10480" */
const DIVIDEND_RE =
  /^Dywidenda\s+z\s+(\d+)\s+PW:\s+(\S+)\s+DP:\s+([\d-]+)\s+stawka brutto w wal\.:\s+([\d.]+)\s+stawka pod\.:\s+(\d+)%(?:\s+kurs przewalutowania:\s+([\d.]+))?/;

/** Bank deposit: "WYC.BK: 600622 POZ: 1788464 ikze" */
const DEPOSIT_RE = /^WYC\.BK:/;

/** Bank withdrawal: "WYP.BK: ..." (assumed pattern based on WYC.BK convention) */
const WITHDRAWAL_RE = /^WYP\.BK:/;

/**
 * Pozostałe formy przelewów gotówkowych w opisach eMaklera.
 *
 * `WYC.BK:` / `WYP.BK:` wyżej to tylko dwie z co najmniej ośmiu form, jakich
 * używa broker — wzorce poniżej pochodzą ze 100 operacji z trzech realnych
 * rachunków, gdzie 97 lądowało w koszu „Inne" zamiast zasilać cash flow
 * (dziesiątki tysięcy złotych poza wykresem i poza limitami IKE/IKZE).
 *
 * Kierunek bierzemy ze ZNAKU KWOTY, nie z brzmienia opisu: ten sam tytuł
 * potrafi być uznaniem i obciążeniem, a znak jest jednoznaczny.
 */
const TRANSFER_RES: RegExp[] = [
  /^Uzn\.\s*konta\s+podst\./i, // "Uzn. konta podst. środkami z banku. Dysp. nr: …"
  /Przelew\s+z\s+r-ku\s+brokerskiego\s+na\s+bankowy/i, // "PL… R:… Przelew z r-ku brokerskiego na bankowy - wolne środki"
  /^Przelew\s+z\s+r-ku\s+R:/i, // "Przelew z r-ku R:… w BM - więcej informacji"
  /^PRZELEW\s+NA\s+IK(?:E|ZE)\b/i, // "PRZELEW NA IKZE 92500177"
  /\bZASILENIE\s+IK(?:E|ZE)\b/i, // "92500177 ZASILENIE IKZE"
  /\bDOP[ŁL]ATA\s+DO\s+LIMITU\s+IK(?:E|ZE)\b/i, // "… DOPŁATA DO LIMITU IKZE 2021 OS SAMOZATRUDNIONA"
  /^IK(?:E|ZE)\s+\d{4}\s*$/i, // goły tytuł roczny: "IKZE 2025" = wpłata na dany rok
];

/** Transaction settlement: "WYC: 112082964 NOT: 119127638 ZLC: 105038258 PW: PLKMPTR00012" */
const SETTLEMENT_RE = /^WYC:\s+\d+.*PW:\s+\S+/;

/** Order block: "Blokada środków pod zlecenie ..." */
const BLOCK_RE = /^Blokada\s/;

/** Order unblock: "Odblokowanie środków pod zlecenie ..." */
const UNBLOCK_RE = /^Odblokowanie\s/;

/**
 * Korekta dywidendy: "Korekta dywidendy CY1000031710 (ASBIS) z dnia 2022-12-01".
 *
 * Wzorzec z REALNEGO wyciągu produkcyjnego. Dawniej taki wiersz lądował
 * jako `other`, czyli poza panelem Dywidend i poza sumą dywidend — mimo że to
 * dopłata do wcześniejszej wypłaty. eMakler używa tu krótkiego zapisu
 * `<ISIN> (<TICKER>)`, innego niż długa forma obsługiwana przez DIVIDEND_RE.
 */
const DIVIDEND_CORRECTION_RE = /^Korekta\s+dywidendy\s+(\S+)\s*\(([^)]+)\)/i;

/**
 * Krótka forma dywidendy: "Dywidenda: DP: 2021-09-17 PLVOTUM00016 (VOT)".
 *
 * STATUS DOWODU: nie widzieliśmy jej w surowym eksporcie — pochodzi z pliku
 * zrekonstruowanego przez użytkownika (który w innym miejscu odwrócił znaczenie
 * kolumny „Wartość", więc nie jest wiarygodnym źródłem formatu). Ale OBA jej
 * człony są niezależnie potwierdzone w prawdziwych danych: `DP:` występuje
 * w długiej formie obsługiwanej przez DIVIDEND_RE, a zapis `<ISIN> (<TICKER>)`
 * w produkcyjnym wierszu „Korekta dywidendy CY1000031710 (ASBIS)".
 *
 * Wzorzec jest wąski (wymaga dokładnie tego kształtu), więc pomyłka nic nie
 * kosztuje: brak dopasowania = wiersz ląduje w skrzynce, czyli dokładnie tam,
 * gdzie trafiłby bez tej gałęzi. Zysk przy trafieniu: dywidenda w panelu
 * Dywidend bez pytania użytkownika.
 */
const DIVIDEND_SHORT_RE = /^Dywidenda:\s*DP:\s*(\d{4}-\d{2}-\d{2})\s+(\S+)\s*\(([^)]+)\)/i;

/**
 * Kwota operacji: normalnie trzecia kolumna, ale REALNE eksporty potrafią mieć
 * dodatkowe puste pole między opisem a kwotą (nagłówek deklaruje `Data;Opis;Kwota`,
 * a wiersz ma cztery pola: `Data;Opis;;Kwota`).
 *
 * Taki wiersz dawał kwotę 0 i był pomijany jako `zero_amount` — pieniądze znikały po
 * cichu. Przy pustej kwocie szukamy pierwszego pola, które JEST liczbą
 * (`isStrictNumber`, nie „coś, co się parsuje"), i raportujemy fakt w ostrzeżeniach.
 * Tylko w wierszu DŁUŻSZYM niż nagłówek: w równym dalsza liczba to inna kolumna
 * (np. saldo), a nie przesunięta kwota.
 */
function readAmount(
  row: string[],
  amountIdx: number,
  headerLength: number,
): { amount: number; shifted: boolean } {
  const primary = row[amountIdx]?.trim();
  if (primary) return { amount: parseNumber(primary), shifted: false };
  if (row.length <= headerLength) return { amount: 0, shifted: false };

  for (let i = amountIdx + 1; i < row.length; i++) {
    const candidate = row[i]?.trim();
    if (candidate && isStrictNumber(candidate)) {
      return { amount: parseNumber(candidate), shifted: true };
    }
  }
  return { amount: 0, shifted: false };
}

/**
 * Wiersz informacyjny o rocznym limicie wpłat na IKE/IKZE:
 * "IKE WYPELNIONY LIMIT" / "IKZE WYPEŁNIONY LIMIT".
 *
 * Kwota w takim wierszu to USTAWOWY LIMIT na dany rok, nie przepływ pieniężny.
 * Księgowanie go jako operacji gotówkowej dokładało na rachunek kilkadziesiąt
 * tysięcy fantomowych złotych (6 wierszy × 15,7–26 tys. w realnym eksporcie).
 */
const LIMIT_INFO_RE = /^IK(?:E|ZE)\s+WYPE[ŁL]NIONY\s+LIMIT/i;

const ISIN_IN_TEXT_RE = /\b[A-Z]{2}[A-Z0-9]{9}\d\b/;

export function parseMbankOperations(
  csvContent: string,
  importBatch: string,
  ctx?: ParserContext,
): ParseResult<CashOperation> {
  const lines = csvContent.split('\n');

  const { headerIdx, delimiter } = findOperationsHeader(lines);
  if (headerIdx < 0) return { data: [], skipped: [] };

  const dataSection = lines.slice(headerIdx + 1).join('\n');
  const result = Papa.parse(dataSection.trim(), {
    delimiter,
    header: false,
    skipEmptyLines: true,
  });

  const rows = result.data as string[][];
  const headers = lines[headerIdx].split(delimiter);
  const { col, layout } = resolveTable(MBANK_OPS_SPEC, headers, rows);
  const evidence = new RowEvidence();
  const operations: CashOperation[] = [];
  const skipped: SkippedRow[] = [];
  const aliased: AliasedRow[] = [];
  const warnings: string[] = [];
  /** Wiersze, w których kwotę trzeba było wziąć z dalszej kolumny niż trzecia. */
  let amountFromLaterColumn = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rowNum = headerIdx + 2 + i;

    if (!row || row.length < 3) {
      skipped.push({ row: rowNum, reason: 'short_row' });
      continue;
    }

    const dateStr = row[col.date]?.trim();
    const description = row[col.description]?.trim();
    const { amount, shifted } = readAmount(row, col.amount, headers.length);
    if (shifted) amountFromLaterColumn++;

    if (!dateStr) {
      skipped.push({ row: rowNum, reason: 'missing_date', paperName: description });
      continue;
    }
    if (!description) {
      skipped.push({ row: rowNum, reason: 'missing_description' });
      continue;
    }

    // Ochrona przed cichym przesunięciem kolumn: Opis jest wolnym tekstem — jeśli
    // zawiera delimiter, Kwota ląduje w złej kolumnie (reszta opisu zamiast liczby).
    const shiftProblems = detectColumnShift([
      { label: 'Data', value: dateStr, kind: 'date' },
      { label: 'Kwota', value: row[col.amount], kind: 'number' },
    ]);
    const isoDate = parseBrokerDate(dateStr);
    evidence.date(dateStr, isoDate);
    if (shiftProblems.length > 0) {
      skipped.push({ row: rowNum, reason: 'column_shift', paperName: description });
      warnings.push(columnShiftWarning(rowNum, shiftProblems, rawRowForWarning(row, delimiter)));
      continue;
    }

    if (!isoDate) {
      skipped.push({ row: rowNum, reason: 'invalid_date', paperName: description });
      continue;
    }

    // ── Skip internal bookkeeping entries ──
    if (BLOCK_RE.test(description) || UNBLOCK_RE.test(description)) {
      skipped.push({ row: rowNum, reason: 'settlement_record', paperName: description });
      continue;
    }

    // ── Skip T+2 transaction settlements ──
    if (SETTLEMENT_RE.test(description)) {
      skipped.push({ row: rowNum, reason: 'settlement_record', paperName: description });
      continue;
    }

    // ── Skip informational rows (roczny limit wpłat IKE/IKZE) ──
    if (LIMIT_INFO_RE.test(description)) {
      skipped.push({ row: rowNum, reason: 'summary_row', paperName: description });
      continue;
    }

    if (amount === 0) {
      skipped.push({ row: rowNum, reason: 'zero_amount', paperName: description });
      continue;
    }

    // ── Classify operation ──
    const dividendMatch = DIVIDEND_RE.exec(description);
    if (dividendMatch) {
      const [, qtyStr, isin, , grossRateStr, taxPctStr, fxRateStr] = dividendMatch;
      const qty = parseInt(qtyStr, 10);
      const grossRate = parseFloat(grossRateStr);
      const taxPct = parseInt(taxPctStr, 10);
      const fxRate = fxRateStr ? parseFloat(fxRateStr) : undefined;

      operations.push({
        date: isoDate,
        operationType: 'dividend',
        description: `Dywidenda ${isin} (${qty} szt, brutto ${grossRate}/szt, podatek ${taxPct}%${fxRate ? `, kurs ${fxRate}` : ''})`,
        amount,
        currency: 'PLN', // mBank converts dividends to PLN
        ticker: isin,
        fxRate,
        source: 'mbank',
        importBatch,
      });
      continue;
    }

    const shortDividend = DIVIDEND_SHORT_RE.exec(description);
    if (shortDividend) {
      const [, exDate, isin, ticker] = shortDividend;
      operations.push({
        date: isoDate,
        operationType: 'dividend',
        description: `Dywidenda ${ticker} (${isin}, DP ${exDate})`,
        amount,
        currency: 'PLN',
        ticker: isin, // konwencja mBanku — patrz gałąź DIVIDEND_RE
        details: ticker,
        source: 'mbank',
        importBatch,
      });
      continue;
    }

    const correction = DIVIDEND_CORRECTION_RE.exec(description);
    if (correction) {
      const [, isin, ticker] = correction;
      operations.push({
        date: isoDate,
        operationType: 'dividend',
        description,
        amount,
        currency: 'PLN',
        // Konwencja mBanku: w `ticker` trzymamy ISIN (parser nie zna tickerów
        // Yahoo), tak samo jak w gałęzi DIVIDEND_RE wyżej. Skrót z nawiasu
        // zostaje w opisie — jest czytelny dla użytkownika.
        ticker: isin,
        details: ticker,
        source: 'mbank',
        importBatch,
      });
      continue;
    }

    if (DEPOSIT_RE.test(description)) {
      operations.push({
        date: isoDate,
        operationType: amount > 0 ? 'deposit' : 'withdrawal',
        description,
        amount,
        currency: 'PLN',
        source: 'mbank',
        importBatch,
      });
      continue;
    }

    if (WITHDRAWAL_RE.test(description)) {
      operations.push({
        date: isoDate,
        operationType: amount < 0 ? 'withdrawal' : 'deposit',
        description,
        amount,
        currency: 'PLN',
        source: 'mbank',
        importBatch,
      });
      continue;
    }

    // ── Pozostałe formy przelewów (kierunek ze znaku kwoty) ──
    if (TRANSFER_RES.some((re) => re.test(description))) {
      operations.push({
        date: isoDate,
        operationType: amount > 0 ? 'deposit' : 'withdrawal',
        description,
        amount,
        currency: 'PLN',
        source: 'mbank',
        importBatch,
      });
      continue;
    }

    // ── Nieznany typ → skrzynka „Do wyjaśnienia" (bez księgowania) ──
    const isin = ISIN_IN_TEXT_RE.exec(description)?.[0];
    routeUnknownOperation(
      {
        row: {
          row: rowNum,
          reason: 'unknown_operation_type',
          paperName: description,
          raw: {
            rawType: operationTypeKey(description),
            headers: headers.map((h) => h.trim()),
            cells: row,
            hint: {
              date: isoDate.slice(0, 10),
              amount,
              currency: 'PLN',
              symbol: isin,
              description,
            },
          },
        },
        date: isoDate,
        amount,
        currency: 'PLN',
        description,
        ticker: isin, // konwencja mBanku — patrz gałąź DIVIDEND_RE
        source: 'mbank',
        importBatch,
      },
      ctx,
      { operations, skipped, aliased },
    );
  }

  if (amountFromLaterColumn > 0) {
    warnings.push(
      `mBank: w ${amountFromLaterColumn} wierszach kwota była w dalszej kolumnie niż deklaruje ` +
        `nagłówek (dodatkowe puste pole w wierszu) — wcześniej takie wiersze znikały jako zerowe. ` +
        `Zweryfikuj je w historii operacji.`,
    );
  }

  evidence.applyTo(layout);
  return {
    data: operations,
    skipped,
    warnings: warnings.length > 0 ? warnings : undefined,
    layout,
    aliased,
  };
}

/**
 * Detect if CSV content looks like mBank eMakler financial history (operations).
 * Header: "Data,Opis,Kwota" or "Data;Opis;Kwota"
 *
 * Wymagamy FAKTYCZNYCH nazw kolumn w wierszu nagłówka (split po delimiterze),
 * nie luźnych substringów — wiersz danych zawierający przypadkiem słowa
 * "data"/"opis"/"kwota" nie może klasyfikować pliku jako mbank-operations.
 */
export function isMbankOperationsFormat(csvContent: string): boolean {
  const lines = csvContent.split('\n');
  const { headerIdx, delimiter } = findOperationsHeader(lines);
  if (headerIdx >= 0) {
    const cols = lines[headerIdx].split(delimiter).map(normalizeForDetect);
    // Make sure it's not a transaction file (those also have "Data" but also "Papier"/"Walor")
    if (!cols.includes('papier') && !cols.includes('walor')) {
      return true;
    }
  }
  // Metadata-based detection
  const content = normalizeForDetect(csvContent.substring(0, 2000));
  return content.includes('emakler') && content.includes('historia finansowa');
}

/** Realne eksporty eMakler mają ~34 linie metadanych banku przed nagłówkiem. */
const MAX_HEADER_SCAN_LINES = 100;

/**
 * Find the header row and auto-detect delimiter.
 * Nagłówek = wiersz, którego kolumny (po splicie delimiterem) zawierają
 * dokładnie "data", "opis" i "kwota".
 */
function findOperationsHeader(lines: string[]): { headerIdx: number; delimiter: string } {
  const limit = Math.min(lines.length, MAX_HEADER_SCAN_LINES);
  for (let i = 0; i < limit; i++) {
    const delimiter = lines[i].includes(';') ? ';' : ',';
    const cols = lines[i].split(delimiter).map((c) => c.trim().toLowerCase());
    if (cols.includes('data') && cols.includes('opis') && cols.includes('kwota')) {
      return { headerIdx: i, delimiter };
    }
  }
  return { headerIdx: -1, delimiter: ',' };
}
