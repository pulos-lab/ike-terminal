import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { untilQuoteRefresh } from '../quote-refresh';

beforeEach(() => vi.useFakeTimers({ now: Date.parse('2026-01-05T15:00:00Z') }));
afterEach(() => vi.useRealTimers());

it('czeka do terminu z serwera, ale nigdy krócej niż minutę', () => {
  expect(untilQuoteRefresh('2026-01-05T15:15:00Z', false)).toBe(15 * 60_000);
  expect(untilQuoteRefresh('2026-01-05T14:00:00Z', false)).toBe(60_000);
});

it('bez terminu bierze wartość zapasową', () => {
  expect(untilQuoteRefresh(undefined, false)).toBe(false);
  expect(untilQuoteRefresh('?', 5)).toBe(5);
});
