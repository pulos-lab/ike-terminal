import type { PortfolioHistoryPoint } from 'shared';
import { formatDate, formatPercent } from '@/lib/formatters';
import { MIN_SESSIONS_FOR_FACT, sessionReturns } from '@/lib/day-fact';

/**
 * Po ilu sesjach od poprzedniego szczytu nowy zasługuje na dopisek „pierwszy od …".
 * Szczyt sprzed trzech dni to zwykły dzień w hossie, sprzed miesiąca — powrót.
 */
export const ATH_COMEBACK_SESSIONS = 20;

type HistoryPoint = Pick<PortfolioHistoryPoint, 'date' | 'twrPct'>;

export interface AllTimeHigh {
  /** Dzień, w którym indeks po raz pierwszy stanął na poprzednim szczycie. */
  previousPeakDate: string;
  /** Sesje między poprzednim szczytem a dniem wyniku; 0 = szczyt był w poprzedniej sesji. */
  sessionsSincePeak: number;
  /** Ile sesji z rzędu kończy się nowym szczytem, łącznie z dzisiejszą (≥ 1). */
  streak: number;
  /** Najgłębsze zejście poniżej poprzedniego szczytu po drodze, w % (≤ 0). */
  drawdownPct: number;
  /** Wynik z trwającej sesji — szczyt może się jeszcze rozmyć. */
  provisional: boolean;
  /** Dzień sesji, której dotyczy wynik (YYYY-MM-DD) — do zapisu daty szczytu. */
  sessionDate: string;
}

/**
 * Czy wynik dnia wyniósł portfel na szczyt wszech czasów (ATH).
 *
 * Liczone na indeksie TWR, nie na wartości portfela: wpłata podnosi wartość,
 * ale nie zwrot — inaczej każdy przelew na rachunek „bił rekord". Ta sama baza
 * co obsunięcie kapitału i Max Drawdown.
 *
 * Dzisiejszy poziom = indeks z ostatniego punktu SPRZED dnia sesji × wynik dnia
 * z kursów live. Punkty od dnia sesji wzwyż odpadają (jak w `sessionReturns`):
 * dzisiejszy punkt historii bywa kopią wczorajszego, dopóki nie spłyną zamknięcia.
 *
 * Milczy przy krótkiej historii — w pierwszych tygodniach prawie każdy wzrost
 * jest rekordem, a plakietka co drugi dzień przestaje cokolwiek znaczyć.
 */
export function detectAllTimeHigh(
  history: HistoryPoint[],
  todayPct: number | null | undefined,
  sessionDate: string,
  { provisional = false }: { provisional?: boolean } = {},
): AllTimeHigh | null {
  if (todayPct == null || !Number.isFinite(todayPct) || todayPct <= 0) return null;
  if (sessionReturns(history, sessionDate).length < MIN_SESSIONS_FOR_FACT) return null;

  // Tylko sesje (zmiana indeksu) — weekend powiela poprzednią wartość i nie jest
  // osobnym dniem ani w liczniku sesji, ani w serii szczytów.
  const sessions: Array<{ date: string; index: number }> = [];
  for (const point of history) {
    if (point.date >= sessionDate) break;
    const index = 1 + point.twrPct / 100;
    const last = sessions[sessions.length - 1];
    if (last && last.index === index) continue;
    sessions.push({ date: point.date, index });
  }
  if (sessions.length === 0) return null;

  let peak = -Infinity;
  let peakAt = -1;
  // Czy dana sesja ustanowiła nowy szczyt (dla serii).
  const setHigh: boolean[] = [];
  sessions.forEach((s, i) => {
    setHigh.push(s.index > peak);
    if (s.index > peak) {
      peak = s.index;
      peakAt = i;
    }
  });

  const lastIndex = sessions[sessions.length - 1].index;
  const todayIndex = lastIndex * (1 + todayPct / 100);
  if (!(peak > 0) || todayIndex <= peak) return null;

  let streak = 1;
  // Sesja startowa (pierwszy punkt historii) „bije" -Infinity — nie liczymy jej jako rekordu.
  for (let i = sessions.length - 1; i > 0 && setHigh[i]; i--) streak++;

  let trough = peak;
  for (let i = peakAt + 1; i < sessions.length; i++) trough = Math.min(trough, sessions[i].index);

  return {
    previousPeakDate: sessions[peakAt].date,
    sessionsSincePeak: sessions.length - 1 - peakAt,
    streak,
    drawdownPct: (trough / peak - 1) * 100,
    provisional,
    sessionDate,
  };
}

const MONTH_YEAR = new Intl.DateTimeFormat('pl-PL', {
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const DAY_MONTH = new Intl.DateTimeFormat('pl-PL', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

/**
 * Data poprzedniego szczytu do plakietki: „13 lis" w roku sesji, „mar 2025"
 * dla starszych — w grudniu „od lis 2026" brzmiało jak urzędowy zapis.
 * Daty kalendarzowe formatowane w UTC, żeby strefa nie przesunęła dnia.
 */
function peakWhen(date: string, sessionDate: string): string {
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  return date.slice(0, 4) === sessionDate.slice(0, 4) ? DAY_MONTH.format(d) : MONTH_YEAR.format(d);
}

/**
 * Dopisek przy „ATH" w plakietce: seria, powrót po dłuższej przerwie albo nic.
 * Seria ma pierwszeństwo — wtedy poprzedni szczyt był wczoraj i „pierwszy od"
 * nie ma sensu.
 */
export function athBadgeNote(ath: AllTimeHigh): string | null {
  if (ath.streak >= 2) return `${ath.streak}. sesja z rzędu`;
  if (ath.sessionsSincePeak >= ATH_COMEBACK_SESSIONS) {
    return `pierwszy od ${peakWhen(ath.previousPeakDate, ath.sessionDate)}`;
  }
  return null;
}

/** Zdania do podpowiedzi plakietki — od najważniejszego. */
export function athDetails(ath: AllTimeHigh): string[] {
  const lines = [
    ath.provisional
      ? 'Portfel na razie najwyżej w historii — sesja jeszcze trwa.'
      : 'Portfel najwyżej w historii.',
  ];
  if (ath.streak >= 2) {
    lines.push(`Nowy szczyt ${ath.streak}. sesję z rzędu.`);
  } else {
    const dip =
      ath.drawdownPct < -0.005 ? `, potem obsunięcie do ${formatPercent(ath.drawdownPct)}` : '';
    lines.push(`Poprzedni szczyt: ${formatDate(ath.previousPeakDate)}${dip}.`);
  }
  lines.push('Liczone ze zwrotu (TWR), więc wpłaty nie zawyżają szczytu.');
  return lines;
}
