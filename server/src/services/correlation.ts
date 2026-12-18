/**
 * Korelacje zwrotów pozycji portfela — czyste funkcje (bez bazy i sieci).
 *
 * Wejście: serie zamknięć z cache `price_history.db` (te same, co liczą wykres
 * portfela). Wyjście: macierz współczynników Pearsona w kolejności klastrów,
 * żeby grupy podobnie zachowujących się spółek układały się w bloki.
 *
 * Decyzje, które łatwo zepsuć:
 * - **Daty łączone PER PARA**, nie wspólne dla wszystkich serii. Jedna świeża
 *   spółka (debiut, krótka historia) ucinałaby okno całej macierzy.
 * - **Zwroty tygodniowe = ostatnie zamknięcie tygodnia.** Neutralizują różne
 *   kalendarze świąt i przesunięcie sesji GPW/USA: dzienna korelacja PL↔US jest
 *   zaniżona, bo amerykańska sesja dnia D reaguje na wiadomości, które GPW
 *   wyceni dopiero w D+1.
 * - **Zwroty > 50% są odrzucane** (pojedynczy zwrot, nie cała seria): to ślad
 *   niezaksięgowanego splitu w surowej serii providera (P500.DE 100:1, patrz
 *   `detectSplitsFromPriceSeries`), który zdominowałby kowariancję.
 * - Zwroty logarytmiczne — symetryczne i addytywne w czasie (tydzień z dziurą
 *   po zawieszeniu notowań to po prostu dłuższy zwrot).
 */
import { currencyBucket } from 'shared';
import type {
  CorrelationCurrencyMode,
  CorrelationFrequency,
  CorrelationIndexKey,
  CorrelationIndexResult,
  CorrelationInstrument,
  CorrelationPeriod,
  CorrelationRequest,
  CorrelationResponse,
  CorrelationSkipReason,
} from 'shared';

export interface PricePoint {
  date: string;
  close: number;
}

/** Minimalna liczba WSPÓLNYCH zwrotów pary — poniżej korelacja to szum. */
export const MIN_CORRELATION_OBSERVATIONS: Record<CorrelationFrequency, number> = {
  daily: 40,
  weekly: 20,
};

/** |zwrot prosty| powyżej tego progu traktujemy jako artefakt danych (split w surowej serii). */
export const MAX_ABS_SIMPLE_RETURN = 0.5;

/** Seria, w której ponad tyle zwrotów to dokładne zero, jest „płaska" (brak obrotu/zawieszenie). */
const FLAT_ZERO_SHARE = 0.5;

const PERIOD_DAYS: Record<CorrelationPeriod, number> = {
  '6m': 183,
  '1y': 365,
  '3y': 3 * 365,
};

