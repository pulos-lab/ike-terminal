import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import ExcelJS from 'exceljs';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { changeFromRunningBalance } from '../../parsers/balance-check.js';

// DATA_DIR przed importem modułów dotykających config/connection
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ike-test-balance-'));
process.env.DATA_DIR = tmpDir;
process.env.BOND_CATALOG_ONDEMAND = 'off';

vi.mock('../isin-resolver.js', () => ({
  resolveUnknownIsins: vi.fn().mockResolvedValue({ resolved: [], unresolved: [] }),
}));

const file = (originalname: string, content: string[] | Buffer) => ({
  buffer: Buffer.isBuffer(content) ? content : Buffer.from(content.join('\n'), 'utf-8'),
  originalname,
});
/** `Intl` rozdziela tysiące spacją niełamliwą. */
const plain = (warnings: string[] | undefined) => (warnings ?? []).join('\n').replace(/\s/g, ' ');
const BALANCE = /według sald z pliku/;
const GAPS = /nie daje kwoty z pliku/;

describe('kontrola sald przy imporcie', () => {
  let bulkImport: typeof import('../import-service.js').bulkImport;
  let ops: typeof import('../../db/operations-repo.js');
  let connection: typeof import('../../db/connection.js');
  const used: string[] = [];

  beforeAll(async () => {
    ({ bulkImport } = await import('../import-service.js'));
    ops = await import('../../db/operations-repo.js');
    connection = await import('../../db/connection.js');
  });
  afterAll(() => {
    for (const id of used) connection.closeDb(id);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const run = async (role: 'operationsFiles' | 'transactionsFiles', f: ReturnType<typeof file>) => {
    const portfolioId = `balance-${used.length}`;
    used.push(portfolioId);
    const result = await bulkImport({ [role]: [f], portfolioId });
    return {
      ...result,
      text: plain([...(result.warnings ?? []), ...(result.crossFileWarnings ?? [])]),
      portfolioId,
    };
  };

  describe('DEGIRO — kolumna „Saldo"', () => {
    const HEADER = 'Data,Czas,Data,Produkt,ISIN,Opis,Kurs,Zmiana,,Saldo,,Identyfikator zlecenia';
    const row = (day: string, text: string, amount: string, balance: string) =>
      `${day}-01-2024,10:00,${day}-01-2024,,,${text},,EUR,"${amount}",EUR,"${balance}",`;
    const degiro = (rows: string[]) =>
      run('operationsFiles', file('Account.csv', [HEADER, ...rows]));

    it('zgodne salda nie dają ostrzeżenia mimo wierszy, których nie księgujemy', async () => {
      const r = await degiro([
        row('08', 'Premia lojalnościowa', '12,50', '893,50'), // nowy typ → skrzynka
        row('07', 'Degiro Cash Sweep Transfer', '-70,00', '881,00'), // nie zmienia salda
        row('06', 'DEGIRO Opłata Transakcyjna i/lub opłata stron trzecich', '-19,00', '881,00'),
        row('05', 'Kupno 10 Test@10 EUR', '-100,00', '900,00'), // księguje plik transakcji
        row('04', 'Depozyt', '700,00', '1000,00'), // saldo początkowe 300, nie zero
      ]);
      expect(r.success).toBe(true);
      expect(r.text).not.toMatch(BALANCE);
    });

    it('wycięty fragment historii → ostrzeżenie z kwotą, dane zapisane', async () => {
      const r = await degiro([
        row('08', 'DEGIRO Opłata Transakcyjna i/lub opłata stron trzecich', '-1,00', '1448,00'),
        row('07', 'DEGIRO Opłata Transakcyjna i/lub opłata stron trzecich', '-1,00', '1449,00'),
        row('05', 'DEGIRO Opłata Transakcyjna i/lub opłata stron trzecich', '-1,00', '1450,00'),
        // brak wpłaty 451 z 04-01
        row('03', 'Depozyt', '1000,00', '1000,00'),
      ]);
      expect(r.success).toBe(true);
      expect(ops.getAllOperations(r.portfolioId)).toHaveLength(4);
      expect(r.text).toMatch(BALANCE);
      expect(r.text).toContain('różnica -451,00 EUR');
      expect(r.text).toContain('Account.csv');
    });
  });

  describe('ING — saldo początkowe i końcowe', () => {
    const ing = (deposit: string, end: string) =>
      run(
        'operationsFiles',
        file('historiaFinansowa.csv', [
          `5;04-01-2024;;Saldo końcowe;;${end};PLN`,
          `4;03-01-2024;Dywidendy;Premia lojalnościowa;12.50;1112.50;PLN`,
          `3;02-01-2024;Wpłaty/wypłaty;Przelew własny;${deposit};1100.00;PLN`,
          `1;01-01-2024;;Saldo początkowe;;100.00;PLN`,
        ]),
      );

    it('zgodne salda (wiersz ze skrzynki odliczony) → cisza', async () => {
      expect((await ing('1000.00', '1112.50')).text).not.toMatch(BALANCE);
    });

    it('saldo końcowe wyższe niż suma wierszy → ostrzeżenie', async () => {
      const r = await ing('1000.00', '1612.50');
      expect(r.success).toBe(true);
      expect(r.text).toContain('różnica -500,00 PLN');
    });
  });

  describe('XTB — wiersz „Total"', () => {
    type Row = [string, string, string, string, number, number, string];
    const DEPOSIT: Row = ['Deposit', '', '', '02/01/2024 09:00:00', 5000, 1, 'Wpłata'];
    const xtb = async (rows: Row[], total?: number, closed: Array<Array<string | number>> = []) => {
      const wb = new ExcelJS.Workbook();
      const cash = wb.addWorksheet('Cash Operations');
      cash.addRow(['Type', 'Ticker', 'Instrument', 'Time', 'Amount', 'ID', 'Comment']);
      for (const r of rows) cash.addRow(r.map((c) => (c === '' ? null : c)));
      if (total !== undefined) cash.addRow(['Total', null, null, null, total]);
      const positions = wb.addWorksheet('Closed Positions');
      positions.addRow(
        'Instrument|Category|Ticker|Type|Volume|Open Price|Open Time (UTC)|Close Price|Close Time (UTC)|Product|Profit/Loss|Gross Profit|Purchase Value|Sale Value|Stop Loss|Take Profit|Commission|Margin|Swap|Rollover|Open Conversion Rate|Close Conversion Rate|Close Origin|Position ID|Comment'.split(
          '|',
        ),
      );
      for (const r of closed) positions.addRow(r.map((c) => (c === '' ? null : c)));
      const buffer = Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
      return run('transactionsFiles', file('PLN_1_x.xlsx', buffer));
    };

    it('suma zgodna, także z wierszem w skrzynce i bez wiersza „Total" → cisza', async () => {
      const inbox: Row = ['Premia', '', '', '03/01/2024 09:00:00', 25, 2, 'nowy typ'];
      expect((await xtb([DEPOSIT, inbox], 5025)).text).not.toMatch(BALANCE);
      expect((await xtb([DEPOSIT, inbox])).text).not.toMatch(BALANCE);
    });

    it('suma większa niż wiersze → ostrzeżenie z kwotą', async () => {
      const r = await xtb([DEPOSIT], 5300);
      expect(r.success).toBe(true);
      expect(r.text).toContain('różnica -300,00 PLN');
    });

    it('wynik CFD z Closed Positions zgadza się z sumą, brak pozycji → ostrzeżenie', async () => {
      const close: Row = ['Close trade', 'GOLD', 'GOLD', '04/01/2024 11:00:00', 400, 2, 'Profit'];
      const swap: Row = ['Swap', 'GOLD', 'GOLD', '04/01/2024 11:00:00', -9, 3, 'Swap'];
      const position =
        'GOLD|CFD|GOLD|BUY|0.1|2000.5|03/01/2024 11:00:00|2010.5|04/01/2024 11:00:00||391|400|||||0||9|0|||Manual|502|'
          .split('|')
          .map((c) => (/^\d+(\.\d+)?$/.test(c) ? Number(c) : c));
      expect((await xtb([DEPOSIT, close, swap], 5391, [position])).text).not.toMatch(BALANCE);
      expect((await xtb([DEPOSIT, close, swap], 5391)).text).toContain('różnica -391,00 PLN');
    });
  });

  describe('IBKR — Cash Report', () => {
    const section = (name: string, head: string[], currency: string, rows: string[][]) =>
      `<div id="tbl${name}_U000Body"><table>` +
      `<tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr>` +
      `<tr><td class="header-currency">${currency}</td></tr>` +
      rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('') +
      `</table></div>`;
    const ibkr = (ending: string) =>
      run(
        'transactionsFiles',
        file('x.htm', [
          '<html><body>Activity Statement Interactive Brokers',
          '<div id="tblAccountInformation_U000Body"><table><tr><td>Base Currency</td><td>PLN</td></tr></table></div>',
          section('CashReport', ['', 'Total'], 'USD', [
            ['Starting Cash', '200.00'],
            ['Deposits', '1,000.00'],
            ['Ending Cash', ending],
          ]),
          section('CombDepWith', ['Date', 'Description', 'Amount'], 'USD', [
            ['2024-01-02', 'Electronic Fund Transfer', '1,000.00'],
          ]),
          '</body></html>',
        ]),
      );

    it('zmiana salda równa operacjom → cisza, rozjazd → ostrzeżenie', async () => {
      const fine = await ibkr('1,200.00');
      expect(fine.success).toBe(true);
      expect(fine.text).not.toMatch(BALANCE);
      expect((await ibkr('1,150.00')).text).toContain('różnica 50,00 USD');
    });
  });

  describe('brokerzy bez sald — rachunek w wierszach', () => {
    const bossa = (value: string) =>
      run(
        'transactionsFiles',
        file('hisPW.csv', [
          'data;papier;isin;ilość;-;cena;wartość;prowizja;po prowizji;waluta',
          `15.03.2023 10:00:00;CDPROJEKT;PLOPTTC00011;10;K;100,50;${value};0,00;${value};PLN`,
          '16.03.2023 10:00:00;CDPROJEKT;PLOPTTC00011;5;K;100,00;500,00;3,90;503,90;PLN',
          '17.03.2023 10:00:00;KGHM;PLKGHM000017;5;S;150,40;752,00;3,90;748,10;PLN',
        ]),
      );

    it('Bossa: jeden sprzeczny wiersz → ostrzeżenie z numerem i kwotą, zgodne → cisza', async () => {
      const r = await bossa('1205,00');
      expect(r.success).toBe(true);
      expect(r.text).toMatch(GAPS);
      expect(r.text).toContain('1 (wiersze 2), łączna różnica 200,00 PLN');
      expect((await bossa('1005,00')).text).not.toMatch(GAPS);
    });

    it('Trading 212: odwrócony kurs wymiany → ostrzeżenie w walucie rozliczenia', async () => {
      const t212 = (rate: string) =>
        run(
          'transactionsFiles',
          file('t212.csv', [
            'Action,Time,ISIN,Ticker,Name,No. of shares,Price / share,Currency (Price / share),Exchange rate,Total,Currency (Total),Notes,ID',
            `Market buy,2024-01-03 10:00:00,US0378331005,AAPL,Apple,10,100.00,USD,${rate},800.00,EUR,,E1`,
          ]),
        );
      const wrong = await t212('0.80');
      expect(wrong.success).toBe(true);
      expect(wrong.text).toMatch(GAPS);
      expect(wrong.text).toContain('450,00 EUR');
      expect((await t212('1.25')).text).not.toMatch(GAPS);
    });
  });
});

describe('changeFromRunningBalance', () => {
  const rows = [
    { amount: 100, balance: 150 },
    { amount: -30, balance: 120 },
    { amount: 5, balance: 125 },
  ];
  it('daje ten sam wynik niezależnie od kolejności pliku', () => {
    expect(changeFromRunningBalance(rows)).toBe(75);
    expect(changeFromRunningBalance([...rows].reverse())).toBe(75);
  });
  it('saldo niewynikające z kwot nie jest porównywane', () => {
    expect(changeFromRunningBalance(rows.map((r) => ({ ...r, balance: 7 })))).toBeNull();
    expect(changeFromRunningBalance([])).toBeNull();
  });
});
