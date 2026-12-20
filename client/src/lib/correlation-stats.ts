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
 * zabezpieczenie). Krycie rośnie NIELINIOWO (|ρ|^1,6): słabe korelacje (0,1–0,3),
 * których w portfelu akcji jest najwięcej, prawie znikają, a silne wyraźnie
 * się odcinają — przy liniowej skali 13×13 komórek zlewało się w jednolity brąz.
 */
export function correlationCellBackground(rho: number | null): string | undefined {
  if (rho === null) return undefined;
  const intensity = Math.pow(Math.min(Math.abs(rho), 1), 1.6);
  const mixPct = Math.round(4 + intensity * 76);
  const colorVar = rho >= 0 ? 'var(--loss)' : 'var(--info)';
  return `color-mix(in srgb, ${colorVar} ${mixPct}%, transparent)`;
}

// ─── Korelacja „po ludzku" ───────────────────────────────────────────────────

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

// ─── Co zwiększyłoby dywersyfikację ──────────────────────────────────────────

/** Grupę tworzą pozycje o średniej korelacji wewnątrz ≥ tego progu (average linkage). */
export const GROUP_MIN_RHO = 0.5;
/** Pozycja dominująca: udział ≥ 15% ORAZ ≥ 2× równego podziału. */
const DOMINANT_MIN_SHARE = 0.15;
const DOMINANT_FACTOR = 2;
/** Średnia korelacja par, od której wspominamy o aktywach spoza rynku akcji. */
const ASSET_CLASS_MIN_RHO = 0.15;
/** Maks. liczba wymienionych grup. */
const MAX_GROUPS = 2;

export type DiversificationAction =
  | { kind: 'group'; tickers: string[]; weight: number; avgRho: number }
  | { kind: 'dominant'; ticker: string; weight: number; equalShare: number }
  | { kind: 'asset-class'; avgRho: number }
  | { kind: 'balanced' };

export interface DiversificationInput {
  tickers: string[];
  matrix: Array<Array<number | null>>;
  /** Udziały znormalizowane do sumy 1, w kolejności `tickers`. */
  weights: number[];
  /** Tickery ETF — pomijane jako „pozycja dominująca" (fundusz jest zdywersyfikowany w środku). */
  etfTickers?: Set<string>;
  /** Czy portfel ma coś poza akcjami (obligacje, surowce/CFD) — wtedy bez punktu o klasach aktywów. */
  hasNonEquity?: boolean;
}

/**
 * Grupy pozycji chodzących razem: grupowanie hierarchiczne (average linkage),
 * scalanie dopóki średnia korelacja między grupami ≥ `GROUP_MIN_RHO`. Ten sam
 * typ łączenia co kolejność macierzy na serwerze — ale z progiem, więc łańcuch
 * słabszych powiązań (A~B, B~C) nie skleja się w jedną wielką grupę.
 * Zwraca grupy ≥2 pozycji ze średnią korelacją wewnątrz.
 */
export function correlatedGroups(
  matrix: Array<Array<number | null>>,
): Array<{ members: number[]; avgRho: number }> {
  const rho = (i: number, j: number) => matrix[i][j] ?? 0;
  let groups = matrix.map((_, i) => [i]);
  for (;;) {
    let best = { a: -1, b: -1, r: -Infinity };
    for (let a = 0; a < groups.length; a++) {
      for (let b = a + 1; b < groups.length; b++) {
        let sum = 0;
        for (const i of groups[a]) for (const j of groups[b]) sum += rho(i, j);
        const r = sum / (groups[a].length * groups[b].length);
        if (r > best.r + 1e-12) best = { a, b, r };
      }
    }
    if (best.a < 0 || best.r < GROUP_MIN_RHO) break;
    const merged = [...groups[best.a], ...groups[best.b]].sort((x, y) => x - y);
    groups = groups.filter((_, k) => k !== best.a && k !== best.b);
    groups.push(merged);
  }
  return groups
    .filter((g) => g.length >= 2)
    .map((members) => {
      let sum = 0;
      let count = 0;
      for (let x = 0; x < members.length; x++) {
        for (let y = x + 1; y < members.length; y++) {
          sum += rho(members[x], members[y]);
          count++;
        }
      }
      return { members, avgRho: sum / count };
    });
}

