import { describe, expect, it } from 'vitest';
import { PARSER_REGISTRY, detectBroker } from '../../parsers/registry.js';
import { isLikelyFrom, SPECS } from '../../parsers/layout-probe.js';
import { applyPatch, findPatchTask, type HeaderPatch } from '../../parsers/layout-patch.js';
import { buildPatchPrompt, FIELD_MEANING, parsePatchAnswer } from '../layout-patch-ai.js';
import { RENAMES, SCENARIOS, TRAPS, type Scenario } from './layout-patch-scenarios.js';

function records(content: string): string {
  const ops = PARSER_REGISTRY.find((p) => p.detectOperations?.(content));
  return JSON.stringify(
    ops ? ops.parseOperations!(content, 'B').data : detectBroker(content)!.parse(content, 'B').data,
  );
}

const taskOf = (s: Scenario) => findPatchTask(s.changed, s.broker)!;
const patchOf = (s: Scenario): HeaderPatch => {
  const { headers } = taskOf(s);
  return Object.fromEntries(
    Object.entries(s.expected).map(([k, name]) => [
      k,
      name === null ? null : headers.indexOf(name),
    ]),
  );
};

describe('rozpoznanie brokera', () => {
  const detected = (content: string) =>
    (PARSER_REGISTRY.find((p) => p.detectOperations?.(content)) ?? detectBroker(content))?.id;
  const brokers = [...new Set(SCENARIOS.map((s) => s.broker))];

  it.each(SCENARIOS.map((s) => [s.name, s] as const))('%s: wygrywa wybrany', (_name, s) => {
    const other = detected(s.changed);
    if (other && other !== s.broker) expect(isLikelyFrom(s.broker, other, s.changed)).toBe(true);
    // Niezmieniony plik zostaje przy swoim brokerze także pod cudzym kafelkiem.
    for (const requested of brokers) {
      expect(isLikelyFrom(requested, s.broker, s.original)).toBe(false);
    }
  });
});

describe('łatka nagłówków', () => {
  it.each(SCENARIOS.map((s) => [s.name, s] as const))('%s: brakujące kolumny', (_name, s) => {
    expect(taskOf(s).missing.sort()).toEqual(Object.keys(s.expected).sort());
  });

  it.each(RENAMES.map((s) => [s.name, s] as const))('%s: te same rekordy', (_name, s) => {
    const result = applyPatch(s.changed, taskOf(s), patchOf(s));
    if (!result.ok) throw new Error(result.problems.join('; '));
    expect(records(result.content)).toBe(records(s.original));
    // Wiersze danych nie są przepisywane.
    expect(result.content.split('\n').slice(1)).toEqual(s.changed.split('\n').slice(1));
  });

  it.each(TRAPS.map((s) => [s.name, s] as const))('%s: brak kolumny odrzuca łatkę', (_name, s) => {
    expect(applyPatch(s.changed, taskOf(s), patchOf(s)).ok).toBe(false);
  });

  it.each(TRAPS.map((s) => [s.name, s] as const))('%s: mylna łatka nie przechodzi', (_name, s) => {
    const task = taskOf(s);
    const wrong = Object.fromEntries(task.missing.map((k) => [k, task.candidates[0]]));
    expect(applyPatch(s.changed, task, wrong).ok).toBe(false);
  });

  it('rachunek odrzuca mylną kolumnę także pod niewinną nazwą', () => {
    const names = ['Kurs w PLN', 'kurs odniesienia', 'Ilość'];
    const byArithmetic = TRAPS.filter((s) => /na PLN|odniesienia|bez znaku/.test(s.name));
    for (const s of byArithmetic) {
      const changed = names.reduce((text, n) => text.replace(n, 'Pole X'), s.changed);
      const task = findPatchTask(changed, s.broker)!;
      const wrong = Object.fromEntries(task.missing.map((k) => [k, task.candidates[0]]));
      expect(applyPatch(changed, task, wrong)).toMatchObject({ ok: false });
    }
    expect(byArithmetic).toHaveLength(3);
  });

  it('odrzuca łatkę niepełną, z zajętą kolumną, z powtórzoną kolumną i ze złą treścią', () => {
    const s = RENAMES.find((x) => x.name === 'Bossa: trzy nazwy naraz')!;
    const task = taskOf(s);
    const good = patchOf(s);
    const rejected = (patch: HeaderPatch) => applyPatch(s.changed, task, patch).ok === false;
    expect(rejected({ ...good, price: null })).toBe(true);
    expect(rejected({ date: good.date, quantity: good.quantity })).toBe(true);
    expect(rejected({ ...good, price: task.known.value })).toBe(true);
    expect(rejected({ ...good, price: good.quantity })).toBe(true);
    expect(rejected({ ...good, date: good.price, price: good.date })).toBe(true);
    expect(rejected({ ...good, isin: 2 })).toBe(true);
  });

  it('poprawny plik i cudzy plik nie dają zadania', () => {
    expect(findPatchTask(RENAMES[0].original, 'bossa')).toBeNull();
    expect(findPatchTask('a;b;c\n1;2;3', 'bossa')).toBeNull();
  });
});

describe('pytanie do modelu', () => {
  it('każda kolumna każdego parsera ma opis znaczenia', () => {
    const keys = Object.values(SPECS).flatMap((specs) =>
      specs.flatMap((spec) =>
        Object.entries(spec.columns)
          .filter(([, c]) => c.role !== 'variable')
          .map(([key]) => key),
      ),
    );
    expect(keys.filter((k) => !FIELD_MEANING[k])).toEqual([]);
  });

  it('maskuje numery rachunków i wysyła najwyżej 8 wierszy', () => {
    const s = RENAMES[0];
    const [header, ...rows] = s.changed.split('\n');
    const many = [header, ...Array.from({ length: 6 }, () => rows).flat()].join('\n');
    const content = many.replaceAll('KGHM;', 'rach. 12345678901234;');
    const { user } = buildPatchPrompt(findPatchTask(content, 'bossa')!);
    expect(user).not.toContain('12345678901234');
    const cells = JSON.parse(/kod ISIN": (\[.*\])/.exec(user)![1]) as string[];
    expect(cells).toHaveLength(8);
  });

  it('odpowiedź: poprawna, w bloku kodu, zepsuta i z powtórzonym polem', () => {
    const answer = '{"mappings":[{"field":"price","column":3,"reason":"zgadza się"}]}';
    expect(parsePatchAnswer(answer)?.patch).toEqual({ price: 3 });
    expect(parsePatchAnswer('```json\n' + answer + '\n```')?.patch).toEqual({ price: 3 });
    expect(parsePatchAnswer('nie wiem')).toBeNull();
    expect(parsePatchAnswer('{"mappings":[{"field":"price","column":"3"}]}')).toBeNull();
    const twice = JSON.parse(answer);
    twice.mappings.push(twice.mappings[0]);
    expect(parsePatchAnswer(JSON.stringify(twice))).toBeNull();
  });
});