/** Początek okna analizy (ISO) — liczony od wstrzykniętego „dziś" (testy bez zegara). */
export function correlationSince(period: CorrelationPeriod, todayIso: string): string {
  const t = Date.parse(`${todayIso}T00:00:00Z`) - PERIOD_DAYS[period] * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Klucz tygodnia ISO: data poniedziałku tygodnia (UTC). */
export function weekKey(isoDate: string): string {
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // pon=0 … nd=6
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

/**
 * Przelicza serię na walutę docelową: close × kurs z tego samego dnia, a przy
 * braku — ostatni znany kurs z poprzednich ≤5 dni (rynek FX i giełda mają różne
 * dni wolne). Punkty bez kursu odpadają.
 */
export function convertWithFx(prices: PricePoint[], fx: PricePoint[]): PricePoint[] {
  const fxSorted = fx.filter((p) => Number.isFinite(p.close) && p.close > 0);
  const out: PricePoint[] = [];
  let j = 0;
  let last: PricePoint | null = null;
  for (const p of prices) {
    while (j < fxSorted.length && fxSorted[j].date <= p.date) {
      last = fxSorted[j];
      j++;
    }
    if (!last) continue;
    const gapDays = (Date.parse(p.date) - Date.parse(last.date)) / 86_400_000;
    if (gapDays > 5) continue;
    out.push({ date: p.date, close: p.close * last.close });
  }
  return out;
}

export type ReturnSeriesResult =
  | { ok: true; returns: Map<string, number> }
  | { ok: false; reason: CorrelationSkipReason };

/**
 * Seria zamknięć → zwroty logarytmiczne kluczowane datą (dzienne) albo
 * poniedziałkiem tygodnia (tygodniowe). Wejście nie musi być posortowane.
 */
export function toReturnSeries(
  prices: PricePoint[],
  frequency: CorrelationFrequency,
): ReturnSeriesResult {
  const usable = prices
    .filter((p) => Number.isFinite(p.close) && p.close > 0)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  // Punkty próbkowania: każde zamknięcie albo ostatnie zamknięcie tygodnia.
  let samples: Array<{ key: string; close: number }>;
  if (frequency === 'weekly') {
    const byWeek = new Map<string, number>();
    for (const p of usable) byWeek.set(weekKey(p.date), p.close); // posortowane → wygrywa ostatnie
    samples = [...byWeek.entries()].map(([key, close]) => ({ key, close }));
  } else {
    samples = usable.map((p) => ({ key: p.date.slice(0, 10), close: p.close }));
  }

  const returns = new Map<string, number>();
  let zeros = 0;
  let total = 0;
  for (let i = 1; i < samples.length; i++) {
    const simple = samples[i].close / samples[i - 1].close - 1;
    total++;
    if (simple === 0) zeros++;
    if (Math.abs(simple) > MAX_ABS_SIMPLE_RETURN) continue;
    returns.set(samples[i].key, Math.log1p(simple));
  }

  if (returns.size < MIN_CORRELATION_OBSERVATIONS[frequency]) {
    return { ok: false, reason: 'too-short' };
  }
  if (total > 0 && zeros / total > FLAT_ZERO_SHARE) return { ok: false, reason: 'flat' };
  return { ok: true, returns };
}

/** Pearson na wspólnych kluczach dwóch serii. `rho=null` gdy wspólnych obserwacji < minObs albo zerowa wariancja. */
export function pearsonOnCommon(
  a: Map<string, number>,
  b: Map<string, number>,
  minObs: number,
): { rho: number | null; n: number } {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [k, v] of small) {
    const w = large.get(k);
    if (w === undefined) continue;
    // Kolejność (a, b) bez znaczenia dla Pearsona — symetryczny.
    xs.push(v);
    ys.push(w);
  }
  const n = xs.length;
  if (n < minObs) return { rho: null, n };

  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  // Wariancja „zerowa" względnie do skali — stała seria daje ~1e-34 z błędów
  // zaokrągleń, nie dokładne 0.
  const EPS = 1e-20;
  if (sxx / n < EPS || syy / n < EPS) return { rho: null, n };
  const rho = Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy)));
  return { rho, n };
}

/**
 * Kolejność liści z grupowania hierarchicznego (average linkage) na odległości
 * 1−ρ. Para bez korelacji (`null`) liczy się jak ρ=0 (odległość 1).
 * Deterministyczne: przy remisie wygrywa para o niższych indeksach.
 */
export function clusterOrder(matrix: Array<Array<number | null>>): number[] {
  const n = matrix.length;
  if (n <= 2) return Array.from({ length: n }, (_, i) => i);
  const dist = (i: number, j: number) => 1 - (matrix[i][j] ?? 0);

  let clusters = Array.from({ length: n }, (_, i) => ({ members: [i], order: [i] }));
  while (clusters.length > 1) {
    let best = { a: 0, b: 1, d: Infinity };
    for (let a = 0; a < clusters.length; a++) {
      for (let b = a + 1; b < clusters.length; b++) {
        let sum = 0;
        for (const i of clusters[a].members) for (const j of clusters[b].members) sum += dist(i, j);
        const d = sum / (clusters[a].members.length * clusters[b].members.length);
        if (d < best.d - 1e-12) best = { a, b, d };
      }
    }
    const A = clusters[best.a];
    const B = clusters[best.b];
    const merged = { members: [...A.members, ...B.members], order: [...A.order, ...B.order] };
    clusters = clusters.filter((_, idx) => idx !== best.a && idx !== best.b);
    clusters.splice(best.a, 0, merged);
  }
  return clusters[0].order;
}

