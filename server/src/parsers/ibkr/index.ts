/**
 * Publiczne API parsera IBKR: plik HTML (Activity Statement) → typy domenowe.
 * Integracja z registry/import-service następuje przez CombinedBrokerParser (PR4).
 */
import { isIbkrStatementHtml, parseIbkrStatementHtml } from './ibkr-statement.js';
import type { LayoutReport } from 'shared';
import { loadStatement } from './html-tables.js';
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
  };
}
