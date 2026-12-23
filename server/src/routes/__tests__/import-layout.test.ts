import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import type { Server } from 'http';
import type {
  ImportResult,
  LayoutMatchPreview,
  LayoutMatchSuggestion,
  LayoutMatchTask,
} from 'shared';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ike-test-layout-match-'));
process.env.DATA_DIR = tmpDir;
process.env.BOND_CATALOG_ONDEMAND = 'off';

vi.mock('../../services/isin-resolver.js', () => ({
  resolveUnknownIsins: vi.fn().mockResolvedValue({ resolved: [], unresolved: [] }),
}));
vi.mock('../../services/admin-notifications.js', async (original) => ({
  ...(await original<typeof import('../../services/admin-notifications.js')>()),
  notifyLayoutChange: vi.fn().mockResolvedValue(undefined),
}));
const chat = vi.hoisted(() => vi.fn());
vi.mock('../../services/llm-client.js', async (original) => ({
  ...(await original<typeof import('../../services/llm-client.js')>()),
  chatComplete: chat,
}));

// Dwie zmiany naraz, więc rachunek w wierszach sam ich nie potwierdzi.
const HEADER = 'data;papier;isin;ilość;-;cena;wartość;prowizja;po prowizji;waluta';
const CHANGED = HEADER.replace('ilość', 'liczba').replace('waluta', 'dewiza');
const ROWS = [
  '15.03.2023 10:00:00;CDPROJEKT;PLOPTTC00011;10;K;100,50;1005,00;3,90;1008,90;PLN',
  '20.05.2024 11:00:00;APPLE;US0378331005;7;K;180,25;1261,75;5,00;1266,75;USD',
  '21.05.2024 11:30:00;KGHM;PLKGHM000017;12;K;140,10;1681,20;6,56;1687,76;PLN',
];
const csv = (header: string) => [header, ...ROWS].join('\n');
const GOOD = { quantity: 3, currency: 9 };

let server: Server;
let baseUrl: string;
let userId = 'u1';
let portfolio = 'match';
const used = new Set<string>();
let txRepo: typeof import('../../db/transactions-repo.js');
let connection: typeof import('../../db/connection.js');
let imports: typeof import('../../db/imports-db.js');
let matches: typeof import('../../db/layout-matches-repo.js');

