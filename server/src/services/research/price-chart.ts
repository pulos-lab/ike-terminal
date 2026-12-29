/** Pięć lat notowań z Yahoo i wskaźniki liczone z samego kursu. */
import { fetchBiznesradarHistory } from '../biznesradar.js';
import { loadHistoricalPrices } from '../history-cache.js';
import { yahooBarDate } from '../yahoo-bar-date.js';
import { yahooAuthedJson } from '../yahoo-finance.js';
import { getSourceCache, type Loaded, type SourceCache } from '../valuation/source-cache.js';
import { daysBetween, finite, type SourceResult } from '../valuation/sources/source-result.js';

const CHART_URL = 'https://query2.finance.yahoo.com/v8/finance/chart';
/** Nowe zamknięcie jest raz dziennie, a bieżący kurs dokładamy osobno. */
const CHART_TTL_MS = 12 * 3600_000;
/** Pierwsza strona notowań BiznesRadaru; dalszych jego robots.txt zabrania automatom. */
const BR_PAGE_DAYS = 65;

export interface PriceBar {
  date: string;
  /** `null`, gdy znamy tylko zamknięcie (sesja uzupełniona z drugiego źródła). */
  high: number | null;
  low: number | null;
  close: number;
  /** Tylko prosto z Yahoo; po uzupełnieniu nieznany. */
  volume?: number | null;
}

export interface PriceChart {
  bars: PriceBar[];
  dividends: { date: string; amount: number }[];
  /** `ratio` 10 = dziesięć nowych akcji za jedną starą; `null` = nie wiadomo. */
  splits: { date: string; ratio: number }[] | null;
  /** Strefa giełdy: od niej zależy, którego dnia jest bieżący kurs. */
  timeZone?: string | null;
}

export function parseYahooChart(json: any): PriceChart | null {
  const r = json?.chart?.result?.[0];
  const quote = r?.indicators?.quote?.[0];
  if (!Array.isArray(r?.timestamp) || !quote) return null;
  const zone = r.meta?.exchangeTimezoneName;
  // Bieżąca sesja bywa podana dwa razy (słupek i kurs na żywo) — zostaje ostatnia.
  const byDate = new Map<string, PriceBar>();
  r.timestamp.forEach((ts: number, i: number) => {
    const [close, high, low, volume] = [quote.close, quote.high, quote.low, quote.volume].map((a) =>
      finite(a?.[i]),
    );
    if (close == null || close <= 0) return;
    const date = yahooBarDate(ts, zone);
    byDate.set(date, { date, close, high: high ?? close, low: low ?? close, volume });
  });
  const dividends = Object.values(r.events?.dividends ?? {}).flatMap((d: any) => {
    const amount = finite(d?.amount);
    return amount != null && finite(d?.date) != null
      ? [{ date: yahooBarDate(d.date, zone), amount }]
      : [];
  });
  const splits = Object.values(r.events?.splits ?? {}).flatMap((s: any) =>
    s?.numerator > 0 && s?.denominator > 0 && finite(s?.date) != null
      ? [{ date: yahooBarDate(s.date, zone), ratio: s.numerator / s.denominator }]
      : [],
  );
  return {
    bars: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    dividends: dividends.sort((a, b) => a.date.localeCompare(b.date)),
    splits: splits.sort((a, b) => a.date.localeCompare(b.date)),
    timeZone: zone,
  };
}

/** Kurs sprzed sesji różni się od ostatniego słupka bardziej = inna skala albo zły kurs. */
const CONTINUITY = 0.05;
/** To samo dla źródła bez poprzedniego zamknięcia: mierzymy wtedy cały ruch sesji. */
const MAX_MOVE = 0.2;

/**
 * Wykres kończący się bieżącym kursem, bez dodatkowego zapytania o historię.
 * Nowej sesji nie dopisujemy, gdy kurs nie jest ciągiem dalszym wykresu (dzień
 * splitu, notowania zamrożone w Yahoo): wyszedłby sztuczny skok, a świeży wykres
 * i tak jest pobierany osobno.
 */
