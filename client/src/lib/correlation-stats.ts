/**
 * Statystyki pochodne macierzy korelacji (karta „Korelacje" w Portfelu).
 * Macierz liczy backend (`POST /portfolio/correlation`); tu dochodzą udziały
 * pozycji, które zna tylko klient.
 */
import { currencyBucket, type CorrelationIndexKey } from 'shared';
import { formatNumber } from './formatters';

/** Próg pary „silnie powiązanej". */
export const STRONG_CORRELATION = 0.7;

/**
 * Udziały pozycji per ticker, znormalizowane do sumy 1 w obrębie `tickers`.
 * Ticker bez dodatniego udziału dostaje 0 (nie wpływa na N_eff).
 */
export function normalizedWeights(
  tickers: string[],
  weightByTicker: Map<string, number>,
): number[] {
  const raw = tickers.map((t) => Math.max(0, weightByTicker.get(t) ?? 0));
  const sum = raw.reduce((s, w) => s + w, 0);
  return sum > 0 ? raw.map((w) => w / sum) : raw.map(() => 1 / Math.max(1, tickers.length));
}

/**
 * Efektywna liczba niezależnych pozycji: `N_eff = 1 / ΣᵢΣⱼ wᵢ·wⱼ·ρᵢⱼ`.
 * Wszystkie ρ=1 → 1 (jeden zakład); wszystkie ρ=0 → 1/Σw² (odwrotność HHI).
 * Para bez korelacji (`null` — za mało wspólnej historii) liczy się jak ρ=0.
 * Ujemne korelacje mogą dać N_eff > N — to poprawny sygnał zabezpieczenia.
 */
export function effectiveBets(
  matrix: Array<Array<number | null>>,
  weights: number[],
): number | null {
  let s = 0;
  for (let i = 0; i < matrix.length; i++) {
    for (let j = 0; j < matrix.length; j++) {
      s += weights[i] * weights[j] * (i === j ? 1 : (matrix[i][j] ?? 0));
    }
  }
  return s > 1e-9 ? 1 / s : null;
}

export interface CorrelationPair {
  a: string;
  b: string;
  rho: number;
}

/** Pary z ρ ≥ próg, malejąco (max `limit`). */
export function strongPairs(
  tickers: string[],
  matrix: Array<Array<number | null>>,
  threshold = STRONG_CORRELATION,
  limit = 6,
): CorrelationPair[] {
  const out: CorrelationPair[] = [];
  for (let i = 0; i < tickers.length; i++) {
    for (let j = i + 1; j < tickers.length; j++) {
      const rho = matrix[i][j];
      if (rho !== null && rho >= threshold) out.push({ a: tickers[i], b: tickers[j], rho });
    }
  }
  return out.sort((x, y) => y.rho - x.rho).slice(0, limit);
}

export interface Diversifier {
  ticker: string;
  /** Średnia korelacja z resztą portfela, ważona udziałami pozostałych pozycji. */
  avgRho: number;
}

/** Pozycje najsłabiej związane z resztą portfela, rosnąco (max `limit`). */
export function bestDiversifiers(
  tickers: string[],
  matrix: Array<Array<number | null>>,
  weights: number[],
  limit = 3,
): Diversifier[] {
  if (tickers.length < 3) return [];
  const out: Diversifier[] = [];
  for (let i = 0; i < tickers.length; i++) {
    let num = 0;
    let den = 0;
    for (let j = 0; j < tickers.length; j++) {
      const rho = matrix[i][j];
      if (j === i || rho === null) continue;
      // Udział 0 (np. brak danych o wadze) nie może wyzerować mianownika całkiem.
      const w = weights[j] || 1e-6;
      num += w * rho;
      den += w;
    }
    if (den > 0) out.push({ ticker: tickers[i], avgRho: num / den });
  }
  return out.sort((x, y) => x.avgRho - y.avgRho).slice(0, limit);
}

/**
 * Tło komórki heatmapy: dwa bieguny + neutralny środek. Dodatnia korelacja =
 * `--loss` (ciepły — koncentracja ryzyka), ujemna = `--info` (chłodny —
 * zabezpieczenie); krycie rośnie z |ρ|, wokół zera komórka prawie przezroczysta.
 */