/** Średnia prosta korelacji par (bez null). */
export function averagePairCorrelation(matrix: Array<Array<number | null>>): number | null {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < matrix.length; i++) {
    for (let j = i + 1; j < matrix.length; j++) {
      const r = matrix[i][j];
      if (r === null) continue;
      sum += r;
      count++;
    }
  }
  return count > 0 ? sum / count : null;
}

/**
 * 1–3 wnioski „co zwiększyłoby dywersyfikację", wyliczone z danych (nie
 * rekomendacja): grupy chodzące razem (największe udziałem), pozycja
 * dominująca, brak aktywów spoza rynku akcji. Gdy nic nie odstaje — `balanced`.
 */
export function diversificationActions({
  tickers,
  matrix,
  weights,
  etfTickers = new Set(),
  hasNonEquity = false,
}: DiversificationInput): DiversificationAction[] {
  const n = tickers.length;
  const actions: DiversificationAction[] = [];

  const groups = correlatedGroups(matrix)
    .map((g) => ({
      tickers: g.members.map((i) => tickers[i]),
      weight: g.members.reduce((s, i) => s + (weights[i] ?? 0), 0),
      avgRho: g.avgRho,
    }))
    .sort((a, b) => b.weight - a.weight || b.avgRho - a.avgRho)
    .slice(0, MAX_GROUPS);
  for (const g of groups) actions.push({ kind: 'group', ...g });

  const equalShare = n > 0 ? 1 / n : 0;
  let dominantIdx = -1;
  for (let i = 0; i < n; i++) {
    const w = weights[i] ?? 0;
    if (etfTickers.has(tickers[i])) continue;
    if (w < DOMINANT_MIN_SHARE || w < DOMINANT_FACTOR * equalShare) continue;
    if (dominantIdx < 0 || w > weights[dominantIdx]) dominantIdx = i;
  }
  if (dominantIdx >= 0) {
    actions.push({
      kind: 'dominant',
      ticker: tickers[dominantIdx],
      weight: weights[dominantIdx],
      equalShare,
    });
  }

  const avg = averagePairCorrelation(matrix);
  if (!hasNonEquity && avg !== null && avg >= ASSET_CLASS_MIN_RHO) {
    actions.push({ kind: 'asset-class', avgRho: avg });
  }

  return actions.length > 0 ? actions.slice(0, 3) : [{ kind: 'balanced' }];
}

