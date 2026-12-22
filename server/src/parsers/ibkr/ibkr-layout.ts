import type { LayoutReport } from 'shared';
import {
  emptyLayout,
  markCritical,
  resolveTable,
  RowEvidence,
  type TableSpec,
} from '../layout-guard.js';
import {
  extractSectionTables,
  listSectionNames,
  parseIbkrDate,
  parseIbkrNumber,
  type IbkrTable,
  type StatementSource,
} from './html-tables.js';

/**
 * Strażnik układu wyciągu IBKR — sekcje i kolumny.
 *
 * Sekcja bez zdarzeń w danym roku po prostu nie istnieje w wyciągu, więc sam jej brak
 * nic nie znaczy. Rozstrzyga Cash Report: gdy pokazuje niezerową pozycję (np. Dividends),
 * a sekcji szczegółowej nie ma, to zmieniła nazwę — i dane zniknęłyby bez śladu.
 */

const CASH_COLUMNS = {
  date: { label: 'Date', names: ['date'], role: 'critical' },
  description: { label: 'Description', names: ['description'], role: 'critical' },
  amount: { label: 'Amount', names: ['amount'], role: 'critical' },
} as const;

const cashSpec: TableSpec<string> = {
  broker: 'IBKR',
  columns: CASH_COLUMNS,
  ignored: ['code'],
};

/** Sekcje, z których czytamy dane → kolumny, których potrzebują. */
const SECTION_SPECS: Record<string, TableSpec<string>> = {
  Transactions: {
    broker: 'IBKR',
    columns: {
      symbol: { label: 'Symbol', names: ['symbol'], role: 'critical' },
      dateTime: { label: 'Date/Time', names: ['date/time'], role: 'critical' },
      quantity: { label: 'Quantity', names: ['quantity'], role: 'critical' },
      price: { label: 'T. Price', names: ['t. price'], role: 'critical' },
      proceeds: { label: 'Proceeds', names: ['proceeds'], role: 'critical' },
      commission: { label: 'Comm/Fee', names: ['comm/fee', 'comm in ???'], role: 'critical' },
      code: { label: 'Code', names: ['code'], role: 'critical' },
    },
    ignored: ['c. price', 'basis', 'realized p/l', 'mtm p/l', 'mtm in ???', ''],
  },
  CombDiv: cashSpec,
  WithholdingTax: cashSpec,
  CombInt: cashSpec,
  CombFees: cashSpec,
  BrokerFees: cashSpec,
  CombDepWith: cashSpec,
  CorporateActions: {
    broker: 'IBKR',
    columns: {
      reportDate: { label: 'Report Date', names: ['report date'], role: 'critical' },
      dateTime: { label: 'Date/Time', names: ['date/time'], role: 'critical' },
      description: { label: 'Description', names: ['description'], role: 'critical' },
      quantity: { label: 'Quantity', names: ['quantity'], role: 'critical' },
    },
    ignored: ['proceeds', 'value', 'realized p/l', 'code'],
  },
  AccountTransfers: {
    broker: 'IBKR',
    columns: {
      symbol: { label: 'Symbol', names: ['symbol'], role: 'critical' },
      date: { label: 'Date', names: ['date'], role: 'critical' },
      type: { label: 'Type', names: ['type'], role: 'critical' },
      direction: { label: 'Direction', names: ['direction'], role: 'critical' },
      account: { label: 'Xfer Account', names: ['xfer account'], role: 'critical' },
      quantity: { label: 'Qty', names: ['qty'], role: 'critical' },
    },
    ignored: ['xfer company', 'xfer price', 'market value', 'realized p/l', 'cash amount', 'code'],
  },
  TransactionsTax: {
    broker: 'IBKR',
    columns: {
      dateTime: { label: 'Date/Time', names: ['date/time'], role: 'critical' },
      symbol: { label: 'Symbol', names: ['symbol'], role: 'critical' },
      description: { label: 'Description', names: ['description'], role: 'critical' },
      amount: { label: 'Amount', names: ['amount'], role: 'critical' },
    },
    ignored: ['quantity', 'trade price', 'code'],
  },
  ContractInfo: {
    broker: 'IBKR',
    columns: {
      symbol: { label: 'Symbol', names: ['symbol'], role: 'critical' },
      description: { label: 'Description', names: ['description'], role: 'critical' },
      type: { label: 'Type', names: ['type'], role: 'critical' },
      multiplier: { label: 'Multiplier', names: ['multiplier'], role: 'critical' },
      // Akcje i obligacje mają ISIN, opcje — strike i datę wygaśnięcia.
      securityId: { label: 'Security ID', names: ['security id'], role: 'expected' },
      strike: { label: 'Strike', names: ['strike'], role: 'variable' },
      expiry: { label: 'Expiry', names: ['expiry'], role: 'variable' },
    },
    ignored: [
      'conid',
      'underlying',
      'listing exch',
      'delivery month',
      'issuer',
      'maturity',
      'code',
    ],
  },
};

