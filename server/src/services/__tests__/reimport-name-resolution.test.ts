import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { TickerMapEntry, Transaction } from 'shared';

/**
 * Ponowny import pliku brokera BEZ ISIN-ów (mBank, PKO, XTB…): tożsamość papieru
 * idzie z nazwy, a `isin` wchodzi do klucza deduplikacji — więc drugi import musi
 * dać każdemu wierszowi ten sam `isin` co pierwszy.
 */

// DATA_DIR przed importem modułów dotykających config/connection
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ike-test-reimport-names-'));
process.env.DATA_DIR = tmpDir;
process.env.BOND_CATALOG_ONDEMAND = 'off';

/** Co „sieć" wie o papierach: isin → wpis. Pusta mapa = brak sieci. */
const network = new Map<string, TickerMapEntry>();

vi.mock('../isin-resolver.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../isin-resolver.js')>();
  const repo = await import('../../db/ticker-map-repo.js');
  return {
    ...actual,
    resolveUnknownIsins: async (transactions: Transaction[], pid: string) => {
      const resolved: TickerMapEntry[] = [];
      const unresolved: Array<{ isin: string; paperName: string; currency: string }> = [];
      const seen = new Set<string>();
      for (const tx of transactions) {
        if (seen.has(tx.isin)) continue;
        seen.add(tx.isin);
        const existing = repo.getTickerByIsin(tx.isin, pid);
        if (existing && !repo.isProvisionalStub(existing)) continue;
        const entry = network.get(tx.isin);
        if (entry) {
          repo.upsertTickerMapEntry(entry, pid);
          resolved.push(entry);
        } else {
          unresolved.push({ isin: tx.isin, paperName: tx.paperName, currency: tx.currency });
        }
      }
      return { resolved, unresolved };
    },
  };
});

const MBANK_HEADER =
  'Czas transakcji;Papier;Giełda;K/S;Liczba;Kurs;Waluta;Prowizja;Waluta;Wartość;Waluta';

const row = (date: string, paper: string, side: 'K' | 'S', qty: number, price: number): string => {
  const num = (n: number) => n.toFixed(2).replace('.', ',');
  return `${date} 10:00:00;${paper};WWA-GPW;${side};${qty};${num(price)};PLN;3,00;PLN;${num(qty * price)};PLN`;
};

const mbankFile = (rows: string[]) => ({
  buffer: Buffer.from([MBANK_HEADER, ...rows].join('\n'), 'utf-8'),
  originalname: 'emakler.csv',
});

// Akcje zamknięte (nierozpoznane nie zostawiają wpisu w ticker_map), prawo poboru
// otwarte (zostawia stub „XYZ-PP") — dokładnie układ z prawdziwego pliku.
const SHARES_AND_RIGHTS = [
  row('10.01.2024', 'XYZ', 'K', 100, 2),
  row('12.02.2024', 'XYZ', 'S', 100, 3),
  row('15.03.2024', 'XYZ-PP', 'K', 50, 0.1),
];

