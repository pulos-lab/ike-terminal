/**
 * Publiczne API parsera IBKR: plik HTML (Activity Statement) → typy domenowe.
 * Integracja z registry/import-service następuje przez CombinedBrokerParser (PR4).
 */
import { isIbkrStatementHtml, parseIbkrStatementHtml } from './ibkr-statement.js';
import type { LayoutReport } from 'shared';
import {
  extractSectionTables,
  loadStatement,
  parseIbkrNumber,
  type StatementSource,
} from './html-tables.js';
import { CashTally, isAwaitingOrIgnored } from '../balance-check.js';
import { inspectIbkrLayout } from './ibkr-layout.js';
import { mapIbkrStatement, type IbkrMappedStatement } from './ibkr-mapper.js';

export type { IbkrMappedStatement, IbkrSplitMarker, IbkrIsinChangeMarker } from './ibkr-mapper.js';
export type { IbkrStatement } from './section-types.js';
export { parseIbkrStatementHtml, isIbkrStatementHtml } from './ibkr-statement.js';
export { parseOptionSymbol, toOccTicker, toOptionPseudoIsin } from './symbols.js';

export interface IbkrParseOutput extends IbkrMappedStatement {
  /** Numer konta z sekcji Account Information (do komunikatów UI). */
  account?: string;
  baseCurrency?: string;
  layout: LayoutReport;
  /** Ending − Starting Cash z Cash Report, porównywalne z operacjami i transakcjami. */
  cashFromBalances?: Map<string, number>;
}

export function isIbkrFormat(buffer: Buffer): boolean {
  return isIbkrStatementHtml(buffer.toString('utf-8'));
}

export function parseIbkrFile(buffer: Buffer, importBatch: string): IbkrParseOutput {
  const warnings: string[] = [];
  const doc = loadStatement(buffer.toString('utf-8'));
  const statement = parseIbkrStatementHtml(doc, warnings);
  const mapped = mapIbkrStatement(statement, importBatch);
  mapped.warnings.unshift(...warnings);
  return {
    ...mapped,
    account: statement.account,
    baseCurrency: statement.baseCurrency,
    layout: inspectIbkrLayout(doc),
    cashFromBalances: cashFromBalances(doc, mapped),
  };
}

function cashFromBalances(
  doc: StatementSource,
  mapped: IbkrMappedStatement,
): Map<string, number> | undefined {
  const cash = new CashTally();
  let found = false;
  for (const table of extractSectionTables(doc, 'CashReport')) {
    for (const row of table.rows) {
      // Tylko bloki walutowe — „Base Currency Summary" powtarza je w walucie bazowej.
      if (!row.currency || !/^[A-Z]{3}$/.test(row.currency)) continue;
      const sign = { 'Ending Cash': 1, 'Starting Cash': -1 }[row.cells[0]];
      const amount = sign && parseIbkrNumber(row.cells[1] ?? '');
      if (!sign || typeof amount !== 'number') continue;
      cash.add(row.currency, sign * amount);
      found = true;
    }
  }
  if (!found) return undefined;
  // FTT dochodzi do prowizji dopiero w import-service, więc transakcje go tu nie mają.
  for (const tax of mapped.transactionTaxes) {
    const tx = mapped.transactions.find((t) => t.isin === tax.isin);
    if (tx) cash.add(tx.currency, tax.amount);
  }
  for (const s of mapped.skipped) {
    const { amount, currency } = s.raw?.hint ?? {};
    if (!isAwaitingOrIgnored(s) || !amount || !currency) continue;
    // Podpowiedź do skrzynki niesie samą wartość transakcji, a z salda zeszła też prowizja.
    const commission = Number(s.raw?.cells[s.raw.headers?.indexOf('Comm/Fee') ?? -1]) || 0;
    cash.add(currency, -(amount + commission));
  }
  return cash.totals;
}
