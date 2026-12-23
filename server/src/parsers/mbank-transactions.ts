import Papa from 'papaparse';
import type { Transaction, ParseResult, SkippedRow } from 'shared';
import { isBondInstrument } from 'shared';
import {
  normalizeForDetect,
  parseNumber,
  roundTo2,
  computeTotal,
  validateTradeFields,
  parseBrokerDate,
  detectColumnShift,
  columnShiftWarning,
  rawRowForWarning,
  roundFxRate,
  normalizeQuantity,
} from './utils.js';
import { resolveTable, RowEvidence, type TableSpec } from './layout-guard.js';
import type { ParserContext } from './registry.js';
import { unknownSideRow } from './alias-ops.js';

/** „Waluta" występuje trzy razy — każda musi stać bezpośrednio za swoją kwotą. */
export const MBANK_TX_SPEC = {
  broker: 'mBank eMakler',
  columns: {
    date: { label: 'Czas transakcji', names: ['czas transakcji', 'czas'], role: 'critical' },
    paper: { label: 'Papier', names: ['papier', 'walor'], role: 'critical' },
    // „Giełda" z pliku CP1250 odczytanego jako ISO-8859-2 ma „³" zamiast „ł".
    exchange: { label: 'Giełda', names: ['gielda', 'gie3da'], role: 'critical' },
    side: { label: 'K/S', names: ['k/s', 'rodzaj'], role: 'critical' },
    quantity: { label: 'Liczba', names: ['liczba'], role: 'critical' },
    price: { label: 'Kurs', names: ['kurs'], role: 'critical' },
    priceCurrency: {
      label: 'Waluta (za Kurs)',
      names: ['waluta'],
      role: 'critical',
      follows: 'price',
    },
    // Eksport „transakcje bieżące" nie ma prowizji wcale.
    commission: { label: 'Prowizja', names: ['prowizja'], role: 'expected' },
    commissionCurrency: {
      label: 'Waluta (za Prowizja)',
      names: ['waluta'],
      role: 'critical',
      follows: 'commission',
    },
    value: { label: 'Wartość', names: ['wartosc', 'warto¶æ'], role: 'critical' },
    valueCurrency: {
      label: 'Waluta (za Wartość)',
      names: ['waluta'],
      role: 'critical',
      follows: 'value',
    },
  },
  arithmetic: {
    value: 'value',
    exact: (cell) =>
      cell('priceCurrency') !== '' &&
      cell('priceCurrency') === cell('valueCurrency') &&
      !isBondInstrument(cell('paper')),
  },
} as const satisfies TableSpec<string>;

/**
 * Parse mBank eMakler transaction CSV.
 *
 * Real eMakler exports have ~34 lines of bank metadata before the actual data.
 * We scan for the header row, then parse data rows below it.
 *
 * Header: Czas transakcji;Papier;Giełda;K/S;Liczba;Kurs;Waluta;Prowizja;Waluta;Wartość;Waluta
 *
 * Delimiter: auto-detected (semicolon in older exports, comma in newer ones).
 *
 * mBank does NOT provide ISIN — only instrument name ("Papier").
 * The ISIN field is set to the ticker name; real ISINs are resolved after import.
 *
 * Commission and currency columns may be empty in newer exports.
 * When empty, commission defaults to 0 (charged separately in operations file,
 * similar to DEGIRO), and currency is inferred from the exchange column (Giełda).
 *
 * ── Dwa produkty mBanku, dwa modele rozliczenia (zweryfikowane 2026-07-31) ──
 *
 * eMakler (usługa w bankowości) rozlicza się WYŁĄCZNIE w PLN — „Zlecenia
 * w eMaklerze możesz składać tylko w PLN. Kurs podajemy w walucie, ale pokrycie
 * zlecenia stanowią PLN" (mbank.pl, FAQ rynki zagraniczne). Regulamin zleceń
 * z rozliczeniem w walutach obcych explicite wyklucza rachunki eMakler oraz
 * IKE i IKZE. Przewalutowanie robi broker zagraniczny KBC Bank NV po kursie
 * mid-Reuters odświeżanym co pół godziny ± marża 0,1%.
 *
 * Rachunek w BM mBanku (mInwestor/mDM) prowadzony jest w PLN, EUR, USD i GBP
 * z subkontami walutowymi, a walutę rozliczenia można zmienić PER ZLECENIE.
 *
 * Dlatego `paymentCurrency` czytamy z pliku zamiast zakładać PLN: dla eMaklera
 * wyjdzie i tak PLN, a plik z rachunku mBM rozliczony w walucie notowania da
 * waluty równe → bez `fxRate` i bez przeliczania prowizji (ona też jest wtedy
 * w walucie notowania). Nie wiemy, czy eksport z mInwestora ma ten sam układ
 * kolumn i w ogóle trafia do tego parsera — publicznych sampli mDM brak.
 *
 * Marża 0,1% na stronę tłumaczy też rozrzut kursów implikowanych z pliku
 * w obrębie jednego dnia (mierzone <0,35%) — to spread brokera per zlecenie,
 * nie błąd danych. Kurs z pliku jest więc DOKŁADNYM kursem rozliczenia
 * z marżą, czego kurs rynkowy z Yahoo nigdy nie odda.
 */

