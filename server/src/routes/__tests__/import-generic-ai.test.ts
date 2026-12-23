import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import type { Server } from 'http';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ike-test-generic-ai-'));
process.env.DATA_DIR = tmpDir;

const generate = vi.hoisted(() => vi.fn());
vi.mock('../../services/generic-import-service.js', async (original) => ({
  ...(await original<typeof import('../../services/generic-import-service.js')>()),
  generateProfileForFile: generate,
}));

let server: Server;
let baseUrl: string;
let LlmRequestError: typeof import('../../services/llm-client.js').LlmRequestError;

beforeAll(async () => {
  ({ LlmRequestError } = await import('../../services/llm-client.js'));
  const { default: router } = await import('../import-generic.js');
  server = await new Promise<Server>((resolve) => {
    const s = express()
      .use(router)
      .listen(0, () => resolve(s));
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Brak portu testowego');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.LLM_API_KEY;
  generate.mockReset();
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const CSV = 'Data;Opis;Kwota\n2026-01-05;Przelew;100,00\n2026-01-06;Przelew;200,00\n';

function post(endpoint: string, field: string, aiService?: string) {
  const fd = new FormData();
  fd.append(field, new Blob([CSV]), 'plik.csv');
  if (aiService) fd.append('aiService', aiService);
  return fetch(`${baseUrl}/${endpoint}`, { method: 'POST', body: fd });
}

describe('kreator AI: zgoda dotyczy konkretnej usługi', () => {
  it('analiza podaje, dokąd trafiłyby dane', async () => {
    const service = async () =>
      ((await (await post('analyze', 'files')).json()) as { aiService: string | null }).aiService;
    expect(await service()).toBeNull();
    process.env.LLM_API_KEY = 'x';
    expect(await service()).toBe('eu');
    process.env.ANTHROPIC_API_KEY = 'x';
    expect(await service()).toBe('claude');
  });

  it('zgoda na serwer w UE (albo stara karta bez pola) nie wystarcza dla Claude', async () => {
    process.env.ANTHROPIC_API_KEY = 'x';
    expect((await post('generate-profile', 'file', 'eu')).status).toBe(409);
    expect((await post('generate-profile', 'file')).status).toBe(409);
    expect(generate).not.toHaveBeenCalled();

    generate.mockResolvedValue({ confidence: 1 });
    expect((await post('generate-profile', 'file', 'claude')).status).toBe(200);
  });

  it('stara karta nadal działa z serwerem w UE', async () => {
    process.env.LLM_API_KEY = 'x';
    generate.mockResolvedValue({ confidence: 1 });
    expect((await post('generate-profile', 'file')).status).toBe(200);
  });

  it('błąd usługi AI → 503 bez szczegółów technicznych', async () => {
    process.env.ANTHROPIC_API_KEY = 'x';
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    generate.mockRejectedValue(new LlmRequestError('Claude HTTP 400: credit balance', 400));
    const res = await post('generate-profile', 'file', 'claude');
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).not.toMatch(/HTTP|credit/);
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });
});
