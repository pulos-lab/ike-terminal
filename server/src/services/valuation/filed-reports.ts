/**
 * Bieżące wartości spółki z GPW z jej raportów okresowych (`sources/espi-report.ts`).
 *
 * Raport podaje kwoty od początku roku, więc kwartał to różnica dwóch raportów, a
 * ostatnie 4 kwartały = ostatni rok + od początku roku − ten sam okres rok temu.
 * Każda kwota potrzebuje świadka w BiznesRadarze albo Yahoo: jednostkę w nagłówku
 * wpisuje człowiek (LPP podaje miliony z podpisem „w tys.”), a wiersz o podobnej
 * nazwie bywa czymś innym.
 */
import type { BrCompany } from './sources/biznesradar.js';
import type { FiledReport, ReportedPair, ReportLink } from './sources/espi-report.js';
import type { QuarterPair, SecCurrent } from './sources/sec.js';
import { daysBetween, monthEnd, samePeriodEnd, type DatedValue } from './sources/source-result.js';

export type ReportSite = 'Money.pl' | 'BiznesRadar';

export interface FiledCurrent extends SecCurrent {
  source: 'SEC' | 'ESPI';
  /** Serwis, z którego pochodzi treść raportu ESPI. */
  via?: ReportSite;
  /** Zysk z działalności zaniechanej w ostatnich 4 kwartałach, jeśli dało się go policzyć. */
  discontinued?: number | null;
}

export interface DatedReport extends FiledReport {
  end: string;
  months: number;
}

/** Tyle może różnić się ta sama kwota w dwóch źródłach. */
const SAME = 0.01;
/** Od tej różnicy spółka przeliczyła poprzedni rok (np. sprzedała część firmy). */
const RESTATED = 0.005;

const near = (a: number, b: number, tolerance: number) =>
  b !== 0 ? Math.abs(a / b - 1) <= tolerance : a === 0;

const addMonths = (end: string, months: number): string => {
  const [year, month] = end.split('-').map(Number);
  const total = year * 12 + month - 1 + months;
  return monthEnd(Math.floor(total / 12), (total % 12) + 1);
};

/** Koniec okresu raportu: ostatni taki dzień roku obrotowego przed publikacją. */
export function reportEnd(link: ReportLink, yearEnd: string): string {
  let end = addMonths(yearEnd, link.months - 12);
  while (addMonths(end, 12) < link.published) end = addMonths(end, 12);
  while (end >= link.published) end = addMonths(end, -12);
  return end;
}

/**
 * Najnowszy raport i poprzedni z tego samego roku, potrzebny do wyliczenia kwartału.
 * `year` = ostatni raport roczny przed nimi. Korekta jest nowszym wpisem, więc wygrywa.
 */
export function pickReports(links: ReportLink[], yearEnd: string) {
  const dated = links.map((link) => ({ link, end: reportEnd(link, yearEnd) }));
  const newestEnd = dated.reduce((max, r) => (r.end > max ? r.end : max), '');
  const at = (end: string) => {
    const same = dated.filter((r) => r.end === end);
    return same.find((r) => r.link.consolidated) ?? same[0] ?? null;
  };
  const newest = at(newestEnd);
  if (!newest) return null;
  const { months } = newest.link;
  return {
    newest,
    previous: months > 3 ? at(addMonths(newestEnd, -3)) : null,
    year: months < 12 ? at(addMonths(newestEnd, -months)) : null,
  };
}

/** Kwartały, z którymi porównujemy raport. */
export interface Witness {
  annual: Pick<BrCompany['annual'][number], 'end' | Field>[];
  revenue: DatedValue[];
  operatingIncome: DatedValue[];
  netIncome: DatedValue[];
  equity: DatedValue | null;
}
type Field = 'revenue' | 'operatingIncome' | 'netIncome';

