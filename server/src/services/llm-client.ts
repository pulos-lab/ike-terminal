import Anthropic, { APIConnectionError, APIError } from '@anthropic-ai/sdk';
import type { AiService } from 'shared';

/**
 * Klient AI importu (mapowanie kolumn, typy operacji). Dwaj dostawcy:
 *
 * 1. Claude (ANTHROPIC_API_KEY) — oficjalny SDK; dane przetwarzane POZA UE,
 * 2. serwer zgodny z API OpenAI (LLM_API_KEY; domyślnie Mistral) — dane w UE.
 *
 * Gdy są oba klucze, działa Claude; powrót do Mistrala = usunięcie ANTHROPIC_API_KEY.
 * Zgoda użytkownika dotyczy konkretnego dostawcy (`currentAiService`), bo od niego
 * zależy, dokąd trafią dane.
 *
 * Env:
 * - ANTHROPIC_API_KEY — klucz z Claude Console,
 * - ANTHROPIC_MODEL   — domyślnie claude-haiku-5-5 (pomiar: `compare:wizard-llm`),
 * - LLM_API_KEY       — klucz serwera zgodnego z OpenAI,
 * - LLM_BASE_URL      — domyślnie https://api.mistral.ai/v1,
 * - LLM_MODEL         — domyślnie mistral-medium-latest,
 * - LLM_TIMEOUT_MS    — domyślnie 120000 (obaj dostawcy),
 * - GENERIC_IMPORT_LLM=off — twardy wyłącznik; brak obu kluczy też wyłącza AI.
 *
 * PRYWATNOŚĆ (decyzja produktowa): do API trafiają WYŁĄCZNIE nagłówki i
 * zredagowana próbka (sample-redactor) — nigdy pełny plik. Bezpośrednie
 * api.deepseek.com jest ZABLOKOWANE (przetwarzanie danych w Chinach);
 * modele DeepSeek można używać przez hosta EU (Scaleway/OVH).
 */

const DEFAULT_CLAUDE_MODEL = 'claude-haiku-5-5';
const CLAUDE_MAX_TOKENS = 16_000;
const DEFAULT_BASE_URL = 'https://api.mistral.ai/v1';
const DEFAULT_MODEL = 'mistral-medium-latest';
const DEFAULT_TIMEOUT_MS = 120_000;

/** LLM niedostępny (brak konfiguracji / wyłączony / sieć) → route mapuje na 503. */
export class LlmUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmUnavailableError';
  }
}

/** Błąd żądania (4xx/5xx z API) — komunikat techniczny do logów/retry. */
export class LlmRequestError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'LlmRequestError';
    this.status = status;
  }
}

interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
}

/** Usługa AI, do której trafiłyby teraz dane; null = AI wyłączone. */
export function currentAiService(): AiService | null {
  if ((process.env.GENERIC_IMPORT_LLM ?? '').toLowerCase() === 'off') return null;
  if (process.env.ANTHROPIC_API_KEY) return 'claude';
  return process.env.LLM_API_KEY ? 'eu' : null;
}

/** Czy generacja LLM jest skonfigurowana i włączona. */
export function isLlmEnabled(): boolean {
  return currentAiService() !== null;
}

/** Mocniejszy model na drugą rundę po odmowie; dotyczy tylko serwera z LLM_BASE_URL. */
export function fallbackModel(): string | undefined {
  if (currentAiService() !== 'eu') return undefined;
  return process.env.LLM_MODEL_FALLBACK?.trim() || undefined;
}

