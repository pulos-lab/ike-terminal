/** Rekomendacje domów maklerskich sprowadzone do dzisiejszej skali kursu. */
import type { BrokerRecommendation } from 'shared';
import type { RawRecommendation } from './sources/bankier-recommendations.js';
import { daysBetween } from './sources/source-result.js';

/** Ceny docelowe wydaje się zwykle na 12 miesięcy. */
const MAX_AGE_DAYS = 365;
/** O tyle kurs z dnia wydania może się różnić od wykresu: to bywa kurs z dnia obok. */
const PRICE_TOLERANCE = 0.2;
/** Cena docelowa jeszcze dalej od kursu to pomyłka w danych, a nie pogląd analityka. */
const MAX_UPSIDE = 5;

interface Market {
  bars: { date: string; close: number }[];
  splits: { date: string; ratio: number }[] | null;
}

/**
 * Po splicie Bankier przelicza kurs z dnia wydania, ale ceny docelowej nie: Dino z 2024
 * ma 413 zł przy kursie 39 zł. Nie wiadomo, czy zawsze tak będzie, więc z dwóch skal
 * bierzemy tę bliższą kursowi z dnia wydania.
 */
function inTodaysScale(row: RawRecommendation, market: Market): BrokerRecommendation | null {
  const { target, priceAtIssue } = row;
  const after = (market.splits ?? []).filter((s) => s.date > row.date);
  const factor = after.reduce((x, s) => x * s.ratio, 1);
  const close = market.bars.filter((b) => b.date <= row.date).at(-1);
  const known = close && daysBetween(close.date, row.date) <= 7 ? close.close : null;
  // Inny kurs niż na wykresie: stara skala albo nie ta spółka.
  if (known != null && priceAtIssue && Math.abs(priceAtIssue / known - 1) > PRICE_TOLERANCE) {
    return null;
  }
  if (target == null) return row;
  const reference = priceAtIssue ?? known;
  if (reference == null) return factor === 1 ? row : { ...row, target: null };
  const distance = (x: number) => Math.abs(Math.log(x / reference));
  const scaled = distance(target / factor) < distance(target) ? target / factor : target;
  return distance(scaled) > Math.log(MAX_UPSIDE)
    ? { ...row, target: null }
    : { ...row, target: scaled };
}

const key = (r: RawRecommendation) => `${r.date}|${r.broker}`;

/** Historia spółki uzupełniona o wydania ze wspólnej listy, od najnowszych. */
export function mergeRecommendations(
  history: RawRecommendation[],
  latest: RawRecommendation[],
): RawRecommendation[] {
  const seen = new Set(history.map(key));
  return [...history, ...latest.filter((r) => !seen.has(key(r)))].sort((a, b) =>
    b.date.localeCompare(a.date),
  );
}

/** Aktualny pogląd każdego domu maklerskiego: jego ostatnie wydanie z 12 miesięcy. */
export function currentRecommendations(
  rows: RawRecommendation[],
  market: Market,
  today: string,
): BrokerRecommendation[] {
  const brokers = new Set<string>();
  return rows.flatMap((row) => {
    if (daysBetween(row.date, today) > MAX_AGE_DAYS || brokers.has(row.broker)) return [];
    const scaled = inTodaysScale(row, market);
    if (!scaled) return [];
    brokers.add(row.broker);
    return [scaled];
  });
}
