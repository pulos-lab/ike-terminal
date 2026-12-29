/**
 * Zamrożone słupki Yahoo: sesja, której Yahoo nie ma, a oddaje ją jako kopię
 * ostatniego zamknięcia.
 *
 * Zmierzone 2026-12-28 na v8 chart (34 spółki GPW, 14 papierów zagranicznych):
 * - `PZU.WA` ma 73,68 na każdej sesji od 2026-10-14 do 2026-12-23, choć 23.12
 *   zamknęło się po 67,56; cała sprawdzona GPW ma tak 5 i 6 października 2026;
 * - święta GPW z 2020 r. (6.01, Wielki Piątek, 1.05, 11.11) też mają słupki,
 *   chociaż sesji nie było;
 * - zdarza się poza GPW (Xetra: 4–6 grudnia 2023).
 *
 * Podpis: open = high = low = close, cena równa poprzedniemu zamknięciu
 * i WOLUMEN 0. Sam brak ruchu nie wystarcza — mała spółka miewa prawdziwe sesje
 * po jednej cenie (Aplisens: 118 takich z obrotem od 2020 r.).
 */

export interface DailyClose {
  date: string;
  close: number;
}

export interface YahooDailyBar extends DailyClose {
  /** Bez obrotu i bez ruchu w obrębie dnia. */
  idle: boolean;
}

/** Czy słupek nie niesie śladu handlu. Brak któregoś pola = nie wiemy = nie. */
export function isIdleBar(
  close: number,
  open: number | null | undefined,
  high: number | null | undefined,
  low: number | null | undefined,
  volume: number | null | undefined,
): boolean {
  return volume === 0 && open === close && high === close && low === close;
}

/**
 * Rozdziela serię (rosnąco po dacie) na notowania i zamrożone kopie.
 *
 * Pierwszy słupek bez śladu handlu nie ma się z czym porównać, więc też trafia
 * do `frozen`: przy dociąganiu ogona jest nim ostatnia znana data i potraktowany
 * jak notowanie nadpisałby zamknięcie uzupełnione z drugiego źródła.
 */
export function splitFrozenBars(bars: YahooDailyBar[]): {
  real: DailyClose[];
  frozen: DailyClose[];
} {
  const real: DailyClose[] = [];
  const frozen: DailyClose[] = [];
  bars.forEach(({ date, close, idle }, i) => {
    const repeats = i === 0 || close === bars[i - 1].close;
    (idle && repeats ? frozen : real).push({ date, close });
  });
  // Yahoo bywa z dwoma słupkami tej samej sesji — wystarczy, że jeden jest prawdziwy.
  const realDates = new Set(real.map((r) => r.date));
  return { real, frozen: frozen.filter((f) => !realDates.has(f.date)) };
}

/** Tyle najbliższych wspólnych sesji sprawdzamy po każdej stronie luki. */
export const ANCHORS_PER_SIDE = 5;
const MIN_SHARED = 3;
/** Rozjazd zamknięć uznawany za zgodność (zmierzone maksimum na GPW: 0,5%). */
const AGREEMENT = 0.01;

/**
 * Zamknięcia dla `missing` z drugiego źródła, o ile zgadza się ono z naszą serią
 * w sesjach wokół danego dnia. Sprawdzamy LOKALNIE, bo źródła różnie korygują
 * historię o splity i prawa poboru: zgodność z ostatniego miesiąca nie dowodzi
 * skali sprzed kilku lat.
 *
 * @param own nasza seria bez dni z `missing`, rosnąco po dacie
 */
export function closesFromSecondSource(
  missing: string[],
  own: DailyClose[],
  other: DailyClose[],
): DailyClose[] {
  const otherCloses = new Map(other.map((r) => [r.date, r.close]));
  const shared = own.filter((r) => otherCloses.has(r.date));
  return missing.flatMap((date) => {
    const close = otherCloses.get(date);
    if (close === undefined) return []; // nie było sesji albo obrotu
    const nearby = [
      ...shared.filter((r) => r.date < date).slice(-ANCHORS_PER_SIDE),
      ...shared.filter((r) => r.date > date).slice(0, ANCHORS_PER_SIDE),
    ];
    const off = nearby.filter(
      (r) => Math.abs(otherCloses.get(r.date)! / r.close - 1) > AGREEMENT,
    ).length;
    return nearby.length >= MIN_SHARED && off <= 1 ? [{ date, close }] : [];
  });
}
