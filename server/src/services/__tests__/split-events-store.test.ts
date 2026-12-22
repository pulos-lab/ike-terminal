import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  createSplitEventsService,
  createSplitEventsStore,
  selectSplitEventsInWindow,
  SPLIT_HISTORY_NOT_FOUND_TTL_MS,
  SPLIT_HISTORY_OK_TTL_MS,
  SPLIT_HISTORY_TODAY_MAX_AGE_MS,
  type SplitEvent,
  type SplitEventsStore,
  type SplitHistoryFetchResult,
} from '../split-events-store.js';

// Zegar wstrzykiwany — test nie czyta realnej daty (reguła repo).
const NOW = Date.parse('2026-11-20T10:00:00Z');
const TODAY = '2026-11-20';
const TOMORROW = '2026-11-21';

const NVDA: SplitEvent[] = [
  { date: '2021-07-20', ratio: 4 },
  { date: '2024-06-10', ratio: 10 },
];

let clock: number;
let store: SplitEventsStore;
let fetchHistory: ReturnType<typeof vi.fn<(t: string) => Promise<SplitHistoryFetchResult>>>;
let onChange: ReturnType<typeof vi.fn<() => void>>;

function makeService() {
  return createSplitEventsService({ store, fetchHistory, now: () => clock, onChange });
}

beforeEach(() => {
  clock = NOW;
  store = createSplitEventsStore({ dbFile: ':memory:' });
  fetchHistory = vi.fn(async () => ({ status: 'ok' as const, events: NVDA }));
  onChange = vi.fn();
});

describe('selectSplitEventsInWindow', () => {
  it('okno [start, end) po dacie: start włącznie, koniec wyłącznie', () => {
    expect(selectSplitEventsInWindow(NVDA, '2021-07-20', '2024-06-10')).toEqual([NVDA[0]]);
    expect(selectSplitEventsInWindow(NVDA, '2021-07-21', '2024-06-11')).toEqual([NVDA[1]]);
  });

  it('skleja duplikat Yahoo (EDU 1:10 w dwóch sąsiednich dniach) dopiero w oknie', () => {
    const edu: SplitEvent[] = [
      { date: '2022-04-07', ratio: 0.1 },
      { date: '2022-04-08', ratio: 0.1 },
    ];
    expect(selectSplitEventsInWindow(edu, '2022-01-01', TODAY)).toEqual([edu[0]]);
    // Okno zaczyna się między nimi → zostaje drugi (jak przy zapytaniu o samo okno).
    expect(selectSplitEventsInWindow(edu, '2022-04-08', TODAY)).toEqual([edu[1]]);
  });
});