export function correlationCellBackground(rho: number | null): string | undefined {
  if (rho === null) return undefined;
  const intensity = Math.min(Math.abs(rho), 1);
  const mixPct = Math.round(6 + intensity * 74);
  const colorVar = rho >= 0 ? 'var(--loss)' : 'var(--info)';
  return `color-mix(in srgb, ${colorVar} ${mixPct}%, transparent)`;
}

// ─── Opis słowny (podsumowanie karty) ────────────────────────────────────────

/**
 * „Portfel N pozycji zachowuje się jak portfel K pozycji" — K to N_eff zaokrąglone
 * do całości (ułamek pozycji nic nie mówi czytelnikowi), co najmniej 1.
 */
export function equivalentPortfolioSize(nEff: number): number {
  return Math.max(1, Math.round(nEff));
}

/** Liczebnik po „portfel …" (dopełniacz): 1 → „jednej", reszta → cyfry. Rzeczownik to zawsze „pozycji". */
export function positionCountGenitive(k: number): string {
  return k === 1 ? 'jednej' : String(k);
}

/**
 * Jak często (ułamek okresów) dwie serie idą w tę samą stronę przy danej
 * korelacji — wzór Shepparda dla rozkładu normalnego: ½ + arcsin(ρ)/π.
 * ρ=0 → 50% (rzut monetą), ρ=0,5 → ~67%, ρ=0,9 → ~86%. Korelacja 0,9 NIE znaczy
 * „90% czasu razem" — ta funkcja jest po to, żeby w UI mówić poprawnie.
 */
export function sameDirectionShare(rho: number): number {
  const r = Math.max(-1, Math.min(1, rho));
  return 0.5 + Math.asin(r) / Math.PI;
}

// ─── Skąd się bierze „portfel K pozycji" ─────────────────────────────────────

/** Strata (w „pozycjach") poniżej tego progu nie jest wymieniana jako współprzyczyna. */
const NOTABLE_LOSS = 0.5;
/** Pozycja „przeważona": udział większy niż 1,5× równego podziału. */
const OVERWEIGHT_FACTOR = 1.5;
/** Pary z ρ powyżej tego progu liczą się jako „powiązane" przy ocenie, czy związki są powszechne. */
const WIDESPREAD_RHO = 0.15;
/** Udział takich par, od którego mówimy „prawie wszystkich par". */
const WIDESPREAD_SHARE = 0.6;

export interface EquivalentExplanationInput {
  tickers: string[];
  matrix: Array<Array<number | null>>;
  /** Udziały znormalizowane do sumy 1, w kolejności `tickers`. */
  weights: number[];
}

/**
 * Jedno zdanie: dlaczego portfel N pozycji „liczy się" jak mniejszy. Rozkład na
 * dwie straty tym samym wzorem co N_eff:
 *   udziały      n → nW   (nW = N_eff przy ρ=0, czyli odwrotność HHI)
 *   korelacje   nW → nEff
 * Większa strata to przyczyna główna; druga dochodzi, gdy jest istotna.
 * `null`, gdy po zaokrągleniu nic nie zginęło (portfel liczy się jak pełny).
 */