/** Suma kwartałów od początku roku; `null`, gdy któregoś brakuje. */
function yearToDate(rows: DatedValue[], end: string, months: number): number | null {
  let sum = 0;
  for (let back = 0; back < months; back += 3) {
    const row = rows.find((r) => samePeriodEnd(r.end, addMonths(end, -back)));
    if (!row) return null;
    sum += row.value;
  }
  return sum;
}

/** Raport w pełnych złotych; `null`, gdy żadna kwota nie ma potwierdzenia. */
function inZloty(report: DatedReport, witness: Witness): DatedReport | null {
  const scales = [report.unit, 1e3, 1e6, 1];
  for (const field of ['revenue', 'netIncome', 'operatingIncome'] as const) {
    const pair = report[field];
    const known = yearToDate(witness[field], report.end, report.months);
    const knownBefore = yearToDate(witness[field], addMonths(report.end, -12), report.months);
    const scale =
      pair &&
      scales.find(
        (s) =>
          (known != null && near(pair.now * s, known, SAME)) ||
          (knownBefore != null && near(pair.before * s, knownBefore, SAME)),
      );
    if (!scale) continue;
    const times = (p: ReportedPair | null) => p && { now: p.now * scale, before: p.before * scale };
    return {
      ...report,
      unit: 1,
      revenue: times(report.revenue),
      operatingIncome: times(report.operatingIncome),
      netIncome: times(report.netIncome),
      discontinued: times(report.discontinued),
      equity: report.equity == null ? null : report.equity * scale,
      equityWithMinority:
        report.equityWithMinority == null ? null : report.equityWithMinority * scale,
    };
  }
  return null;
}

/** Poprzedni rok w tym raporcie różni się od pierwotnego, więc trzeba sprawdzić raport roczny. */
export function needsYearReport(newest: DatedReport, witness: Witness): boolean {
  const report = inZloty(newest, witness);
  return (
    report != null &&
    report.months < 12 &&
    (['revenue', 'operatingIncome', 'netIncome'] as const).some((field) => {
      const original = yearToDate(witness[field], addMonths(report.end, -12), report.months);
      return original != null && report[field] && !near(report[field].before, original, RESTATED);
    })
  );
}

