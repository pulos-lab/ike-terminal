import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { CashOperation, TypeAliasTarget } from 'shared';

// DATA_DIR przed importem modułów dotykających config/connection
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ike-test-unknown-'));
process.env.DATA_DIR = tmpDir;
process.env.BOND_CATALOG_ONDEMAND = 'off';

vi.mock('../isin-resolver.js', () => ({
  resolveUnknownIsins: vi.fn().mockResolvedValue({ resolved: [], unresolved: [] }),
}));

const file = (name: string, lines: string[]) => ({
  buffer: Buffer.from(lines.join('\n'), 'utf-8'),
  originalname: name,
});

/** Po jednym wierszu znanym i dwóch IDENTYCZNYCH nowego typu, w formacie każdego brokera. */
const NEW_TYPE = 'Premia lojalnościowa';
const OPERATIONS = {
  bossa: {
    name: 'operacje.csv',
    rawType: 'premia lojalnościowa',
    lines: [
      'data;tytuł operacji;szczegóły;kwota;waluta',
      '2024-01-02;Przelew do DM BOŚ;;1000,00;PLN',
      `2024-01-03;${NEW_TYPE};;12,50;USD`,
      `2024-01-03;${NEW_TYPE};;12,50;USD`,
    ],
    currency: 'USD',
  },
  mbank: {
    name: 'historia.csv',
    rawType: 'premia lojalnościowa',
    lines: [
      'Data;Opis;Kwota',
      '02.01.2024 10:00:00;WYC.BK: 1/1111;1000,00',
      `03.01.2024 10:00:00;${NEW_TYPE};12,50`,
      `03.01.2024 10:00:00;${NEW_TYPE};12,50`,
    ],
    currency: 'PLN',
  },
  ing: {
    name: 'historiaFinansowa.csv',
    rawType: 'dywidendy',
    lines: [
      `3;03-01-2024;Dywidendy;${NEW_TYPE};12.50;1025.00;PLN`,
      `2;03-01-2024;Dywidendy;${NEW_TYPE};12.50;1012.50;PLN`,
      '1;02-01-2024;Wpłaty/wypłaty;Przelew własny;1000.00;1000.00;PLN',
    ],
    currency: 'PLN',
  },
  degiro: {
    name: 'Account.csv',
    rawType: 'premia lojalnościowa',
    lines: [
      'Data,Czas,Data,Produkt,ISIN,Opis,Kurs,Zmiana,,Saldo,,Identyfikator zlecenia',
      '03-01-2024,10:00,03-01-2024,,,Premia lojalnościowa,,EUR,"12,50",EUR,"1025,00",',
      '03-01-2024,10:00,03-01-2024,,,Premia lojalnościowa,,EUR,"12,50",EUR,"1012,50",',
      '02-01-2024,10:00,02-01-2024,,,Depozyt,,EUR,"1000,00",EUR,"1000,00",',
    ],
    currency: 'EUR',
  },
} as const;
type Broker = keyof typeof OPERATIONS;
const BROKERS = Object.keys(OPERATIONS) as Broker[];