/** Sekcje znane, ale celowo nieczytane (patrz komentarz w sections.ts). */
const IGNORED_SECTIONS = [
  'AccountInformation',
  'CashReport',
  'NAV',
  'OpenPositions',
  'MtmPerfSumByUnderlying',
  'FIFOPerfSumByUnderlying',
  'InterestAccruals',
  'BrokerFeeAccruals',
  'ChangeInDividend',
  'Codes',
  'Footnotes',
  'FxPositions',
  'NetStockPositionSummary',
  'CollSecCustBorr',
  'NonDirectHardToBorrow',
  'ManagedLoanFees',
  'ManagedLoanFeesPre',
  'ManagedLoanFeesPost',
];
const IGNORED_SECTION_PREFIXES = ['StockYieldEnhancementProgram', 'IBKRManagedSecuritiesLent'];

/**
 * Pozycja Cash Report → sekcja, która musi wtedy istnieć. Odsetki i opłaty brokera
 * zamieniały się sekcjami między latami (2021: odsetki stoją w BrokerFees), stąd
 * opcjonalne drugie miejsce wraz z opisem, po którym je tam poznajemy.
 */
const CASH_REPORT_SECTIONS: Array<[RegExp, string, { section: string; description: RegExp }?]> = [
  [/^Trades \((Sales|Purchase)\)$/, 'Transactions'],
  [/^Commissions$/, 'Transactions'],
  [/^(Dividends|Payment In Lieu of Dividends)$/, 'CombDiv'],
  [/^Withholding Tax$/, 'WithholdingTax'],
  [
    /^(Broker|Bond) Interest (Paid|Received)/,
    'CombInt',
    { section: 'BrokerFees', description: /Interest/ },
  ],
  [/^Other Fees$/, 'CombFees'],
  [
    /^(CYEP\/)?Broker Fees Paid and Received$/,
    'BrokerFees',
    { section: 'CombInt', description: /Fee|SYEP|CYEP/ },
  ],
  [/^(Deposits|Withdrawals)$/, 'CombDepWith'],
  [/^Transaction Fees$/, 'TransactionsTax'],
];

function isKnownSection(name: string): boolean {
  return (
    name in SECTION_SPECS ||
    IGNORED_SECTIONS.includes(name) ||
    IGNORED_SECTION_PREFIXES.some((p) => name.startsWith(p))
  );
}

