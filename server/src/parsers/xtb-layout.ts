import type ExcelJS from 'exceljs';
import type { LayoutReport } from 'shared';
import { normalizeForDetect } from './utils.js';
import { emptyLayout, markCritical, resolveTable, type TableSpec } from './layout-guard.js';

/** Strażnik układu XTB — arkusze skoroszytu i nagłówki dwóch, które czytamy. */

const CASH_SPEC = {
  broker: 'XTB',
  columns: {
    id: { label: 'ID', names: ['id'], role: 'critical' },
    type: { label: 'Type', names: ['type'], role: 'critical' },
    time: { label: 'Time', names: ['time'], role: 'critical' },
    comment: { label: 'Comment', names: ['comment'], role: 'critical' },
    amount: { label: 'Amount', names: ['amount'], role: 'critical' },
    // Szablony różnią się źródłem symbolu; `Ticker` zmienia też znaczenie kwoty sprzedaży.
    ticker: { label: 'Ticker', names: ['ticker'], role: 'expected' },
    instrument: { label: 'Instrument', names: ['instrument'], role: 'expected' },
    symbol: { label: 'Symbol', names: ['symbol'], role: 'variable' },
  },
  ignored: ['product'],
} as const satisfies TableSpec<string>;

const CLOSED_SPEC = {
  broker: 'XTB',
  columns: {
    instrument: { label: 'Instrument', names: ['instrument', 'symbol'], role: 'critical' },
    type: { label: 'Type', names: ['type'], role: 'critical' },
    volume: { label: 'Volume', names: ['volume'], role: 'critical' },
    openPrice: { label: 'Open Price', names: ['open price'], role: 'critical' },
    openTime: { label: 'Open Time', names: ['open time (utc)', 'open time'], role: 'critical' },
    closePrice: { label: 'Close Price', names: ['close price'], role: 'critical' },
    closeTime: { label: 'Close Time', names: ['close time (utc)', 'close time'], role: 'critical' },
    commission: { label: 'Commission', names: ['commission'], role: 'critical' },
    swap: { label: 'Swap', names: ['swap'], role: 'critical' },
    rollover: { label: 'Rollover', names: ['rollover'], role: 'critical' },
    positionId: { label: 'Position ID', names: ['position id', 'position'], role: 'critical' },
    grossProfit: { label: 'Gross Profit', names: ['gross profit', 'gross p/l'], role: 'critical' },
    // Polski szablon nie ma tych dwóch kolumn.
    ticker: { label: 'Ticker', names: ['ticker'], role: 'expected' },
    category: { label: 'Category', names: ['category'], role: 'expected' },
  },
  ignored: [
    'product',
    'profit/loss',
    'purchase value',
    'sale value',
    'stop loss',
    'take profit',
    'sl',
    'tp',
    'margin',
    'open conversion rate',
    'close conversion rate',
    'open origin',
    'close origin',
    'comment',
  ],
} as const satisfies TableSpec<string>;

const KNOWN_SHEETS = ['CASH OPERATION', 'CLOSED', 'OPEN POSITION', 'PENDING ORDERS'];

/** Ile nazw kolumn musi się zgadzać, żeby wiersz uznać za nagłówek (a nie metadane). */
const MIN_HEADER_HITS = 3;
const HEADER_SCAN_ROWS = 25;

function sheetRows(ws: ExcelJS.Worksheet): string[][] {
  const rows: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    // Array.from, bo `row.values` ma dziury — map() by je pominął.
    rows.push(Array.from(row.values as unknown[], (v) => String(v ?? '').trim()).slice(1));
  });
  return rows;
}

/** Wiersz z największą liczbą znanych nazw kolumn; −1 = arkusz bez nagłówka (np. pusty). */
function findHeader(rows: string[][], spec: TableSpec<string>): number {
  const names = new Set(Object.values(spec.columns).flatMap((c) => c.names));
  let best = -1;
  let bestHits = MIN_HEADER_HITS - 1;
  rows.slice(0, HEADER_SCAN_ROWS).forEach((row, i) => {
    const hits = new Set(row.map(normalizeForDetect).filter((c) => names.has(c))).size;
    if (hits > bestHits) [best, bestHits] = [i, hits];
  });
  return best;
}

export function inspectXtbLayout(wb: ExcelJS.Workbook): LayoutReport {
  const report = emptyLayout();
  const find = (name: string) => wb.worksheets.find((ws) => ws.name.toUpperCase().includes(name));

  const merge = (sheet: string, part: LayoutReport) => {
    const tag = (label: string) => `${sheet}: ${label}`;
    report.missing.push(...part.missing.map(tag));
    report.extra.push(...part.extra.map(tag));
    report.unreadAmounts.push(...part.unreadAmounts.map(tag));
    report.headers.push(...part.headers.map(tag));
    for (const problem of part.problems) markCritical(report, `arkusz „${sheet}": ${problem}`);
    if (part.status === 'extra' && report.status === 'ok') report.status = 'extra';
  };

  for (const [name, spec] of [
    ['CASH OPERATION', CASH_SPEC],
    ['CLOSED', CLOSED_SPEC],
  ] as Array<[string, TableSpec<string>]>) {
    const ws = find(name);
    if (!ws) continue;
    const rows = sheetRows(ws);
    const headerIdx = findHeader(rows, spec);
    if (headerIdx < 0) continue;
    const { col, layout } = resolveTable(spec, rows[headerIdx], rows.slice(headerIdx + 1));
    if (spec === CASH_SPEC && col.ticker < 0 && col.instrument < 0 && col.symbol < 0) {
      markCritical(layout, 'brakuje kolumny z symbolem („Ticker", „Instrument" albo „Symbol").');
    }
    merge(ws.name, layout);
  }

  // Sam brak arkusza zamkniętych pozycji jest dozwolony (parser ostrzega). Brak RAZEM
  // z nieznanym arkuszem wygląda na zmianę nazwy — zniknęłyby transakcje CFD.
  const unknown = wb.worksheets
    .map((ws) => ws.name)
    .filter((n) => !KNOWN_SHEETS.some((known) => n.toUpperCase().includes(known)));
  if (unknown.length > 0) {
    report.extra.push(...unknown.map((n) => `arkusz ${n}`));
    if (report.status === 'ok') report.status = 'extra';
    if (!find('CLOSED')) {
      report.missing.push('arkusz Closed Positions');
      markCritical(
        report,
        `brakuje arkusza „Closed Positions", a w pliku jest nieznany: „${unknown.join('", „')}".`,
      );
    }
  }
  return report;
}
