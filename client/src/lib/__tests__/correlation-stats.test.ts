import { describe, it, expect } from 'vitest';
import {
  averagePairCorrelation,
  bestDiversifiers,
  correlatedGroups,
  correlationCellBackground,
  describeDiversificationAction,
  describeMarketShare,
  diversificationActions,
  heatmapCellHeightRem,
  heatmapColumnRem,
  heatmapMaxWidthRem,
  limitMatrixToLargest,
  mainIndexForPortfolio,
  normalizedWeights,
  sameDirectionShare,
  strongPairs,
} from '../correlation-stats';

const ident = (n: number, rho: number | null) =>
  Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : rho)));

describe('normalizedWeights', () => {
  it('normalizuje do 1 w obrębie tickerów; brak udziałów → równe', () => {
    const w = new Map([
      ['A', 30],
      ['B', 10],
      ['X', 60],
    ]);
    expect(normalizedWeights(['A', 'B'], w)).toEqual([0.75, 0.25]);
    expect(normalizedWeights(['C', 'D'], w)).toEqual([0.5, 0.5]);
  });
});

describe('strongPairs / bestDiversifiers', () => {
  const tickers = ['PKO', 'PEO', 'GOLD', 'CDR'];
  const m = [
    [1, 0.86, -0.1, 0.4],
    [0.86, 1, -0.05, 0.72],
    [-0.1, -0.05, 1, 0.0],
    [0.4, 0.72, 0.0, 1],
  ];

  it('pary ≥0,7 malejąco', () => {
    expect(strongPairs(tickers, m)).toEqual([
      { a: 'PKO', b: 'PEO', rho: 0.86 },
      { a: 'PEO', b: 'CDR', rho: 0.72 },
    ]);
  });

  it('dywersyfikator = najniższa średnia korelacja z resztą', () => {
    const d = bestDiversifiers(tickers, m, [0.25, 0.25, 0.25, 0.25]);
    expect(d[0].ticker).toBe('GOLD');
    expect(d[0].avgRho).toBeCloseTo((-0.1 - 0.05 + 0) / 3, 10);
    expect(bestDiversifiers(['A', 'B'], ident(2, 0.5), [0.5, 0.5])).toEqual([]);
  });
});

describe('correlationCellBackground', () => {
  it('biegun dodatni ciepły, ujemny chłodny, null bez tła', () => {
    expect(correlationCellBackground(0.9)).toContain('var(--loss)');
    expect(correlationCellBackground(-0.9)).toContain('var(--info)');
    expect(correlationCellBackground(null)).toBeUndefined();
    expect(correlationCellBackground(1)).toContain('80%');
    // nieliniowo: słaba korelacja prawie niewidoczna, silna wyraźna
    expect(correlationCellBackground(0.2)).toContain(' 10%');
    expect(correlationCellBackground(0.7)).toContain(' 47%');
  });
});

describe('sameDirectionShare', () => {
  it('odsetek ruchów w tę samą stronę (Sheppard)', () => {
    expect(sameDirectionShare(0)).toBeCloseTo(0.5, 10);
    expect(sameDirectionShare(1)).toBeCloseTo(1, 10);
    expect(sameDirectionShare(-1)).toBeCloseTo(0, 10);
    expect(Math.round(sameDirectionShare(0.5) * 100)).toBe(67);
    expect(Math.round(sameDirectionShare(0.9) * 100)).toBe(86);
  });
});

describe('describeMarketShare', () => {
  it('R² = ρ² w procentach + ocena wg progów', () => {
    expect(describeMarketShare(0.9)).toEqual({
      pct: 81,
      verdict: 'Portfel w dużej mierze podąża za indeksem — o wyniku decyduje głównie rynek.',
    });
    expect(describeMarketShare(0.7).pct).toBe(49);
    expect(describeMarketShare(0.7).verdict).toMatch(/własny charakter/);
    expect(describeMarketShare(0.4).pct).toBe(16);
    expect(describeMarketShare(0.4).verdict).toMatch(/własnymi drogami/);
    expect(describeMarketShare(-0.5).verdict).toMatch(/przeciwnie do indeksu/);
  });
});

