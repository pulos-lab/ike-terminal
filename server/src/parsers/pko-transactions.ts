import Papa from 'papaparse';
import type { Transaction, SkippedRow, ParseResult } from 'shared';
import { applyIsinAlias, isBondInstrument } from 'shared';
import {
  normalizeForDetect,
  parseNumber,
  computeTotal,
  roundTo2,
  roundFxRate,
  validateTradeFields,
  parseBrokerDate,
  detectColumnShift,
  columnShiftWarning,
  rawRowForWarning,
} from './utils.js';
import { resolveTable, RowEvidence, type TableSpec } from './layout-guard.js';
import type { ParserContext } from './registry.js';
import { unknownSideRow } from './alias-ops.js';

/**
 * Parser PKO BP Biuro Maklerskie (Supermakler) — „Raport transakcji" CSV.
 *
 * Format: separator średnik, UTF-8 z BOM, CRLF, nagłówek nazwany. Istnieją DWA
 * pokolenia nazw kolumn — bieżące (2026):
 *   Czas zawarcia;Walor;Giełda;Waluta notowania;Oferta;Ilość;Kurs;Waluta Kurs;
 *   Wartość;Waluta Wartość;Prowizja;Waluta Prowizja;Numer transakcji;
 *   Status zlecenia;Data rozliczenia;Id zlecenia;Kwota nieopłacona;
 *   Waluta Kwota nieopłacona;Kurs przewalutowania
 * i archiwalne (2021, `public-samples/pl-archiwum-2021/myfund__PKOBP.csv`):
 *   Czas zawarcia;Walor(Portfel);Oferta;Ilość;Kurs;Kurs - waluta;Wartość;
 *   Wartość - waluta;Prowizja;Prowizja - waluta;Nr.transakcji;Data rozliczenia;
 *   Kwota nieopłacona;Status zlecenia;ID zlecenia;Giełda;Kurs przewalutowania;
 * Między pokoleniami zmieniły się NAZWY, KOLEJNOŚĆ kolumn i format daty
 * (`2021-10-06` → `06-10-2021`) — mapujemy wyłącznie po nazwach (lekcja
 * z Trading 212), nigdy po indeksach.
 *
 * Pułapki formatu (zmierzone na realnym eksporcie z 2026-08, 119 wierszy):
 * - OSTATNI WIERSZ TO STOPKA SUM — bez daty i waloru, za to z sumami ilości,
 *   wartości i prowizji. Sumuje TAKŻE wiersze anulowane, więc nie nadaje się na
 *   sumę kontrolną importu (→ skip `summary_row`).
 * - `Status zlecenia` = „Unieważnione" dla transakcji wycofanych przez giełdę
 *   (9 z 119 wierszy, 10 838,80 PLN). Wpuszczenie ich zawyżyłoby sprzedaże,
 *   więc → skip `cancelled_trade` + zbiorcze ostrzeżenie (user musi wiedzieć,
 *   czemu liczba wierszy w pliku ≠ liczba transakcji).
 * - Prowizja jest rozdzielona między fills jednego zlecenia BEZ proporcji
 *   (0,00 obok 1,90 w sąsiednich wierszach), ale suma per `Id zlecenia` daje
 *   równą stawkę (0,190% na realnym rachunku). Bierzemy ją per wiersz wprost —
 *   suma po imporcie zgadza się co do grosza.
 * - Papier to 9-znakowy SKRÓT GPW (ELEKTROTI, CYBERFLKS), ISIN-u NIE MA →
 *   pseudo-ISIN = skrót (konwencja mBank), resolver dopina realny ticker:
 *   biznesradarowy `short_name` TO dokładnie ten skrót, więc `findByName`
 *   trafia bez zgadywania (zmierzone: 17/17 walorów realnego pliku).
 * - Archiwalne pliki niosą sufiks rynku w walorze (SIMFABRIC-NC) — NIE ścinamy
 *   go (wzorzec Bossy: `-NC` włącza guard NewConnectu w resolverze).
 *
 * Waluty: realny plik jest w całości złotowy (`Kurs przewalutowania` i „Kwota
 * nieopłacona" puste w każdym wierszu), a konwencji kolumny kursu nie da się
 * z niego odczytać. Dlatego przy rozjeździe walut kurs liczymy Z KWOT
 * (`Wartość` / (ilość × `Kurs`) — konwencja payment-per-quote, jak w mBanku),
 * a kolumna z pliku służy tylko do kontroli: rozjazd > 2% idzie w ostrzeżenie.
 */

