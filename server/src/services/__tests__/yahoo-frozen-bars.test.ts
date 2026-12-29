import { describe, it, expect } from 'vitest';
import {
  closesFromSecondSource,
  isIdleBar,
  splitFrozenBars,
  type YahooDailyBar,
} from '../yahoo-frozen-bars.js';

const bar = (date: string, close: number, idle = false): YahooDailyBar => ({ date, close, idle });

describe('isIdleBar', () => {
  it('bez obrotu i bez ruchu', () => {
    expect(isIdleBar(73.68, 73.68, 73.68, 73.68, 0)).toBe(true);
  });

  it('sesja po jednej cenie, ale z obrotem, to notowanie', () => {
    expect(isIdleBar(20.4, 20.4, 20.4, 20.4, 164)).toBe(false);
  });

  it('ruch bez wolumenu (pary walutowe, indeksy) to notowanie', () => {
    expect(isIdleBar(3.61, 3.6, 3.62, 3.59, 0)).toBe(false);
  });

  it('brak pól w odpowiedzi niczego nie dowodzi', () => {
    expect(isIdleBar(100, undefined, undefined, undefined, undefined)).toBe(false);
    expect(isIdleBar(100, 100, 100, 100, null)).toBe(false);
  });
});

describe('splitFrozenBars', () => {
  it('odcina powtórzony kurs, zostawia sesje przed i po', () => {
    const { real, frozen } = splitFrozenBars([
      bar('2026-10-02', 69.82),
      bar('2026-10-05', 69.82, true),
      bar('2026-10-06', 69.82, true),
      bar('2026-10-07', 71.5),
    ]);
    expect(real.map((r) => r.date)).toEqual(['2026-10-02', '2026-10-07']);
    expect(frozen.map((r) => r.date)).toEqual(['2026-10-05', '2026-10-06']);
  });

  it('słupek bez obrotu, ale z NOWYM kursem, zostaje (np. wycena funduszu)', () => {
    const { frozen } = splitFrozenBars([bar('2026-10-02', 100), bar('2026-10-05', 100.2, true)]);
    expect(frozen).toEqual([]);
  });

  it('pierwszy słupek bez śladu handlu jest zamrożony — nie ma go z czym porównać', () => {
    const { real, frozen } = splitFrozenBars([bar('2026-12-23', 73.68, true)]);
    expect(real).toEqual([]);
    expect(frozen).toHaveLength(1);
  });

  it('dwa słupki jednej sesji: prawdziwy wygrywa', () => {
    const { real, frozen } = splitFrozenBars([bar('2026-10-02', 50), bar('2026-10-02', 50, true)]);
    expect(real).toEqual([{ date: '2026-10-02', close: 50 }]);
    expect(frozen).toEqual([]);
  });
});

describe('closesFromSecondSource', () => {
  const days = (from: number, to: number, close: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => ({
      date: `2026-09-${String(from + i).padStart(2, '0')}`,
      close,
    }));

  it('bierze zamknięcie, gdy sąsiednie sesje się zgadzają', () => {
    const other = [...days(1, 9, 50), { date: '2026-09-10', close: 55 }, ...days(11, 15, 56)];
    const own = [...days(1, 9, 50.01), ...days(11, 15, 56)];
    expect(closesFromSecondSource(['2026-09-10'], own, other)).toEqual([
      { date: '2026-09-10', close: 55 },
    ]);
  });

  it('inna skala wokół luki (split) → nic, mimo zgodności w pozostałych sesjach', () => {
    // Do 12.09 drugie źródło ma kurs 10× wyższy; zgodnych sesji jest więcej (13–28).
    const other = [...days(1, 12, 500), ...days(13, 28, 50)];
    const own = [...days(1, 4, 50), ...days(6, 28, 50)];
    expect(closesFromSecondSource(['2026-09-05'], own, other)).toEqual([]);
  });

  it('jeden rozjazd w sąsiedztwie jest dopuszczalny, dwa już nie', () => {
    const other = days(1, 6, 50);
    const own = days(1, 5, 50);
    own[4].close = 51;
    expect(closesFromSecondSource(['2026-09-06'], own, other)).toHaveLength(1);
    own[3].close = 51;
    expect(closesFromSecondSource(['2026-09-06'], own, other)).toEqual([]);
  });

  it('mniej niż trzy wspólne sesje to za mało', () => {
    expect(closesFromSecondSource(['2026-09-03'], days(1, 2, 50), days(1, 3, 50))).toEqual([]);
  });

  it('dzień, którego drugie źródło nie notuje, zostaje bez zamknięcia', () => {
    expect(closesFromSecondSource(['2026-09-20'], days(1, 9, 50), days(1, 9, 50))).toEqual([]);
  });
});