describe('createSplitEventsService', () => {
  it('brak wpisu → jedno pobranie, zapis; kolejne okna tego tickera bez sieci', async () => {
    const svc = makeService();
    expect(await svc.getEvents('NVDA', '2020-01-01')).toEqual(NVDA);
    expect(await svc.getEvents('NVDA', '2024-01-01')).toEqual([NVDA[1]]);
    expect(await svc.getEvents('NVDA', '2021-01-01', '2022-01-01')).toEqual([NVDA[0]]);
    expect(fetchHistory).toHaveBeenCalledTimes(1);
    expect(store.get('NVDA')?.status).toBe('ok');
  });

  it('wpis przeżywa „restart" (nowy serwis na tym samym magazynie) — zero sieci', async () => {
    await makeService().getEvents('NVDA', '2020-01-01');
    fetchHistory.mockClear();
    clock = NOW + 60_000;
    expect(await makeService().getEvents('NVDA', '2020-01-01')).toEqual(NVDA);
    expect(fetchHistory).not.toHaveBeenCalled();
  });

  it('równoległe żądania o ten sam ticker dzielą jedno pobranie', async () => {
    const svc = makeService();
    await Promise.all([
      svc.getEvents('NVDA', '2020-01-01'),
      svc.getEvents('NVDA', '2023-01-01'),
      svc.getEvents('NVDA', '2021-01-01'),
    ]);
    expect(fetchHistory).toHaveBeenCalledTimes(1);
  });

  it('nieaktualny wpis → odpowiedź ze starego, odświeżenie w tle; zmiana listy woła onChange', async () => {
    store.put('NVDA', {
      status: 'ok',
      events: [NVDA[0]],
      fetchedAt: NOW - SPLIT_HISTORY_OK_TTL_MS,
    });
    const svc = makeService();
    expect(await svc.getEvents('NVDA', '2020-01-01')).toEqual([NVDA[0]]); // stare dane, od razu
    await svc.settle();
    expect(fetchHistory).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(await svc.getEvents('NVDA', '2020-01-01')).toEqual(NVDA); // nowe po odświeżeniu
  });

  it('odświeżenie bez zmian listy NIE woła onChange (memo zostaje)', async () => {
    store.put('NVDA', { status: 'ok', events: NVDA, fetchedAt: NOW - SPLIT_HISTORY_OK_TTL_MS });
    const svc = makeService();
    await svc.getEvents('NVDA', '2020-01-01');
    await svc.settle();
    expect(fetchHistory).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('pierwszy wpis nie woła onChange — wołający i tak na niego czekał', async () => {
    await makeService().getEvents('NVDA', '2020-01-01');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('okno poza dziś (dzień ex) i wpis > 1 h → pobranie w ścieżce żądania', async () => {
    const exDay: SplitEvent = { date: TODAY, ratio: 8 };
    store.put('SNDK', {
      status: 'ok',
      events: [],
      fetchedAt: NOW - SPLIT_HISTORY_TODAY_MAX_AGE_MS - 1,
    });
    fetchHistory.mockResolvedValue({ status: 'ok', events: [exDay] });
    const events = await makeService().getEvents('SNDK', '2026-09-15', TOMORROW);
    expect(events).toEqual([exDay]);
    expect(fetchHistory).toHaveBeenCalledTimes(1);
  });

  it('okno poza dziś, ale wpis świeży (< 1 h) → bez sieci', async () => {
    store.put('SNDK', { status: 'ok', events: [], fetchedAt: NOW - 10 * 60_000 });
    expect(await makeService().getEvents('SNDK', '2026-09-15', TOMORROW)).toEqual([]);
    expect(fetchHistory).not.toHaveBeenCalled();
  });

  it('domyślne okno kończy się na dziś (wyłącznie) — dzisiejsze zdarzenie nie wchodzi', async () => {
    fetchHistory.mockResolvedValue({ status: 'ok', events: [{ date: TODAY, ratio: 8 }] });
    expect(await makeService().getEvents('SNDK', '2026-09-15')).toEqual([]);
  });

  it('not_found trzyma się tydzień, potem jedno sprawdzenie w tle', async () => {
    fetchHistory.mockResolvedValue({ status: 'not_found', events: [] });
    const svc = makeService();
    expect(await svc.getEvents('TWTR', '2020-01-01')).toEqual([]);
    clock = NOW + SPLIT_HISTORY_NOT_FOUND_TTL_MS - 1;
    await svc.getEvents('TWTR', '2020-01-01');
    expect(fetchHistory).toHaveBeenCalledTimes(1);
    clock = NOW + SPLIT_HISTORY_NOT_FOUND_TTL_MS;
    await svc.getEvents('TWTR', '2020-01-01');
    await svc.settle();
    expect(fetchHistory).toHaveBeenCalledTimes(2);
  });

  it('błąd przejściowy (null) → nic nie zapisane, pusta lista, następne żądanie ponawia', async () => {
    fetchHistory.mockResolvedValueOnce(null);
    const svc = makeService();
    expect(await svc.getEvents('NVDA', '2020-01-01')).toEqual([]);
    expect(store.get('NVDA')).toBeNull();
    expect(await svc.getEvents('NVDA', '2020-01-01')).toEqual(NVDA);
    expect(fetchHistory).toHaveBeenCalledTimes(2);
  });

  it('błąd przejściowy przy wymuszonym pobraniu (dzień ex) → zostają stare dane', async () => {
    store.put('SNDK', { status: 'ok', events: NVDA, fetchedAt: NOW - 2 * 3600_000 });
    fetchHistory.mockResolvedValueOnce(null);
    expect(await makeService().getEvents('SNDK', '2020-01-01', TOMORROW)).toEqual(NVDA);
    expect(store.get('SNDK')?.fetchedAt).toBe(NOW - 2 * 3600_000);
  });

  it('wyjątek z pobierania traktowany jak błąd przejściowy', async () => {
    fetchHistory.mockRejectedValueOnce(new Error('boom'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await makeService().getEvents('NVDA', '2020-01-01')).toEqual([]);
    expect(store.get('NVDA')).toBeNull();
    spy.mockRestore();
  });
});