export interface CorrelationInput {
  ticker: string;
  prices: PricePoint[];
  /** Ustawione, gdy seria nie nadaje się do analizy jeszcze przed liczeniem (np. brak kursu FX). */
  skipReason?: CorrelationSkipReason;
}

export interface CorrelationMatrixResult {
  tickers: string[];
  matrix: Array<Array<number | null>>;
  observations: number[][];
  skipped: Array<{ ticker: string; reason: CorrelationSkipReason }>;
  minObservations: number;
}

export interface ReturnSeries {
  ticker: string;
  returns: Map<string, number>;
}

/** Ceny → zwroty dla każdego instrumentu; odrzucone trafiają do `skipped` z powodem. */
export function buildReturnSeries(
  inputs: CorrelationInput[],
  frequency: CorrelationFrequency,
): { series: ReturnSeries[]; skipped: CorrelationMatrixResult['skipped'] } {
  const skipped: CorrelationMatrixResult['skipped'] = [];
  const series: ReturnSeries[] = [];
  for (const input of inputs) {
    if (input.skipReason) {
      skipped.push({ ticker: input.ticker, reason: input.skipReason });
      continue;
    }
    const r = toReturnSeries(input.prices, frequency);
    if (r.ok) series.push({ ticker: input.ticker, returns: r.returns });
    else skipped.push({ ticker: input.ticker, reason: r.reason });
  }
  return { series, skipped };
}

export function computeCorrelationMatrix(
  inputs: CorrelationInput[],
  frequency: CorrelationFrequency,
): CorrelationMatrixResult {
  const { series, skipped } = buildReturnSeries(inputs, frequency);
  return matrixFromSeries(series, skipped, frequency);
}

function matrixFromSeries(
  series: ReturnSeries[],
  skipped: CorrelationMatrixResult['skipped'],
  frequency: CorrelationFrequency,
): CorrelationMatrixResult {
  const minObs = MIN_CORRELATION_OBSERVATIONS[frequency];
  const n = series.length;
  const rawMatrix: Array<Array<number | null>> = Array.from({ length: n }, () =>
    Array<number | null>(n).fill(null),
  );
  const rawObs: number[][] = Array.from({ length: n }, () => Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    rawMatrix[i][i] = 1;
    rawObs[i][i] = series[i].returns.size;
    for (let j = i + 1; j < n; j++) {
      const { rho, n: obs } = pearsonOnCommon(series[i].returns, series[j].returns, minObs);
      rawMatrix[i][j] = rawMatrix[j][i] = rho;
      rawObs[i][j] = rawObs[j][i] = obs;
    }
  }

  const order = clusterOrder(rawMatrix);
  return {
    tickers: order.map((i) => series[i].ticker),
    matrix: order.map((i) => order.map((j) => rawMatrix[i][j])),
    observations: order.map((i) => order.map((j) => rawObs[i][j])),
    skipped,
    minObservations: minObs,
  };
}

// ─── Korelacja z indeksem ────────────────────────────────────────────────────

/** Okres wchodzi do serii portfela, gdy zwroty ma pozycje o łącznym udziale ≥ tego progu. */
const PORTFOLIO_COVERAGE = 0.8;

/**
 * Zwroty syntetycznego portfela o BIEŻĄCYCH udziałach: w każdym okresie średnia
 * zwrotów pozycji ważona udziałami tych, które mają w nim notowanie (renormalizacja),
 * o ile pokrywają ≥80% wagi — inaczej okres pomijamy (np. przed debiutem dużej pozycji).
 * Suma zwrotów logarytmicznych ważona udziałami to przybliżenie zwrotu portfela —
 * dla korelacji z tygodniowymi/dziennymi zwrotami indeksu w zupełności wystarcza.
 */