describe('mainIndexForPortfolio', () => {
  it('największa część w PLN → WIG (demo: PLN 43%, EUR 37%, USD 20%)', () => {
    const r = mainIndexForPortfolio([
      { currency: 'PLN', weight: 12 },
      { currency: 'PLN', weight: 20.6 },
      { currency: 'PLN', weight: 10.6 },
      { currency: 'EUR', weight: 36.6 },
      { currency: 'USD', weight: 11.1 },
      { currency: 'USD', weight: 8.9 },
    ]);
    expect(r.key).toBe('wig');
    expect(r.currency).toBe('PLN');
    expect(Math.round(r.share * 100)).toBe(43);
  });

  it('największa część w USD → S&P 500', () => {
    expect(
      mainIndexForPortfolio([
        { currency: 'USD', weight: 60 },
        { currency: 'PLN', weight: 40 },
      ]),
    ).toEqual({ key: 'sp500', label: 'S&P 500', currency: 'USD', share: 0.6 });
  });

  it('inna waluta zagraniczna (EUR, GBX≡GBP) → S&P 500', () => {
    expect(
      mainIndexForPortfolio([
        { currency: 'EUR', weight: 50 },
        { currency: 'PLN', weight: 30 },
        { currency: 'USD', weight: 20 },
      ]).key,
    ).toBe('sp500');
    const gb = mainIndexForPortfolio([
      { currency: 'GBX', weight: 30 },
      { currency: 'GBP', weight: 30 },
      { currency: 'PLN', weight: 40 },
    ]);
    expect(gb).toMatchObject({ key: 'sp500', currency: 'GBP' });
  });

  it('remis → PLN; bez udziałów liczy pozycje po równo', () => {
    expect(
      mainIndexForPortfolio([
        { currency: 'USD', weight: 50 },
        { currency: 'PLN', weight: 50 },
      ]).key,
    ).toBe('wig');
    expect(
      mainIndexForPortfolio([
        { currency: 'USD', weight: 0 },
        { currency: 'USD', weight: 0 },
        { currency: 'PLN', weight: 0 },
      ]),
    ).toMatchObject({ key: 'sp500', currency: 'USD' });
  });
});

// Macierz 13 pozycji ze zgłoszenia użytkownika (1R, tygodniowe), dolny trójkąt.
const USER_TICKERS = [
  'BWXT',
  'VST',
  'NVDA',
  'TSM',
  'META',
  'RDDT',
  'SPCX',
  'NFLX',
  'XTB.WA',
  'KLAR',
  'CELH',
  'FIG',
  'SPGI',
];
const USER_LOWER: number[][] = [
  [],
  [0.63],
  [0.39, 0.31],
  [0.54, 0.5, 0.66],
  [0.24, 0.27, 0.51, 0.32],
  [0.33, 0.2, 0.32, 0.15, 0.45],
  [0.43, 0.24, 0.43, 0.61, 0.35, 0.63],
  [0.16, 0.06, 0.11, 0.1, 0.22, 0.12, 0.35],
  [0.27, 0.12, 0.39, 0.29, 0.4, 0.06, 0.17, 0.33],
  [0.26, 0.28, 0.11, 0.02, 0.13, 0.31, 0.2, 0.06, 0.07],
  [0.27, 0.08, 0.04, 0.26, 0.19, 0.21, 0.23, 0.31, 0.09, 0.11],
  [-0.22, -0.07, 0.0, -0.11, 0.08, 0.33, 0.03, 0.21, 0.04, 0.12, 0.33],
  [0.17, 0.04, 0.13, -0.06, 0.29, 0.41, 0.06, 0.31, 0.21, 0.14, 0.42, 0.43],
];
const USER_MATRIX = USER_TICKERS.map((_, i) =>
  USER_TICKERS.map((_, j) => (i === j ? 1 : i > j ? USER_LOWER[i][j] : USER_LOWER[j][i])),
);
// NVDA 17%, META 13% (ze zgłoszenia); reszta po równo.
const USER_WEIGHTS = USER_TICKERS.map((t) =>
  t === 'NVDA' ? 0.17 : t === 'META' ? 0.13 : 0.7 / 11,
);

