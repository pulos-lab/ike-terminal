/** Rekomendacje z Bankiera: czytanie tabel, skala po splicie i wybór aktualnych. */
import { yahooRatings } from '../sources/yahoo.js';
import { describe, expect, it, vi } from 'vitest';
import { createMemoryGuardStore, createSourceGuard } from '../../source-guard.js';
import { currentRecommendations, mergeRecommendations } from '../recommendations.js';
import {
  fetchRecommendations,
  parseLatestRecommendations,
  parseRecommendations,
} from '../sources/bankier-recommendations.js';

const TODAY = '2026-12-29';
const row = (cells: string[]) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
const table = (heads: string[], rows: string[][]) =>
  `<title>Rekomendacje - Spółka</title><table><tr><td>menu</td></tr></table>
   <table><thead><tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(row).join('')}</tbody></table>`;
const HEADS = [
  'Data wydania',
  'Charakter',
  'Cena',
  'Cena docelowa',
  'Potencjał zmiany ceny',
  'Cena w dn. wydania',
  'Instytucja',
];
const value = (x: string) => `<span class="a-quote-item"><span class="a-icon"></span>${x}</span>`;

describe('strona rekomendacji', () => {
  it('czyta stronę spółki', () => {
    const html = table(HEADS, [
      [
        '2026-06-18',
        value('Akumuluj'),
        '306,20 zł',
        value('1 250,00'),
        '-18,35%',
        value('1 223,00 zł'),
        'Noble DM SA',
      ],
      ['2026-02-27', 'Zawieszona', '306,20 zł', '-', '-', '242,70 zł', 'DM BOŚ SA'],
    ]);
    expect(parseRecommendations(html)).toEqual([
      {
        date: '2026-06-18',
        broker: 'Noble DM SA',
        rating: 'Akumuluj',
        target: 1250,
        priceAtIssue: 1223,
      },
      {
        date: '2026-02-27',
        broker: 'DM BOŚ SA',
        rating: 'Zawieszona',
        target: null,
        priceAtIssue: 242.7,
      },
    ]);
  });

  it('wspólną listę dzieli na spółki', () => {
    const link = (slug: string) =>
      `<a href="/gielda/notowania/akcje/${slug}/rekomendacje">${slug}</a>`;
    const heads = [
      'Data',
      'Spółka',
      'Charakter',
      'Cena',
      'Cena docelowa',
      'Potencjał zm. ceny',
      'Cena w dniu wydania',
      'Instytucja',
    ];
    const html = table(heads, [
      ['2026-12-23', link('XTPL'), 'Trzymaj', '62,40 zł', '63,00 zł', '0,96%', '59,70 zł', 'Erste'],
      [
        '2026-12-14',
        link('KETY'),
        'Kupuj',
        '1 196,00 zł',
        '1 555,00 zł',
        '30,02%',
        '1 265,00 zł',
        'Trigon',
      ],
    ]);
    expect(parseLatestRecommendations(html)).toMatchObject({
      XTPL: [{ target: 63, priceAtIssue: 59.7, broker: 'Erste' }],
      KETY: [{ target: 1555 }],
    });
  });

  it('spółka bez rekomendacji to brak danych, a zmieniona strona to awaria', async () => {
    const guard = createSourceGuard({ name: 'test', store: createMemoryGuardStore() });
    const run = (html: string) =>
      fetchRecommendations('X', { guard, fetchFn: vi.fn(async () => new Response(html)) });
    expect(await run('<title>Rekomendacje - Sevenet SA</title>')).toEqual({ status: 'missing' });
    const renamed = table(
      ['Dzień', ...HEADS.slice(1)],
      [['2026-06-18', 'Kupuj', '1', '2', '3', '4', 'A']],
    );
    expect(await run(renamed)).toEqual({ status: 'failed' });
    expect(await run('<title>Bankier.pl</title>')).toEqual({ status: 'failed' });
  });
});

describe('aktualne rekomendacje', () => {
  const rec = (
    date: string,
    broker: string,
    target: number | null,
    priceAtIssue: number | null,
  ) => ({
    date,
    broker,
    rating: 'Kupuj',
    target,
    priceAtIssue,
  });
  const market = (close = 40, splits: { date: string; ratio: number }[] | null = []) => ({
    bars: [{ date: '2026-01-02', close }],
    splits,
  });
  const targets = (rows: ReturnType<typeof rec>[], m = market()) =>
    currentRecommendations(rows, m, TODAY).map((r) => r.target);

  it('zostawia ostatnie wydanie każdego domu z 12 miesięcy', () => {
    const rows = [
      rec('2026-11-29', 'A', 50, 40),
      rec('2026-07-28', 'A', 45, 40),
      rec('2026-04-07', 'B', 48, 40),
      rec('2025-12-10', 'C', 47, 40),
    ];
    expect(targets(rows)).toEqual([50, 48]);
  });

  it('po splicie przelicza cenę docelową, a już przeliczonej nie rusza', () => {
    const split = market(40, [{ date: '2026-06-01', ratio: 10 }]);
    // Dino: Bankier przeliczył kurs z dnia wydania, a cenę docelową zostawił w starej skali.
    expect(targets([rec('2026-01-03', 'A', 413, 39.12)], split)).toEqual([41.3]);
    expect(targets([rec('2026-01-03', 'A', 41.3, 39.12)], split)).toEqual([41.3]);
    expect(targets([rec('2026-07-03', 'A', 50, 40)], split)).toEqual([50]);
  });

  it('nie pokazuje ceny, której skali nie jest pewny', () => {
    // Kurs z dnia wydania jest inny niż na wykresie.
    expect(targets([rec('2026-01-03', 'A', 413, 391)])).toEqual([]);
    expect(targets([rec('2026-01-03', 'A', 413, 39.12)], market(40, null))).toEqual([null]);
    expect(targets([rec('2026-01-03', 'A', 50, null)])).toEqual([50]);
  });

  it('dokłada wydania ze wspólnej listy bez powtórzeń', () => {
    const old = rec('2026-11-29', 'A', 50, 40);
    const fresh = rec('2026-12-23', 'B', 60, 45);
    expect(mergeRecommendations([old], [{ ...old }, fresh])).toEqual([fresh, old]);
  });

  it('Yahoo: firmy z datami dla spółek z USA, bez pustych cen', () => {
    const at = (day: string) => Date.parse(`${day}T14:00:00Z`) / 1000;
    const history = [
      { epochGradeDate: at('2026-10-01'), firm: 'B', toGrade: 'Buy', currentPriceTarget: 130 },
      { epochGradeDate: at('2026-12-01'), firm: 'A', toGrade: 'Hold', currentPriceTarget: 0 },
      { epochGradeDate: at('2026-11-01'), firm: 'C', toGrade: '' },
    ];
    const rows = yahooRatings({
      quoteSummary: { result: [{ upgradeDowngradeHistory: { history } }] },
    });
    expect(rows.map((r) => [r.date, r.broker, r.target])).toEqual([
      ['2026-12-01', 'A', null],
      ['2026-10-01', 'B', 130],
    ]);
    expect(yahooRatings({})).toEqual([]);
    // Yahoo nie podaje kursu z dnia wydania, a mimo to cena zostaje.
    const shown = currentRecommendations(rows, { bars: [], splits: [] }, '2026-12-28');
    expect(shown.map((r) => r.target)).toEqual([null, 130]);
  });
});