export function portfolioReturnSeries(
  series: ReturnSeries[],
  weights: Map<string, number>,
): Map<string, number> {
  const w = series.map((s) => Math.max(0, weights.get(s.ticker) ?? 0));
  const total = w.reduce((a, b) => a + b, 0);
  const out = new Map<string, number>();
  if (total <= 0) return out;
  const keys = new Set<string>();
  for (const s of series) for (const k of s.returns.keys()) keys.add(k);
  for (const k of keys) {
    let sumW = 0;
    let sumWR = 0;
    series.forEach((s, i) => {
      const r = s.returns.get(k);
      if (r === undefined || w[i] === 0) return;
      sumW += w[i];
      sumWR += w[i] * r;
    });
    if (sumW / total >= PORTFOLIO_COVERAGE) out.set(k, sumWR / sumW);
  }
  return out;
}

export function correlateWithIndex(
  series: ReturnSeries[],
  weights: Map<string, number>,
  indexReturns: Map<string, number>,
  frequency: CorrelationFrequency,
): {
  positions: CorrelationIndexResult['positions'];
  portfolio: CorrelationIndexResult['portfolio'];
} {
  const minObs = MIN_CORRELATION_OBSERVATIONS[frequency];
  const positions = series
    .map((s) => {
      const { rho, n } = pearsonOnCommon(s.returns, indexReturns, minObs);
      return { ticker: s.ticker, rho, observations: n };
    })
    // malejąco po ρ; brak korelacji na końcu, remis — alfabetycznie (deterministycznie)
    .sort((a, b) =>
      a.rho === null && b.rho === null
        ? a.ticker.localeCompare(b.ticker)
        : a.rho === null
          ? 1
          : b.rho === null
            ? -1
            : b.rho - a.rho || a.ticker.localeCompare(b.ticker),
    );
  const pr = pearsonOnCommon(portfolioReturnSeries(series, weights), indexReturns, minObs);
  return {
    positions,
    portfolio: pr.rho === null ? null : { rho: pr.rho, observations: pr.n },
  };
}

// ─── Warstwa żądania: walidacja + złożenie odpowiedzi ───────────────────────

/** Górny limit instrumentów — macierz N×N i średnie łączenie to O(N³). */
export const MAX_CORRELATION_INSTRUMENTS = 100;

const PERIODS: readonly CorrelationPeriod[] = ['6m', '1y', '3y'];
const FREQUENCIES: readonly CorrelationFrequency[] = ['daily', 'weekly'];
const CURRENCY_MODES: readonly CorrelationCurrencyMode[] = ['local', 'pln'];
const INDEX_KEYS: readonly CorrelationIndexKey[] = [
  'sp500',
  'nasdaq',
  'wig',
  'wig20',
  'mwig40',
  'swig80',
];

