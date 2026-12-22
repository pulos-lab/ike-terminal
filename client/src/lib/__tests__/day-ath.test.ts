import { describe, it, expect } from 'vitest';
import { athBadgeNote, athDetails, detectAllTimeHigh } from '../day-ath';

/** Historia z dziennych stóp zwrotu w % (0 = dzień bez sesji), od 2025-01-01. */
function historyFrom(returnsPct: number[]) {
  let index = 1;
  const start = Date.parse('2025-01-01T00:00:00Z');
  const points = [{ date: '2024-12-31', twrPct: 0 }];
  returnsPct.forEach((r, i) => {
    index *= 1 + r / 100;
    points.push({
      date: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
      twrPct: (index - 1) * 100,
    });
  });
  return points;
}

/** n sesji naprzemiennie +1% / −1% — indeks stoi prawie w miejscu, bez nowych szczytów. */
function chop(n: number): number[] {
  return Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 1 : -1));
}

const FAR = '2099-01-01';

describe('detectAllTimeHigh', () => {
  it('milczy przy krótkiej historii, spadku, zerze i braku wyniku', () => {
    expect(detectAllTimeHigh(historyFrom(chop(40)), 5, FAR)).toBeNull();
    const long = historyFrom(chop(100));
    expect(detectAllTimeHigh(long, -1, FAR)).toBeNull();
    expect(detectAllTimeHigh(long, 0, FAR)).toBeNull();
    expect(detectAllTimeHigh(long, null, FAR)).toBeNull();
  });

  it('wzrost poniżej dawnego szczytu nie jest ATH', () => {
    // Szczyt +1% na pierwszej sesji, potem −20% i odbicie, które nie sięga szczytu.
    const h = historyFrom([1, -20, ...chop(80)]);
    expect(detectAllTimeHigh(h, 5, FAR)).toBeNull();
  });

  it('powrót na szczyt po obsunięciu: data szczytu, liczba sesji i głębokość dołka', () => {
    const h = historyFrom([1, -20, ...chop(80)]);
    const ath = detectAllTimeHigh(h, 30, FAR);
    expect(ath).not.toBeNull();
    expect(ath!.previousPeakDate).toBe('2025-01-01');
    expect(ath!.sessionsSincePeak).toBe(81);
    expect(ath!.streak).toBe(1);
    // Dołek ok. −20% poniżej szczytu (chop dokłada ±1% wokół tego poziomu).
    expect(ath!.drawdownPct).toBeLessThan(-19.9);
    expect(ath!.drawdownPct).toBeGreaterThan(-21);
    expect(athBadgeNote(ath!)).toBe('pierwszy od sty 2025');
  });

  it('szczyt z roku sesji: dzień i miesiąc zamiast miesiąca i roku', () => {
    const h = historyFrom([1, -20, ...chop(80)]);
    const ath = detectAllTimeHigh(h, 30, '2025-12-01');
    expect(athBadgeNote(ath!)).toBe('pierwszy od 1 sty');
  });

  it('seria: szczyt także w poprzednich sesjach', () => {
    const h = historyFrom([...chop(80), 2, 2, 2]);
    const ath = detectAllTimeHigh(h, 1, FAR);
    expect(ath).toMatchObject({ streak: 4, sessionsSincePeak: 0 });
    expect(athBadgeNote(ath!)).toBe('4. sesja z rzędu');
    expect(athDetails(ath!)[1]).toBe('Nowy szczyt 4. sesję z rzędu.');
  });

  it('weekend (powielony punkt) nie przerywa serii ani nie jest sesją', () => {
    const h = historyFrom([...chop(80), 2, 0, 0, 2]);
    const ath = detectAllTimeHigh(h, 1, FAR);
    expect(ath).toMatchObject({ streak: 3, sessionsSincePeak: 0 });
  });

  it('szczyt sprzed kilku sesji — bez dopisku w plakietce', () => {
    const h = historyFrom([...chop(80), 3, -1, 0.5]);
    const ath = detectAllTimeHigh(h, 2, FAR);
    expect(ath).toMatchObject({ streak: 1, sessionsSincePeak: 2 });
    expect(athBadgeNote(ath!)).toBeNull();
  });

  it('ignoruje punkty od dnia sesji — dzisiejszy bywa kopią wczorajszego', () => {
    const h = historyFrom([1, -20, ...chop(80), 40]);
    const sessionDate = h[h.length - 1].date;
    // Bez odcięcia punkt +40% byłby „szczytem" i dzisiejsze +30% by go nie pobiło.
    expect(detectAllTimeHigh(h, 30, sessionDate)).not.toBeNull();
  });

  it('w trakcie sesji podpowiedź mówi „na razie"', () => {
    const h = historyFrom([...chop(80), 2]);
    const ath = detectAllTimeHigh(h, 1, FAR, { provisional: true });
    expect(athDetails(ath!)[0]).toMatch(/na razie/);
  });

  it('podpowiedź po powrocie wymienia poprzedni szczyt i obsunięcie', () => {
    const h = historyFrom([1, -20, ...chop(80)]);
    const lines = athDetails(detectAllTimeHigh(h, 30, FAR)!);
    expect(lines[1]).toMatch(/^Poprzedni szczyt: 01\.01\.2025, potem obsunięcie do −\d+,\d+%\.$/);
  });
});