/** „A", „A i B", „A, B i C". */
function joinPl(items: string[]): string {
  return items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} i ${items[items.length - 1]}`;
}

const pctOf = (x: number) => `${Math.round(x * 100)}%`;

/** Tytuł i jedno zdanie wyjaśnienia dla wniosku — bez trybu rozkazującego (to analiza, nie porada). */
export function describeDiversificationAction(a: DiversificationAction): {
  title: string;
  detail: string;
} {
  switch (a.kind) {
    case 'group':
      return {
        title: `Mniejszy udział grupy ${joinPl(a.tickers)}`,
        detail: `Razem ${pctOf(a.weight)} portfela, ${a.tickers.length === 2 ? 'korelacja' : 'średnia korelacja'} ${formatNumber(a.avgRho, 2)} — chodzą razem, więc w praktyce to jeden zakład.`,
      };
    case 'dominant':
      return {
        title: `Mniejsza przewaga ${a.ticker}`,
        detail: `${pctOf(a.weight)} portfela w jednej pozycji — przy równym podziale byłoby to ${pctOf(a.equalShare)}.`,
      };
    case 'asset-class':
      return {
        title: 'Aktywa spoza rynku akcji',
        detail: `Pozycje to akcje i ETF-y, a ich średnia korelacja to ${formatNumber(a.avgRho, 2)}. Obligacje czy złoto zwykle mają z akcjami korelację bliską zera.`,
      };
    case 'balanced':
      return {
        title: 'Ryzyko jest dobrze rozłożone',
        detail: 'Brak grup pozycji chodzących razem i pozycji, które wyraźnie przeważają.',
      };
  }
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

// ─── Ograniczenie macierzy do największych pozycji ───────────────────────────

/** Powyżej tylu pozycji macierz pokazuje tylko największe udziałem (karta rosła liniowo w pionie). */
export const HEATMAP_MAX_POSITIONS = 20;

/**
 * Wycinek macierzy dla `max` pozycji o największych udziałach — w ORYGINALNEJ
 * kolejności (klastry z serwera zostają obok siebie). Wnioski i listy liczy się
 * dalej na pełnej macierzy; to wyłącznie widok. Remis udziałów → kolejność macierzy.
 */
export function limitMatrixToLargest(
  tickers: string[],
  matrix: Array<Array<number | null>>,
  observations: number[][],
  weightByTicker: Map<string, number>,
  max = HEATMAP_MAX_POSITIONS,
): {
  tickers: string[];
  matrix: Array<Array<number | null>>;
  observations: number[][];
  hidden: number;
} {
  if (tickers.length <= max) return { tickers, matrix, observations, hidden: 0 };
  const keep = new Set(
    tickers
      .map((t, i) => ({ i, w: weightByTicker.get(t) ?? 0 }))
      .sort((a, b) => b.w - a.w || a.i - b.i)
      .slice(0, max)
      .map((x) => x.i),
  );
  const idx = tickers.map((_, i) => i).filter((i) => keep.has(i));
  return {
    tickers: idx.map((i) => tickers[i]),
    matrix: idx.map((i) => idx.map((j) => matrix[i][j])),
    observations: idx.map((i) => idx.map((j) => observations[i][j])),
    hidden: tickers.length - idx.length,
  };
}

// ─── Geometria macierzy ──────────────────────────────────────────────────────

/** Budżet szerokości kolumn (rem) i granice szerokości jednej kolumny. */
const HEATMAP_COLUMNS_BUDGET_REM = 34;
const HEATMAP_COL_MIN_REM = 2.25;
const HEATMAP_COL_MAX_REM = 4;
/** Kolumna z nazwami wierszy. */
const HEATMAP_LABELS_REM = 6;
/** Wysokość komórki = ten ułamek szerokości kolumny (bliżej kwadratu niż pasek). */
const HEATMAP_CELL_ASPECT = 0.7;
const HEATMAP_CELL_MIN_H_REM = 1.25;
const HEATMAP_CELL_MAX_H_REM = 2.5;

/**
 * Szerokość kolumny (rem): budżet / n przycięty do [2,25; 4] — płynnie, bez progów.
 * Budżet dobrany tak, by przy ~13 pozycjach piramida nie zajmowała całej wysokości
 * ekranu (zgłoszenie: 719×577 px na ekranie 900 px) — komórka ~42×29 px nadal mieści „−0,22".
 */
export function heatmapColumnRem(n: number): number {
  return Math.min(
    HEATMAP_COL_MAX_REM,
    Math.max(HEATMAP_COL_MIN_REM, HEATMAP_COLUMNS_BUDGET_REM / Math.max(1, n)),
  );
}

/**
 * Sufit szerokości macierzy (rem). Płynny: przy 9–15 pozycjach cała piramida
 * ma stałą szerokość, więc przełączenie okresu, które doda albo odejmie jedną
 * pozycję, nie zmienia jej rozmiaru skokowo.
 */
export function heatmapMaxWidthRem(n: number): number {
  return n * heatmapColumnRem(n) + HEATMAP_LABELS_REM;
}

/** Do tylu pozycji komórki pokazują liczby; powyżej — sam kolor (wartość w podglądzie pary). */
export const HEATMAP_NUMBERS_MAX = 16;

/**
 * Wysokość komórki (rem) — 0,7 szerokości kolumny, w granicach [1,25; 2,5].
 * Bez liczb (> 16 pozycji) komórka nie potrzebuje miejsca na tekst: stałe 1,25 rem.
 */
export function heatmapCellHeightRem(n: number): number {
  if (n > HEATMAP_NUMBERS_MAX) return HEATMAP_CELL_MIN_H_REM;
  return Math.min(
    HEATMAP_CELL_MAX_H_REM,
    Math.max(HEATMAP_CELL_MIN_H_REM, heatmapColumnRem(n) * HEATMAP_CELL_ASPECT),
  );
}
