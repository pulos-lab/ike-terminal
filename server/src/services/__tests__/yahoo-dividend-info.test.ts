import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  createDividendInfoService,
  createDividendInfoStore,
  DIVIDEND_INFO_TTL_MS,
  isDividendInFlight,
  upcomingFromYahooInfo,
  type DividendInfoStore,
  type YahooDividendInfo,
} from '../yahoo-dividend-info.js';
import type { DividendCalendar } from '../yahoo-finance.js';

// Zegar wstrzykiwany — test nie czyta realnej daty (reguła repo).
const NOW = Date.parse('2026-11-20T10:00:00Z');
const TODAY = '2026-11-20';

const UPCOMING: DividendCalendar = {
  exDividendDate: '2026-12-05',
  paymentDate: '2026-12-20',
  dividendRate: 4,
  dividendYield: 0.021,
};
const PAST: DividendCalendar = {
  exDividendDate: '2026-08-10',
  paymentDate: '2026-08-30',
  dividendRate: 4,
  dividendYield: 0.021,
};
const EVENTS = [
  { date: '2025-09-01', amount: 0.9 }, // > rok wstecz od TODAY — poza estymatą
  { date: '2026-08-10', amount: 1.05 },
];

const POS = { ticker: 'KO', paperName: 'Coca-Cola', currency: 'USD', shares: 10 };

let clock: number;
let store: DividendInfoStore;
let fetchCalendar: ReturnType<typeof vi.fn<(t: string) => Promise<DividendCalendar | null>>>;
let fetchEvents: ReturnType<
  typeof vi.fn<(t: string, since: string) => Promise<Array<{ date: string; amount: number }>>>
>;

function makeService() {
  return createDividendInfoService({ store, fetchCalendar, fetchEvents, now: () => clock });
}

beforeEach(() => {
  clock = NOW;
  store = createDividendInfoStore({ dbFile: ':memory:' });
  fetchCalendar = vi.fn(async () => UPCOMING);
  fetchEvents = vi.fn(async () => EVENTS);
});

describe('isDividendInFlight', () => {
  it('odcięcie przed nami albo wypłata w drodze → tak; po wypłacie i bez daty → nie', () => {
    expect(isDividendInFlight(UPCOMING, TODAY)).toBe(true);
    expect(isDividendInFlight({ ...PAST, paymentDate: '2026-11-25' }, TODAY)).toBe(true);
    expect(isDividendInFlight(PAST, TODAY)).toBe(false);
    expect(isDividendInFlight({ ...UPCOMING, exDividendDate: null }, TODAY)).toBe(false);
  });
});

describe('upcomingFromYahooInfo', () => {
  it('estymata z ostatniej dywidendy z roku wstecz, yield w procentach', () => {
    const u = upcomingFromYahooInfo({ calendar: UPCOMING, events: EVENTS }, POS, TODAY)!;
    expect(u).toMatchObject({
      ticker: 'KO',
      exDividendDate: '2026-12-05',
      paymentDate: '2026-12-20',
      dividendPerShare: 1.05,
      estimatedAmount: 10.5,
      source: 'yahoo',
    });
    expect(u.dividendYield).toBeCloseTo(2.1);
  });

  it('bez zdarzeń z ostatniego roku → roczna stawka / 4', () => {
    const u = upcomingFromYahooInfo({ calendar: UPCOMING, events: [EVENTS[0]] }, POS, TODAY)!;
    expect(u.dividendPerShare).toBe(1);
    expect(u.estimatedAmount).toBe(10);
  });

  it('nic nie nadchodzi → null', () => {
    expect(upcomingFromYahooInfo({ calendar: PAST, events: EVENTS }, POS, TODAY)).toBeNull();
  });
});

describe('createDividendInfoService', () => {
  it('brak wpisu → pobranie (kalendarz + zdarzenia przy wypłacie w drodze), zapis', async () => {
    const info = await makeService().get('KO');
    expect(info).toEqual({ calendar: UPCOMING, events: EVENTS });
    expect(fetchCalendar).toHaveBeenCalledTimes(1);
    expect(fetchEvents).toHaveBeenCalledWith('KO', '2025-10-16'); // 400 dni wstecz
    expect(store.get('KO')?.fetchedAt).toBe(NOW);
  });

  it('bez wypłaty w drodze → bez drugiego zapytania o zdarzenia', async () => {
    fetchCalendar.mockResolvedValue(PAST);
    const info = await makeService().get('KO');
    expect(info?.events).toEqual([]);
    expect(fetchEvents).not.toHaveBeenCalled();
  });

  it('wpis przeżywa „restart" (nowy serwis na tym samym magazynie) — zero sieci', async () => {
    await makeService().get('KO');
    fetchCalendar.mockClear();
    clock = NOW + DIVIDEND_INFO_TTL_MS - 1;
    expect(await makeService().get('KO')).toEqual({ calendar: UPCOMING, events: EVENTS });
    expect(fetchCalendar).not.toHaveBeenCalled();
  });

  it('nieaktualny wpis → odpowiedź ze starego od razu, odświeżenie w tle', async () => {
    const stale: YahooDividendInfo = { calendar: PAST, events: [] };
    store.put('KO', stale, NOW - DIVIDEND_INFO_TTL_MS);
    const svc = makeService();

    expect(await svc.get('KO')).toEqual(stale);
    await svc.settle();
    expect(fetchCalendar).toHaveBeenCalledTimes(1);
    expect(await svc.get('KO')).toEqual({ calendar: UPCOMING, events: EVENTS });
  });

  it('równoległe żądania o ten sam ticker dzielą jedno pobranie', async () => {
    const svc = makeService();
    await Promise.all([svc.get('KO'), svc.get('KO'), svc.get('KO')]);
    expect(fetchCalendar).toHaveBeenCalledTimes(1);
  });

  it('null z Yahoo (błąd/nieznany symbol) → nic nie zapisane, następne żądanie ponawia', async () => {
    fetchCalendar.mockResolvedValueOnce(null);
    const svc = makeService();
    expect(await svc.get('XYZ')).toBeNull();
    expect(store.get('XYZ')).toBeNull();
    await svc.get('XYZ');
    expect(fetchCalendar).toHaveBeenCalledTimes(2);
  });

  it('wyjątek przy odświeżaniu w tle → stary wpis zostaje', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stale: YahooDividendInfo = { calendar: PAST, events: [] };
    store.put('KO', stale, NOW - DIVIDEND_INFO_TTL_MS);
    fetchCalendar.mockRejectedValueOnce(new Error('boom'));
    const svc = makeService();

    expect(await svc.get('KO')).toEqual(stale);
    await svc.settle();
    expect(store.get('KO')?.info).toEqual(stale);
    warn.mockRestore();
  });
});
