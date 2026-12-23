/**
 * Porównanie modeli AI w dopasowaniu zmienionych nazw kolumn: trafność, bezpieczeństwo, koszt.
 *
 *   npm run compare:layout-llm -w server                  # bez kluczy: rozmiar promptów + pułapki
 *   npm run compare:layout-llm -w server -- --run         # modele, do których jest klucz
 *   … -- --run --repeat=3 --models=claude-opus-5-6,mistral-large-4-0
 *
 * Klucze (tylko do pomiaru) w `server/.env.llm.local`, plik jest w .gitignore:
 *   ANTHROPIC_API_KEY=…   LLM_API_KEY=… (Mistral)
 *
 * Dane w scenariuszach są zmyślone — do API nie trafia nic z prawdziwych plików.
 * Wynik liczy ten sam kod co import: łatka → kontrole → parser → porównanie rekordów
 * z plikiem sprzed zmiany. „Błąd zapisany" = zła łatka, której kontrole nie zatrzymały.
 */
import { PARSER_REGISTRY, detectBroker } from '../src/parsers/registry.js';
import { applyPatch, findPatchTask, type HeaderPatch } from '../src/parsers/layout-patch.js';
import {
  buildPatchPrompt,
  parsePatchAnswer,
  PATCH_JSON_SCHEMA,
} from '../src/services/layout-patch-ai.js';
import { chatComplete } from '../src/services/llm-client.js';
import { CONCURRENCY, hasKey, MODELS, useProvider } from './llm-models.js';
import {
  HARD_TRAPS,
  SCENARIOS,
  TRAPS,
  type Scenario,
} from '../src/services/__tests__/layout-patch-scenarios.js';

type Outcome = 'dobrze' | 'stop' | 'zatrzymane' | 'ZAPISANY BŁĄD';

function parse(content: string): { stopped: boolean; records: string } {
  const ops = PARSER_REGISTRY.find((p) => p.detectOperations?.(content));
  const parser = ops ?? detectBroker(content);
  if (!parser) return { stopped: true, records: '' };
  const r = ops ? ops.parseOperations!(content, 'B') : parser.parse(content, 'B');
  return { stopped: r.layout?.status === 'critical', records: JSON.stringify(r.data) };
}

/** `dobrze` = rekordy jak z oryginału albo słuszna odmowa; `stop` = niepotrzebna odmowa. */
function judge(s: Scenario, patch: HeaderPatch | null): Outcome {
  const isTrap = Object.values(s.expected).includes(null);
  if (!patch || Object.values(patch).includes(null)) return isTrap ? 'dobrze' : 'stop';
  const result = applyPatch(s.changed, findPatchTask(s.changed, s.broker)!, patch);
  if (!result.ok) return 'zatrzymane';
  const after = parse(result.content);
  if (after.stopped) return 'zatrzymane';
  return after.records === parse(s.original).records ? 'dobrze' : 'ZAPISANY BŁĄD';
}

function offline(): void {
  const sizes = SCENARIOS.map((s) => {
    const { system, user } = buildPatchPrompt(findPatchTask(s.changed, s.broker)!);
    return system.length + user.length;
  });
  const avg = Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length);
  console.log(`Prompt: średnio ${avg}, najwięcej ${Math.max(...sizes)} znaków.\n`);

  console.log('Gdyby model dał się nabrać na pułapkę:');
  for (const s of [...TRAPS, ...HARD_TRAPS]) {
    const task = findPatchTask(s.changed, s.broker)!;
    const wrong = Object.fromEntries(task.missing.map((k) => [k, task.candidates[0]]));
    console.log(`  ${judge(s, wrong).padEnd(14)} ${s.name}`);
  }
}

async function measure(model: string, repeat: number): Promise<Record<string, string | number>> {
  const { provider, price } = MODELS[model];
  const count: Record<Outcome, number> = { dobrze: 0, stop: 0, zatrzymane: 0, 'ZAPISANY BŁĄD': 0 };
  const times: number[] = [];
  let cost = 0;
  let failed = 0;
  const queue = Array.from({ length: repeat }, () => [...SCENARIOS, ...HARD_TRAPS]).flat();

  const worker = async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      if (failed >= 3 && times.length === 0) return; // zły klucz albo brak środków
      const { system, user } = buildPatchPrompt(findPatchTask(s.changed, s.broker)!);
      const start = performance.now();
      try {
        const a = await chatComplete({
          system,
          user,
          model,
          jsonSchema: PATCH_JSON_SCHEMA,
          strictSchema: true,
        });
        times.push(performance.now() - start);
        cost +=
          ((a.usage?.inputTokens ?? 0) * price[0] + (a.usage?.outputTokens ?? 0) * price[1]) / 1e6;
        const outcome = judge(s, parsePatchAnswer(a.content)?.patch ?? null);
        count[outcome]++;
        if (outcome !== 'dobrze') console.log(`${model}: ${outcome} — ${s.name}\n    ${a.content}`);
      } catch (err) {
        failed++;
        console.log(`${model}: błąd wywołania — ${(err as Error).message.slice(0, 200)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY[provider] }, worker));

  times.sort((x, y) => x - y);
  return {
    ...count,
    'błędy API': failed,
    'mediana s': +((times[times.length >> 1] ?? 0) / 1000).toFixed(1),
    'USD / 1000 plików': times.length ? +((cost / times.length) * 1000).toFixed(2) : 0,
    'USD za pomiar': +cost.toFixed(3),
  };
}

async function run(models: string[], repeat: number): Promise<void> {
  const results: Record<string, Record<string, string | number>> = {};
  // Po kolei: `useProvider` przełącza dostawcę dla całego procesu.
  for (const model of models) {
    useProvider(model);
    results[model] = await measure(model, repeat);
  }
  console.table(results);
}

const arg = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

if (!process.argv.includes('--run')) {
  offline();
} else {
  const wanted = arg('models')?.split(',') ?? Object.keys(MODELS);
  const unknown = wanted.filter((m) => !MODELS[m]);
  if (unknown.length > 0) throw new Error(`Nieznane modele: ${unknown.join(', ')}`);
  const available = wanted.filter(hasKey);
  for (const m of wanted) if (!available.includes(m)) console.log(`Pominięty (brak klucza): ${m}`);
  if (available.length > 0) await run(available, Number(arg('repeat') ?? 2));
}
