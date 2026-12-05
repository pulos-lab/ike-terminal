import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { SkippedRow } from 'shared';

// DATA_DIR przed importem modułów dotykających config/connection
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ike-test-xtb-reprocess-costs-'));
process.env.DATA_DIR = tmpDir;

const HEADERS = ['ID', 'Type', 'Time', 'Comment', 'Symbol', 'Amount'];

/** Wiersz kwarantanny w postaci zapisywanej przez parser XTB dla `unknown_type`. */
function skippedRow(
  row: number,
  type: string,
  time: string,
  comment: string,
  symbol: string,
  amount: number,
  currency = 'PLN',
): SkippedRow {
  return {
    row,
    reason: 'unknown_type',
    paperName: symbol ? `${type} (${symbol})` : type,
    raw: {
      rawType: type.trim().toLowerCase(),
      headers: HEADERS,
      cells: [String(1000 + row), type, time, comment, symbol, String(amount)],
      hint: { date: time.slice(0, 10), amount, currency },
    },
  };
}

describe('reprocessXtbCostQuarantine — Stamp duty / Custody fee ze skrzynki', () => {
  let reprocess: typeof import('../xtb-quarantine-reprocess.js').reprocessXtbCostQuarantine;
  let opsRepo: typeof import('../../db/operations-repo.js');
  let qRepo: typeof import('../../db/quarantine-repo.js');
  let connection: typeof import('../../db/connection.js');

  beforeAll(async () => {
    ({ reprocessXtbCostQuarantine: reprocess } = await import('../xtb-quarantine-reprocess.js'));
    opsRepo = await import('../../db/operations-repo.js');
    qRepo = await import('../../db/quarantine-repo.js');
    connection = await import('../../db/connection.js');
  });

  afterAll(() => {
    for (const pid of ['c-basic', 'c-manual', 'c-usd']) connection.closeDb(pid);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function seedQuarantine(pid: string) {
    qRepo.insertQuarantineRows(
      {
        importBatch: 'batch-1',
        source: 'xtb',
        fileName: 'konto PLN_12345_2024-01-01_2026-12-01.xlsx',
        skipped: [
          skippedRow(
            6,
            'Stamp duty',
            '2025-03-12T13:20:00',
            'UK Stamp Duty adj VOD.UK 20250311',
            'VOD.UK',
            -2.95,
          ),
          skippedRow(7, 'Custody fee', '2026-11-03T09:00:00', 'Custody Fee 10.2026', '', -1.2),
          // Typ nadal nieznany parserowi — nie jest przedmiotem tej naprawy
          skippedRow(
            8,
            'Dividend Equivalent',
            '2026-11-03T09:00:00',
            'DIV EQ AAPL.US',
            'AAPL.US',
            12.34,
          ),
        ],
      },
      pid,
    );
  }

  const quarantineStatuses = (pid: string) =>
    connection
      .getDb(pid)
      .prepare(
        'SELECT status, COUNT(*) AS n FROM import_quarantine GROUP BY status ORDER BY status',
      )
      .all();

  it('dry-run pokazuje operacje i niczego nie zapisuje', async () => {
    seedQuarantine('c-basic');
    const r = await reprocess('c-basic', { apply: false });

    expect(r.items.map((i) => i.rawType)).toEqual(['stamp duty', 'custody fee']);
    expect(r.items.every((i) => i.op && !i.error)).toBe(true);
    expect(r.items[0].op).toMatchObject({
      date: '2025-03-12T13:20:00',
      operationType: 'trade_fee',
      amount: -2.95,
      currency: 'PLN',
      ticker: 'VOD.L',
      description: 'stamp duty: UK Stamp Duty adj VOD.UK 20250311',
      importBatch: 'batch-1',
    });
    expect(r.items[1].op).toMatchObject({
      date: '2026-11-03T09:00:00',
      operationType: 'fee',
      amount: -1.2,
      currency: 'PLN',
      description: 'custody fee: Custody Fee 10.2026',
    });
    expect(r.items[1].op?.ticker).toBeUndefined();
    expect(opsRepo.getAllOperations('c-basic')).toHaveLength(0);
    expect(quarantineStatuses('c-basic')).toEqual([{ status: 'pending', n: 3 }]);
  });

  it('apply księguje koszty i rozwiązuje wiersze; drugi przebieg = no-op', async () => {
    const r = await reprocess('c-basic', { apply: true });
    expect(r.inserted).toBe(2);
    expect(r.resolved).toBe(2);

    const ops = opsRepo.getAllOperations('c-basic');
    expect(ops.map((o) => [o.operationType, o.amount]).sort()).toEqual(
      [
        ['fee', -1.2],
        ['trade_fee', -2.95],
      ].sort(),
    );
    // Nieobsługiwany typ zostaje w skrzynce
    expect(quarantineStatuses('c-basic')).toEqual([
      { status: 'pending', n: 1 },
      { status: 'resolved', n: 2 },
    ]);

    const again = await reprocess('c-basic', { apply: true });
    expect(again.items).toHaveLength(0);
    expect(opsRepo.getAllOperations('c-basic')).toHaveLength(2);
  });

  it('koszt dodany wcześniej ręcznie nie dubluje się', async () => {
    seedQuarantine('c-manual');
    const preview = await reprocess('c-manual', { apply: false });
    const custody = preview.items[1].op!;
    opsRepo.insertOperationsWithDedup(
      [{ ...custody, source: 'manual', importBatch: 'manual' }],
      'c-manual',
    );

    const r = await reprocess('c-manual', { apply: true });
    expect(r.alreadyPresent).toBe(1);
    expect(r.inserted).toBe(1);
    expect(r.resolved).toBe(2);
    expect(
      opsRepo.getAllOperations('c-manual').filter((o) => o.operationType === 'fee'),
    ).toHaveLength(1);
  });

  it('waluta konta idzie z hintu wiersza, gdy nazwa pliku jej nie niesie', async () => {
    // Stary szablon: waluta siedziała w komórce metadanych arkusza, nie w nazwie pliku.
    qRepo.insertQuarantineRows(
      {
        importBatch: 'batch-usd',
        source: 'xtb',
        fileName: 'account_1234567_pl_xlsx_2005-12-31_2026-12-01.xlsx',
        skipped: [
          skippedRow(
            3,
            'Custody fee',
            '2026-11-03T09:00:00',
            'Custody Fee 10.2026',
            '',
            -0.29,
            'USD',
          ),
        ],
      },
      'c-usd',
    );

    const r = await reprocess('c-usd', { apply: true });
    expect(r.inserted).toBe(1);
    expect(opsRepo.getAllOperations('c-usd')[0]).toMatchObject({
      operationType: 'fee',
      amount: -0.29,
      currency: 'USD',
    });
  });
});
