/** Modele wspólne dla porównań AI (`compare:*-llm`). */

/** USD za milion tokenów [wejście, wyjście]; cenniki dostawców z 2026-12-23. */
export const MODELS: Record<
  string,
  { provider: 'anthropic' | 'mistral'; price: [number, number] }
> = {
  'claude-opus-5-6': { provider: 'anthropic', price: [4, 20] },
  'claude-sonnet-5-6': { provider: 'anthropic', price: [2, 10] },
  'claude-haiku-5-5': { provider: 'anthropic', price: [0.1, 0.5] },
  // Model z produkcji; wycofywany 2027-04-30. Cena spoza oficjalnego cennika.
  'mistral-medium-latest': { provider: 'mistral', price: [1.5, 7.5] },
  'mistral-large-4-0': { provider: 'mistral', price: [0.7, 2.1] },
};

/** Równoległe wywołania na model; Mistral ma niższe limity zapytań. */
export const CONCURRENCY = { anthropic: 6, mistral: 5 };

/** Klucz bywa usuwany z env przy wyborze dostawcy (`useProvider`), więc czytamy raz. */
const claudeKey = process.env.ANTHROPIC_API_KEY;

export const hasKey = (model: string): boolean =>
  !!(MODELS[model].provider === 'anthropic' ? claudeKey : process.env.LLM_API_KEY);

/** Kieruje klienta aplikacji na dostawcę modelu; działa dla całego procesu. */
export function useProvider(model: string): void {
  if (MODELS[model].provider === 'anthropic') process.env.ANTHROPIC_API_KEY = claudeKey;
  else delete process.env.ANTHROPIC_API_KEY;
}