function timeoutMs(): number {
  return Number(process.env.LLM_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
}

function getConfig(): LlmConfig {
  if (!isLlmEnabled()) {
    throw new LlmUnavailableError(
      'Generator mapowań (AI) jest wyłączony — brak klucza API. ' +
        'Możesz zmapować kolumny ręcznie.',
    );
  }
  const baseUrl = (process.env.LLM_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
  // Blokada po hostname z URL, nie regexem na całym stringu: regex dawał się
  // obejść (host w ścieżce/query nie jest hostem docelowym) i odwrotnie —
  // fałszywie blokował URL-e jedynie WSPOMINAJĄCE deepseek.
  let hostname: string;
  try {
    hostname = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    throw new LlmUnavailableError(`LLM_BASE_URL nie jest poprawnym adresem URL: ${baseUrl}`);
  }
  if (hostname === 'deepseek.com' || hostname.endsWith('.deepseek.com')) {
    // Decyzja produktowa: dane klientów nie mogą iść do api.deepseek.com (Chiny).
    throw new LlmUnavailableError(
      'LLM_BASE_URL wskazuje na api.deepseek.com — niedozwolone (przetwarzanie danych ' +
        'poza EU). Użyj dostawcy z rezydencją EU (Mistral, Scaleway, OVHcloud).',
    );
  }
  return {
    baseUrl,
    apiKey: process.env.LLM_API_KEY!,
    model: process.env.LLM_MODEL || DEFAULT_MODEL,
    timeoutMs: timeoutMs(),
  };
}

export interface ChatCompleteInput {
  system: string;
  user: string;
  /**
   * JSON Schema odpowiedzi (structured output). Mistral wspiera natywnie;
   * dostawcy bez json_schema dostają automatyczny fallback na json_object —
   * pętla walidacji zod w generatorze i tak jest obowiązkowa. Claude schematu
   * dostaje go tylko przy `strictSchema`.
   */
  jsonSchema?: Record<string, unknown>;
  /**
   * Wymuś schemat także u Claude. Tylko dla prostych schematów: profil importu jest
   * na to zbyt złożony, więc jego format opisuje prompt.
   */
  strictSchema?: boolean;
  schemaName?: string;
  /** Nadpisanie modelu (np. mocniejszy fallback po odmowie) — domyślnie z env. */
  model?: string;
}

export interface ChatCompleteResult {
  content: string;
  model: string;
  /** Zużycie tokenów, jeśli dostawca je podaje — do pomiaru kosztu. */
  usage?: { inputTokens: number; outputTokens: number };
}

interface ContentChunk {
  type?: string;
  text?: string;
}

/**
 * Modele z rozumowaniem (Mistral Large 4) oddają treść jako listę fragmentów
 * `thinking` + `text`; odpowiedzią są wyłącznie fragmenty `text`.
 */
function messageText(content: string | ContentChunk[] | undefined): string {
  if (!Array.isArray(content)) return content ?? '';
  return content.map((c) => (c.type === 'text' ? (c.text ?? '') : '')).join('');
}

/** Czy dostawca odrzucił format json_schema (→ fallback na json_object). */
let jsonSchemaUnsupported = false;

/** Wywołanie Claude; ponowienia przy 429 i 5xx robi SDK. */
async function claudeComplete(input: ChatCompleteInput): Promise<ChatCompleteResult> {
  const client = new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY,
    baseURL: 'https://api.anthropic.com',
    timeout: timeoutMs(),
    maxRetries: 1,
  });
  let message: Anthropic.Message;
  try {
    message = await client.messages.create({
      model: input.model || process.env.ANTHROPIC_MODEL || DEFAULT_CLAUDE_MODEL,
      max_tokens: CLAUDE_MAX_TOKENS,
      system: input.system,
      messages: [{ role: 'user', content: input.user }],
      output_config: {
        effort: 'medium',
        ...(input.strictSchema && input.jsonSchema
          ? { format: { type: 'json_schema', schema: input.jsonSchema } }
          : {}),
      },
    });
  } catch (err) {
    if (err instanceof APIConnectionError) {
      throw new LlmUnavailableError('Usługa AI nie odpowiada — możesz zmapować kolumny ręcznie.');
    }
    if (!(err instanceof APIError)) throw err;
    if (err.status === 401 || err.status === 403) {
      throw new LlmUnavailableError(
        'Usługa AI odrzuciła klucz API (401/403) — sprawdź ANTHROPIC_API_KEY.',
      );
    }
    throw new LlmRequestError(
      `Claude HTTP ${err.status}: ${err.message.slice(0, 300)}`,
      err.status ?? 502,
    );
  }
  // Odmowa albo odpowiedź ucięta limitem tokenów: treści nie wolno użyć.
  if (message.stop_reason !== 'end_turn') {
    throw new LlmRequestError(`Claude nie dokończył odpowiedzi (${message.stop_reason})`, 502);
  }
  return {
    content: message.content.map((b) => (b.type === 'text' ? b.text : '')).join(''),
    model: message.model,
    usage: { inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens },
  };
}

export async function chatComplete(input: ChatCompleteInput): Promise<ChatCompleteResult> {
  if (currentAiService() === 'claude') return claudeComplete(input);
  const config = getConfig();

  const attempt = async (useJsonSchema: boolean): Promise<ChatCompleteResult> => {
    const responseFormat =
      input.jsonSchema && useJsonSchema
        ? {
            type: 'json_schema',
            json_schema: {
              name: input.schemaName ?? 'import_profile',
              schema: input.jsonSchema,
              strict: false,
            },
          }
        : { type: 'json_object' };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    let response: Response;
    try {
      response = await fetch(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: input.model || config.model,
          temperature: 0,
          messages: [
            { role: 'system', content: input.system },
            { role: 'user', content: input.user },
          ],
          response_format: responseFormat,
        }),
        signal: controller.signal,
      });
    } catch (err) {
      throw new LlmUnavailableError(
        `Usługa AI nie odpowiada (${(err as Error).name === 'AbortError' ? 'timeout' : (err as Error).message}) — możesz zmapować kolumny ręcznie.`,
      );
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      // Dostawca bez json_schema → przełącz na json_object i ponów raz.
      if (
        useJsonSchema &&
        (response.status === 400 || response.status === 422) &&
        /response_format|json_schema/i.test(body)
      ) {
        jsonSchemaUnsupported = true;
        return attempt(false);
      }
      if (response.status === 401 || response.status === 403) {
        throw new LlmUnavailableError(
          'Usługa AI odrzuciła klucz API (401/403) — sprawdź LLM_API_KEY.',
        );
      }
      throw new LlmRequestError(
        `LLM HTTP ${response.status}: ${body.slice(0, 300)}`,
        response.status,
      );
    }

    const json = (await response.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string | ContentChunk[] } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const content = messageText(json.choices?.[0]?.message?.content);
    if (!content) {
      throw new LlmRequestError(
        'LLM zwrócił pustą odpowiedź (brak choices[0].message.content)',
        502,
      );
    }
    const usage = json.usage && {
      inputTokens: json.usage.prompt_tokens ?? 0,
      outputTokens: json.usage.completion_tokens ?? 0,
    };
    return { content, model: json.model ?? config.model, usage };
  };

  return attempt(!jsonSchemaUnsupported);
}

/** Reset cache'owanej flagi fallbacku — wyłącznie dla testów. */
export function resetLlmClientStateForTests(): void {
  jsonSchemaUnsupported = false;
}
