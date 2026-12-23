import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import type { Server } from 'http';
import type {
  QuarantineListResponse,
  SkippedRow,
  TypeSuggestion,
  TypeSuggestionInput,
} from 'shared';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ike-test-type-suggest-'));
process.env.DATA_DIR = tmpDir;

const chat = vi.hoisted(() => vi.fn());
vi.mock('../../services/llm-client.js', async (original) => ({
  ...(await original<typeof import('../../services/llm-client.js')>()),
  chatComplete: chat,
}));

const FEE = 'custody charge';
const unknown = (row: number, rawType: string, amount: number, description = ''): SkippedRow => ({
  row,
  reason: 'unknown_type',
  raw: {
    rawType,
    cells: [rawType, String(amount), String(row)],
    hint: { date: '2026-11-03', amount, currency: 'PLN', description },
  },
});
const answer = (category: string, reason = 'Opłata za prowadzenie rachunku.') =>
  chat.mockResolvedValue({ content: JSON.stringify({ category, reason }), model: 'm' });

let server: Server;
let baseUrl: string;
let portfolio = '';
const used = new Set<string>();
const llmEnv = ['ANTHROPIC_API_KEY', 'LLM_API_KEY', 'GENERIC_IMPORT_LLM'];
const savedEnv = Object.fromEntries(llmEnv.map((k) => [k, process.env[k]]));
let repo: typeof import('../../db/quarantine-repo.js');
let connection: typeof import('../../db/connection.js');
let imports: typeof import('../../db/imports-db.js');
let quota: typeof import('../../services/llm-quota.js');
let llm: typeof import('../../services/llm-client.js');

beforeAll(async () => {
  repo = await import('../../db/quarantine-repo.js');
  connection = await import('../../db/connection.js');
  imports = await import('../../db/imports-db.js');
  quota = await import('../../services/llm-quota.js');
  llm = await import('../../services/llm-client.js');
  const { default: router } = await import('../import-quarantine.js');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = 'u1';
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
  portfolio = `suggest-${ctx.task.id}`;
  used.add(portfolio);
  for (const k of llmEnv) delete process.env[k];
  process.env.ANTHROPIC_API_KEY = 'x';
  chat.mockReset();
  quota.resetLlmQuotaForTests();
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const id of used) connection.closeDb(id);
  imports.closeImportsDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const add = (rows: SkippedRow[], importBatch = 'b1') => {
  repo.insertQuarantineRows({ importBatch, source: 'xtb', skipped: rows }, portfolio);
  return repo.listQuarantineRows('pending', portfolio);
};
const byRow = (n: number) =>
  repo.listQuarantineRows(undefined, portfolio).find((r) => r.rowNum === n)!;
async function call<T = { error: string }>(url: string, body?: unknown) {
  const res = await fetch(`${baseUrl}/${url}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as T };
}
const suggest = <T = TypeSuggestion>(id: number, aiService: string | undefined = 'claude') =>
  call<T>(`${id}/suggest`, { aiService });

describe('podpowiedź typu w skrzynce', () => {
  it('wysyła dokładnie to, co pokazał podgląd, z zamaskowanym numerem rachunku', async () => {
    answer('fee');
    const [row] = add([unknown(1, FEE, -7.8, 'Rachunek 12345678901 listopad')]);
    const input = await call<TypeSuggestionInput>(`${row.id}/ai-input`);
    expect(JSON.parse(input.body.aiInput)).toEqual({
      broker: 'XTB',
      type: FEE,
      description: 'Rachunek *** listopad',
      amount: -7.8,
      currency: 'PLN',
      paper: '',
    });
    expect((await suggest(row.id)).body.category).toBe('fee');
    expect(chat.mock.calls[0][0]).toMatchObject({ user: input.body.aiInput, strictSchema: true });
  });

  it('jedno pytanie obejmuje typ: także wiersze z kolejnego importu, ale nie zwrot opłaty', async () => {
    answer('fee');
    add([unknown(1, FEE, -7.8), unknown(2, FEE, -9.1), unknown(3, FEE, 5), unknown(4, 'x', -1)]);
    await suggest(byRow(1).id);
    add([unknown(5, FEE, -3), unknown(6, FEE, 3)], 'b2');
    const withSuggestion = [1, 2, 3, 4, 5, 6].filter((n) => byRow(n).aiSuggestion);
    expect(withSuggestion).toEqual([1, 2, 5]);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('niczego nie księguje ani nie rozstrzyga', async () => {
    answer('fee');
    const [row] = add([unknown(1, FEE, -7.8)]);
    await suggest(row.id);
    expect(byRow(1).status).toBe('pending');
    const { n } = connection
      .getDb(portfolio)
      .prepare('SELECT COUNT(*) AS n FROM cash_operations')
      .get() as { n: number };
    expect(n).toBe(0);
  });

  it.each([
    ['fee', 5],
    ['deposit', -5],
    ['dividend', -5],
    ['other', -5],
  ])('kategoria %s przy kwocie %d jest sprzeczna → brak podpowiedzi', async (category, amount) => {
    answer(category);
    const [row] = add([unknown(1, FEE, amount)]);
    expect((await suggest(row.id)).body.category).toBe('manual');
  });

  it('nieczytelna odpowiedź → 422 i nic nie zostaje zapisane', async () => {
    const [row] = add([unknown(1, FEE, -5)]);
    answer('nowa_kategoria');
    expect((await suggest(row.id)).status).toBe(422);
    chat.mockResolvedValue({ content: 'nie wiem', model: 'm' });
    expect((await suggest(row.id)).status).toBe(422);
    expect(byRow(1).aiSuggestion).toBeUndefined();
  });

  it('bez klucza 503, zgoda na inną usługę 409, limit 429 — bez pytania do AI', async () => {
    const [row] = add([unknown(1, FEE, -5)]);
    expect((await suggest(row.id, 'eu')).status).toBe(409);
    expect((await call(`${row.id}/suggest`, {})).status).toBe(409);
    for (let i = 0; i < quota.llmDailyLimit(); i++) quota.registerLlmGenerationAttempt('u1');
    expect((await suggest(row.id)).status).toBe(429);
    delete process.env.ANTHROPIC_API_KEY;
    expect((await suggest(row.id)).status).toBe(503);
    expect((await call<QuarantineListResponse>('')).body.aiService).toBeNull();
    expect(chat).not.toHaveBeenCalled();
  });

  it('awaria usługi → 503 z radą, co zrobić', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    chat.mockRejectedValue(new llm.LlmRequestError('overloaded', 529));
    const [row] = add([unknown(1, FEE, -5)]);
    const { status, body } = await suggest<{ error: string }>(row.id);
    expect(status).toBe(503);
    expect(body.error).toContain('Wybierz typ ręcznie');
  });

  it('wiersz rozstrzygnięty albo cudzy → odmowa', async () => {
    const [row] = add([unknown(1, FEE, -5)]);
    repo.ignoreQuarantineRow(row.id, undefined, portfolio);
    expect((await suggest(row.id)).status).toBe(400);
    expect((await suggest(row.id + 1)).status).toBe(404);
    expect(chat).not.toHaveBeenCalled();
  });
});