/**
 * mBank exchange name → quote currency mapping.
 *
 * Fallback używany WYŁĄCZNIE gdy w pliku brakuje kolumny „Waluta" po kursie.
 * Kody z realnych eksportów (2007–2026) to `USA-NYSE`, `USA-NASDAQ`, `WWA-GPW`,
 * `GBR-LSE`, `DEU-XETRA`; warianty `UK-`/`GER-` zostają dla starszych plików.
 *
 * UWAGA na `GBR-LSE`: londyńskie ETF-y bywają kwotowane w USD (np. VUAA LN ETF
 * w realnym eksporcie ma `Kurs` w USD), więc GBP to tylko domysł. Użycie tego
 * fallbacku zawsze generuje ostrzeżenie — waluta z pliku ma pierwszeństwo.
 */
const EXCHANGE_CURRENCY: Record<string, string> = {
  'USA-NASDAQ': 'USD',
  'USA-NYSE': 'USD',
  'USA-AMEX': 'USD',
  'WWA-GPW': 'PLN',
  'WWA-NC': 'PLN',
  'DEU-XETRA': 'EUR',
  'DEU-FSE': 'EUR',
  'GER-XETRA': 'EUR',
  'GER-FSE': 'EUR',
  'GBR-LSE': 'GBP',
  'UK-LSE': 'GBP',
};

/** Prefiks kraju w kodzie giełdy mBanku (`FRA-EURONEXT`, `CZE-PSE`) → waluta.
 *  Fallback dla giełd spoza jawnej mapy — wcześniej każda taka giełda przy
 *  pustej kolumnie waluty dawała CICHO PLN. */
const COUNTRY_PREFIX_CURRENCY: Record<string, string> = {
  USA: 'USD',
  DEU: 'EUR',
  GER: 'EUR',
  FRA: 'EUR',
  NLD: 'EUR',
  BEL: 'EUR',
  AUT: 'EUR',
  ESP: 'EUR',
  ITA: 'EUR',
  PRT: 'EUR',
  FIN: 'EUR',
  IRL: 'EUR',
  GBR: 'GBP',
  UK: 'GBP',
  CHE: 'CHF',
  CZE: 'CZK',
  HUN: 'HUF',
  SWE: 'SEK',
  NOR: 'NOK',
  DNK: 'DKK',
  WWA: 'PLN',
};

function currencyFromExchange(exchange: string | undefined): string | undefined {
  if (!exchange) return undefined;
  return EXCHANGE_CURRENCY[exchange] ?? COUNTRY_PREFIX_CURRENCY[exchange.split('-')[0]];
}

