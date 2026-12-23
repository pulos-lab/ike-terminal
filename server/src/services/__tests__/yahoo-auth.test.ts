import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getYahooAuth, invalidateYahooAuth, resetYahooAuthForTests } from '../yahoo-auth.js';

/**
 * Yahoo z licznikiem: każde fc.yahoo daje nowe ciasteczko, każde getcrumb —
 * crumb związany z ciasteczkiem, które przyszło w nagłówku.
 */
function stubYahoo(opts: { crumbStatus?: () => number; delayMs?: number } = {}) {
  let n = 0;
  const calls = { fc: 0, crumb: 0 };
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    if (url.startsWith('https://fc.yahoo.com')) {
      calls.fc++;
      n++;
      return { status: 404, headers: { getSetCookie: () => [`A3=c${n}; Path=/`] } };
    }
    calls.crumb++;
    const cookie = (init?.headers as Record<string, string>).Cookie;
    const status = opts.crumbStatus?.() ?? 200;
    return {
      ok: status === 200,
      status,
      text: async () => `crumb-for-${cookie.replace('A3=', '')}`,
    };
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

beforeEach(() => {
  resetYahooAuthForTests();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('yahoo-auth', () => {
  it('równoległe żądania na zimnym starcie dzielą JEDNO odnowienie', async () => {
    const calls = stubYahoo({ delayMs: 5 });

    const results = await Promise.all(Array.from({ length: 15 }, () => getYahooAuth()));

    expect(calls).toEqual({ fc: 1, crumb: 1 });
    expect(new Set(results.map((r) => r?.crumb))).toEqual(new Set(['crumb-for-c1']));
  });

  it('crumb i ciasteczko zawsze z tej samej pary', async () => {
    stubYahoo({ delayMs: 2 });
    const results = await Promise.all(Array.from({ length: 5 }, () => getYahooAuth()));
    for (const r of results) expect(r!.crumb).toBe(`crumb-for-${r!.cookies.replace('A3=', '')}`);
  });

  it('nieudane pobranie crumba nie psuje poprzedniej pary', async () => {
    let status = 200;
    stubYahoo({ crumbStatus: () => status });
    const first = await getYahooAuth();

    invalidateYahooAuth(first!.crumb);
    status = 500;
    expect(await getYahooAuth()).toBeNull(); // crumb unieważniony, nowego brak

    status = 200;
    const third = await getYahooAuth();
    expect(third!.crumb).toBe(`crumb-for-${third!.cookies.replace('A3=', '')}`);
  });

  it('spóźnione 401 na STARYM crumbie nie wyrzuca świeżego', async () => {
    const calls = stubYahoo();
    const old = await getYahooAuth();

    invalidateYahooAuth(old!.crumb); // pierwsza odmowa → odnowienie
    const fresh = await getYahooAuth();
    expect(fresh!.crumb).not.toBe(old!.crumb);

    invalidateYahooAuth(old!.crumb); // druga odmowa z tym samym starym crumbem
    expect(await getYahooAuth()).toEqual(fresh);
    expect(calls).toEqual({ fc: 2, crumb: 2 });
  });

  it('unieważnienie bez wskazania crumba czyści stan jak dawniej', async () => {
    const calls = stubYahoo();
    await getYahooAuth();
    invalidateYahooAuth();
    await getYahooAuth();
    expect(calls.fc).toBe(2);
  });
});
