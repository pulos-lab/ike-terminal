import { describe, expect, it } from 'vitest';
import {
  computeTechnicals,
  fillCloses,
  parseYahooChart,
  sparkline,
  splitFrozenBars,
  withLiveQuote,
  type PriceBar,
} from '../price-chart.js';

const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
const bars = (closes: number[], spread = 1): PriceBar[] =>
  closes.map((close, i) => ({ date: day(i), close, high: close + spread, low: close - spread }));

describe('parseYahooChart', () => {
  const ts = (iso: string) => Date.parse(iso) / 1000;
  const json = (timestamp: number[], close: (number | null)[], events = {}) => ({
    chart: {
      result: [
        {
          meta: { exchangeTimezoneName: 'America/New_York' },
          timestamp,
          indicators: { quote: [{ close, high: close, low: close }] },
          events,
        },
      ],
    },
  });

  it('pomija dni bez kursu, a z dwóch słupków tej samej sesji bierze ostatni', () => {
    const t = ['2026-12-22T14:30Z', '2026-12-23T14:30Z', '2026-12-24T14:30Z', '2026-12-24T18:00Z'];
    expect(parseYahooChart(json(t.map(ts), [10, null, 11, 12]))?.bars).toEqual([
      { date: '2026-12-22', close: 10, high: 10, low: 10, volume: null },
      { date: '2026-12-24', close: 12, high: 12, low: 12, volume: null },
    ]);
  });

  it('czyta dywidendy po kolei, a pustą odpowiedź oddaje jako null', () => {
    const events = {
      dividends: {
        b: { date: ts('2026-06-02T13:30Z'), amount: 0.25 },
        a: { date: ts('2026-03-03T14:30Z'), amount: 0.2 },
      },
    };
    expect(parseYahooChart(json([ts('2026-06-02T13:30Z')], [1], events))?.dividends).toEqual([
      { date: '2026-03-03', amount: 0.2 },
      { date: '2026-06-02', amount: 0.25 },
    ]);
    expect(parseYahooChart({ chart: { result: null } })).toBeNull();
    const split = {
      splits: { a: { date: ts('2026-06-02T13:30Z'), numerator: 10, denominator: 1 } },
    };
    expect(parseYahooChart(json([ts('2026-06-02T13:30Z')], [1], split))?.splits).toEqual([
      { date: '2026-06-02', ratio: 10 },
    ]);
  });
});

describe('withLiveQuote', () => {
  const chart = { bars: bars([10, 11]), timeZone: 'America/New_York' };
  const at = (iso: string) => Date.parse(iso);
  const closes = (quote: Parameters<typeof withLiveQuote>[1], c = chart) =>
    withLiveQuote(c, quote).map((b) => [b.date, b.close]);

  it('dzisiejszy słupek dostaje bieżący kurs, a nowa sesja nowy punkt', () => {
    const same = { price: 12, previousClose: 10, quoteTime: at('2026-01-02T20:00Z') };
    expect(closes(same)).toEqual([
      ['2026-01-01', 10],
      ['2026-01-02', 12],
    ]);
    const next = { price: 12, previousClose: 11, quoteTime: at('2026-01-03T15:00Z') };
    expect(closes(next).at(-1)).toEqual(['2026-01-03', 12]);
    expect(chart.bars.map((b) => b.close)).toEqual([10, 11]);
  });

  it('dzień kursu liczy w strefie giełdy', () => {
    const quote = { price: 11.2, previousClose: 11, quoteTime: at('2026-01-02T22:30Z') };
    expect(closes(quote, { ...chart, timeZone: 'Pacific/Auckland' }).at(-1)?.[0]).toBe(
      '2026-01-03',
    );
  });

  it('nie dopisuje kursu starszego, bez godziny ani w innej skali niż wykres', () => {
    const quoteTime = at('2026-01-03T15:00Z');
    for (const quote of [
      null,
      { price: 9, previousClose: 10, quoteTime: at('2026-01-01T15:00Z') },
      { price: 12, previousClose: 11, quoteTime: null },
      { price: 1.2, previousClose: 1.1, quoteTime }, // split 10:1
      { price: 1.2, previousClose: null, quoteTime },
    ]) {
      expect(closes(quote)).toEqual(closes(null));
    }
    // Prawdziwy krach nie jest zmianą skali: poprzednie zamknięcie się zgadza.
    expect(closes({ price: 6, previousClose: 11, quoteTime }).at(-1)?.[1]).toBe(6);
  });
});