describe('bulkImport — nowe typy operacji i utrata wierszy', () => {
  let bulkImport: typeof import('../import-service.js').bulkImport;
  let ops: typeof import('../../db/operations-repo.js');
  let txs: typeof import('../../db/transactions-repo.js');
  let inbox: typeof import('../../db/quarantine-repo.js');
  let aliases: typeof import('../../db/type-aliases-repo.js');
  let connection: typeof import('../../db/connection.js');
  const used = new Set<string>();

  beforeAll(async () => {
    ({ bulkImport } = await import('../import-service.js'));
    ops = await import('../../db/operations-repo.js');
    txs = await import('../../db/transactions-repo.js');
    inbox = await import('../../db/quarantine-repo.js');
    aliases = await import('../../db/type-aliases-repo.js');
    connection = await import('../../db/connection.js');
  });

  afterAll(() => {
    for (const id of used) connection.closeDb(id);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const importOps = (pid: string, broker: Broker) => {
    used.add(pid);
    const { name, lines } = OPERATIONS[broker];
    return bulkImport({ operationsFiles: [file(name, [...lines])], portfolioId: pid });
  };
  const importTx = (pid: string, lines: string[]) => {
    used.add(pid);
    return bulkImport({ transactionsFiles: [file('hisPW.csv', lines)], portfolioId: pid });
  };
  const bonuses = (pid: string) =>
    ops.getAllOperations(pid).filter((o) => Math.abs(o.amount) === 12.5);
  const withAlias = async (broker: Broker, target: TypeAliasTarget, run: () => Promise<void>) => {
    const alias = aliases.upsertOperationTypeAlias({
      broker,
      rawType: OPERATIONS[broker].rawType,
      target,
      status: 'approved',
      actorUserId: 'admin',
    });
    try {
      await run();
    } finally {
      aliases.revokeOperationTypeAlias(alias.id, 'admin');
    }
  };
  const FEE: TypeAliasTarget = {
    kind: 'cash_operation',
    value: JSON.stringify({ operationType: 'commission_refund' }),
  };

  describe.each(BROKERS)('%s', (broker) => {
    it('nowy typ czeka w skrzynce i nie jest księgowany, a ponowny import nic nie dodaje', async () => {
      const pid = `inbox-${broker}`;
      const first = await importOps(pid, broker);

      expect(first.success).toBe(true);
      expect(first.operationsImported).toBe(1);
      expect(first.quarantined).toBe(2); // dwa identyczne wiersze to dwie operacje
      expect(bonuses(pid)).toHaveLength(0);
      expect(inbox.listQuarantineRows('pending', pid)[0].hint).toMatchObject({
        date: '2024-01-03',
        amount: 12.5,
        currency: OPERATIONS[broker].currency,
      });

      const again = await importOps(pid, broker);
      expect(again.success).toBe(true);
      expect(again.operationsImported).toBe(0);
      expect(inbox.listQuarantineRows(undefined, pid)).toHaveLength(2);
    });

    it('zatwierdzony typ jest księgowany i zamyka zgłoszenia; ponowny import nie dubluje', async () => {
      const pid = `alias-${broker}`;
      await importOps(pid, broker);
      await withAlias(broker, FEE, async () => {
        await importOps(pid, broker);
        expect(bonuses(pid).map((o) => o.operationType)).toEqual([
          'commission_refund',
          'commission_refund',
        ]);
        expect(inbox.countQuarantineByStatus(pid)).toMatchObject({ pending: 0, resolved: 2 });

        await importOps(pid, broker);
        expect(bonuses(pid)).toHaveLength(2);
      });
    });

    it('wpis dodany ręcznie ze skrzynki nie wchodzi drugi raz po zatwierdzeniu typu', async () => {
      const pid = `manual-${broker}`;
      await importOps(pid, broker);
      for (const row of inbox.listQuarantineRows('pending', pid)) {
        const refId = ops.insertOperation(
          {
            date: row.hint!.date!,
            operationType: 'deposit',
            description: 'Wpłata',
            amount: row.hint!.amount!,
            currency: row.hint!.currency!,
            source: 'manual',
          } as CashOperation,
          pid,
        );
        inbox.resolveQuarantineRow(row.id, { kind: 'cash_operation', refId }, pid);
      }
      await withAlias(broker, FEE, async () => {
        await importOps(pid, broker);
        expect(bonuses(pid)).toHaveLength(2);
      });
    });

    it('wiersz zaksięgowany dawniej jako „inne" nie wraca do skrzynki ani do portfela', async () => {
      const pid = `legacy-${broker}`;
      used.add(pid);
      const legacy = {
        date: '2024-01-03T00:00:00',
        operationType: 'other',
        description: NEW_TYPE,
        amount: 12.5,
        currency: OPERATIONS[broker].currency,
        source: broker,
        importBatch: 'stary',
      } as CashOperation;
      ops.insertOperations([legacy, legacy], pid);

      const result = await importOps(pid, broker);
      expect(result.quarantined).toBeUndefined();
      expect(bonuses(pid)).toHaveLength(2);

      await withAlias(broker, FEE, async () => {
        await importOps(pid, broker);
        expect(bonuses(pid)).toHaveLength(2);
      });
    });

    it('typ oznaczony jako nieistotny zamyka zgłoszenia i niczego nie księguje', async () => {
      const pid = `ignore-${broker}`;
      await importOps(pid, broker);
      await withAlias(broker, { kind: 'ignore' }, async () => {
        await importOps(pid, broker);
        expect(bonuses(pid)).toHaveLength(0);
        expect(inbox.countQuarantineByStatus(pid)).toMatchObject({ pending: 0, ignored: 2 });
      });
    });
  });

  const TX_HEADER = 'data;papier;isin;ilość;-;cena;wartość;prowizja;po prowizji;waluta';
  const trade = (i: number, over: Partial<{ side: string; qty: string }> = {}) => {
    const day = String((i % 28) + 1).padStart(2, '0');
    return (
      `${day}.03.2023 10:00:00;CDPROJEKT;PLOPTTC00011;${over.qty ?? '10'};${over.side ?? 'K'};` +
      `100,00;1000,00;3,90;1003,90;PLN`
    );
  };
  const trades = (n: number, bad: number, over: Parameters<typeof trade>[1]) => [
    TX_HEADER,
    ...Array.from({ length: n }, (_, i) => trade(i, i < bad ? over : {})),
  ];

  it('nieznany rodzaj transakcji trafia do skrzynki, reszta się importuje', async () => {
    const result = await importTx('side', trades(20, 1, { side: 'Zamiana' }));
    expect(result.success).toBe(true);
    expect(result.transactionsImported).toBe(19);
    const [row] = inbox.listQuarantineRows('pending', 'side');
    expect(row).toMatchObject({
      reason: 'invalid_side',
      rawType: 'transakcja: zamiana',
      hint: { date: '2023-03-01', amount: 1000, currency: 'PLN', symbol: 'CDPROJEKT' },
    });
  });

  it('nieznany rodzaj w dużej części pliku = zmiana zapisu u brokera → stop', async () => {
    const result = await importTx('side-stop', trades(20, 10, { side: 'B' }));
    expect(result.success).toBe(false);
    expect(result.errors.join()).toContain('ani kupno, ani sprzedaż: 10');
    expect(txs.getTransactionsCount('side-stop')).toBe(0);
    expect(inbox.listQuarantineRows(undefined, 'side-stop')).toHaveLength(0);
  });

  it('utrata ponad 10% wierszy zatrzymuje import przed zapisem', async () => {
    const result = await importTx('loss', trades(20, 3, { qty: '0' }));
    expect(result.success).toBe(false);
    expect(result.errors.join()).toContain('3 z 20 wierszy');
    expect(result.errors.join()).toContain('nieprawidłowa ilość: 3');
    expect(txs.getTransactionsCount('loss')).toBe(0);
  });

  it('pojedyncze uszkodzone wiersze nie blokują importu', async () => {
    const few = await importTx('loss-few', trades(4, 2, { qty: '0' }));
    expect(few.success).toBe(true); // poniżej 3 wierszy
    const share = await importTx('loss-share', trades(28, 2, { qty: '0' }));
    expect(share.success).toBe(true);
    expect(share.transactionsImported).toBe(26);
  });
});