export function withLiveQuote(
  { bars, timeZone }: Pick<PriceChart, 'bars' | 'timeZone'>,
  quote: { price: number; previousClose?: number | null; quoteTime?: number | null } | null,
): PriceBar[] {
  const last = bars.at(-1);
  if (!last || !quote?.quoteTime) return bars;
  const date = yahooBarDate(quote.quoteTime / 1000, timeZone);
  const { price, previousClose } = quote;
  if (date < last.date) return bars;
  if (date === last.date) return [...bars.slice(0, -1), { ...last, close: price }];
  const continues = previousClose
    ? Math.abs(previousClose / last.close - 1) <= CONTINUITY
    : Math.abs(price / last.close - 1) <= MAX_MOVE;
  return continues ? [...bars, { date, close: price, high: null, low: null }] : bars;
}

/**
 * Yahoo potrafi przez wiele sesji powtarzać ostatni kurs (PZU: 51 sesji jesienią
 * 2026, cała GPW 5 i 6 października). Słupek bez żadnego ruchu, równy poprzedniemu
 * zamknięciu, to brak danych, a nie notowanie — chyba że był obrót: mała spółka
 * potrafi mieć całą sesję po jednej cenie.
 */
export function splitFrozenBars(bars: PriceBar[]): { real: PriceBar[]; frozen: string[] } {
  const isFrozen = (b: PriceBar, i: number) =>
    i > 0 && !b.volume && b.high === b.close && b.low === b.close && b.close === bars[i - 1].close;
  return {
    real: bars.filter((b, i) => !isFrozen(b, i)),
    frozen: bars.filter(isFrozen).map((b) => b.date),
  };
}

/** Wstawia brakujące sesje, o ile oba źródła zgadzają się w dniach wspólnych. */
export function fillCloses(
  real: PriceBar[],
  missing: string[],
  other: { date: string; close: number }[],
): PriceBar[] {
  const closes = new Map(other.map((r) => [r.date, r.close]));
  const shared = real.filter((b) => closes.has(b.date));
  const agree = shared.filter((b) => Math.abs(closes.get(b.date)! / b.close - 1) <= 0.01);
  if (shared.length < 3 || agree.length < shared.length * 0.9) return real;
  const added = missing.flatMap((date) => {
    const close = closes.get(date);
    return close ? [{ date, close, high: null, low: null }] : [];
  });
  return [...real, ...added].sort((a, b) => a.date.localeCompare(b.date));
}

async function repair(symbol: string, bars: PriceBar[]): Promise<PriceBar[]> {
  const { real, frozen } = splitFrozenBars(bars);
  const last = bars.at(-1);
  // Starszych luk nie łatamy: wykres je pomija, a wskaźniki liczone przez lukę zostają puste.
  const recent = last ? frozen.filter((d) => daysBetween(d, last.date) <= BR_PAGE_DAYS - 7) : [];
  if (recent.length === 0 || !symbol.endsWith('.WA')) return real;
  try {
    const from = real.filter((b) => b.date < recent[0]).at(-5)?.date ?? recent[0];
    return fillCloses(real, recent, await fetchBiznesradarHistory(symbol, from));
  } catch (err) {
    console.warn(`[research/chart] ${symbol}: BiznesRadar:`, (err as Error).message);
    return real;
  }
}

/** Wykres z dywidendami i splitami: jedno żądanie na spółkę dwa razy na dobę. */
export async function fetchPriceChart(
  symbol: string,
  options: { notBefore?: number; cache?: SourceCache } = {},
): Promise<Loaded<PriceChart>> {
  const chart = await (options.cache ?? getSourceCache()).read({
    source: 'yahoo-chart',
    symbol,
    ttlMs: CHART_TTL_MS,
    notBefore: options.notBefore,
    load: () => load(symbol),
  });
  if (chart.status !== 'failed') return chart;
  // Zapas bez sieci: zamknięcia, które aplikacja ma już na potrzeby wykresu portfela.
  const since = new Date(Date.now() - 5 * 365.25 * 86_400_000).toISOString().slice(0, 10);
  const bars = loadHistoricalPrices(symbol, since).map(({ date, close }) => ({
    date,
    close,
    high: null,
    low: null,
  }));
  if (bars.length === 0) return chart;
  const at = Date.parse(bars.at(-1)!.date);
  return {
    status: 'ok',
    data: { bars, dividends: [], splits: null },
    fetchedAt: at,
    staleSince: at,
  };
}