function inspectColumns(name: string, tables: IbkrTable[], report: LayoutReport): void {
  const evidence = new RowEvidence();
  let unreadable = 0;
  let amounts = 0;

  for (const table of tables) {
    // Segment przed pierwszym <th> niesie tylko kontekst (waluta, kategoria).
    if (table.headers.length === 0 || table.rows.length === 0) continue;
    const { col, layout } = resolveTable(
      SECTION_SPECS[name],
      table.headers,
      table.rows.map((r) => r.cells),
    );
    if (name === 'ContractInfo' && col.securityId < 0 && (col.strike < 0 || col.expiry < 0)) {
      markCritical(layout, 'brakuje kolumny „Security ID" (albo „Strike" i „Expiry" dla opcji).');
    }
    report.missing.push(...layout.missing.map((m) => `${name}: ${m}`));
    report.extra.push(...layout.extra.map((e) => `${name}: ${e}`));
    report.unreadAmounts.push(...layout.unreadAmounts.map((e) => `${name}: ${e}`));
    if (layout.status === 'extra' && report.status === 'ok') report.status = 'extra';
    for (const problem of layout.problems) markCritical(report, `sekcja ${name}: ${problem}`);

    const dateIdx = col.dateTime ?? col.date ?? -1;
    const amountIdx = col.amount ?? col.proceeds ?? -1;
    for (const row of table.rows) {
      if (!row.currency) continue; // podsumowania „Total in PLN"
      if (dateIdx >= 0) evidence.date(row.cells[dateIdx], parseIbkrDate(row.cells[dateIdx] ?? ''));
      const raw = amountIdx >= 0 ? row.cells[amountIdx]?.trim() : '';
      if (!raw || raw === '--') continue;
      amounts++;
      if (parseIbkrNumber(raw) === null) unreadable++;
    }
  }
  evidence.applyTo(report);
  if (unreadable > amounts / 5) {
    markCritical(report, `sekcja ${name}: nieczytelny zapis kwot w ${unreadable} wierszach.`);
  }
}

export function inspectIbkrLayout(source: StatementSource): LayoutReport {
  const report = emptyLayout();
  const sections = listSectionNames(source);
  report.headers = sections;

  for (const name of sections) {
    if (name in SECTION_SPECS) inspectColumns(name, extractSectionTables(source, name), report);
  }

  const unknown = sections.filter((s) => !isKnownSection(s));
  if (unknown.length > 0) {
    report.extra.push(...unknown.map((s) => `sekcja ${s}`));
    if (report.status === 'ok') report.status = 'extra';
  }

  const missing = new Set<string>();
  // Nieznana sekcja o kolumnach sekcji, której w pliku brakuje = zmieniona nazwa.
  for (const name of unknown) {
    const tables = extractSectionTables(source, name).filter((t) => t.rows.length > 0);
    for (const [section, spec] of Object.entries(SECTION_SPECS)) {
      if (sections.includes(section)) continue;
      const fits = tables.some((t) => resolveTable(spec, t.headers).layout.missing.length === 0);
      if (fits) missing.add(section);
    }
  }
  if (!sections.includes('CashReport')) missing.add('CashReport');
  for (const table of extractSectionTables(source, 'CashReport')) {
    for (const row of table.rows) {
      const rule = CASH_REPORT_SECTIONS.find(([re]) => re.test(row.cells[0] ?? ''));
      if (!rule) continue;
      const [, section, elsewhere] = rule;
      if (sections.includes(section) || missing.has(section)) continue;
      if (!row.cells.slice(1).some((c) => (parseIbkrNumber(c) ?? 0) !== 0)) continue;
      const foundElsewhere =
        elsewhere &&
        extractSectionTables(source, elsewhere.section).some((t) =>
          t.rows.some((r) => r.cells.some((c) => elsewhere.description.test(c))),
        );
      if (!foundElsewhere) missing.add(section);
    }
  }
  if (sections.includes('Transactions') && !sections.includes('ContractInfo')) {
    missing.add('ContractInfo');
  }
  if (missing.size > 0) {
    const names = [...missing];
    report.missing.push(...names.map((s) => `sekcja ${s}`));
    const hint = unknown.length > 0 ? ` Nowe sekcje w pliku: ${unknown.join(', ')}.` : '';
    markCritical(report, `brakuje sekcji: ${names.join(', ')}.${hint}`);
  }
  return report;
}
