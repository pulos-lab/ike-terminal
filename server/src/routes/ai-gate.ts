import type { Request, Response } from 'express';
import { currentAiService, LlmRequestError, LlmUnavailableError } from '../services/llm-client.js';
import {
  llmDailyLimit,
  llmQuotaExceeded,
  registerLlmGenerationAttempt,
} from '../services/llm-quota.js';

/**
 * Jedno pytanie do AI w odpowiedzi na żądanie: zgoda na KONKRETNĄ usługę (`aiService`
 * z body), dzienny limit i błędy usługi. `ask` zwraca null, gdy odpowiedź jest
 * nieczytelna. `manual` = co użytkownik może zrobić bez AI (zdanie do komunikatu).
 */
export async function answerWithAi<T>(
  req: Request,
  res: Response,
  manual: string,
  ask: () => Promise<T | null>,
): Promise<void> {
  const service = currentAiService();
  if (!service) {
    res.status(503).json({ error: `Podpowiedzi AI są wyłączone. ${manual}` });
    return;
  }
  if (req.body?.aiService !== service) {
    res.status(409).json({
      error:
        'Zmieniła się usługa AI, do której trafiają dane. Odśwież stronę i potwierdź zgodę ponownie.',
    });
    return;
  }
  const userId = req.userId!;
  if (llmQuotaExceeded(userId)) {
    res
      .status(429)
      .json({ error: `Wyczerpano dzienny limit podpowiedzi AI: ${llmDailyLimit()}. ${manual}` });
    return;
  }
  registerLlmGenerationAttempt(userId);
  try {
    const answer = await ask();
    if (answer === null) res.status(422).json({ error: `AI nie podało odpowiedzi. ${manual}` });
    else res.json(answer);
  } catch (err) {
    if (!(err instanceof LlmUnavailableError || err instanceof LlmRequestError)) throw err;
    console.error(`[ai] ${req.originalUrl}: ${err.message}`);
    res.status(503).json({ error: `Usługa AI chwilowo nie działa. ${manual}` });
  }
}