describe('ponowny import pliku bez ISIN-ów', () => {
  let bulkImport: typeof import('../import-service.js').bulkImport;
  let tickerRepo: typeof import('../../db/ticker-map-repo.js');

  let connection: typeof import('../../db/connection.js');
  let pid = '';
  let counter = 0;

  beforeAll(async () => {
    ({ bulkImport } = await import('../import-service.js'));
    tickerRepo = await import('../../db/ticker-map-repo.js');

    connection = await import('../../db/connection.js');
  });

  beforeEach(() => {
    pid = `test-reimport-names-${counter++}`;
    network.clear();
  });

  afterEach(() => connection.closeDb(pid));
  afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const importRows = (rows: string[]) =>
    bulkImport({ transactionsFiles: [mbankFile(rows)], portfolioId: pid });

  /** isin → liczba wierszy dla danej nazwy papieru. */
  const isinsOf = (paperName: string): Record<string, number> => {
    const rows = connection
      .getDb(pid)
      .prepare('SELECT isin, COUNT(*) n FROM transactions WHERE paper_name = ? GROUP BY isin')
      .all(paperName) as Array<{ isin: string; n: number }>;
    return Object.fromEntries(rows.map((r) => [r.isin, r.n]));
  };

  const entry = (over: Partial<TickerMapEntry> & { isin: string }): TickerMapEntry => ({
    ticker: 'XYZ.WA',
    name: 'Xyz SA',
    exchange: 'GPW',
    currency: 'PLN',
    priceSource: 'yahoo',
    ...over,
  });

  it('bez sieci: akcje obok prawa poboru nie dublują się pod ISIN-em prawa', async () => {
    expect((await importRows(SHARES_AND_RIGHTS)).transactionsImported).toBe(3);

    const second = await importRows(SHARES_AND_RIGHTS);
    expect(second.success).toBe(true);
    expect(second.transactionsImported).toBe(0);
    expect(second.duplicatesSkipped).toBe(3);
    expect(isinsOf('XYZ')).toEqual({ XYZ: 2 });
    expect(isinsOf('XYZ-PP')).toEqual({ 'XYZ-PP': 1 });
  });

  it('z siecią: prawo rozpoznane na ticker akcji nie przejmuje transakcji akcji', async () => {
    // Prawo poboru stoi w pliku PRZED akcjami → jego wpis jest w tabeli pierwszy.
    network.set('XYZ-PP', entry({ isin: 'XYZ-PP' }));
    network.set('XYZ', entry({ isin: 'XYZ' }));
    const rows = [SHARES_AND_RIGHTS[2], SHARES_AND_RIGHTS[0], SHARES_AND_RIGHTS[1]];

    await importRows(rows);
    expect((await importRows(rows)).transactionsImported).toBe(0);
    expect(isinsOf('XYZ')).toEqual({ XYZ: 2 });
    expect(isinsOf('XYZ-PP')).toEqual({ 'XYZ-PP': 1 });
  });

  it('wpis dodany po pierwszym imporcie nie zmienia tożsamości zapisanych transakcji', async () => {
    const rows = [row('10.01.2024', 'KGHM', 'K', 10, 120)];
    await importRows(rows);
    // Ten sam papier dochodzi z brokera podającego prawdziwy ISIN.
    tickerRepo.upsertTickerMapEntry(
      entry({ isin: 'PLKGHM000017', ticker: 'KGH.WA', name: 'KGHM Polska Miedz S.A.' }),
      pid,
    );

    const second = await importRows([...rows, row('11.03.2024', 'KGHM', 'S', 10, 130)]);
    expect(second.transactionsImported).toBe(1);
    expect(isinsOf('KGHM')).toEqual({ KGHM: 2 });
  });

  it('nowy papier nadal trafia pod prawdziwy ISIN znany z innego brokera', async () => {
    tickerRepo.upsertTickerMapEntry(
      entry({ isin: 'PLKGHM000017', ticker: 'KGH.WA', name: 'KGHM Polska Miedz S.A.' }),
      pid,
    );
    const rows = [row('10.01.2024', 'KGHM', 'K', 10, 120)];
    await importRows(rows);
    expect((await importRows(rows)).transactionsImported).toBe(0);
    expect(isinsOf('KGHM')).toEqual({ PLKGHM000017: 1 });
  });

  describe('dane zapisane przed poprawką', () => {
    const setIsin = (sql: string, ...params: string[]) =>
      connection
        .getDb(pid)
        .prepare(sql)
        .run(...params);

    it('akcje zapisane w całości pod prawem poboru nie dublują się pod nowym ISIN-em', async () => {
      await importRows(SHARES_AND_RIGHTS);
      setIsin("UPDATE transactions SET isin = 'XYZ-PP' WHERE paper_name = ?", 'XYZ');

      expect((await importRows(SHARES_AND_RIGHTS)).transactionsImported).toBe(0);
      expect(isinsOf('XYZ')).toEqual({ 'XYZ-PP': 2 });
    });

    it('po dawnym zdublowaniu kolejny import nic nie dodaje, a nowe wiersze idą do akcji', async () => {
      await importRows(SHARES_AND_RIGHTS);
      setIsin(
        `INSERT INTO transactions (date, paper_name, isin, quantity, side, price, value, commission, total, currency, source, import_batch)
         SELECT date, paper_name, 'XYZ-PP', quantity, side, price, value, commission, total, currency, source, 'stary-dubel'
         FROM transactions WHERE paper_name = ?`,
        'XYZ',
      );

      const third = await importRows([...SHARES_AND_RIGHTS, row('20.05.2024', 'XYZ', 'K', 7, 4)]);
      expect(third.transactionsImported).toBe(1);
      expect(isinsOf('XYZ')).toEqual({ XYZ: 3, 'XYZ-PP': 2 });
    });
  });
});