describe('correlatedGroups', () => {
  it('zgłoszenie: trzy pary zamiast jednego łańcucha', () => {
    const groups = correlatedGroups(USER_MATRIX).map((g) => g.members.map((i) => USER_TICKERS[i]));
    expect(groups).toHaveLength(3);
    expect(groups).toEqual(
      expect.arrayContaining([
        ['NVDA', 'TSM'],
        ['BWXT', 'VST'],
        ['RDDT', 'SPCX'],
      ]),
    );
  });

  it('próg: grupa trzech gdy średnia wewnątrz ≥ 0,5; null jak 0', () => {
    const m = ident(4, 0);
    m[0][1] = m[1][0] = 0.8;
    m[0][2] = m[2][0] = 0.6;
    m[1][2] = m[2][1] = 0.6;
    m[2][3] = m[3][2] = null;
    const g = correlatedGroups(m);
    expect(g).toHaveLength(1);
    expect(g[0].members).toEqual([0, 1, 2]);
    expect(g[0].avgRho).toBeCloseTo((0.8 + 0.6 + 0.6) / 3, 12);
    expect(correlatedGroups(ident(5, 0.3))).toEqual([]);
  });
});

describe('averagePairCorrelation', () => {
  it('średnia prosta, bez null', () => {
    expect(averagePairCorrelation(ident(4, 0.25))).toBeCloseTo(0.25, 12);
    expect(averagePairCorrelation(ident(3, null))).toBeNull();
  });
});

describe('diversificationActions', () => {
  it('zgłoszenie: dwie grupy (największe udziałem), NVDA dominująca, klasa aktywów', () => {
    const a = diversificationActions({
      tickers: USER_TICKERS,
      matrix: USER_MATRIX,
      weights: USER_WEIGHTS,
    });
    expect(a.map((x) => x.kind)).toEqual(['group', 'group', 'dominant']);
    const first = a[0] as Extract<(typeof a)[number], { kind: 'group' }>;
    expect(first.tickers).toEqual(['NVDA', 'TSM']);
    expect(first.weight).toBeCloseTo(0.17 + 0.7 / 11, 10);
    expect(first.avgRho).toBeCloseTo(0.66, 10);
    expect(a[2]).toMatchObject({ kind: 'dominant', ticker: 'NVDA', weight: 0.17 });
  });

  it('maks. 3 wnioski; bez grup i dominującej → klasa aktywów', () => {
    const a = diversificationActions({
      tickers: ['A', 'B', 'C', 'D'],
      matrix: ident(4, 0.3),
      weights: [0.25, 0.25, 0.25, 0.25],
    });
    expect(a).toEqual([{ kind: 'asset-class', avgRho: expect.closeTo(0.3, 10) }]);
  });

  it('ETF nie jest „pozycją dominującą"; obligacje/CFD w portfelu → bez punktu o klasach', () => {
    const a = diversificationActions({
      tickers: ['VWCE.DE', 'PKO.WA', 'CDR.WA', 'AAPL'],
      matrix: ident(4, 0.3),
      weights: [0.55, 0.15, 0.15, 0.15],
      etfTickers: new Set(['VWCE.DE']),
      hasNonEquity: true,
    });
    expect(a).toEqual([{ kind: 'balanced' }]);
  });

  it('zdywersyfikowany portfel → balanced', () => {
    expect(
      diversificationActions({
        tickers: ['A', 'B', 'C'],
        matrix: ident(3, 0.05),
        weights: [1 / 3, 1 / 3, 1 / 3],
      }),
    ).toEqual([{ kind: 'balanced' }]);
  });
});

