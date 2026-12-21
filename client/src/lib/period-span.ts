const SPAN_MONTH = new Intl.DateTimeFormat('pl-PL', { month: 'short', year: 'numeric' });

/**
 * „lut 2021 – gru 2026" — zakres dat, z którego liczą się statystyki.
 * Z dat SERII, nie z presetu: „ALL" i własny zakres dają wtedy realny początek
 * danych, a nie umowną etykietę. Przyjmuje punkty jednego portfela albo serie
 * porównania (wtedy skrajne daty ze wszystkich).
 */
export function periodSpanLabel(
  input:
    | ReadonlyArray<{ date: string }>
    | ReadonlyArray<{ points: ReadonlyArray<{ date: string }> }>,
): string {
  const dates: string[] = [];
  for (const item of input) {
    if ('points' in item) {
      if (item.points.length)
        dates.push(item.points[0].date, item.points[item.points.length - 1].date);
    } else {
      dates.push(item.date);
    }
  }
  if (dates.length === 0) return '';
  dates.sort();
  const fmt = (d: string) => SPAN_MONTH.format(new Date(`${d}T12:00:00Z`)).replace(/\.$/, '');
  const from = fmt(dates[0]);
  const to = fmt(dates[dates.length - 1]);
  return from === to ? from : `${from} – ${to}`;
}
