import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  chatComplete,
  currentAiService,
  fallbackModel,
  LlmRequestError,
  LlmUnavailableError,
  resetLlmClientStateForTests,
} from '../llm-client.js';

/**
 * Testy blokady DeepSeek w getConfig: hostname z new URL() zamiast regexa
 * na całym stringu. Regex blokował URL-e jedynie WSPOMINAJĄCE deepseek
 * (np. w query) i nie łapał wszystkich subdomen.
 */

function llmResponse(content: string) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ model: 'mock-model', choices: [{ message: { content } }] }),
    text: async () => '',
  } as unknown as Response;
}

const INPUT = { system: 'system', user: 'user' };

describe('chatComplete — blokada DeepSeek po hostname', () => {
  beforeEach(() => {
    process.env.LLM_API_KEY = 'test-key';
    delete process.env.GENERIC_IMPORT_LLM;
    resetLlmClientStateForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.LLM_API_KEY;
    delete process.env.LLM_BASE_URL;
  });

  it('dokładny host api.deepseek.com → zablokowane', async () => {
    process.env.LLM_BASE_URL = 'https://api.deepseek.com/v1';
    await expect(chatComplete(INPUT)).rejects.toThrow(/deepseek/i);
  });

  it('goły deepseek.com → zablokowane', async () => {
    process.env.LLM_BASE_URL = 'https://deepseek.com/v1';
    await expect(chatComplete(INPUT)).rejects.toThrow(/deepseek/i);
  });

  it('subdomena eu.api.deepseek.com → zablokowane', async () => {
    process.env.LLM_BASE_URL = 'https://eu.api.deepseek.com/v1';
    await expect(chatComplete(INPUT)).rejects.toThrow(/deepseek/i);
  });

  it('wielkość liter bez znaczenia (API.DEEPSEEK.COM) → zablokowane', async () => {
    process.env.LLM_BASE_URL = 'https://API.DEEPSEEK.COM/v1';
    await expect(chatComplete(INPUT)).rejects.toThrow(/deepseek/i);
  });

  it('deepseek tylko w query — NIE blokowane (stary regex dawał false positive)', async () => {
    process.env.LLM_BASE_URL = 'https://llm.example.com/v1?upstream=api.deepseek.com';
    const fetchMock = vi.fn().mockResolvedValue(llmResponse('{"ok":true}'));
    vi.stubGlobal('fetch', fetchMock);

    const result = await chatComplete(INPUT);

    expect(result.content).toBe('{"ok":true}');
    const calledUrl = fetchMock.mock.calls[0][0] as string;
    expect(calledUrl).toContain('llm.example.com');
  });

  it('host podszywający się sufiksem (notdeepseek.com) — NIE blokowane', async () => {
    process.env.LLM_BASE_URL = 'https://notdeepseek.com/v1';
    const fetchMock = vi.fn().mockResolvedValue(llmResponse('ok'));
    vi.stubGlobal('fetch', fetchMock);
    await expect(chatComplete(INPUT)).resolves.toBeDefined();
  });

  it('niepoprawny URL → LlmUnavailableError zamiast wybuchu w fetch', async () => {
    process.env.LLM_BASE_URL = 'to-nie-jest-url';
    await expect(chatComplete(INPUT)).rejects.toThrow(LlmUnavailableError);
    await expect(chatComplete(INPUT)).rejects.toThrow(/poprawnym adresem URL/);
  });

  it('treść jako lista fragmentów (model z rozumowaniem) → sam tekst odpowiedzi', async () => {
    process.env.LLM_BASE_URL = 'https://llm.example.com/v1';
    const content = [
      { type: 'thinking', thinking: [{ type: 'text', text: 'hmm' }] },
      { type: 'text', text: '{"ok":true}' },
    ];
    const reply = { choices: [{ message: { content } }] };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => new Response(JSON.stringify(reply))),
    );
    expect((await chatComplete(INPUT)).content).toBe('{"ok":true}');
  });
});

describe('chatComplete — Claude (ANTHROPIC_API_KEY)', () => {
  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    process.env.LLM_API_KEY = 'mistral-key';
    process.env.LLM_MODEL_FALLBACK = 'mistral-large-latest';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const key of ['ANTHROPIC_API_KEY', 'LLM_API_KEY', 'LLM_MODEL_FALLBACK']) {
      delete process.env[key];
    }
    delete process.env.GENERIC_IMPORT_LLM;
  });

  const stubReply = (body: unknown, status = 200) => {
    const mock = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', mock);
    return mock;
  };
  const reply = (stop_reason: string) => ({
    model: 'claude-haiku-5-5',
    stop_reason,
    content: [
      { type: 'thinking', thinking: '', signature: 'x' },
      { type: 'text', text: '{"ok":true}' },
    ],
    usage: { input_tokens: 10, output_tokens: 5 },
  });

  it('ma pierwszeństwo przed drugim kluczem; wyłącznik i brak kluczy wyłączają AI', () => {
    expect(currentAiService()).toBe('claude');
    process.env.GENERIC_IMPORT_LLM = 'off';
    expect(currentAiService()).toBeNull();
    delete process.env.GENERIC_IMPORT_LLM;
    delete process.env.ANTHROPIC_API_KEY;
    expect(currentAiService()).toBe('eu');
    delete process.env.LLM_API_KEY;
    expect(currentAiService()).toBeNull();
  });

  it('schemat wymusza tylko na wyraźne życzenie', async () => {
    const mock = stubReply(reply('end_turn'));
    const jsonSchema = { type: 'object' };
    const format = async (strictSchema?: boolean) => {
      await chatComplete({ system: 's', user: 'u', jsonSchema, strictSchema });
      return JSON.parse(String(mock.mock.lastCall![1]!.body)).output_config.format;
    };
    expect(await format()).toBeUndefined();
    expect(await format(true)).toEqual({ type: 'json_schema', schema: jsonSchema });
  });

  it('model zapasowy Mistrala nie trafia do Claude', () => {
    expect(fallbackModel()).toBeUndefined();
    delete process.env.ANTHROPIC_API_KEY;
    expect(fallbackModel()).toBe('mistral-large-latest');
  });

  it('woła Haiku na api.anthropic.com i zwraca sam tekst odpowiedzi', async () => {
    const mock = stubReply(reply('end_turn'));
    await expect(chatComplete(INPUT)).resolves.toEqual({
      content: '{"ok":true}',
      model: 'claude-haiku-5-5',
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    const [url, init] = mock.mock.calls[0];
    expect(new URL(String(url)).hostname).toBe('api.anthropic.com');
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: 'claude-haiku-5-5',
      system: 'system',
      messages: [{ role: 'user', content: 'user' }],
    });
  });

  it.each(['refusal', 'max_tokens'])('odpowiedź przerwana (%s) nie jest używana', async (stop) => {
    stubReply(reply(stop));
    await expect(chatComplete(INPUT)).rejects.toThrow(LlmRequestError);
  });

  it('zły klucz → AI niedostępne; brak środków → błąd żądania', async () => {
    stubReply({ type: 'error', error: { type: 'authentication_error', message: 'x' } }, 401);
    await expect(chatComplete(INPUT)).rejects.toThrow(LlmUnavailableError);
    stubReply({ type: 'error', error: { type: 'invalid_request_error', message: 'credit' } }, 400);
    await expect(chatComplete(INPUT)).rejects.toThrow(LlmRequestError);
  });
});
