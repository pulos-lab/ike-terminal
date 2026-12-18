import { describe, it, expect } from 'vitest';
import {
  bestDiversifiers,
  correlationCellBackground,
  describeMarketShare,
  diversificationCeiling,
  effectiveBets,
  equivalentPortfolioSize,
  explainEquivalentPortfolio,
  heatmapMaxWidthRem,
  mainIndexForPortfolio,
  normalizedWeights,
  positionCountGenitive,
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

describe('effectiveBets', () => {
  it('wszystkie ρ=1 → 1; ρ=0 przy równych udziałach → N', () => {
    expect(effectiveBets(ident(4, 1), [0.25, 0.25, 0.25, 0.25])).toBeCloseTo(1, 10);
    expect(effectiveBets(ident(4, 0), [0.25, 0.25, 0.25, 0.25])).toBeCloseTo(4, 10);
  });

  it('ρ=0 przy nierównych udziałach → odwrotność HHI', () => {
    const w = [0.5, 0.3, 0.2];
    expect(effectiveBets(ident(3, 0), w)).toBeCloseTo(1 / (0.25 + 0.09 + 0.04), 10);
  });

  it('null liczy się jak 0', () => {
    expect(effectiveBets(ident(2, null), [0.5, 0.5])).toBeCloseTo(2, 10);
  });

  it('dwie pary bliźniaków → ~2 niezależne zakłady', () => {
    const m = [
      [1, 1, 0, 0],
      [1, 1, 0, 0],
      [0, 0, 1, 1],
      [0, 0, 1, 1],
    ];
    expect(effectiveBets(m, [0.25, 0.25, 0.25, 0.25])).toBeCloseTo(2, 10);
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
  });
});

describe('opis słowny', () => {
  it('wynik zaokrąglony do całych pozycji, minimum 1', () => {
    expect(equivalentPortfolioSize(2.2)).toBe(2);
    expect(equivalentPortfolioSize(2.5)).toBe(3);
    expect(equivalentPortfolioSize(0.8)).toBe(1);
  });

  it('odmiana po „portfel"', () => {
    expect(positionCountGenitive(1)).toBe('jednej');
    expect(positionCountGenitive(2)).toBe('2');
    expect(positionCountGenitive(6)).toBe('6');
  });

  it('odsetek ruchów w tę samą stronę (Sheppard)', () => {
    expect(sameDirectionShare(0)).toBeCloseTo(0.5, 10);
    expect(sameDirectionShare(1)).toBeCloseTo(1, 10);
    expect(sameDirectionShare(-1)).toBeCloseTo(0, 10);
    expect(Math.round(sameDirectionShare(0.5) * 100)).toBe(67);
    expect(Math.round(sameDirectionShare(0.9) * 100)).toBe(86);
  });
});

describe('explainEquivalentPortfolio', () => {
  const T6 = ['VWCE.DE', 'PKO.WA', 'CDR.WA', 'AAPL', 'PZU.WA', 'MSFT'];
  const eq6 = Array(6).fill(1 / 6);
  const demoWeights = [0.366, 0.206, 0.12, 0.111, 0.106, 0.091];

  it('portfel liczy się jak pełny → brak wyjaśnienia', () => {
    expect(
      explainEquivalentPortfolio({ tickers: T6, matrix: ident(6, 0), weights: eq6 }),
    ).toBeNull();
  });

  // Demo: udziały odbierają 6 → 4,5, a słabe (0,24) korelacje 4,5 → 2,2 — korelacje są
  // przyczyną GŁÓWNĄ. PKO.WA (21%) nie przekracza 1,5× równego udziału (25%), więc nie jest wymienione.
  it('demo: słabe korelacje wszędzie jako przyczyna główna, udział VWCE jako współprzyczyna', () => {
    expect(
      explainEquivalentPortfolio({ tickers: T6, matrix: ident(6, 0.24), weights: demoWeights }),
    ).toBe(
      'Głównie przez to, że korelacje — choć słabe — dotyczą prawie wszystkich par, a także duży udział VWCE.DE (37%).',
    );
  });

  it('udziały główne, słabe korelacje wszędzie jako współprzyczyna', () => {
    // udziały 6 → 3,3 (strata 2,7), korelacje 0,2 → 2,3 (strata 1,1)
    expect(
      explainEquivalentPortfolio({
        tickers: T6,
        matrix: ident(6, 0.2),
        weights: [0.5, 0.1, 0.1, 0.1, 0.1, 0.1],
      }),
    ).toBe(
      'Głównie przez duży udział VWCE.DE (50%) — korelacje są słabe, ale dotyczą prawie wszystkich par.',
    );
  });

  it('same udziały (korelacje zerowe)', () => {
    expect(
      explainEquivalentPortfolio({ tickers: T6, matrix: ident(6, 0), weights: demoWeights }),
    ).toBe('Głównie przez duży udział VWCE.DE (37%).');
  });

  it('równe udziały, jedna silna para jako przyczyna główna', () => {
    const m = ident(4, 0);
    m[0][1] = m[1][0] = 0.9;
    expect(
      explainEquivalentPortfolio({
        tickers: ['PKO', 'PEO', 'CDR', 'GOLD'],
        matrix: m,
        weights: Array(4).fill(0.25),
      }),
    ).toBe('Głównie przez silne powiązanie PKO i PEO (0,90).');
  });

  it('równe udziały, słabe korelacje wszędzie', () => {
    expect(explainEquivalentPortfolio({ tickers: T6, matrix: ident(6, 0.3), weights: eq6 })).toBe(
      'Głównie przez to, że korelacje — choć słabe — dotyczą prawie wszystkich par.',
    );
  });

  it('kilka silnych par + nierówne udziały jako współprzyczyna', () => {
    const m = ident(4, 0.75);
    expect(
      explainEquivalentPortfolio({
        tickers: ['A', 'B', 'C', 'D'],
        matrix: m,
        weights: [0.55, 0.15, 0.15, 0.15],
      }),
    ).toBe(
      'Głównie przez silne powiązania między pozycjami (najmocniej A i B: 0,75), a także duży udział A (55%).',
    );
  });

  it('ujemne korelacje częściowo równoważą udziały', () => {
    const m = ident(6, -0.05); // wynik 5,4: udziały 6 → 4,5, korelacje podnoszą z powrotem
    expect(explainEquivalentPortfolio({ tickers: T6, matrix: m, weights: demoWeights })).toMatch(
      /porusza się przeciwnie do reszty i częściowo to równoważy\.$/,
    );
  });
});

describe('heatmapMaxWidthRem', () => {
  it('stała szerokość dla 11–25 pozycji — dodanie pozycji nie zmienia rozmiaru (zgłoszenie 12 ↔ 13)', () => {
    expect(heatmapMaxWidthRem(12)).toBe(heatmapMaxWidthRem(13));
    for (let n = 11; n <= 25; n++) expect(heatmapMaxWidthRem(n)).toBeCloseTo(70, 10);
  });

  it('mała macierz: kolumna max 6 rem; duża: min 2,5 rem; bez skoków w dół', () => {
    expect(heatmapMaxWidthRem(6)).toBe(6 * 6 + 6);
    expect(heatmapMaxWidthRem(40)).toBe(40 * 2.5 + 6);
    for (let n = 2; n < 60; n++) {
      expect(heatmapMaxWidthRem(n + 1)).toBeGreaterThanOrEqual(heatmapMaxWidthRem(n) - 1e-9);
    }
  });
});

describe('diversificationCeiling', () => {
  it('średnia prosta par → sufit dla 100 pozycji ≈ 1/ρ̄', () => {
    const c = diversificationCeiling(ident(6, 0.24))!;
    expect(c.avgRho).toBeCloseTo(0.24, 12);
    expect(c.ceiling).toBeCloseTo(1 / (0.01 + 0.99 * 0.24), 10);
    expect(Math.round(c.ceiling)).toBe(4);
  });

  it('pomija null; brak sensu przy ρ̄ ≈ 0 lub ujemnej', () => {
    const m = ident(3, null);
    m[0][1] = m[1][0] = 0.3;
    expect(diversificationCeiling(m)!.avgRho).toBeCloseTo(0.3, 12);
    expect(diversificationCeiling(ident(4, 0.02))).toBeNull();
    expect(diversificationCeiling(ident(4, -0.2))).toBeNull();
    expect(diversificationCeiling(ident(3, null))).toBeNull();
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