/** Nazwy kolumn obu pokoleń eksportu — po `normalizeForDetect`. */
const PKO_TX_SPEC = {
  broker: 'PKO BP',
  columns: {
    date: { label: 'Czas zawarcia', names: ['czas zawarcia'], role: 'critical' },
    paper: { label: 'Walor', names: ['walor', 'walor(portfel)'], role: 'critical' },
    exchange: { label: 'Giełda', names: ['gielda'], role: 'critical' },
    side: { label: 'Oferta', names: ['oferta'], role: 'critical' },
    quantity: { label: 'Ilość', names: ['ilosc'], role: 'critical' },
    price: { label: 'Kurs', names: ['kurs'], role: 'critical' },
    // Kolumny nie ma w archiwalnych plikach (2021).
    quoteCurrency: { label: 'Waluta notowania', names: ['waluta notowania'], role: 'expected' },
    priceCurrency: {
      label: 'Waluta Kurs',
      names: ['waluta kurs', 'kurs - waluta'],
      role: 'critical',
    },
    value: { label: 'Wartość', names: ['wartosc'], role: 'critical' },
    valueCurrency: {
      label: 'Waluta Wartość',
      names: ['waluta wartosc', 'wartosc - waluta'],
      role: 'critical',
    },
    commission: { label: 'Prowizja', names: ['prowizja'], role: 'critical' },
    commissionCurrency: {
      label: 'Waluta Prowizja',
      names: ['waluta prowizja', 'prowizja - waluta'],
      role: 'critical',
    },
    transactionId: {
      label: 'Numer transakcji',
      names: ['numer transakcji', 'nr.transakcji'],
      role: 'critical',
    },
    status: { label: 'Status zlecenia', names: ['status zlecenia'], role: 'critical' },
    fxRate: { label: 'Kurs przewalutowania', names: ['kurs przewalutowania'], role: 'critical' },
  },
  arithmetic: {
    value: 'value',
    exact: (cell) =>
      cell('valueCurrency') !== '' &&
      cell('valueCurrency') === (cell('quoteCurrency') || cell('priceCurrency')) &&
      !isBondInstrument(cell('paper')),
  },
  ignored: [
    'data rozliczenia',
    'id zlecenia',
    'kwota nieoplacona',
    'waluta kwota nieoplacona',
    'kwota nieoplacona - waluta',
  ],
} as const satisfies TableSpec<string>;

/** Statusy zlecenia oznaczające transakcję DOSZŁĄ DO SKUTKU (oba pokolenia). */
const EXECUTED_STATUSES = new Set(['zrealizowane', 'wykonane']);

/**
 * Kody giełd PKO → waluta notowania. Realne pliki znają dwa: „WWA" (2026)
 * i „POL-GPW" (2021) — oba złotowe, oba używane także dla NewConnectu
 * (archiwalny sampel ma SIMFABRIC-NC z giełdą POL-GPW). Kodów rynków
 * zagranicznych nie znamy z żadnego pliku, więc ich NIE zgadujemy —
 * nierozpoznany kod bez kolumn walutowych daje ostrzeżenie.
 */
const EXCHANGE_CURRENCY: Record<string, string> = {
  wwa: 'PLN',
  'pol-gpw': 'PLN',
};

/** Trójka kolumn, po której rozpoznajemy nagłówek PKO. */
function isPkoHeader(cells: string[]): boolean {
  const cols = cells.map((c) => normalizeForDetect(c ?? ''));
  const { date, side, transactionId } = PKO_TX_SPEC.columns;
  return [date, side, transactionId].every((c) =>
    cols.some((h) => (c.names as readonly string[]).includes(h)),
  );
}

/** Indeks wiersza nagłówka; −1 gdy go nie ma. */
function findHeaderRow(rows: string[][]): number {
  return rows.findIndex((r) => isPkoHeader(r ?? []));
}

/**
 * Detekcja formatu PKO — po nazwach kolumn nagłówka. Trójka „Czas zawarcia" +
 * „Oferta" + „Numer transakcji"/„Nr.transakcji" jest rozłączna z pozostałymi
 * parserami: mBank wymaga „Rodzaj"/„K/S", Bossa kolumny „ISIN", ING „Numer
 * zlecenia" albo bezgłówkowego kształtu wiersza (drugie pole = liczba).
 */
export function isPkoFormat(csvContent: string): boolean {
  const lines = csvContent.split('\n').filter((l) => l.trim() !== '');
  return lines.slice(0, 10).some((line) => isPkoHeader(line.split(';')));
}

