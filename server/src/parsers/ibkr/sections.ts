/**
 * Parsery sekcji wyciągu IBKR: HTML → model pośredni (section-types.ts).
 *
 * Sekcje świadomie IGNOROWANE (nie-cashowe, accruale albo duplikaty danych transakcyjnych):
 * NAV, CashReport, OpenPositions, MtmPerfSumByUnderlying, FIFOPerfSumByUnderlying,
 * InterestAccruals, BrokerFeeAccruals, ChangeInDividend, Codes, Footnotes, FxPositions,
 * NetStockPositionSummary, CollSecCustBorr, NonDirectHardToBorrow,
 * StockYieldEnhancementProgramSecuritiesLent* (cash z SYEP jest w BrokerFees),
 * ManagedLoanFees* (accruale; zrealizowane opłaty są w BrokerFees).
 */
import {
  extractSectionTables,
  cellsToRecord,
  parseIbkrNumber,
  parseIbkrDate,
  type StatementSource,
} from './html-tables.js';
import { parseOptionSymbol, normalizeBondSymbol, normalizeOccSymbol } from './symbols.js';
import type {
  IbkrTrade,
  IbkrStockInstrument,
  IbkrOptionInstrument,
  IbkrBondInstrument,
  IbkrCashRow,
  IbkrCorporateActionRow,
  IbkrTransferRow,
  IbkrTransactionTaxRow,
} from './section-types.js';

/** Sekcja Account Information — tabela klucz/wartość bez nagłówków th. */
export function parseAccountInformation(html: StatementSource): {
  account?: string;
  baseCurrency?: string;
} {
  const result: { account?: string; baseCurrency?: string } = {};
  for (const table of extractSectionTables(html, 'AccountInformation')) {
    for (const row of table.rows) {
      if (row.cells.length < 2) continue;
      const [key, value] = row.cells;
      if (key === 'Account') result.account = value;
      if (key === 'Base Currency') result.baseCurrency = value;
    }
  }
  return result;
}

export function parseTrades(html: StatementSource, warnings: string[]): IbkrTrade[] {
  const trades: IbkrTrade[] = [];
  for (const table of extractSectionTables(html, 'Transactions')) {
    // Kolumna prowizji zmienia nazwę między blokami tej samej tabeli:
    // "Comm/Fee" (akcje/opcje/obligacje — prowizja w walucie bloku) vs
    // "Comm in PLN" (Forex — prowizja ZAWSZE w walucie bazowej konta,
    // także dla par bez PLN, np. EUR.USD pod blokiem USD).
    const commHeader = table.headers.find((h) => h === 'Comm/Fee' || h.startsWith('Comm in '));
    const commCurrency = commHeader?.startsWith('Comm in ')
      ? commHeader.slice('Comm in '.length).trim()
      : undefined;
    for (const row of table.rows) {
      const rec = cellsToRecord(table.headers, row.cells);
      const symbol = rec['Symbol'];
      const dateTime = parseIbkrDate(rec['Date/Time'] ?? '');
      const quantity = parseIbkrNumber(rec['Quantity'] ?? '');
      const tPrice = parseIbkrNumber(rec['T. Price'] ?? '');
      const proceeds = parseIbkrNumber(rec['Proceeds'] ?? '');
      const commFee = parseIbkrNumber((commHeader ? rec[commHeader] : '') ?? '') ?? 0;
      if (!symbol || !dateTime || quantity === null || tPrice === null || proceeds === null) {
        warnings.push(`IBKR Trades: pominięto niekompletny wiersz "${row.cells.join('|')}"`);
        continue;
      }
      if (!row.assetClass || !row.currency) {
        warnings.push(`IBKR Trades: wiersz "${symbol}" bez kontekstu kategorii/waluty — pominięto`);
        continue;
      }
      trades.push({
        assetClass: row.assetClass,
        currency: row.currency,
        symbol,
        dateTime,
        quantity,
        tPrice,
        proceeds,
        commFee,
        commCurrency,
        codes: (rec['Code'] ?? '')
          .split(';')
          .map((c) => c.trim())
          .filter(Boolean),
      });
    }
  }
  return trades;
}

