/**
 * Cotygodniowy przegląd zapisanych zamknięć GPW: ostatnie dwa tygodnie każdej
 * używanej serii `.WA` porównane z BiznesRadar, wynik mailem do admina.
 *
 * Po co: `PZU.WA` stało w Yahoo ponad dwa miesiące i nic tego nie zauważyło.
 * Zamrożonych słupków już nie zapisujemy (`yahoo-frozen-bars.ts`), a przegląd
 * łapie to, czego ta reguła nie zna. Kursów NIE poprawia — sam rozjazd nie mówi,
 * które źródło się myli.
 */
import path from 'path';
import { config } from '../config.js';
import { fetchBiznesradarClosesDirect, type BiznesradarCloses } from './biznesradar.js';
import { getPriceGaps, shiftIsoDays } from './frozen-session-fill.js';
import { getTickersWithRecentCloses, loadHistoricalPrices } from './history-cache.js';
import { createSqliteGuardStore, type GuardStateStore } from './source-guard.js';

/** Dwa tygodnie przy cotygodniowym biegu: opuszczony tydzień sprawdza następny. */
const WINDOW_DAYS = 14;
/** Seria bez świeższych wierszy nie jest odświeżana — nikt na nią nie patrzy. */
const ACTIVE_DAYS = 45;
/** Zmierzone maksimum prawdziwych różnic między źródłami: 0,5%. */
const TOLERANCE = 0.01;
/**
 * BiznesRadar pytamy po jednej spółce i powoli: to także źródło bieżących kursów
 * NewConnect, a po ok. 400 zapytaniach w kwadrans przestał odpowiadać.
 */
const PAUSE_MS = 5000;
/** Tyle nieudanych spółek z rzędu = strona nie działa, a nie pojedynczy ticker. */
const MAX_FAILURES_IN_ROW = 3;
/** Tyle czekamy z mailem o nieudanym przeglądzie; ponowienie co godzinę. */
const FAILURE_MAIL_AFTER_MS = 24 * 60 * 60 * 1000;
/** Sobota 06:00 UTC — tydzień notowań jest zamknięty i opublikowany. */
const REVIEW_WEEKDAY = 6;
const REVIEW_HOUR_UTC = 6;

export interface PriceMismatch {
  date: string;
  /** `null` = sesji u nas nie ma. */
  ours: number | null;
  biznesradar: number;
}

export interface PriceReview {
  /** `false` = BiznesRadar nie odpowiadał, wynik jest niepełny. */
  completed: boolean;
  /** Spółki z co najmniej jedną porównaną sesją. */
  checked: number;
  issues: Array<{ ticker: string; days: PriceMismatch[] }>;
  /** Pojedyncze błędy albo ticker nieznany w BiznesRadar. */
  unchecked: string[];
}

type FetchCloses = (ticker: string, from: string) => Promise<BiznesradarCloses>;
type Sleep = (ms: number) => Promise<unknown>;
const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param today bieżąca data UTC — dzisiejsza sesja może trwać, więc jej nie porównujemy */
export async function reviewGpwCloses(
  today: string,
  fetchCloses: FetchCloses = fetchBiznesradarClosesDirect,
  sleep: Sleep = realSleep,
): Promise<PriceReview> {
  const from = shiftIsoDays(today, -WINDOW_DAYS);
  const review: PriceReview = { completed: false, checked: 0, issues: [], unchecked: [] };
  let asked = 0;
  let failuresInRow = 0;

  for (const ticker of getTickersWithRecentCloses('.WA', shiftIsoDays(today, -ACTIVE_DAYS))) {
    const own = loadHistoricalPrices(ticker, from).filter((r) => r.date < today);
    const gaps = getPriceGaps(ticker).filter((d) => d >= from);
    if (own.length === 0 && gaps.length === 0) continue;

    if (asked > 0) await sleep(PAUSE_MS);
    asked += 1;
    const answer = await fetchCloses(ticker, from);
    if (answer.status !== 'ok') {
      review.unchecked.push(ticker);
      failuresInRow = answer.status === 'failed' ? failuresInRow + 1 : 0;
      if (failuresInRow === MAX_FAILURES_IN_ROW) return review;
      continue;
    }
    failuresInRow = 0;

    const closes = new Map(own.map((r) => [r.date, r.close]));
    const first = own[0]?.date ?? '';
    const last = own.at(-1)?.date ?? '';
    const waiting = new Set(gaps);
    let compared = 0;
    const days: PriceMismatch[] = [];
    for (const { date, close } of answer.rows) {
      if (date < from || date >= today) continue;
      const ours = closes.get(date) ?? null;
      if (ours !== null) {
        compared += 1;
        if (Math.abs(ours / close - 1) > TOLERANCE) days.push({ date, ours, biznesradar: close });
      } else if (waiting.has(date) || (date > first && date < last)) {
        // Brak na końcu serii to nie błąd: dociąga ją dopiero otwarcie portfela.
        days.push({ date, ours, biznesradar: close });
      }
    }
    if (compared > 0) review.checked += 1;
    if (days.length > 0) {
      days.sort((a, b) => a.date.localeCompare(b.date));
      review.issues.push({ ticker, days });
    }
  }
  // Były pytania, a nie porównaliśmy ani jednego dnia = przegląd niczego nie sprawdził.
  review.completed = asked === 0 || review.checked > 0;
  return review;
}