export function parsePkoTransactions(
  csvContent: string,
  importBatch: string,
  ctx?: ParserContext,
): ParseResult<Transaction> {
  const parsed = Papa.parse(csvContent.trim(), {
    delimiter: ';',
    header: false,
    skipEmptyLines: true,
  });

  const rows = parsed.data as string[][];
  const transactions: Transaction[] = [];
  const skipped: SkippedRow[] = [];
  const warnings: string[] = [];

  const headerIdx = findHeaderRow(rows);
  if (headerIdx < 0) return { data: [], skipped: [] };
  const { col: colMap, layout } = resolveTable(
    PKO_TX_SPEC,
    rows[headerIdx],
    rows.slice(headerIdx + 1),
  );
  const evidence = new RowEvidence();

  /** Statusy odrzuconych wierszy → licznik, do zbiorczego ostrzeżenia. */
  const cancelledByStatus = new Map<string, number>();
  /** Kody giełd, dla których nie znamy waluty i nie było kolumny walutowej. */
  const unknownExchanges = new Set<string>();
  /** Wiersze, w których „Wartość" ≠ ilość × kurs (± tolerancja). */
  let valueMismatches = 0;
  /** Wiersze, w których kolumna „Kurs przewalutowania" ≠ kurs z kwot. */
  let fxRateMismatches = 0;

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const rowNum = i + 1;
    const at = (idx: number) => (idx >= 0 ? (row[idx]?.trim() ?? '') : '');

    const dateStr = at(colMap.date);
    const paper = at(colMap.paper);
    const valueStr = at(colMap.value);

    // Stopka: sumy bez daty i waloru. Świadomy skip BEZ `raw` — nie ma czego
    // wyjaśniać w skrzynce, a wartości i tak obejmują wiersze anulowane.
    if (!dateStr && !paper && (valueStr || at(colMap.quantity))) {
      skipped.push({ row: rowNum, reason: 'summary_row' });
      continue;
    }

    const statusNorm = normalizeForDetect(at(colMap.status));
    if (statusNorm && !EXECUTED_STATUSES.has(statusNorm)) {
      const label = at(colMap.status);
      cancelledByStatus.set(label, (cancelledByStatus.get(label) ?? 0) + 1);
      skipped.push({ row: rowNum, reason: 'cancelled_trade', paperName: paper });
      continue;
    }

    const qtyStr = at(colMap.quantity);
    const priceStr = at(colMap.price);
    const commissionStr = at(colMap.commission);

    // Ochrona przed przesunięciem kolumn — sygnały treści, nie liczba kolumn.
    const shiftProblems = detectColumnShift([
      { label: 'Czas zawarcia', value: dateStr, kind: 'date' },
      { label: 'Ilość', value: qtyStr, kind: 'number' },
      { label: 'Kurs', value: priceStr, kind: 'number' },
      { label: 'Wartość', value: valueStr, kind: 'number' },
      { label: 'Prowizja', value: commissionStr, kind: 'number' },
      { label: 'Waluta Kurs', value: at(colMap.priceCurrency), kind: 'currency' },
      { label: 'Waluta Wartość', value: at(colMap.valueCurrency), kind: 'currency' },
    ]);
    const isoDate = parseBrokerDate(dateStr);
    evidence.date(dateStr, isoDate);
    if (shiftProblems.length > 0) {
      skipped.push({ row: rowNum, reason: 'column_shift', paperName: paper });
      warnings.push(columnShiftWarning(rowNum, shiftProblems, rawRowForWarning(row, ';')));
      continue;
    }

    const sideNorm = normalizeForDetect(at(colMap.side));
    const side: 'K' | 'S' | '' =
      sideNorm === 'kupno' || sideNorm === 'k'
        ? 'K'
        : sideNorm === 'sprzedaz' || sideNorm === 's'
          ? 'S'
          : '';
    const quantity = parseNumber(qtyStr);
    const price = parseNumber(priceStr);

    const check = validateTradeFields({
      date: dateStr,
      paperName: paper,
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
                side: at(colMap.side),
                paperName: paper,
                headers: rows[headerIdx],
                cells: row,
                hint: {
                  date: isoDate.slice(0, 10),
                  amount: parseNumber(valueStr) || undefined,
                  currency: at(colMap.valueCurrency) || undefined,
                  symbol: paper,
                },
              },
              ctx,
            )
          : { row: rowNum, reason: check.reason, paperName: paper },
      );
      continue;
    }

    if (!isoDate) {
      skipped.push({ row: rowNum, reason: 'invalid_date', paperName: paper });
      continue;
    }
    const commission = parseNumber(commissionStr);
    const expectedValue = roundTo2(quantity * price);
    const value = valueStr ? parseNumber(valueStr) : expectedValue;

    const exchange = normalizeForDetect(at(colMap.exchange));
    const quoteCurrency = at(colMap.quoteCurrency) || at(colMap.priceCurrency);
    const currency = quoteCurrency || EXCHANGE_CURRENCY[exchange] || 'PLN';
    if (!quoteCurrency && exchange && !EXCHANGE_CURRENCY[exchange]) unknownExchanges.add(exchange);
    const paymentCurrency = at(colMap.valueCurrency) || currency;

    // Kontrola spójności kwot — TYLKO w jednej walucie: przy rozliczeniu w innej
    // walucie niż notowanie „Wartość" z definicji nie równa się ilość × kurs
    // (o to chodzi w kursie niżej). Papier notowany w % nominału (obligacje
    // Catalyst) rozjedzie się tu z natury — ostrzegamy, ale wiersza nie odrzucamy.
    if (
      paymentCurrency === currency &&
      Math.abs(value - expectedValue) > Math.max(0.02, expectedValue * 0.005)
    ) {
      valueMismatches++;
    }

    evidence.trade({
      quantity,
      price,
      value: paymentCurrency === currency && !isBondInstrument(paper) ? value : undefined,
    });

    // Kurs bierzemy Z KWOT (payment-per-quote), a nie z kolumny pliku — jej
    // konwencji nie potwierdza żaden realny plik. Kolumna służy do kontroli.
    let fxRate: number | undefined;
    if (paymentCurrency !== currency) {
      const implied = expectedValue > 0 ? roundFxRate(value / expectedValue) : 0;
      const fromFile = parseNumber(at(colMap.fxRate));
      if (implied > 0) {
        fxRate = implied;
        if (fromFile > 0 && Math.abs(fromFile - implied) / implied > 0.02) fxRateMismatches++;
      } else if (fromFile > 0) {
        fxRate = fromFile;
      }
    }

    // Pseudo-ISIN = skrót GPW (konwencja mBank); alias PDA→akcje (ZKA1→ZABKA)
    // przed zapisem, żeby obie nogi pozycji zbiegły do jednego papieru.
    const alias = applyIsinAlias(paper, paper, isoDate);

    transactions.push({
      date: isoDate,
      paperName: alias.paperName,
      isin: alias.isin,
      quantity: Math.round(quantity),
      side: side as 'K' | 'S',
      price,
      value: roundTo2(value),
      commission,
      total: computeTotal(side as 'K' | 'S', roundTo2(value), commission),
      currency,
      paymentCurrency,
      fxRate,
      source: 'pko',
      importBatch,
    });
  }

  const cancelledTotal = [...cancelledByStatus.values()].reduce((s, n) => s + n, 0);
  if (cancelledTotal > 0) {
    const breakdown = [...cancelledByStatus.entries()]
      .map(([status, count]) => `„${status}" — ${count}`)
      .join('; ');
    warnings.push(
      `PKO: pominięto ${cancelledTotal} wierszy o statusie innym niż „Zrealizowane" ` +
        `(${breakdown}). To zlecenia wycofane — nie są transakcjami, ale liczy je ` +
        `wiersz podsumowania na końcu raportu.`,
    );
  }
  if (unknownExchanges.size > 0) {
    warnings.push(
      `PKO: nieznane kody giełd (${[...unknownExchanges].join(', ').toUpperCase()}) w pliku bez ` +
        `kolumny waluty notowania — przyjęto PLN. Zgłoś ten plik, jeśli dotyczy rynku zagranicznego.`,
    );
  }
  if (valueMismatches > 0) {
    warnings.push(
      `PKO: w ${valueMismatches} wierszach „Wartość" różni się od ilość × kurs — sprawdź te ` +
        `transakcje. Typowa przyczyna to papier notowany w % nominału (obligacje Catalyst).`,
    );
  }
  if (fxRateMismatches > 0) {
    warnings.push(
      `PKO: w ${fxRateMismatches} wierszach „Kurs przewalutowania" z pliku różni się o >2% od ` +
        `kursu wyliczonego z kwot — użyto kursu z kwot. Zgłoś ten plik, żebyśmy ustalili ` +
        `konwencję kolumny.`,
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