export function parseMbankTransactions(
  csvContent: string,
  importBatch: string,
  ctx?: ParserContext,
): ParseResult<Transaction> & { warnings?: string[] } {
  const lines = csvContent.split('\n');

  // Find header row — look for line containing "Czas" and "Papier" (or legacy "Walor")
  const { headerIdx, headers, delimiter } = findHeaderRow(lines);
  if (headerIdx < 0) return { data: [], skipped: [] };

  // Join only data rows (after header) and parse with Papa
  const dataSection = lines.slice(headerIdx + 1).join('\n');
  const result = Papa.parse(dataSection.trim(), {
    delimiter,
    header: false,
    skipEmptyLines: true,
  });

  const rows = result.data as string[][];
  const { col: colMap, layout } = resolveTable(MBANK_TX_SPEC, headers, rows);
  const evidence = new RowEvidence();
  const transactions: Transaction[] = [];
  const skipped: SkippedRow[] = [];
  const warnings: string[] = [];
  /** Wiersze walutowe bez możliwości wyliczenia kursu (brak kolumny „Wartość"). */
  let fxUnavailable = 0;
  /** Wiersze, w których prowizja w innej walucie musiała zostać pominięta. */
  let commissionDropped = 0;
  /** Wiersze, w których walutę zgadywano z kolumny „Giełda". */
  let exchangeFallback = 0;
  /** Giełdy bez waluty w pliku i spoza map — waluta przyjęta PLN, user dostaje ostrzeżenie. */
  const unknownExchanges = new Set<string>();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rowNum = headerIdx + 2 + i; // 1-based, accounting for header offset
    const paperName = row ? row[colMap.paper]?.trim() : undefined;

    if (!row || row.length < 6) {
      skipped.push({ row: rowNum, reason: 'short_row', paperName });
      continue;
    }

    // Kolumny z indeksem −1 = nieobecne w nagłówku → pole traktowane jako puste
    // (prowizja 0, waluta z giełdy / PLN) zamiast czytania zgadywanego indeksu.
    const at = (idx: number): string | undefined => (idx >= 0 ? row[idx] : undefined);
    const dateStr = at(colMap.date)?.trim();
    const side = at(colMap.side)?.trim();
    const quantity = parseNumber(at(colMap.quantity));
    const price = parseNumber(at(colMap.price));
    const priceCurrency = at(colMap.priceCurrency)?.trim();
    const commission = parseNumber(at(colMap.commission));
    const exchange = at(colMap.exchange)?.trim();
    // Kolumna „Wartość" = kwota rozliczenia w walucie rachunku (PLN), NIE ilość×kurs.
    // Zweryfikowane na 267 wierszach realnego rachunku: dla wierszy jednowalutowych
    // Wartość == ilość×kurs co do grosza (68/68), prowizja nigdy nie wchodzi do Wartości.
    const settleValue = parseNumber(at(colMap.value));
    const settleCurrency = at(colMap.valueCurrency)?.trim();
    const commissionCurrency = at(colMap.commissionCurrency)?.trim();

    // Ochrona przed cichym przesunięciem kolumn (dodatkowy separator w którymś polu):
    // sygnały treści, nie liczba kolumn. Kolumny z indeksem −1 dają undefined = brak sygnału.
    const shiftProblems = detectColumnShift([
      { label: 'Czas transakcji', value: dateStr, kind: 'date' },
      { label: 'Liczba', value: at(colMap.quantity), kind: 'number' },
      { label: 'Kurs', value: at(colMap.price), kind: 'number' },
      { label: 'Prowizja', value: at(colMap.commission), kind: 'number' },
      { label: 'Waluta', value: priceCurrency, kind: 'currency' },
    ]);
    const isoDate = parseBrokerDate(dateStr);
    evidence.date(dateStr, isoDate);
    if (shiftProblems.length > 0) {
      skipped.push({ row: rowNum, reason: 'column_shift', paperName: paperName || undefined });
      warnings.push(columnShiftWarning(rowNum, shiftProblems, rawRowForWarning(row, delimiter)));
      continue;
    }

    // Wspólna walidacja pól (utils.validateTradeFields) — mBank wymaga nazwy papieru,
    // ISIN nie istnieje w eksporcie (resolwowany po imporcie).
    const check = validateTradeFields({ date: dateStr, paperName, side, quantity, price });
    if (!check.ok) {
      skipped.push(
        check.reason === 'invalid_side' && isoDate
          ? unknownSideRow(
              {
                row: rowNum,
                side: side,
                paperName: paperName || undefined,
                headers: headers.map((h) => h.trim()),
                cells: row,
                hint: {
                  date: isoDate.slice(0, 10),
                  amount: settleValue || undefined,
                  currency: settleCurrency || priceCurrency || undefined,
                  symbol: paperName,
                },
              },
              ctx,
            )
          : { row: rowNum, reason: check.reason, paperName: paperName || undefined },
      );
      continue;
    }

    if (!isoDate) {
      skipped.push({ row: rowNum, reason: 'invalid_date', paperName });
      continue;
    }
    const value = roundTo2(quantity * price);
    // Infer currency from exchange column when price currency is empty
    const inferred = priceCurrency ? undefined : currencyFromExchange(exchange);
    const currency = priceCurrency || inferred || 'PLN';
    if (!priceCurrency && inferred) exchangeFallback++;
    if (!priceCurrency && !inferred && exchange) unknownExchanges.add(exchange);

    // Waluta rozliczenia z pliku. eMakler to rachunek złotowy — przy papierze
    // notowanym w USD/EUR mBank przewalutowuje po WŁASNYM kursie i obciąża konto
    // kwotą z kolumny „Wartość". Wcześniej paymentCurrency było zaszyte na 'PLN'.
    const paymentCurrency = settleCurrency || 'PLN';

    evidence.trade({
      quantity,
      price,
      value:
        paymentCurrency === currency && !isBondInstrument(paperName ?? '')
          ? settleValue
          : undefined,
      row: rowNum,
      currency,
    });

    // Kurs rozliczenia wprost z pliku (konwencja payment-per-quote, jak Transaction.fxRate
    // i parser XTB): Wartość[PLN] / (ilość × Kurs[USD]). Na realnym rachunku daje
    // 3,54–4,36 dla USD/PLN (mediana 3,7035) z rozrzutem w dniu <0,35% (spread mBanku
    // per zlecenie). Bez tego silnik przeliczał total kursem rynkowym z Yahoo.
    let fxRate: number | undefined;
    if (paymentCurrency !== currency && settleValue > 0 && value > 0) {
      fxRate = roundFxRate(settleValue / value);
    }

    // Prowizja jest naliczana od kwoty W PLN (0,29% zagranica / 0,39% GPW wg taryfy,
    // potwierdzone co do grosza na 114 ze 164 zleceń zagranicznych — reszta to prowizja
    // minimalna). `total` musi zostać w walucie kwotowania, bo silnik liczy przepływ
    // jako total × fxRate — więc prowizję przeliczamy na walutę kwotowania.
    const commissionCcy = commissionCurrency || paymentCurrency;
    let commissionQuote = commission;
    if (commission !== 0 && commissionCcy !== currency) {
      if (fxRate) {
        commissionQuote = roundTo2(commission / fxRate);
      } else {
        commissionQuote = 0; // lepiej pominąć niż doliczyć złotówki do dolarów
        commissionDropped++;
      }
    }
    const total = computeTotal(side as 'K' | 'S', value, commissionQuote);

    if (paymentCurrency !== currency && !fxRate) fxUnavailable++;

    transactions.push({
      date: isoDate,
      paperName: paperName!, // zwalidowane w validateTradeFields wyżej
      isin: paperName!, // Placeholder — resolved after import via ticker name
      quantity: normalizeQuantity(quantity), // szum zmiennoprzecinkowy CSV, bez ucinania ułamków
      side: side as 'K' | 'S',
      price,
      value,
      commission: commissionQuote, // w walucie kwotowania (patrz wyżej); 0 gdy plik jej nie podaje
      total,
      currency, // quote — priceCurrency or inferred from exchange
      paymentCurrency, // waluta rozliczenia z kolumny przy „Wartość" (rachunek eMakler = PLN)
      fxRate, // kurs mBanku z pliku; undefined gdy rozliczenie w walucie kwotowania
      source: 'mbank',
      importBatch,
    });
  }

  // Jedno zagregowane ostrzeżenie gdy w nagłówku brakuje opcjonalnych kolumn —
  // wcześniej kod zgadywał stałe indeksy (prowizja→7, waluta→6, giełda→2) i mógł
  // cicho czytać złe kolumny. Teraz pole jest nieobecne + user dostaje informację.
  const missingCols: string[] = [];
  if (colMap.commission < 0) missingCols.push('Prowizja (przyjęto 0)');
  if (colMap.priceCurrency < 0) missingCols.push('Waluta kursu (inferowana z giełdy lub PLN)');
  if (colMap.exchange < 0) missingCols.push('Giełda (waluta domyślnie PLN)');
  if (colMap.value < 0) missingCols.push('Wartość (brak kursu przewalutowania)');
  if (missingCols.length > 0 && transactions.length > 0) {
    // Ostrzeżenie o brakujących kolumnach zostaje JEDNO i zagregowane — dopisujemy
    // do niego skutek inferencji zamiast mnożyć komunikaty o tej samej przyczynie.
    const fallbackNote =
      exchangeFallback > 0
        ? ` Walutę kwotowania wywnioskowano z kolumny „Giełda" w ${exchangeFallback} transakcjach — ` +
          `sprawdź papiery z LSE, bywają notowane w USD mimo giełdy w GBR.`
        : '';
    warnings.push(
      `mBank: w nagłówku pliku brakuje kolumn: ${missingCols.join('; ')} — ` +
        `zweryfikuj prowizje i waluty zaimportowanych transakcji.${fallbackNote}`,
    );
  }
  if (unknownExchanges.size > 0) {
    warnings.push(
      `mBank: nieznana waluta notowania dla giełd ${[...unknownExchanges].join(', ')} ` +
        `(pusta kolumna waluty, giełda spoza mapy) — przyjęto PLN. Sprawdź ceny tych transakcji.`,
    );
  }
  if (fxUnavailable > 0) {
    warnings.push(
      `mBank: ${fxUnavailable} transakcji w walucie obcej bez kwoty rozliczenia w pliku — ` +
        `kurs przewalutowania nie został wyliczony, silnik użyje kursu rynkowego z dnia transakcji.`,
    );
  }
  if (commissionDropped > 0) {
    warnings.push(
      `mBank: w ${commissionDropped} transakcjach pominięto prowizję — jest podana w innej ` +
        `walucie niż kurs, a bez kwoty rozliczenia nie da się jej przeliczyć.`,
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
 * Detect if CSV content looks like mBank eMakler transaction format.
 * Scans all lines (real exports have ~34 lines of metadata before headers).
 */
export function isMbankFormat(csvContent: string): boolean {
  const lines = csvContent.split('\n');
  for (const line of lines) {
    const lower = normalizeForDetect(line);
    // Real export header: "Czas transakcji;Papier;Giełda;K/S;..."
    // or comma-delimited: "Czas transakcji,Papier,Giełda,K/S,..."
    if (lower.includes('czas transakcji') && lower.includes('papier') && lower.includes('k/s')) {
      return true;
    }
    // Legacy/test format: "Czas;Walor;Giełda;Rodzaj;..."
    if (lower.includes('czas') && lower.includes('walor') && lower.includes('rodzaj')) {
      return true;
    }
  }
  // Also check for mBank metadata markers
  const content = normalizeForDetect(csvContent.substring(0, 2000));
  return content.includes('emakler') && content.includes('historia transakcji');
}

/**
 * Wiersz nagłówka i separator (średnik w starszych eksportach, przecinek w nowszych).
 * Indeksy kolumn wyznacza `resolveTable` — po nazwach, bez zgadywania pozycji.
 */
function findHeaderRow(lines: string[]): {
  headerIdx: number;
  headers: string[];
  delimiter: string;
} {
  const { date, paper, side } = MBANK_TX_SPEC.columns;
  for (let i = 0; i < lines.length; i++) {
    const delimiter = lines[i].includes(';') ? ';' : ',';
    const headers = lines[i].split(delimiter);
    const cols = headers.map(normalizeForDetect);
    if (
      [date, paper, side].every((c) => cols.some((h) => (c.names as readonly string[]).includes(h)))
    ) {
      return { headerIdx: i, headers, delimiter };
    }
  }
  return { headerIdx: -1, headers: [], delimiter: ',' };
}
