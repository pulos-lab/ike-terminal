import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Transaction } from 'shared';

// DATA_DIR PRZED importem config/connection (czytane przy load) — import dynamiczny.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ike-test-dedup-source-'));
process.env.DATA_DIR = tmpDir;

const tx = (source: Transaction['source'], over: Partial<Transaction> = {}): Transaction => ({
  date: '2024-03-01T10:00:00',
  paperName: 'KGHM',
  isin: 'PLKGHM000017',
  quantity: 10,
  side: 'K',
  price: 150,
  value: 1500,
  commission: 3,
  total: 1503,
  currency: 'PLN',
  source,
  ...over,
});

describe('insertTransactionsWithDedup — źródło w kluczu', () => {
  let repo: typeof import('../transactions-repo.js');
  let connection: typeof import('../connection.js');
  const pids: string[] = [];
  const pid = (name: string) => {
    pids.push(name);
    return name;
  };

  beforeAll(async () => {
    repo = await import('../transactions-repo.js');
    connection = await import('../connection.js');
  });

  afterAll(() => {
    for (const p of pids) connection.closeDb(p);
  });

  it('identyczne zlecenie u DWÓCH brokerów to dwie transakcje', () => {
    const p = pid('dedup-two-brokers');
    expect(repo.insertTransactionsWithDedup([tx('mbank')], p).inserted).toBe(1);
    expect(repo.insertTransactionsWithDedup([tx('bossa')], p).inserted).toBe(1);
    expect(repo.getTransactionsCount(p)).toBe(2);
  });

  it('ten sam broker ponownie → duplikat (nakładające się eksporty)', () => {
    const p = pid('dedup-same-broker');
    repo.insertTransactionsWithDedup([tx('bossa')], p);
    const r = repo.insertTransactionsWithDedup([tx('bossa')], p);
    expect(r.inserted).toBe(0);
    expect(r.duplicates).toHaveLength(1);
  });

  it('generic i manual pasują do każdego źródła (jak przed zmianą klucza)', () => {
    const p = pid('dedup-wildcards');
    repo.insertTransactionsWithDedup([tx('degiro')], p);
    expect(repo.insertTransactionsWithDedup([tx('generic')], p).inserted).toBe(0);
    const p2 = pid('dedup-wildcards-2');
    repo.insertTransactionsWithDedup([tx('manual')], p2);
    expect(repo.insertTransactionsWithDedup([tx('xtb')], p2).inserted).toBe(0);
  });
});

describe('createStoredIsinLookup', () => {
  let repo: typeof import('../transactions-repo.js');
  let connection: typeof import('../connection.js');
  const P = 'stored-isin';
  const other = { date: '2024-05-05T10:00:00' };

  beforeAll(async () => {
    repo = await import('../transactions-repo.js');
    connection = await import('../connection.js');
    repo.insertTransactions(
      [
        tx('mbank', { isin: 'A', importBatch: 'b1' }),
        tx('mbank', { isin: 'B', importBatch: 'b2', date: '2024-04-01T10:00:00' }),
        tx('mbank', { isin: 'B', importBatch: 'b2', date: '2024-04-02T10:00:00' }),
      ],
      P,
    );
  });

  afterAll(() => {
    connection.closeDb(P);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('identyczna transakcja wygrywa, nowa bierze isin z pliku albo najczęstszy', () => {
    const find = repo.createStoredIsinLookup(P);
    expect(find(tx('mbank', { isin: 'KGHM' }))).toBe('A');
    expect(find(tx('mbank', { isin: 'A', ...other }))).toBe('A');
    expect(find(tx('mbank', { isin: 'KGHM', ...other }))).toBe('B');
    expect(find(tx('mbank', { isin: 'KGHM', paperName: 'INNY' }))).toBeNull();
  });

  it('zakres źródeł jak w dedupie: inny broker nie dziedziczy, generic tak', () => {
    const find = repo.createStoredIsinLookup(P);
    expect(find(tx('pko', { isin: 'KGHM' }))).toBeNull();
    expect(find(tx('generic', { isin: 'KGHM' }))).toBe('A');
  });

  it('prawdziwy ISIN z pliku nie ustępuje samej zgodności nazwy', () => {
    expect(
      repo.createStoredIsinLookup(P)(tx('generic', { isin: 'PLKGHM000017', ...other })),
    ).toBeNull();
  });

  it('partia kasowana przez re-import nie narzuca isin', () => {
    const find = repo.createStoredIsinLookup(P, ['b1']);
    expect(find(tx('mbank', { isin: 'KGHM' }))).toBe('B');
    expect(repo.createStoredIsinLookup(P, ['b1', 'b2'])(tx('mbank', { isin: 'KGHM' }))).toBeNull();
  });
});