beforeAll(async () => {
  txRepo = await import('../../db/transactions-repo.js');
  connection = await import('../../db/connection.js');
  imports = await import('../../db/imports-db.js');
  matches = await import('../../db/layout-matches-repo.js');
  const { default: router } = await import('../import.js');
  const app = express();
  app.use((req, _res, next) => {
    req.userId = userId;
    req.portfolioId = portfolio;
    next();
  });
  app.use(router);
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Brak portu testowego');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

beforeEach((ctx) => {
  userId = 'u1';
  portfolio = `match-${ctx.task.id}`;
  used.add(portfolio);
  imports.getImportsDb().exec('DELETE FROM layout_matches');
});

afterEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
  chat.mockReset();
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  for (const id of used) connection.closeDb(id);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function call<T>(endpoint: string, fields: Record<string, string>, content = csv(CHANGED)) {
  const fd = new FormData();
  fd.append(endpoint === 'bulk' ? 'transactions' : 'file', new Blob([content]), 'hisPW.csv');
  for (const [k, v] of Object.entries({ broker: 'bossa', ...fields })) fd.append(k, v);
  const res = await fetch(`${baseUrl}/${endpoint}`, { method: 'POST', body: fd });
  return { status: res.status, body: (await res.json()) as T & { error?: string } };
}
const importWith = (columns?: Record<string, number>) =>
  call<ImportResult>('bulk', {
    ...(columns && {
      layoutMatches: JSON.stringify([{ role: 'transactions', index: 0, columns }]),
    }),
  });
const stored = () =>
  txRepo
    .getAllTransactions(portfolio)
    .map((t) => `${t.paperName} ${t.quantity} ${t.price} ${t.currency}`)
    .sort();

describe('dopasowanie zmienionych kolumn', () => {
  it('zatrzymany import wskazuje plik do dopasowania, a zadanie wymienia kolumny', async () => {
    const stopped = await importWith();
    expect(stopped.status).toBe(400);
    expect(stopped.body.layoutChanges).toMatchObject([
      { kind: 'critical', matchable: { role: 'transactions', index: 0 } },
    ]);

    const { body } = await call<LayoutMatchTask>('layout/task', {});
    expect(body.fields.map((f) => f.key).sort()).toEqual(['currency', 'quantity']);
    expect(body.columns).toEqual([
      { index: 3, header: 'liczba', samples: ['10', '7', '12'] },
      { index: 9, header: 'dewiza', samples: ['PLN', 'USD'] },
    ]);
    expect(body).toMatchObject({ saved: null, aiService: null, aiInput: null });
  });

  it('podgląd niczego nie zapisuje, a import daje te same dane co plik sprzed zmiany', async () => {
    const preview = await call<LayoutMatchPreview>('layout/preview', {
      columns: JSON.stringify(GOOD),
    });
    expect(preview.body).toMatchObject({ problems: [], transactionCount: 3 });
    expect(preview.body.transactions[1]).toMatchObject({ quantity: 7, currency: 'USD' });
    expect(txRepo.getTransactionsCount(portfolio)).toBe(0);

    expect((await importWith(GOOD)).body.transactionsImported).toBe(3);
    // Plik ze starymi nazwami to te same transakcje.
    const again = await call<ImportResult>('bulk', {}, csv(HEADER));
    expect(again.body.transactionsImported).toBe(0);
    expect(stored()).toEqual(['APPLE 7 180.25 USD', 'CDPROJEKT 10 100.5 PLN', 'KGHM 12 140.1 PLN']);
  });

  it('błędne dopasowanie zatrzymuje i podgląd, i import', async () => {
    const wrong = { quantity: 9, currency: 3 };
    const preview = await call<LayoutMatchPreview>('layout/preview', {
      columns: JSON.stringify(wrong),
    });
    expect(preview.body.problems.length).toBeGreaterThan(0);
    const result = await importWith(wrong);
    expect(result.status).toBe(400);
    expect(result.body.error).toContain('hisPW.csv');
    expect(txRepo.getTransactionsCount(portfolio)).toBe(0);
    expect(matches.listLayoutMatches()).toEqual([]);
  });

  it('podgląd liczy wiersze zapisane wcześniej i ostrzega, gdy żaden się nie zgadza', async () => {
    await call('bulk', {}, csv(HEADER));
    const preview = async (content: string) =>
      (await call<LayoutMatchPreview>('layout/preview', { columns: JSON.stringify(GOOD) }, content))
        .body;
    expect((await preview(csv(CHANGED))).existing).toEqual({ inPeriod: 3, matching: 3 });

    const other = csv(CHANGED).replaceAll(':00:00;', ':00:01;').replaceAll(':30:00;', ':30:01;');
    const mismatch = await preview(other);
    expect(mismatch.existing).toEqual({ inPeriod: 3, matching: 0 });
    expect(mismatch.warnings.join()).toContain('żaden nie zgadza się');
  });

  it('własne dopasowanie wraca jako propozycja, zatwierdzone przez admina działa u wszystkich', async () => {
    await importWith(GOOD);
    const [record] = matches.listLayoutMatches();
    expect(record).toMatchObject({ broker: 'bossa', role: 'transactions', status: 'pending' });
    expect((await call<LayoutMatchTask>('layout/task', {})).body.saved).toEqual(GOOD);

    userId = 'u2';
    portfolio = `${portfolio}-b`;
    used.add(portfolio);
    expect((await call<LayoutMatchTask>('layout/task', {})).body.saved).toBeNull();
    expect((await importWith()).status).toBe(400);

    matches.setLayoutMatchStatus(record.id, 'approved', 'admin');
    const result = await importWith();
    expect(result.body.transactionsImported).toBe(3);
    expect(result.body.warnings?.join()).toContain('„waluta" to teraz „dewiza"');

    matches.setLayoutMatchStatus(record.id, 'rejected', 'admin');
    expect((await importWith()).status).toBe(400);
  });

  it('złe dane wejściowe → 400, plik bez zadania → 422', async () => {
    expect((await call('bulk', { layoutMatches: '{}' })).status).toBe(400);
    expect((await call('layout/preview', { columns: '{"date":"a"}' })).status).toBe(400);
    expect((await call('layout/task', { broker: 'nieznany' })).status).toBe(400);
    expect((await call('layout/task', {}, csv(HEADER))).status).toBe(422);
    expect((await call('layout/task', { broker: 'xtb' })).status).toBe(422);
  });
});

describe('podpowiedź AI', () => {
  const answer = (quantity: number | null) =>
    JSON.stringify({
      mappings: [
        { field: 'quantity', reason: 'liczba sztuk', column: quantity },
        { field: 'currency', reason: 'kod waluty', column: 9 },
      ],
    });

  it('wymaga zgody na usługę, która naprawdę dostanie dane', async () => {
    expect((await call('layout/suggest', { aiService: 'claude' })).status).toBe(503);
    process.env.ANTHROPIC_API_KEY = 'x';
    expect((await call('layout/suggest', {})).status).toBe(409);
    expect((await call('layout/suggest', { aiService: 'eu' })).status).toBe(409);
    expect(chat).not.toHaveBeenCalled();
  });

  it('wysyła dokładnie to, co zadanie pokazało użytkownikowi', async () => {
    process.env.ANTHROPIC_API_KEY = 'x';
    chat.mockResolvedValue({ content: answer(3), model: 'm' });
    const task = await call<LayoutMatchTask>('layout/task', {});
    const { body } = await call<LayoutMatchSuggestion>('layout/suggest', { aiService: 'claude' });
    expect(body).toEqual({
      columns: GOOD,
      reasons: { quantity: 'liczba sztuk', currency: 'kod waluty' },
    });
    expect(chat.mock.calls[0][0]).toMatchObject({ user: task.body.aiInput, strictSchema: true });
  });

  it('kolumna spoza kandydatów odpada, zepsuta odpowiedź → 422', async () => {
    process.env.ANTHROPIC_API_KEY = 'x';
    chat.mockResolvedValueOnce({ content: answer(1), model: 'm' });
    const { body } = await call<LayoutMatchSuggestion>('layout/suggest', { aiService: 'claude' });
    expect(body.columns).toEqual({ quantity: null, currency: 9 });
    chat.mockResolvedValueOnce({ content: 'nie wiem', model: 'm' });
    expect((await call('layout/suggest', { aiService: 'claude' })).status).toBe(422);
  });
});
