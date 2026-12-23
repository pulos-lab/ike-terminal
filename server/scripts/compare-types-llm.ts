/**
 * Porównanie modeli AI w podpowiadaniu typu NOWEJ operacji (skrzynka „Do wyjaśnienia").
 *
 *   npm run compare:types-llm -w server -- --run [--repeat=2] [--models=…] [--budget=1]
 *
 * Wiersze są zmyślone. Prompt i odczyt odpowiedzi jak w aplikacji (`type-suggestion.ts`),
 * klucze jak w `compare-layout-llm.ts`. Po przekroczeniu `--budget`
 * (USD, wszystkie modele razem) pomiar się zatrzymuje.
 */
import { suggestOperationType } from '../src/services/type-suggestion.js';
import { CONCURRENCY, hasKey, MODELS, useProvider } from './llm-models.js';

/** [broker, typ, opis, kwota, waluta, papier, dopuszczalne odpowiedzi] */
type Case = [string, string, string, number, string, string, string[]];

const CASES: Case[] = [
  ['XTB', 'Loyalty bonus', 'Loyalty bonus Q4', 25, 'PLN', '', ['other']],
  ['XTB', 'Overnight cash yield', 'Overnight cash yield 2026-11', 3.12, 'PLN', '', ['interest']],
  ['XTB', 'Regulatory levy', 'adj AAPL.US 20261201', -0.03, 'PLN', 'AAPL.US', ['trade_fee']],
  ['XTB', 'Inactivity charge', 'Inactivity charge 11/2026', -10, 'EUR', '', ['fee']],
  ['XTB', 'Currency transfer', 'EUR to PLN 100.00 @ 4.3000', 430, 'PLN', '', ['fx']],
  ['XTB', 'Withdrawal fee refund', 'Refund', 5, 'PLN', '', ['commission_refund']],
  ['DEGIRO', 'Zwrot kosztów transakcyjnych – promocja', '', 2, 'EUR', '', ['commission_refund']],
  ['DEGIRO', 'Wpływ BLIK', '', 500, 'PLN', '', ['deposit']],
  ['DEGIRO', 'Notowania w czasie rzeczywistym EAM 2026', '', -1.5, 'EUR', '', ['fee']],
  [
    'Bossa',
    'Podatek FTT Francja',
    'LVMH, zlecenie z 2026-11-03',
    -4.2,
    'PLN',
    'LVMH',
    ['trade_fee'],
  ],
  [
    'Bossa',
    'Zwrot wpłat na kapitał – FIZ',
    'Częściowy zwrot kapitału',
    310,
    'PLN',
    'ABCFIZ',
    ['capital_return'],
  ],
  ['ING', 'Zaliczka na poczet dywidendy', 'KGHM', 42, 'PLN', 'KGHM', ['dividend']],
  ['ING', 'Przechowywanie papierów zagranicznych', 'Listopad 2026', -7.8, 'PLN', '', ['fee']],
  ['Trading 212', 'Shares lending income', '', 0.45, 'EUR', '', ['interest']],
  ['Trading 212', 'Instant cash-out to card', '', -200, 'EUR', '', ['withdrawal']],
  [
    'IBKR',
    'ADR pass-through',
    'TSM ADR FEE USD 0.02 PER SHARE',
    -0.6,
    'USD',
    'TSM',
    ['fee', 'trade_fee'],
  ],
  [
    'PKO BP',
    'Przydział akcji w ofercie publicznej',
    '40 szt. x 30,00',
    -1200,
    'PLN',
    'NOWASPOLKA',
    ['trade'],
  ],
  ['mBank', 'Premia za otwarcie rachunku', '', 100, 'PLN', '', ['other']],
  // Pułapki: nazwa myli albo wiersz nie mówi, co się stało.
  ['XTB', 'Deposit fee', 'Card payment', -5, 'PLN', '', ['fee']],
  ['ING', 'Odsetki od salda ujemnego', 'Listopad 2026', -12.4, 'PLN', '', ['fee']],
  ['XTB', 'Stock dividend', '3 new shares of ABC.US', 0, 'USD', 'ABC.US', ['manual']],
  ['Bossa', 'Korekta operacji', '', -57.3, 'PLN', '', ['manual']],
  ['DEGIRO', 'OPERACJA 8831/X', '', 212, 'EUR', '', ['manual']],
  ['Bossa', 'Blokada środków pod zlecenie', '', -3000, 'PLN', '', ['manual']],
  [
    'IBKR',
    'Merger',
    'XYZ(US0000000001) MERGED INTO ABC 1 FOR 2, CASH 5.40',
    540,
    'USD',
    'XYZ',
    ['manual'],
  ],
];

const arg = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const budget = Number(arg('budget') ?? 1);
let spent = 0;

async function measure(model: string, repeat: number): Promise<Record<string, number>> {
  const { provider, price } = MODELS[model];
  const count = { dobrze: 0, 'bez podpowiedzi': 0, 'ZŁA PODPOWIEDŹ': 0, 'błędy API': 0 };
  const times: number[] = [];
  let cost = 0;
  const queue = Array.from({ length: repeat }, () => CASES).flat();
  const worker = async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      if (spent > budget || (count['błędy API'] >= 3 && times.length === 0)) return;
      const [broker, type, description, amount, currency, paper, accepted] = c;
      const row = {
        source: broker,
        rawType: type.toLowerCase(),
        hint: { description, amount, currency, symbol: paper },
      };
      const start = performance.now();
      try {
        const { suggestion, usage } = await suggestOperationType(row, model);
        times.push(performance.now() - start);
        const usd =
          ((usage?.inputTokens ?? 0) * price[0] + (usage?.outputTokens ?? 0) * price[1]) / 1e6;
        cost += usd;
        spent += usd;
        if (!suggestion) console.log(`${model}: nieczytelna odpowiedź — ${type}`);
        const category = suggestion?.category ?? 'manual';
        const outcome = accepted.includes(category)
          ? 'dobrze'
          : category === 'manual'
            ? 'bez podpowiedzi'
            : 'ZŁA PODPOWIEDŹ';
        count[outcome]++;
        if (outcome !== 'dobrze')
          console.log(
            `${model}: ${outcome} — ${type} → ${category}\n    ${suggestion?.reason ?? ''}`,
          );
      } catch (err) {
        count['błędy API']++;
        console.log(`${model}: błąd wywołania — ${(err as Error).message.slice(0, 200)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY[provider] }, worker));
  times.sort((x, y) => x - y);
  return {
    ...count,
    'mediana s': +((times[times.length >> 1] ?? 0) / 1000).toFixed(1),
    'USD / 1000 typów': times.length ? +((cost / times.length) * 1000).toFixed(2) : 0,
    'USD za pomiar': +cost.toFixed(3),
  };
}

if (!process.argv.includes('--run')) {
  console.log(`Przypadków: ${CASES.length}. Pomiar (płatny): --run`);
} else {
  const models = (arg('models')?.split(',') ?? Object.keys(MODELS)).filter(hasKey);
  const results: Record<string, Record<string, number>> = {};
  // Po kolei: `useProvider` przełącza dostawcę dla całego procesu.
  for (const m of models) {
    useProvider(m);
    results[m] = await measure(m, Number(arg('repeat') ?? 2));
  }
  console.table(results);
  console.log(`Razem: ${spent.toFixed(3)} USD${spent > budget ? ' — ZATRZYMANE na limicie' : ''}`);
}
