/**
 * Dopasowanie zmienionych nazw kolumn u znanego brokera — /api/import/layout/*.
 * Żadna z tych tras nie zapisuje transakcji; import idzie przez /api/import/bulk
 * z polem `layoutMatches`.
 */
import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { BROKER_LABELS, type BrokerType, type LayoutFileMatch } from 'shared';
import { asyncHandler } from '../middleware/async-handler.js';
import { describeMatchTask, previewMatch, suggestMatch } from '../services/layout-match.js';
import { currentAiService, LlmRequestError, LlmUnavailableError } from '../services/llm-client.js';
import {
  llmDailyLimit,
  llmQuotaExceeded,
  registerLlmGenerationAttempt,
} from '../services/llm-quota.js';

const ColumnsSchema = z.record(z.string(), z.number().int().nonnegative().nullable());
const MatchesSchema = z.array(
  z.object({
    role: z.enum(['transactions', 'operations']),
    index: z.number().int().nonnegative(),
    columns: ColumnsSchema,
  }),
);

/** `undefined` = pole ma zły format. */
function parseJsonField<T>(schema: z.ZodType<T>, value: unknown): T | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    return schema.safeParse(JSON.parse(value)).data;
  } catch {
    return undefined;
  }
}

/** Pole `layoutMatches` importu; brak pola = brak dopasowań. */
export const parseLayoutMatches = (value: unknown): LayoutFileMatch[] | undefined =>
  value === undefined ? [] : parseJsonField(MatchesSchema, value);

export function parseBroker(value: unknown): BrokerType | undefined {
  return typeof value === 'string' && Object.hasOwn(BROKER_LABELS, value)
    ? (value as BrokerType)
    : undefined;
}

const NO_TASK = 'Tej zmiany nie da się naprawić wskazaniem kolumn.';

/** `uploadFile` = multer z routera importu (te same limity i komunikaty błędów). */
export function createImportLayoutRouter(uploadFile: RequestHandler): Router {
  const router = Router();
  router.use(uploadFile, (req, res, next) => {
    if (!req.file) return res.status(400).json({ error: 'Brak pliku' });
    if (!parseBroker(req.body?.broker)) return res.status(400).json({ error: 'Nieznany broker' });
    next();
  });
  const input = (req: Request) => ({ file: req.file!, broker: parseBroker(req.body.broker)! });

  /** POST /task — co trzeba dopasować. */
  router.post('/task', (req, res) => {
    const { file, broker } = input(req);
    const task = describeMatchTask(file.buffer, broker, req.userId!);
    if (!task) return res.status(422).json({ error: NO_TASK });
    res.json(task);
  });

  /** POST /suggest — podpowiedź AI; wysyła nagłówki i zredagowaną próbkę, za zgodą. */
  router.post(
    '/suggest',
    asyncHandler(async (req, res) => {
      const service = currentAiService();
      if (!service) {
        return res
          .status(503)
          .json({ error: 'Podpowiedzi AI są wyłączone. Wskaż kolumny ręcznie.' });
      }
      if (req.body?.aiService !== service) {
        return res.status(409).json({
          error:
            'Zmieniła się usługa AI, do której trafiają dane. Odśwież stronę i potwierdź zgodę ponownie.',
        });
      }
      const userId = req.userId!;
      if (llmQuotaExceeded(userId)) {
        return res.status(429).json({
          error: `Wyczerpano dzienny limit podpowiedzi AI: ${llmDailyLimit()}. Wskaż kolumny ręcznie.`,
        });
      }
      registerLlmGenerationAttempt(userId);
      const { file, broker } = input(req);
      try {
        const suggestion = await suggestMatch(file.buffer, broker);
        if (!suggestion) {
          return res
            .status(422)
            .json({ error: 'AI nie znalazło dopasowania. Wskaż kolumny ręcznie.' });
        }
        res.json(suggestion);
      } catch (err) {
        if (!(err instanceof LlmUnavailableError || err instanceof LlmRequestError)) throw err;
        console.error(`[layout-suggest] ${err.message}`);
        res.status(503).json({ error: 'Usługa AI chwilowo nie działa. Wskaż kolumny ręcznie.' });
      }
    }),
  );

  /** POST /preview — wiersze odczytane po dopasowaniu, bez zapisu. */
  router.post(
    '/preview',
    asyncHandler(async (req, res) => {
      const columns = parseJsonField(ColumnsSchema, req.body?.columns);
      if (!columns) return res.status(400).json({ error: 'Nieprawidłowe dopasowanie kolumn' });
      const { file, broker } = input(req);
      res.json(await previewMatch(file, broker, columns, req.portfolioId));
    }),
  );

  return router;
}