describe('geometria macierzy', () => {
  it('stała szerokość dla 9–15 pozycji — dodanie pozycji nie zmienia rozmiaru (zgłoszenie 12 ↔ 13)', () => {
    expect(heatmapMaxWidthRem(12)).toBe(heatmapMaxWidthRem(13));
    for (let n = 9; n <= 15; n++) expect(heatmapMaxWidthRem(n)).toBeCloseTo(40, 10);
  });

  it('kolumna w [2,25; 4] rem, szerokość bez skoków w dół', () => {
    expect(heatmapColumnRem(6)).toBe(4);
    expect(heatmapColumnRem(40)).toBe(2.25);
    for (let n = 2; n < 60; n++) {
      expect(heatmapMaxWidthRem(n + 1)).toBeGreaterThanOrEqual(heatmapMaxWidthRem(n) - 1e-9);
    }
  });

  it('wysokość komórki = 0,7 kolumny w [1,25; 2,5]; przy 13 pozycjach ~29 px', () => {
    expect(heatmapCellHeightRem(6)).toBe(2.5); // 4 × 0,7 = 2,8 → sufit 2,5
    expect(heatmapCellHeightRem(13)).toBeCloseTo((34 / 13) * 0.7, 10);
    expect(heatmapCellHeightRem(13) * 16).toBeLessThan(30);
    // bez liczb (> 16 pozycji) — stała niska komórka
    expect(heatmapCellHeightRem(16)).toBeCloseTo(2.25 * 0.7, 10);
    expect(heatmapCellHeightRem(17)).toBe(1.25);
    expect(heatmapCellHeightRem(40)).toBe(1.25);
  });
});

describe('describeDiversificationAction', () => {
  it('teksty wniosków (zgłoszenie użytkownika)', () => {
    expect(
      describeDiversificationAction({
        kind: 'group',
        tickers: ['NVDA', 'TSM'],
        weight: 0.234,
        avgRho: 0.66,
      }),
    ).toEqual({
      title: 'Mniejszy udział grupy NVDA i TSM',
      detail: 'Razem 23% portfela, korelacja 0,66 — chodzą razem, więc w praktyce to jeden zakład.',
    });
    expect(
      describeDiversificationAction({
        kind: 'group',
        tickers: ['A', 'B', 'C'],
        weight: 0.4,
        avgRho: 0.55,
      }).title,
    ).toBe('Mniejszy udział grupy A, B i C');
    expect(
      describeDiversificationAction({
        kind: 'dominant',
        ticker: 'NVDA',
        weight: 0.17,
        equalShare: 1 / 13,
      }),
    ).toEqual({
      title: 'Mniejsza przewaga NVDA',
      detail: '17% portfela w jednej pozycji — przy równym podziale byłoby to 8%.',
    });
    expect(describeDiversificationAction({ kind: 'asset-class', avgRho: 0.23 }).detail).toMatch(
      /średnia korelacja to 0,23/,
    );
    expect(describeDiversificationAction({ kind: 'balanced' }).title).toBe(
      'Ryzyko jest dobrze rozłożone',
    );
  });
});

describe('limitMatrixToLargest', () => {
  const T = ['A', 'B', 'C', 'D', 'E'];
  const M = T.map((_, i) => T.map((_, j) => (i === j ? 1 : (i + 1) * 0.1 + (j + 1) * 0.01)));
  const O = T.map((_, i) => T.map((_, j) => i * 10 + j));
  const W = new Map([
    ['A', 5],
    ['B', 40],
    ['C', 1],
    ['D', 30],
    ['E', 24],
  ]);

  it('≤ max → bez zmian', () => {
    const r = limitMatrixToLargest(T, M, O, W, 5);
    expect(r).toEqual({ tickers: T, matrix: M, observations: O, hidden: 0 });
  });

  it('największe udziałem, w ORYGINALNEJ kolejności (klastry zostają obok siebie)', () => {
    const r = limitMatrixToLargest(T, M, O, W, 3);
    expect(r.tickers).toEqual(['B', 'D', 'E']);
    expect(r.hidden).toBe(2);
    expect(r.matrix[0][1]).toBe(M[1][3]);
    expect(r.matrix[2][2]).toBe(1);
    expect(r.observations[1][2]).toBe(O[3][4]);
  });

  it('domyślny limit 20; remis udziałów → kolejność macierzy', () => {
    const many = Array.from({ length: 25 }, (_, i) => `T${i}`);
    const m = many.map(() => many.map(() => 0));
    const r = limitMatrixToLargest(many, m, m, new Map());
    expect(r.tickers).toEqual(many.slice(0, 20));
    expect(r.hidden).toBe(5);
  });
});