export function parseCorrelationRequest(
  body: unknown,
): { ok: true; value: CorrelationRequest } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!Array.isArray(b.instruments)) {
    return { ok: false, error: 'Pole instruments musi być tablicą' };
  }
  const seen = new Set<string>();
  const instruments: CorrelationInstrument[] = [];
  for (const raw of b.instruments as unknown[]) {
    const r = (raw ?? {}) as Record<string, unknown>;
    if (typeof r.ticker !== 'string' || typeof r.currency !== 'string') {
      return { ok: false, error: 'Każdy instrument wymaga pól ticker i currency (string)' };
    }
    const ticker = r.ticker.trim();
    if (!ticker || seen.has(ticker)) continue;
    seen.add(ticker);
    const weight =
      typeof r.weight === 'number' && Number.isFinite(r.weight) && r.weight > 0
        ? r.weight
        : undefined;
    instruments.push({ ticker, currency: r.currency.trim(), ...(weight ? { weight } : {}) });
  }
  const period = (b.period ?? '1y') as CorrelationPeriod;
  const frequency = (b.frequency ?? 'weekly') as CorrelationFrequency;
  const currency = (b.currency ?? 'local') as CorrelationCurrencyMode;
  if (!PERIODS.includes(period)) return { ok: false, error: 'Nieznany okres' };
  if (!FREQUENCIES.includes(frequency)) return { ok: false, error: 'Nieznana częstotliwość' };
  if (!CURRENCY_MODES.includes(currency)) return { ok: false, error: 'Nieznany tryb waluty' };
  const index = b.index as CorrelationIndexKey | undefined;
  if (index !== undefined && !INDEX_KEYS.includes(index)) {
    return { ok: false, error: 'Nieznany indeks' };
  }
  return {
    ok: true,
    value: {
      instruments: instruments.slice(0, MAX_CORRELATION_INSTRUMENTS),
      period,
      frequency,
      currency,
      ...(index ? { index } : {}),
    },
  };
}

/** Historia indeksu podana z zewnątrz (trasa pobiera ją asynchronicznie, cache-first). */
export interface IndexInput {
  key: CorrelationIndexKey;
  label: string;
  /** Waluta notowania indeksu — w trybie `pln` przeliczamy go jak pozycje. */
  currency: string;
  prices: PricePoint[];
}

/**
 * Składa odpowiedź endpointu. `loadPrices(ticker, since)` to czytnik cache
 * (w produkcji `loadHistoricalPrices`) — wstrzyknięty, żeby test nie dotykał bazy.
 * Kurs w trybie PLN: `${WALUTA}PLN=X` (GBX ≡ GBP — skala nie wpływa na zwroty).
 */
export function buildCorrelationResponse(
  req: CorrelationRequest,
  loadPrices: (ticker: string, since: string) => PricePoint[],
  todayIso: string,
  index?: IndexInput,
): CorrelationResponse {
  const since = correlationSince(req.period, todayIso);
  const fxCache = new Map<string, PricePoint[]>();
  const fxFor = (bucket: string) => {
    let fx = fxCache.get(bucket);
    if (!fx) {
      fx = loadPrices(`${bucket}PLN=X`, since);
      fxCache.set(bucket, fx);
    }
    return fx;
  };
  /** Ceny w walucie trybu; `null` = tryb PLN bez kursu. */
  const toMode = (prices: PricePoint[], currency: string): PricePoint[] | null => {
    const bucket = currencyBucket(currency);
    if (req.currency !== 'pln' || bucket === 'PLN' || bucket === '') return prices;
    const fx = fxFor(bucket);
    return fx.length === 0 ? null : convertWithFx(prices, fx);
  };

  const inputs: CorrelationInput[] = req.instruments.map(({ ticker, currency }) => {
    const prices = toMode(loadPrices(ticker, since), currency);
    return prices === null ? { ticker, prices: [], skipReason: 'no-fx' } : { ticker, prices };
  });

  const { series, skipped } = buildReturnSeries(inputs, req.frequency);
  const result = matrixFromSeries(series, skipped, req.frequency);
  const response: CorrelationResponse = {
    ...result,
    since,
    period: req.period,
    frequency: req.frequency,
    currency: req.currency,
  };

  if (req.index && index) {
    const indexPrices = toMode(
      index.prices.filter((p) => p.date >= since),
      index.currency,
    );
    const indexSeries = indexPrices ? toReturnSeries(indexPrices, req.frequency) : null;
    if (indexSeries?.ok) {
      const weights = new Map(req.instruments.map((i) => [i.ticker, i.weight ?? 0]));
      response.index = {
        key: index.key,
        label: index.label,
        ...correlateWithIndex(series, weights, indexSeries.returns, req.frequency),
      };
    } else {
      response.index = null;
    }
  }
  return response;
}