/**
 * Financial Instrument Information — do trzech tabel (Stocks / Options / Bonds) w jednym body.
 * Rozpoznajemy tabelę po zestawie nagłówków, nie po kolejności (zestawy różnią się między latami).
 */
export function parseContractInfo(html: StatementSource): {
  stocks: IbkrStockInstrument[];
  options: IbkrOptionInstrument[];
  bonds: IbkrBondInstrument[];
} {
  const stocks: IbkrStockInstrument[] = [];
  const options: IbkrOptionInstrument[] = [];
  const bonds: IbkrBondInstrument[] = [];

  for (const table of extractSectionTables(html, 'ContractInfo')) {
    const hasStrike = table.headers.includes('Strike');
    const hasMaturity = table.headers.includes('Maturity');
    for (const row of table.rows) {
      const rec = cellsToRecord(table.headers, row.cells);
      if (hasStrike) {
        // Tabela opcji. Strike/Expiry z kolumn; underlying z kolumny (2024+) albo z symbolu.
        const tradeSymbol = rec['Description'] ?? '';
        const parsed = parseOptionSymbol(tradeSymbol);
        const strike = parseIbkrNumber(rec['Strike'] ?? '');
        const expiry = rec['Expiry'] ?? parsed?.expiry;
        const optionType = (rec['Type'] ?? parsed?.optionType) as 'C' | 'P' | undefined;
        if (!tradeSymbol || strike === null || !expiry || !optionType) continue;
        options.push({
          occSymbol: normalizeOccSymbol(rec['Symbol'] ?? ''),
          tradeSymbol,
          listingExch: rec['Listing Exch'] || undefined,
          multiplier: parseIbkrNumber(rec['Multiplier'] ?? '') ?? 100,
          expiry,
          optionType,
          strike,
          underlying: rec['Underlying'] || parsed?.underlying,
        });
      } else if (hasMaturity || row.assetClass === 'Bonds') {
        const symbol = normalizeBondSymbol(rec['Symbol'] ?? '');
        const isin = rec['Security ID'] ?? '';
        if (!symbol || !isin) continue;
        bonds.push({
          symbol,
          description: rec['Description'] ?? symbol,
          isin,
          maturity: rec['Maturity'] || undefined,
        });
      } else {
        // Symbol bywa listą aliasów po przecinku, gdy ticker zmienił się w ciągu roku
        // ("META, FB") — rejestrujemy każdy alias, żeby wszystkie transakcje trafiły
        // w ten sam ISIN.
        const symbols = (rec['Symbol'] ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const isin = rec['Security ID'] ?? '';
        if (symbols.length === 0 || !isin) continue;
        for (const symbol of symbols) {
          stocks.push({
            symbol,
            description: rec['Description'] ?? symbol,
            isin,
            listingExch: rec['Listing Exch'] || undefined,
            type: rec['Type'] ?? '',
          });
        }
      }
    }
  }
  return { stocks, options, bonds };
}

/** Wspólny parser sekcji cash: Date | Description | Amount (+ opcjonalny Code). */
function parseCashSection(html: StatementSource, sectionName: string): IbkrCashRow[] {
  const rows: IbkrCashRow[] = [];
  for (const table of extractSectionTables(html, sectionName)) {
    for (const row of table.rows) {
      const rec = cellsToRecord(table.headers, row.cells);
      const date = parseIbkrDate(rec['Date'] ?? '');
      const amount = parseIbkrNumber(rec['Amount'] ?? '');
      const description = rec['Description'] ?? '';
      if (!date || amount === null || !description) continue;
      if (!row.currency) continue; // wiersze podsumowań "Total in PLN" nie mają kontekstu waluty
      rows.push({ date, description, amount, currency: row.currency });
    }
  }
  return rows;
}

export const parseDividends = (html: StatementSource) => parseCashSection(html, 'CombDiv');
export const parseWithholdingTax = (html: StatementSource) =>
  parseCashSection(html, 'WithholdingTax');
export const parseInterest = (html: StatementSource) => parseCashSection(html, 'CombInt');
export const parseFees = (html: StatementSource) => parseCashSection(html, 'CombFees');
export const parseBrokerFees = (html: StatementSource) => parseCashSection(html, 'BrokerFees');
export const parseDepositsWithdrawals = (html: StatementSource) =>
  parseCashSection(html, 'CombDepWith');

/**
 * Sales Tax (VAT od prowizji/opłat) istnieje w wyciągu WYŁĄCZNIE jako agregat
 * w Cash Report — nie ma sekcji szczegółowej. Zwracamy sumę per waluta;
 * mapper emituje jedną operację `fee` per waluta (data = koniec okresu wyciągu),
 * żeby saldo gotówki zgadzało się z wyciągiem.
 */
export function parseCashReportSalesTax(
  html: StatementSource,
): Array<{ currency: string; amount: number }> {
  const result: Array<{ currency: string; amount: number }> = [];
  for (const table of extractSectionTables(html, 'CashReport')) {
    for (const row of table.rows) {
      // CashReport ma bloki per waluta oraz "Base Currency Summary" — bierzemy tylko
      // bloki walutowe (ISO), inaczej zliczylibyśmy podatek drugi raz z sumy bazowej.
      if (!row.currency || !/^[A-Z]{3}$/.test(row.currency)) continue;
      if (row.cells[0] !== 'Sales Tax') continue;
      const amount = parseIbkrNumber(row.cells[1] ?? '');
      if (amount !== null && amount !== 0) result.push({ currency: row.currency, amount });
    }
  }
  return result;
}

export function parseCorporateActions(html: StatementSource): IbkrCorporateActionRow[] {
  const rows: IbkrCorporateActionRow[] = [];
  for (const table of extractSectionTables(html, 'CorporateActions')) {
    for (const row of table.rows) {
      const rec = cellsToRecord(table.headers, row.cells);
      const reportDate = parseIbkrDate(rec['Report Date'] ?? '');
      const date = parseIbkrDate((rec['Date/Time'] ?? '').split(',')[0] ?? '');
      const quantity = parseIbkrNumber(rec['Quantity'] ?? '');
      const description = rec['Description'] ?? '';
      if (!reportDate || !date || quantity === null || !description) continue;
      rows.push({
        reportDate,
        date,
        description,
        quantity,
        assetClass: row.assetClass ?? '',
        currency: row.currency ?? '',
      });
    }
  }
  return rows;
}

export function parseTransfers(html: StatementSource): IbkrTransferRow[] {
  const rows: IbkrTransferRow[] = [];
  for (const table of extractSectionTables(html, 'AccountTransfers')) {
    for (const row of table.rows) {
      const rec = cellsToRecord(table.headers, row.cells);
      const date = parseIbkrDate(rec['Date'] ?? '');
      const quantity = parseIbkrNumber(rec['Qty'] ?? '');
      const direction = rec['Direction'];
      if (!date || quantity === null || (direction !== 'In' && direction !== 'Out')) continue;
      rows.push({
        symbol: rec['Symbol'] ?? '',
        date,
        type: rec['Type'] ?? '',
        direction,
        counterAccount: rec['Xfer Account'] ?? '',
        quantity,
        assetClass: row.assetClass ?? '',
        currency: row.currency ?? '',
      });
    }
  }
  return rows;
}

export function parseTransactionsTax(html: StatementSource): IbkrTransactionTaxRow[] {
  const rows: IbkrTransactionTaxRow[] = [];
  for (const table of extractSectionTables(html, 'TransactionsTax')) {
    for (const row of table.rows) {
      const rec = cellsToRecord(table.headers, row.cells);
      const date = parseIbkrDate((rec['Date/Time'] ?? '').split(',')[0] ?? '');
      const amount = parseIbkrNumber(rec['Amount'] ?? '');
      if (!date || amount === null) continue;
      rows.push({
        date,
        symbol: rec['Symbol'] ?? '',
        description: rec['Description'] ?? '',
        amount,
        currency: row.currency ?? '',
      });
    }
  }
  return rows;
}