describe('computeTechnicals', () => {
  it('SMA to odległość kursu od średniej, a RSI rośnie do 100 przy samych wzrostach', () => {
    const t = computeTechnicals(bars(Array.from({ length: 30 }, (_, i) => 100 + i)), 129);
    expect(t.sma20).toBeCloseTo(129 / 119.5 - 1, 9);
    expect(t.rsi14).toBe(100);
    expect(t.atr14).toBeCloseTo(2, 9);
    expect(t.sma50).toBeNull();
  });

  it('RSI Wildera zgadza się z ręcznym przeliczeniem', () => {
    // 14 ruchów: 7 × +2 i 7 × −1 → średnie 1 i 0,5 → RSI 66,67; potem spadek o 3.
    const closes = [100];
    for (let i = 0; i < 14; i++) closes.push(closes[i] + (i % 2 === 0 ? 2 : -1));
    expect(computeTechnicals(bars(closes), 1).rsi14).toBeCloseTo(100 / 1.5, 9);
    const next = [...closes, closes[14] - 3];
    const up = 13 / 14;
    const down = (0.5 * 13 + 3) / 14;
    expect(computeTechnicals(bars(next), 1).rsi14).toBeCloseTo((100 * up) / (up + down), 9);
  });

  it('ATR liczy lukę od wczorajszego zamknięcia', () => {
    const closes = [...Array(14).fill(100), 110];
    expect(computeTechnicals(bars(closes), 110).atr14).toBeCloseTo((2 * 13 + 11) / 14, 9);
  });

  it('świeży debiut ma puste wskaźniki, nie zera', () => {
    expect(Object.values(computeTechnicals(bars([1, 2]), 2)).every((v) => v === null)).toBe(true);
  });
});

describe('zamrożone notowania Yahoo', () => {
  const frozen = (i: number, close: number): PriceBar => ({
    date: day(i),
    close,
    high: close,
    low: close,
  });
  const series = [...bars([10, 11, 12, 13]), frozen(4, 13), frozen(5, 13), ...bars([15])];
  series[6] = { ...series[6], date: day(6) };

  it('powtórzony kurs bez ruchu to brak danych, a sesja bez zmiany ceny zostaje', () => {
    expect(splitFrozenBars(series).frozen).toEqual([day(4), day(5)]);
    expect(splitFrozenBars(bars([10, 10, 10])).frozen).toEqual([]);
    // Mała spółka: cała sesja po jednej cenie, ale z obrotem.
    const traded = series.map((b) => ({ ...b, volume: 120 }));
    expect(splitFrozenBars(traded).frozen).toEqual([]);
  });

  it('uzupełnia z drugiego źródła tylko, gdy zgadza się ono w pozostałe dni', () => {
    const { real, frozen: missing } = splitFrozenBars(series);
    const other = (k: number) =>
      [10, 11, 12, 13, 14, 14.5].map((c, i) => ({ date: day(i), close: c * k }));
    const filled = fillCloses(real, missing, other(1));
    expect(filled.map((b) => b.close)).toEqual([10, 11, 12, 13, 14, 14.5, 15]);
    expect(filled[4].high).toBeNull();
    expect(fillCloses(real, missing, other(10))).toEqual(real);
  });

  it('bez maksimów i minimów nie liczy ATR ani zmienności, ale SMA i RSI tak', () => {
    const long = bars(Array.from({ length: 40 }, (_, i) => 100 + (i % 3)));
    long[30] = { ...long[30], high: null, low: null };
    const t = computeTechnicals(long, 101);
    expect([t.atr14, t.volatilityMonth, t.volatilityWeek]).toEqual([
      null,
      null,
      expect.any(Number),
    ]);
    expect(t.sma20).not.toBeNull();
    expect(t.rsi14).not.toBeNull();
  });

  it('nie liczy średniej przez dziurę w notowaniach', () => {
    const all = bars(Array.from({ length: 80 }, (_, i) => 100 + (i % 3)));
    const t = computeTechnicals([...all.slice(0, 45), ...all.slice(65)], 101);
    expect([t.sma20, t.sma50, t.rsi14, t.atr14]).toEqual([null, null, null, null]);
  });
});

describe('sparkline', () => {
  it('przerzedza rok, zachowując początek i koniec', () => {
    const s = sparkline(bars(Array.from({ length: 300 }, (_, i) => i + 1)), day(50));
    expect(s).toHaveLength(90);
    expect([s[0], s.at(-1)]).toEqual([51, 300]);
  });
});