export function currentFromReports(input: {
  via?: ReportSite;
  newest: DatedReport;
  previous: DatedReport | null;
  /** Ostatni raport roczny; potrzebny tylko, gdy spółka przeliczyła poprzedni rok. */
  year: DatedReport | null;
  witness: Witness;
}): FiledCurrent | null {
  const { witness } = input;
  const newest = inZloty(input.newest, witness);
  if (!newest) return null;
  const previous = input.previous && inZloty(input.previous, witness);
  const year = input.year && inZloty(input.year, witness);

  /** Ta sama pozycja co u świadka: zgadza się bieżący okres albo ten sprzed roku. */
  const confirmed = (report: DatedReport, field: Field): boolean => {
    const pair = report[field];
    const known = yearToDate(witness[field], report.end, report.months);
    const before = originalBefore(report, field);
    return (
      pair != null &&
      ((known != null && near(pair.now, known, SAME)) ||
        (before != null && near(pair.before, before, SAME)))
    );
  };
  /** Poprzedni rok w wersji, w jakiej spółka podała go po raz pierwszy. */
  function originalBefore(report: DatedReport, field: Field): number | null {
    return yearToDate(witness[field], addMonths(report.end, -12), report.months);
  }
  const restated = (report: DatedReport, field: Field): boolean | null => {
    const original = originalBefore(report, field);
    return original == null || !report[field]
      ? null
      : !near(report[field].before, original, RESTATED);
  };

  const lastFourQuarters = (field: Field): number | null => {
    if (!confirmed(newest, field)) return null;
    const pair = newest[field]!;
    if (newest.months === 12) return pair.now;
    const yearEnd = addMonths(newest.end, -newest.months);
    const lastYear = witness.annual.find((y) => samePeriodEnd(y.end, yearEnd))?.[field];
    const original = originalBefore(newest, field);
    if (lastYear == null) return null;
    if (original == null) {
      // Yahoo ma tylko 5 kwartałów, więc wersji poprzedniego roku nie porównamy. Wystarczy,
      // że suma czterech ostatnich wychodzi ta sama.
      const sum = lastYear + pair.now - pair.before;
      const known = yearToDate(witness[field], newest.end, 12);
      return known != null && near(sum, known, SAME) ? sum : null;
    }
    if (!restated(newest, field)) return lastYear + pair.now - original;
    // Spółka przeliczyła poprzedni rok. Raport roczny mógł powstać przed tą zmianą albo
    // już po niej, a odejmować trzeba kwotę z tej samej wersji co rok.
    const yearRestated = year && restated(year, field);
    if (yearRestated == null) return null;
    return lastYear + pair.now - (yearRestated ? pair.before : original);
  };

  const quarter = (field: Field): QuarterPair | null => {
    if (!confirmed(newest, field)) return null;
    const pair = newest[field]!;
    if (newest.months === 3) return { value: pair.now, yearAgo: pair.before };
    const earlier = previous?.[field];
    if (!previous || !earlier || !confirmed(previous, field)) return null;
    // Zmiana między raportami: różnica nie byłaby kwartałem, tylko kwartałem i korektą.
    const found = { value: pair.now - earlier.now, yearAgo: pair.before - earlier.before };
    const [a, b] = [restated(newest, field), restated(previous, field)];
    if (a != null && b != null) return a === b ? found : null;
    const known = yearToDate(witness[field], addMonths(newest.end, -12), 3);
    return known != null && near(found.yearAgo, known, SAME) ? found : null;
  };

  const [sold, soldInYear] = [newest.discontinued, year?.discontinued];
  const discontinued =
    newest.months === 12
      ? sold?.now
      : sold && soldInYear
        ? soldInYear.now + sold.now - sold.before
        : null;
  const total = newest.equityWithMinority;
  const sameEquity =
    total != null &&
    witness.equity != null &&
    samePeriodEnd(witness.equity.end, newest.end) &&
    near(total, witness.equity.value, SAME);
  const netQuarter = quarter('netIncome');
  const shareChange = averageShareChange(newest);
  return {
    source: 'ESPI',
    ...(input.via ? { via: input.via } : {}),
    end: newest.end,
    revenue: lastFourQuarters('revenue'),
    grossProfit: null,
    operatingIncome: lastFourQuarters('operatingIncome'),
    netIncome: lastFourQuarters('netIncome'),
    discontinued: discontinued ?? null,
    freeCashFlow: null,
    equity: newest.equity ?? (sameEquity ? total : null),
    equityYearAgo: null,
    currentRatio: null,
    quarter: {
      revenue: quarter('revenue'),
      eps:
        netQuarter && shareChange != null
          ? { value: netQuarter.value, yearAgo: netQuarter.yearAgo * shareChange }
          : null,
    },
  };
}

/**
 * Ile razy więcej akcji jest teraz niż rok temu. Zysk kwartału na akcję policzony
 * z różnicy dwóch zaokrąglonych EPS byłby za mało dokładny.
 */
function averageShareChange({ averageShares, netIncome, eps }: DatedReport): number | null {
  if (averageShares && averageShares.now > 0 && averageShares.before > 0) {
    return averageShares.now / averageShares.before;
  }
  // Mały EPS jest zaokrąglony za mocno, żeby odczytać z niego liczbę akcji.
  if (!eps || !netIncome || Math.min(Math.abs(eps.now), Math.abs(eps.before)) < 0.5) return null;
  const change = netIncome.now / eps.now / (netIncome.before / eps.before);
  if (!(change > 0)) return null;
  return near(change, 1, 0.015) ? 1 : change;
}

/** Czy raporty na liście są już nie starsze niż najnowszy znany kwartał. */
export const coversQuarter = (end: string, newestQuarter: string | null): boolean =>
  !newestQuarter || daysBetween(end, newestQuarter) <= 10;
