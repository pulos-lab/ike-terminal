/** Wspólne zapytanie z autoryzacją Yahoo: ponowienie po wygasłym crumbie, blokady, brak symbolu. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryGuardStore, createSourceGuard, type SourceGuard } from '../source-guard.js';

const auth = vi.hoisted(() => ({ getYahooAuth: vi.fn(), invalidateYahooAuth: vi.fn() }));
vi.mock('../yahoo-auth.js', () => auth);

const { yahooAuthedJson } = await import('../yahoo-finance.js');
const { setYahooGuardForTests } = await import('../yahoo-guard.js');

describe('yahooAuthedJson', () => {
  let guard: SourceGuard;
  const fetchMock = vi.fn();
  const call = () => yahooAuthedJson('https://example.test/x', { modules: 'price' }, 'AAA');
  const replies = (...list: [number, string][]) => {
    for (const [status, body] of list) {
      fetchMock.mockResolvedValueOnce(new Response(body, { status }));
    }
  };

  beforeEach(() => {
    guard = createSourceGuard({ name: 'yahoo', store: createMemoryGuardStore() });
    vi.spyOn(guard, 'registerBlock');
    setYahooGuardForTests(guard);
    vi.stubGlobal('fetch', fetchMock);
    auth.getYahooAuth
      .mockResolvedValueOnce({ crumb: 'stary', cookies: 'c1' })
      .mockResolvedValueOnce({ crumb: 'nowy', cookies: 'c2' });
  });
  afterEach(() => {
    setYahooGuardForTests(null);
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it('dokleja crumb i oddaje treść', async () => {
    replies([200, '{"a":1}']);
    expect(await call()).toEqual({ status: 'ok', json: { a: 1 } });
    expect(fetchMock.mock.calls[0][0]).toBe('https://example.test/x?modules=price&crumb=stary');
  });

  it('po odmowie ponawia raz ze świeżym crumbem i nie zgłasza blokady', async () => {
    replies([401, ''], [200, '{}']);
    expect((await call()).status).toBe('ok');
    expect(auth.invalidateYahooAuth).toHaveBeenCalledWith('stary');
    expect(fetchMock.mock.calls[1][0]).toContain('crumb=nowy');
    expect(guard.registerBlock).not.toHaveBeenCalled();
  });

  it('odmowa także ze świeżym crumbem to blokada', async () => {
    replies([401, ''], [401, '']);
    expect(await call()).toEqual({ status: 'failed' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(guard.registerBlock).toHaveBeenCalledTimes(1);
  });

  it('odróżnia nieznany symbol od blokady i awarii', async () => {
    replies([404, '{}']);
    expect(await call()).toEqual({ status: 'not_found' });
    expect(guard.registerBlock).not.toHaveBeenCalled();
    replies([429, '']);
    expect(await call()).toEqual({ status: 'failed' });
    expect(guard.registerBlock).toHaveBeenCalledTimes(1);
  });

  it('bez crumba nie pyta sieci', async () => {
    auth.getYahooAuth.mockReset().mockResolvedValue(null);
    expect(await call()).toEqual({ status: 'failed' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
