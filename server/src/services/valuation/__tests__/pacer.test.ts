import { describe, expect, it, vi } from 'vitest';
import { createPacer } from '../pacer.js';

const timeout = () => Object.assign(new Error('timeout'), { name: 'TimeoutError' });

describe('createPacer', () => {
  const setup = () => {
    let time = 1_000_000;
    const paced = createPacer(0, { pauseMs: 60_000, now: () => time });
    return { paced, forward: (ms: number) => (time += ms) };
  };

  it('po dwóch żądaniach bez odpowiedzi nie pyta o resztę, a po przerwie próbuje znowu', async () => {
    const { paced, forward } = setup();
    const request = vi.fn(async () => {
      throw timeout();
    });
    // Naraz, jak watchlista: kolejka ma stanąć także dla już czekających.
    const all = await Promise.allSettled(Array.from({ length: 19 }, () => paced(request)));
    expect(all.every((r) => r.status === 'rejected')).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);

    forward(60_000);
    expect(await paced(async () => 'działa')).toBe('działa');
    // Jedno milczenie po odpowiedzi to za mało na przerwę.
    await expect(paced(request)).rejects.toThrow('timeout');
    expect(await paced(async () => 'działa')).toBe('działa');
  });

  it('po przerwie serwis, który dalej milczy, dostaje jedno zapytanie', async () => {
    const { paced, forward } = setup();
    const request = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    await Promise.allSettled([paced(request), paced(request)]);
    forward(60_000);
    await Promise.allSettled([paced(request), paced(request), paced(request)]);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('błąd odczytu odpowiedzi nie wstrzymuje kolejki', async () => {
    const { paced } = setup();
    const request = vi.fn(async () => JSON.parse('<html>'));
    await Promise.allSettled([1, 2, 3, 4].map(() => paced(request)));
    expect(request).toHaveBeenCalledTimes(4);
  });
});