export function explainEquivalentPortfolio({
  tickers,
  matrix,
  weights,
}: EquivalentExplanationInput): string | null {
  const n = tickers.length;
  const nEff = effectiveBets(matrix, weights);
  const identity = matrix.map((row, i) => row.map((_, j) => (i === j ? 1 : 0)));
  const nW = effectiveBets(identity, weights);
  if (nEff === null || nW === null || equivalentPortfolioSize(nEff) >= n) return null;

  const weightLoss = n - nW;
  const corrLoss = nW - nEff;

  // Udziały: nazwij maks. dwie wyraźnie przeważone pozycje.
  const heavy = tickers
    .map((t, i) => ({ t, w: weights[i] }))
    .filter((x) => x.w > OVERWEIGHT_FACTOR / n)
    .sort((a, b) => b.w - a.w)
    .slice(0, 2)
    .map((x) => `${x.t} (${Math.round(x.w * 100)}%)`);
  const weightPhrase =
    heavy.length > 0 ? `duży udział ${heavy.join(' i ')}` : 'nierówne udziały pozycji';

  // Korelacje: silna para, jeśli jest; inaczej słabe związki obecne niemal wszędzie.
  const pairs = strongPairs(tickers, matrix);
  let strongPhrase: string | null = null;
  if (pairs.length > 0) {
    const top = pairs[0];
    const rho = formatNumber(top.rho, 2);
    strongPhrase =
      pairs.length === 1
        ? `silne powiązanie ${top.a} i ${top.b} (${rho})`
        : `silne powiązania między pozycjami (najmocniej ${top.a} i ${top.b}: ${rho})`;
  }
  let linked = 0;
  let total = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const rho = matrix[i][j];
      if (rho === null) continue;
      total++;
      if (rho > WIDESPREAD_RHO) linked++;
    }
  }
  const widespread = total > 0 && linked / total >= WIDESPREAD_SHARE;

  if (weightLoss >= corrLoss) {
    // Przyczyna główna: udziały.
    if (corrLoss <= -NOTABLE_LOSS) {
      return `Głównie przez ${weightPhrase} — część pozycji porusza się przeciwnie do reszty i częściowo to równoważy.`;
    }
    if (corrLoss < NOTABLE_LOSS) return `Głównie przez ${weightPhrase}.`;
    if (strongPhrase) return `Głównie przez ${weightPhrase}, a także ${strongPhrase}.`;
    return widespread
      ? `Głównie przez ${weightPhrase} — korelacje są słabe, ale dotyczą prawie wszystkich par.`
      : `Głównie przez ${weightPhrase}, a także to, że część pozycji porusza się podobnie.`;
  }

  // Przyczyna główna: korelacje.
  const corrPhrase =
    strongPhrase ??
    (widespread
      ? 'to, że korelacje — choć słabe — dotyczą prawie wszystkich par'
      : 'to, że część pozycji porusza się podobnie');
  return weightLoss >= NOTABLE_LOSS
    ? `Głównie przez ${corrPhrase}, a także ${weightPhrase}.`
    : `Głównie przez ${corrPhrase}.`;
}

// ─── Realny sufit dywersyfikacji ─────────────────────────────────────────────

/** Poniżej tej średniej korelacji sufit jest tak wysoki, że zdanie nic nie wnosi. */
const CEILING_MIN_RHO = 0.05;
/** Liczba pozycji w zdaniu porównawczym („nawet 100 pozycji…"). */
export const CEILING_REFERENCE_N = 100;

/**
 * Kontekst dla „portfela K pozycji": przy średniej korelacji par ρ̄ nawet
 * N równych pozycji liczy się jak 1 / (1/N + (1 − 1/N)·ρ̄) — dla N→∞ to 1/ρ̄.
 * Bez tego zdania niski wynik wygląda jak porażka, choć dla akcji (ρ̄ ≈ 0,2–0,4)
 * jest normalny. Średnia prosta (nie ważona) — opisuje rynek pozycji, nie udziały.
 * `null` gdy ρ̄ jest bliska zera/ujemna albo brak par z korelacją.
 */
export function diversificationCeiling(
  matrix: Array<Array<number | null>>,
): { avgRho: number; ceiling: number } | null {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < matrix.length; i++) {
    for (let j = i + 1; j < matrix.length; j++) {
      const rho = matrix[i][j];
      if (rho === null) continue;
      sum += rho;
      count++;
    }
  }
  if (count === 0) return null;
  const avgRho = sum / count;
  if (avgRho < CEILING_MIN_RHO) return null;
  const n = CEILING_REFERENCE_N;
  return { avgRho, ceiling: 1 / (1 / n + (1 - 1 / n) * avgRho) };
}

// ─── Portfel a indeks ────────────────────────────────────────────────────────

/**
 * „X% wahań portfela wyjaśnia indeks" = R² = ρ² (regresja zwrotów portfela na
 * zwrotach indeksu) + słowna ocena. Progi: ≥70% portfel to w praktyce indeks,
 * ≥40% mieszanka, niżej — własny charakter. Ujemna korelacja z indeksem to
 * rzadki, osobny przypadek (portfel zabezpieczający).
 */
