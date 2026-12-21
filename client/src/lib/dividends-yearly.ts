/**
 * Grupowanie dywidend per okres (rok/miesiąc) — do wykresu słupkowego.
 *
 * Wysokość słupka to suma W ZŁOTÓWKACH po kursie z dnia wypłaty (`amountPln`
 * anotowane przez backend — ta sama konwencja co kafel „Suma dywidend"). Słupek
 * jest dalej stakowany per WALUTA POCHODZENIA, żeby było widać, ile przyszło
 * z USD/EUR, ale wszystkie segmenty są w PLN — jedna oś, jedna jednostka.
 *
 * Wypłaty bez kursu (`amountPln == null`) NIE wchodzą do słupka (surowe 6,35 USD
 * dodane do złotówek to fałszywa suma); okres dostaje `approx = true`, a kwota
 * w oryginalnej walucie trafia do `unconverted` — tooltip pokazuje ją z dopiskiem.
 * Tak samo jak kafle: suma bez brakujących kursów, oznaczona „≈".
 */

export interface DividendLike {
  date: string;
  amount: number;
  currency: string;
  /** Równowartość PLN z dnia wypłaty; null/brak = brak kursu FX. */
  amountPln?: number | null;
}

export interface DividendChartRow {
  /** Klucz okresu: '2024' albo '2024-03'. */
  year: string;
  /** Segmenty słupka w PLN, per waluta pochodzenia (tylko wypłaty z kursem). */
  pln: Record<string, number>;
  /** Te same wypłaty w walucie oryginalnej (do tooltipa „≈ 25,40 zł (6,35 USD)"). */
  original: Record<string, number>;
  /** Wypłaty bez kursu — w walucie oryginalnej, poza wysokością słupka. */
  unconverted: Record<string, number>;
  /** Suma słupka w PLN (= suma `pln`). */
  totalPln: number;
  /** true, gdy w okresie jest choć jedna wypłata bez kursu — suma zaniżona. */
  approx: boolean;
}

export interface DividendsChartData {
  rows: DividendChartRow[];
  /**
   * Serie wykresu: waluty z choć jedną przeliczoną wypłatą — PLN pierwsza, reszta
   * alfabetycznie. Waluta wyłącznie bez kursu nie ma segmentu, więc nie trafia do legendy.
   */
  currencies: string[];
}

function emptyRow(year: string): DividendChartRow {
  return { year, pln: {}, original: {}, unconverted: {}, totalPln: 0, approx: false };
}

function add(map: Record<string, number>, key: string, value: number) {
  map[key] = (map[key] ?? 0) + value;
}

/** Kwota w PLN albo null, gdy nie da się jej rzetelnie wyznaczyć. */
function toPln(d: DividendLike, currency: string): number | null {
  if (d.amountPln != null) return d.amountPln;
  // Złotówki nie potrzebują kursu — brak anotacji (np. starsze odpowiedzi) nie jest brakiem danych.
  return currency === 'PLN' ? d.amount : null;
}

/** Wspólny rdzeń: grupowanie po dowolnym kluczu okresu (sortowalnym leksykograficznie). */
function groupByPeriod(
  dividends: DividendLike[],
  periodKey: (date: string) => string,
): DividendsChartData {
  const periodMap = new Map<string, DividendChartRow>();
  const currencySet = new Set<string>();

  for (const d of dividends) {
    const period = periodKey(d.date);
    const currency = d.currency || 'PLN';
    const row = periodMap.get(period) ?? emptyRow(period);
    const pln = toPln(d, currency);
    if (pln == null) {
      add(row.unconverted, currency, d.amount);
      row.approx = true;
    } else {
      currencySet.add(currency);
      add(row.pln, currency, pln);
      add(row.original, currency, d.amount);
      row.totalPln += pln;
    }
    periodMap.set(period, row);
  }

  const currencies = Array.from(currencySet).sort((a, b) => {
    if (a === 'PLN') return -1;
    if (b === 'PLN') return 1;
    return a.localeCompare(b);
  });

  const rows = Array.from(periodMap.values()).sort((a, b) => a.year.localeCompare(b.year));
  for (const row of rows) row.totalPln = Math.round(row.totalPln * 100) / 100;

  return { rows, currencies };
}

export function groupDividendsByYearAndCurrency(dividends: DividendLike[]): DividendsChartData {
  return groupByPeriod(dividends, (date) => new Date(date).getFullYear().toString());
}

/**
 * Miesięczne grupowanie ("YYYY-MM") — dla portfeli bez pełnej historii rocznej
 * (wykres roczny z jednym słupkiem nic nie mówi) i do oglądania sezonowości wypłat.
 *
 * Klucz bierzemy ze STRINGA daty, nie przez `new Date()` — data domenowa jest
 * kalendarzowa, a parsowanie 'YYYY-MM-DD' jako UTC cofa miesiąc w strefach na
 * zachód od UTC (ta sama pułapka co w formatterach dat).
 *
 * Miesiące bez wypłat dostają puste słupki — inaczej oś czasu ściskałaby się
 * i ukrywała sezonowość (na GPW wypłaty kumulują się latem).
 */
export function groupDividendsByMonthAndCurrency(dividends: DividendLike[]): DividendsChartData {
  const grouped = groupByPeriod(dividends, (date) => date.slice(0, 7));
  if (grouped.rows.length < 2) return grouped;

  const filled: DividendChartRow[] = [];
  const last = grouped.rows[grouped.rows.length - 1].year;
  const byPeriod = new Map(grouped.rows.map((r) => [r.year, r]));

  let [y, m] = grouped.rows[0].year.split('-').map(Number);
  for (let key = grouped.rows[0].year; key <= last; ) {
    filled.push(byPeriod.get(key) ?? emptyRow(key));
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    key = `${y}-${String(m).padStart(2, '0')}`;
  }

  return { rows: filled, currencies: grouped.currencies };
}