async function load(symbol: string): Promise<SourceResult<PriceChart>> {
  try {
    const result = await yahooAuthedJson(
      `${CHART_URL}/${encodeURIComponent(symbol)}`,
      { range: '5y', interval: '1d', events: 'div,split' },
      symbol,
    );
    if (result.status === 'not_found') return { status: 'missing' };
    const data = result.status === 'ok' ? parseYahooChart(result.json) : null;
    if (!data || data.bars.length === 0) return { status: 'failed' };
    data.bars = (await repair(symbol, data.bars)).map(({ volume: _volume, ...bar }) => bar);
    return { status: 'ok', data };
  } catch (err) {
    console.warn(`[research/chart] ${symbol}:`, (err as Error).message);
    return { status: 'failed' };
  }
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Średnia Wildera — tak liczą RSI i ATR wszystkie popularne serwisy. */
function wilder(xs: number[], n: number): number | null {
  if (xs.length < n) return null;
  return xs.slice(n).reduce((avg, x) => (avg * (n - 1) + x) / n, mean(xs.slice(0, n)));
}

/** Tyle ostatnich sesji musi mieć dzienne maksimum i minimum, by liczyć ATR i zmienność. */
const RANGE_WINDOW = 21;

export const hasRanges = (bars: PriceBar[], n = RANGE_WINDOW): boolean =>
  bars.slice(-n).every((b) => b.high != null && b.low != null);

export interface Technicals {
  sma20: number | null;
  sma50: number | null;
  sma200: number | null;
  rsi14: number | null;
  atr14: number | null;
  volatilityWeek: number | null;
  volatilityMonth: number | null;
}

/** Przerwa dłuższa niż jakiekolwiek święta giełdowe: wskaźnik liczony przez nią kłamie. */
export const hasGap = (bars: PriceBar[]): boolean =>
  bars.some((b, i) => i > 0 && daysBetween(bars[i - 1].date, b.date) > 10);

/** SMA jako odległość kursu od średniej; zmienność jako średni dzienny rozstęp. */
export function computeTechnicals(bars: PriceBar[], price: number): Technicals {
  const closes = bars.map((b) => b.close);
  const sma = (n: number) =>
    closes.length < n || hasGap(bars.slice(-n)) ? null : price / mean(closes.slice(-n)) - 1;
  const moves = closes.slice(1).map((c, i) => c - closes[i]);
  const up = wilder(
    moves.map((m) => Math.max(m, 0)),
    14,
  );
  const down = wilder(
    moves.map((m) => Math.max(-m, 0)),
    14,
  );
  const ranges = bars.slice(1).flatMap((b, i) => {
    if (b.high == null || b.low == null) return [];
    return [Math.max(b.high, bars[i].close) - Math.min(b.low, bars[i].close)];
  });
  const volatility = (n: number) =>
    bars.length < n || !hasRanges(bars, n)
      ? null
      : mean(bars.slice(-n).map((b) => (b.high! - b.low!) / b.low!));
  const steady = !hasGap(bars.slice(-RANGE_WINDOW));
  return {
    sma20: sma(20),
    sma50: sma(50),
    sma200: sma(200),
    rsi14:
      !steady || up == null || down == null || up + down === 0 ? null : (100 * up) / (up + down),
    atr14: steady && hasRanges(bars) ? wilder(ranges, 14) : null,
    volatilityWeek: volatility(5),
    volatilityMonth: volatility(21),
  };
}

const SPARK_POINTS = 90;

/** Ostatni rok, przerzedzony do ~90 punktów, zawsze z pierwszym i ostatnim. */
export function sparkline(bars: PriceBar[], from: string): number[] {
  const year = bars.filter((b) => b.date >= from).map((b) => b.close);
  if (year.length <= SPARK_POINTS) return year;
  const step = (year.length - 1) / (SPARK_POINTS - 1);
  return Array.from({ length: SPARK_POINTS }, (_, i) => year[Math.round(i * step)]);
}
