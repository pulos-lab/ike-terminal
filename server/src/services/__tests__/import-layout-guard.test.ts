import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// DATA_DIR przed importem modułów dotykających config/connection
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ike-test-layout-'));
process.env.DATA_DIR = tmpDir;
process.env.BOND_CATALOG_ONDEMAND = 'off';

vi.mock('../isin-resolver.js', () => ({
  resolveUnknownIsins: vi.fn().mockResolvedValue({ resolved: [], unresolved: [] }),
}));

const HEADER = 'data;papier;isin;ilość;-;cena;wartość;prowizja;po prowizji;waluta';
const ROWS = [
  '15.03.2023 10:00:00;CDPROJEKT;PLOPTTC00011;10;K;100,00;1000,00;3,90;1003,90;PLN',
  '20.05.2024 11:00:00;Apple Inc.;US0378331005;7;K;180,00;1260,00;5,00;1265,00;USD',
];
const file = (name: string, header: string, rows: string[]) => ({
  buffer: Buffer.from([header, ...rows].join('\n'), 'utf-8'),
  originalname: name,
});

describe('bulkImport — strażnik układu eksportu', () => {
  let bulkImport: typeof import('../import-service.js').bulkImport;
  let txRepo: typeof import('../../db/transactions-repo.js');
  let connection: typeof import('../../db/connection.js');
  const used = new Set<string>();

  const run = (portfolioId: string, ...files: ReturnType<typeof file>[]) => {
    used.add(portfolioId);
    return bulkImport({ transactionsFiles: files, portfolioId });
  };

  beforeAll(async () => {
    ({ bulkImport } = await import('../import-service.js'));
    txRepo = await import('../../db/transactions-repo.js');
    connection = await import('../../db/connection.js');
  });

  afterAll(() => {
    for (const id of used) connection.closeDb(id);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('zmieniona kolumna krytyczna: błąd z nazwą kolumny i ZERO zapisanych wierszy', async () => {
    const renamed = HEADER.replace(/waluta$/, 'waluta notowania');
    const result = await run('layout-critical', file('hisPW.csv', renamed, ROWS));

    expect(result.success).toBe(false);
    expect(result.errors.join()).toContain('„waluta"');
    expect(result.errors.join()).toContain('„waluta notowania"');
    expect(txRepo.getTransactionsCount('layout-critical')).toBe(0);
  });

  it('Bossa bez kolumny „waluta": polskie papiery wchodzą, same zagraniczne zatrzymują import', async () => {
    const strip = (line: string) => line.slice(0, line.lastIndexOf(';'));
    const polish = await run(
      'layout-no-currency',
      file('hisPW.csv', strip(HEADER), [strip(ROWS[0])]),
    );
    expect(polish).toMatchObject({ success: true, transactionsImported: 1 });
    expect(polish.layoutChanges).toBeUndefined();
    expect(polish.crossFileWarnings?.join()).toContain('przyjęto PLN');

    const foreign = await run(
      'layout-no-currency-usd',
      file('h.csv', strip(HEADER), [strip(ROWS[1])]),
    );
    expect(foreign.success).toBe(false);
    expect(foreign.layoutChanges).toMatchObject([{ kind: 'critical', missing: ['waluta'] }]);
    expect(txRepo.getTransactionsCount('layout-no-currency-usd')).toBe(0);
  });

  it('jeden zmieniony plik w paczce zatrzymuje całą paczkę', async () => {
    const result = await run(
      'layout-bulk',
      file('ok.csv', HEADER, [ROWS[0]]),
      file('zmieniony.csv', HEADER.replace('prowizja;', 'opłata;'), [ROWS[1]]),
    );

    expect(result.success).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain('zmieniony.csv');
    expect(txRepo.getTransactionsCount('layout-bulk')).toBe(0);
  });

  it('nowa kolumna z kwotami: import przechodzi z ostrzeżeniem', async () => {
    const result = await run(
      'layout-extra',
      file('hisPW.csv', `${HEADER};podatek`, [`${ROWS[0]};1,50`, `${ROWS[1]};2,50`]),
    );

    expect(result.success).toBe(true);
    expect(result.transactionsImported).toBe(2);
    expect(result.crossFileWarnings?.join()).toContain('„podatek"');
  });

  it('nowa nazwa ceny potwierdzona rachunkiem: import przechodzi z ostrzeżeniem', async () => {
    const third = '21.05.2024 11:00:00;KGHM;PLKGHM000017;12;K;140,10;1681,20;6,56;1687,76;PLN';
    const result = await run(
      'layout-renamed',
      file('hisPW.csv', HEADER.replace('cena', 'kurs'), [...ROWS, third]),
    );

    expect(result.success).toBe(true);
    expect(txRepo.getTransactionsCount('layout-renamed')).toBe(3);
    expect(result.crossFileWarnings?.join()).toContain('„cena" nazywa się teraz „kurs"');
  });

  it('oddaje opis zmiany: przy zatrzymaniu i przy imporcie, który przeszedł', async () => {
    const stopped = await run(
      'layout-change-critical',
      file('hisPW.csv', HEADER.replace(/waluta$/, 'waluta notowania'), ROWS),
    );
    expect(stopped.layoutChanges).toMatchObject([
      {
        broker: 'bossa',
        fileName: 'hisPW.csv',
        kind: 'critical',
        missing: ['waluta'],
        extra: ['waluta notowania'],
      },
    ]);

    const extra = await run(
      'layout-change-extra',
      file('hisPW.csv', `${HEADER};podatek`, [`${ROWS[0]};1,50`, `${ROWS[1]};2,50`]),
    );
    expect(extra.success).toBe(true);
    expect(extra.layoutChanges).toMatchObject([{ kind: 'extra', extra: ['podatek'] }]);

    const known = await run('layout-change-none', file('hisPW.csv', HEADER, ROWS));
    expect(known.layoutChanges).toBeUndefined();
  });

  it('plik nierozpoznany: diagnoza względem brokera wybranego przez użytkownika', async () => {
    used.add('layout-unknown');
    const renamed = HEADER.replace('papier;isin', 'walor;kod ISIN');
    const result = await bulkImport({
      transactionsFiles: [
        file('zmieniony.csv', renamed, ROWS),
        file('inny.csv', 'imie;miasto', ['Jan;Gdynia']),
      ],
      portfolioId: 'layout-unknown',
      requestedBroker: 'bossa',
    });

    expect(result.success).toBe(false);
    expect(result.layoutChanges).toMatchObject([
      { fileName: 'zmieniony.csv', kind: 'critical', missing: ['papier', 'isin'] },
      { fileName: 'inny.csv', kind: 'unrecognized', missing: [] },
    ]);
    expect(txRepo.getTransactionsCount('layout-unknown')).toBe(0);
  });

  it('zmieniony plik wybranego brokera nie jest brany za plik innego', async () => {
    const ops = (header: string) =>
      file('operacje.csv', header, [
        '2024-05-10;Przelew na rachunek;wpłata własna;1000,00;PLN',
        '2024-06-10;Wypłata dywidendy APPLE;US0378331005;12,50;USD',
      ]);
    const run = (header: string, portfolioId: string) => {
      used.add(portfolioId);
      const operationsFiles = [ops(header)];
      return bulkImport({ operationsFiles, portfolioId, requestedBroker: 'bossa' });
    };
    // Sam w sobie wygląda jak historia finansowa mBanku.
    const changed = await run('data;rodzaj;opis;kwota;waluta', 'layout-cross');
    expect(changed.success).toBe(false);
    expect(changed.layoutChanges).toMatchObject([
      { broker: 'bossa', kind: 'critical', missing: ['tytuł operacji', 'szczegóły'] },
    ]);
    const known = await run('data;tytuł operacji;szczegóły;kwota;waluta', 'layout-cross-ok');
    expect(known).toMatchObject({ success: true, operationsImported: 2 });
  });

  it('zmiana zapisu dat między eksportami nie dubluje historii', async () => {
    await run('layout-dates', file('stary.csv', HEADER, ROWS));
    const iso = ROWS.map((r) => r.replace(/^(\d\d)\.(\d\d)\.(\d{4})/, '$3-$2-$1'));
    const second = await run('layout-dates', file('nowy.csv', HEADER, iso));

    expect(second.transactionsImported).toBe(0);
    expect(txRepo.getTransactionsCount('layout-dates')).toBe(2);
  });
});
