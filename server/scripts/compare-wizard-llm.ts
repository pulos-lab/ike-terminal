/**
 * Porównanie modeli AI w kreatorze importu dla NIEZNANYCH brokerów.
 *
 *   npm run compare:wizard-llm -w server -- --run [--repeat=2] [--models=a,b] [--case=N]
 *
 * Biegnie prawdziwy `generateProfileFromContent` (redakcja, ponowienia, self-check).
 * Klucze w `server/.env.llm.local`; pomiar jest płatny. Pliki są zmyślone. Każda generacja
 * to osobny proces, bo generator przepuszcza jedno wywołanie AI naraz.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseWithProfile, type GenericParseOutput } from '../src/parsers/generic/engine.js';
import { generateProfileFromContent } from '../src/services/profile-generator.js';
import { CONCURRENCY, hasKey, MODELS, useProvider } from './llm-models.js';
import { WIZARD_CASES, type WizardCase } from './wizard-llm-cases.js';

interface Result {
  accepted: boolean;
  attempts: number;
  errors: string[];
  input: number;
  output: number;
  seconds: number;
  failure?: string;
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.006;

/** Różnice względem ręcznie zapisanego wyniku; pusta lista = plik odczytany bezbłędnie. */
function compare(c: WizardCase, out: GenericParseOutput): string[] {
  const errors: string[] = [];
  const trades = [...out.transactions.data];
  for (const line of c.trades) {
    const [date, side, qty, paper, price, currency, fee] = line.split(' ');
    const at = trades.findIndex(
      (t) =>
        t.date.startsWith(date) &&
        t.side === side &&
        near(t.quantity, +qty) &&
        near(t.price, +price) &&
        t.currency === currency &&
        `${t.isin}|${t.paperName}`.includes(paper) &&
        (fee === '*' || near(t.commission ?? 0, +fee)),
    );
    if (at < 0) errors.push(`brak transakcji: ${line}`);
    else trades.splice(at, 1);
  }
  for (const t of trades) {
    errors.push(
      `nadmiarowa: ${t.date.slice(0, 10)} ${t.side} ${t.quantity} ${t.isin} ${t.price} ${t.currency} ${t.commission}`,
    );
  }

  const ops = out.operations.data;
  const days = new Set(ops.map((o) => o.date.slice(0, 10)));
  for (const line of c.ops) {
    const [date, types, amount, currency] = line.split(' ');
    days.delete(date);
    const same = ops.filter((o) => o.date.startsWith(date));
    const sum = same.reduce((s, o) => s + o.amount, 0);
    const typeOk = same.some((o) => types.split('/').includes(o.operationType));
    if (!typeOk || !near(sum, +amount) || same.some((o) => o.currency !== currency)) {
      const got = same.map((o) => `${o.operationType} ${o.amount} ${o.currency}`).join(' + ');
      errors.push(`operacja ${line} → ${got || 'brak'}`);
    }
  }
  for (const day of days) errors.push(`nadmiarowa operacja z dnia ${day}`);
  return errors;
}

async function runOne(model: string, c: WizardCase): Promise<Result> {
  useProvider(model);
  process.env.ANTHROPIC_MODEL = process.env.LLM_MODEL = model;
  delete process.env.LLM_MODEL_FALLBACK;

  // Generator nie oddaje zużycia tokenów, więc czytamy je z odpowiedzi HTTP.
  const usage = { input: 0, output: 0 };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const res = await realFetch(url, init);
    const json = await res
      .clone()
      .json()
      .catch(() => ({}));
    usage.input += json.usage?.input_tokens ?? json.usage?.prompt_tokens ?? 0;
    usage.output += json.usage?.output_tokens ?? json.usage?.completion_tokens ?? 0;
    return res;
  };

  const start = performance.now();
  const done = (r: Pick<Result, 'accepted' | 'attempts' | 'errors'>): Result => ({
    ...r,
    ...usage,
    seconds: (performance.now() - start) / 1000,
  });
  const generated = await generateProfileFromContent(c.text);
  if (!generated) return done({ accepted: false, attempts: 3, errors: [] });
  const out = parseWithProfile(c.text, generated.profile, 'compare');
  return done({ accepted: true, attempts: generated.attempts, errors: compare(c, out) });
}

const arg = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

async function measure(model: string, repeat: number) {
  const { provider, price } = MODELS[model];
  const jobs = Array.from({ length: repeat }, () => WIZARD_CASES.map((_, i) => i)).flat();
  const count = { idealnie: 0, 'z błędami': 0, odmowa: 0, 'błędy API': 0 };
  let [cost, attempts, finished] = [0, 0, 0];
  const times: number[] = [];
  const worker = async () => {
    for (let i = jobs.shift(); i !== undefined; i = jobs.shift()) {
      if (count['błędy API'] >= 3 && finished === 0) return;
      const { name } = WIZARD_CASES[i];
      const args = [...process.execArgv, process.argv[1], `--child=${model}`, `--case=${i}`];
      const { stdout } = await promisify(execFile)(process.execPath, args);
      const r = JSON.parse(stdout.trim().split('\n').at(-1)!) as Result;
      if (r.failure) {
        count['błędy API']++;
        console.log(`${model}: błąd — ${name}: ${r.failure}`);
        continue;
      }
      finished++;
      attempts += r.attempts;
      times.push(r.seconds);
      cost += (r.input * price[0] + r.output * price[1]) / 1e6;
      const outcome = !r.accepted ? 'odmowa' : r.errors.length > 0 ? 'z błędami' : 'idealnie';
      count[outcome]++;
      if (outcome !== 'idealnie') {
        console.log(`${model}: ${outcome} — ${name}\n    ${r.errors.slice(0, 5).join('\n    ')}`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY[provider] }, worker));
  times.sort((a, b) => a - b);
  return {
    ...count,
    'śr. prób': +(attempts / (finished || 1)).toFixed(1),
    'mediana s': +(times[times.length >> 1] ?? 0).toFixed(1),
    'USD / 1000 plików': +((cost / (finished || 1)) * 1000).toFixed(2),
    'USD za pomiar': +cost.toFixed(3),
  };
}

const child = arg('child');
if (child) {
  const result = await runOne(child, WIZARD_CASES[Number(arg('case'))]).catch((err: Error) => ({
    failure: err.message.slice(0, 300),
  }));
  console.log(JSON.stringify(result));
} else if (process.argv.includes('--run')) {
  const models = (arg('models') ?? 'claude-haiku-5-5,mistral-medium-latest')
    .split(',')
    .filter(hasKey);
  const rows = await Promise.all(
    models.map(async (m) => [m, await measure(m, Number(arg('repeat') ?? 2))] as const),
  );
  console.table(Object.fromEntries(rows));
} else {
  console.log(`Plików: ${WIZARD_CASES.length}. Pomiar: --run`);
}