/** Początek bieżącego tygodnia przeglądu: ostatnia sobota 06:00 UTC. */
export function reviewSlot(now: Date): string {
  const slot = new Date(now);
  slot.setUTCHours(REVIEW_HOUR_UTC, 0, 0, 0);
  slot.setUTCDate(slot.getUTCDate() - ((slot.getUTCDay() - REVIEW_WEEKDAY + 7) % 7));
  if (slot > now) slot.setUTCDate(slot.getUTCDate() - 7);
  return slot.toISOString();
}

/**
 * Dynamiczny import: admin-notifications pociąga auth.js, który otwiera auth.db
 * już przy wczytaniu modułu (jak w `biznesradar-guard.ts`).
 */
async function notifyAdmin(review: PriceReview): Promise<void> {
  const { notifyPriceReview } = await import('./admin-notifications.js');
  await notifyPriceReview(review);
}

export interface WeeklyReviewDeps {
  now?: Date;
  /** Stan przeżywa restart — bez tego każdy deploy zaczynałby przegląd od nowa. */
  store?: GuardStateStore;
  review?: (today: string) => Promise<PriceReview>;
  notify?: (review: PriceReview) => Promise<void>;
}

let running = false;
/** Jedna instancja: każda otwiera własne połączenie z bazą, a pytamy co godzinę. */
let defaultStore: GuardStateStore | null = null;
const openDefaultStore = () =>
  (defaultStore ??= createSqliteGuardStore(
    'gpw-price-review',
    path.join(config.dataDir, 'price_history.db'),
  ));

/**
 * Wołane co godzinę; robi coś tylko, gdy przegląd z tego tygodnia jeszcze się nie
 * udał. Serwer wyłączony w sobotę nadrabia po starcie.
 */
export async function runWeeklyPriceReview(deps: WeeklyReviewDeps = {}): Promise<void> {
  if (running) return;
  running = true;
  try {
    const now = deps.now ?? new Date();
    const store = deps.store ?? openDefaultStore();
    const notify = deps.notify ?? notifyAdmin;
    const slot = reviewSlot(now);
    if (store.get('done') === slot) return;

    const review = await (deps.review ?? reviewGpwCloses)(now.toISOString().slice(0, 10));
    console.log(
      `[price-review] ${review.completed ? 'gotowy' : 'NIEUDANY'}: sprawdzone ${review.checked}, ` +
        `z rozjazdem ${review.issues.length}, niesprawdzone: ${review.unchecked.join(', ') || 'brak'}`,
    );
    if (review.completed) {
      store.set('done', slot);
      store.set('failing_since', '');
      if (review.issues.length > 0) await notify(review);
      return;
    }

    const failingSince = store.get('failing_since');
    if (!failingSince) {
      store.set('failing_since', now.toISOString());
    } else if (
      now.getTime() - Date.parse(failingSince) >= FAILURE_MAIL_AFTER_MS &&
      store.get('failure_mailed') !== slot
    ) {
      store.set('failure_mailed', slot);
      await notify(review);
    }
  } finally {
    running = false;
  }
}