export function describeMarketShare(rho: number): { pct: number; verdict: string } {
  const pct = Math.round(rho * rho * 100);
  if (rho <= -0.3) {
    return { pct, verdict: 'Portfel porusza się zwykle przeciwnie do indeksu.' };
  }
  const r2 = rho * rho;
  if (r2 >= 0.7) {
    return {
      pct,
      verdict: 'Portfel w dużej mierze podąża za indeksem — o wyniku decyduje głównie rynek.',
    };
  }
  if (r2 >= 0.4) {
    return {
      pct,
      verdict: 'Indeks wyjaśnia sporą część wahań, ale portfel ma też własny charakter.',
    };
  }
  return {
    pct,
    verdict: 'Portfel chodzi głównie własnymi drogami — indeks wyjaśnia niewielką część wahań.',
  };
}

// ─── Dobór głównego indeksu ──────────────────────────────────────────────────

export interface MainIndexChoice {
  key: Extract<CorrelationIndexKey, 'wig' | 'sp500'>;
  label: string;
  /** Waluta z największym udziałem w portfelu (GBX liczony jako GBP). */
  currency: string;
  /** Jej udział (0–1). */
  share: number;
}

/**
 * Jeden główny indeks do porównania: portfel głównie w PLN → WIG, w każdym
 * innym przypadku → S&P 500 (USD wprost; EUR/GBP/… bo z dostępnych indeksów
 * S&P 500 najlepiej oddaje rynki zagraniczne — światowe ETF-y mają z nim ρ≈0,85).
 * Przesądza waluta z NAJWIĘKSZYM udziałem; remis → PLN (deterministycznie).
 * Bez udziałów (same zera) liczy pozycje po równo.
 */
export function mainIndexForPortfolio(
  items: Array<{ currency: string; weight: number }>,
): MainIndexChoice {
  const byCurrency = new Map<string, number>();
  const useCount = items.every((i) => !(i.weight > 0));
  for (const i of items) {
    const ccy = currencyBucket(i.currency) || 'PLN';
    byCurrency.set(ccy, (byCurrency.get(ccy) ?? 0) + (useCount ? 1 : Math.max(0, i.weight)));
  }
  const total = [...byCurrency.values()].reduce((a, b) => a + b, 0);
  let top = 'PLN';
  let topW = -1;
  for (const [ccy, w] of [...byCurrency.entries()].sort(([a], [b]) =>
    a === 'PLN' ? -1 : b === 'PLN' ? 1 : a.localeCompare(b),
  )) {
    if (w > topW) {
      top = ccy;
      topW = w;
    }
  }
  const share = total > 0 ? Math.max(0, topW) / total : 0;
  return top === 'PLN'
    ? { key: 'wig', label: 'WIG', currency: top, share }
    : { key: 'sp500', label: 'S&P 500', currency: top, share };
}

// ─── Geometria macierzy ──────────────────────────────────────────────────────

/** Budżet szerokości kolumn (rem) i granice szerokości jednej kolumny. */
const HEATMAP_COLUMNS_BUDGET_REM = 64;
const HEATMAP_COL_MIN_REM = 2.5;
const HEATMAP_COL_MAX_REM = 6;
/** Kolumna z nazwami wierszy. */
const HEATMAP_LABELS_REM = 6;

/**
 * Sufit szerokości macierzy (rem). Szerokość kolumny = budżet / n, przycięta do
 * [2,5; 6] rem — PŁYNNIE, bez progów: przy 11–25 pozycjach cała piramida ma
 * stałą szerokość, więc przełączenie okresu, które doda albo odejmie jedną
 * pozycję, nie zmienia jej rozmiaru skokowo. Dla małych macierzy kolumna nie
 * przekracza 6 rem (na szerokim monitorze komórki byłyby płaskimi paskami).
 */
export function heatmapMaxWidthRem(n: number): number {
  const col = Math.min(
    HEATMAP_COL_MAX_REM,
    Math.max(HEATMAP_COL_MIN_REM, HEATMAP_COLUMNS_BUDGET_REM / Math.max(1, n)),
  );
  return n * col + HEATMAP_LABELS_REM;
}
