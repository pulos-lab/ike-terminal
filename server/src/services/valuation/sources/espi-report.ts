/**
 * Raport okresowy spółki z GPW: tabela „Wybrane dane finansowe”, którą spółka wypełnia
 * w systemie ESPI. Kwoty są od początku roku, a obok nich te same z poprzedniego roku,
 * już przeliczone po zmianach w firmie. Serwisy przedrukowują tę samą tabelę, więc czytnik
 * jest jeden, a listy raportów osobne (`money-reports.ts`, `br-reports.ts`).
 *
 * NewConnect składa raporty przez EBI jako same załączniki, więc tabeli tam nie ma.
 * Nie ma jej też część raportów z GPW (PZU za półrocze dał tylko PDF).
 */
import * as cheerio from 'cheerio';

export interface ReportLink {
  url: string;
  /** Ile miesięcy od początku roku obrotowego obejmuje: 3, 6, 9 albo 12. */
  months: number;
  consolidated: boolean;
  /** Dzień publikacji. */
  published: string;
}

/**
 * Rodzaj raportu z tytułu: „QSr 3/2026: …”, „PSr /2026: …”, „SRR /2025: …”. Bez „S” to
 * raport spółki, która nie ma grupy, albo jednostkowy obok skonsolidowanego.
 */
export function reportKind(title: string): Pick<ReportLink, 'months' | 'consolidated'> | null {
  const kind = /^(S?RR?|PSr?|P|QSr?|Q)\s*([1-4])?\s*\/\s*\d{4}(?::|$)/i.exec(title);
  if (!kind) return null;
  const [type, quarter] = [kind[1].toUpperCase(), Number(kind[2])];
  const months = type.startsWith('Q') ? 3 * quarter : type.startsWith('P') ? 6 : 12;
  return months ? { months, consolidated: type.includes('S') } : null;
}

/** Kwota od początku roku i ta sama z poprzedniego roku. */
export interface ReportedPair {
  now: number;
  before: number;
}

export interface FiledReport {
  /** Koniec okresu, jeśli tabela go podaje (raporty półroczne i roczne nie podają). */
  end: string | null;
  /** Mnożnik z nagłówka („w tys.”, „w mln”). Bywa błędny, patrz `filed-reports.ts`. */
  unit: number;
  revenue: ReportedPair | null;
  operatingIncome: ReportedPair | null;
  /** Przypadający akcjonariuszom jednostki dominującej, a gdy tabela nie dzieli — cały. */
  netIncome: ReportedPair | null;
  /** Wliczony w zysk netto zysk ze sprzedanej albo zamykanej części firmy. */
  discontinued: ReportedPair | null;
  /** Na akcję w złotych, rozwodniony, a gdy go nie ma — podstawowy. */
  eps: ReportedPair | null;
  /** Średnia liczba akcji; jednostka dowolna, liczy się tylko zmiana. */
  averageShares: ReportedPair | null;
  /** Kapitał akcjonariuszy jednostki dominującej na koniec okresu. */
  equity: number | null;
  /** Kapitał własny razem, gdy tabela wspomina o innych właścicielach, a ich udziału nie podaje. */
  equityWithMinority: number | null;
}

const PARENT = /jednostki dominującej|akcjonariusz|właściciel/;
const MINORITY = /niekontrol|niesprawuj|mniejszo/;
const PER_SHARE = /na (jedną |1 )?akcj[ęe]/;

const ROWS: Record<
  | 'revenue'
  | 'operatingIncome'
  | 'parentIncome'
  | 'income'
  | 'continuing'
  | 'discontinued'
  | 'eps'
  | 'averageShares',
  (label: string) => boolean
> = {
  revenue: (s) =>
    /^(skonsolidowane )?przychody( netto| operacyjne|$| ogółem| razem| ze? sprzedaży| z działalności operacyjnej| z umów)/.test(
      s,
    ) && !/prowizj|odset|finansow/.test(s),
  operatingIncome: (s) =>
    /^(skonsolidowan\S+ )?(zysk|wynik|strata)\S*( ?[/(]? ?(strata|zysk)\)?)?( netto| brutto)? (operacyjn|(na|z) działalności operacyjnej)/.test(
      s,
    ) && !/ebitda|amortyzac|przed/.test(s),
  parentIncome: (s) =>
    /^(skonsolidowan\S+ )?(zysk|wynik|strata)/.test(s) &&
    PARENT.test(s) &&
    !/całkowit|kontynuowan|zaniechan/.test(s) &&
    !MINORITY.test(s) &&
    !PER_SHARE.test(s),
  income: (s) =>
    /^(skonsolidowan\S+ )?(zysk|wynik|strata)/.test(s) &&
    /netto/.test(s) &&
    !/całkowit|kontynuowan|zaniechan|operacyjn|przed|odsetk|prowizj|inwestycyjn|działalności/.test(
      s,
    ) &&
    !MINORITY.test(s) &&
    !PER_SHARE.test(s),
  continuing: (s) => /^(zysk|wynik|strata)/.test(s) && /kontynuowan/.test(s) && !PER_SHARE.test(s),
  discontinued: (s) => /^(zysk|wynik|strata)/.test(s) && /zaniechan/.test(s) && !PER_SHARE.test(s),
  eps: (s) => PER_SHARE.test(s) && /zysk|strata/.test(s) && !/kontynuowan|zaniechan/.test(s),
  averageShares: (s) => /średni\S* .*(liczba|ilość) akcji/.test(s) && !/zysk/.test(s),
};

const cellNumber = (text: string): number | null => {
  const raw = text.replace(/[\s\u00a0]/g, '').replace(',', '.');
  if (/^[-–—]$/.test(raw)) return 0;
  const inBrackets = /^\((.+)\)$/.exec(raw);
  const value = inBrackets ? `-${inBrackets[1]}` : raw.replace(/^[–—−]/, '-');
  return /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : null;
};

/** `null`, gdy raport nie ma wypełnionej tabeli. */
export function parseReport(html: string): FiledReport | null {
  const $ = cheerio.load(html);
  const text = (el: Parameters<typeof $>[0]) => $(el).text().replace(/\s+/g, ' ').trim();
  // Tabele są zagnieżdżone, więc bierzemy najmniejszą z tym nagłówkiem.
  const table = $('table')
    .toArray()
    .filter((t) => /WYBRANE DANE FINANSOWE/i.test(text(t)) && $(t).find('tr').length > 5)
    .sort((a, b) => text(a).length - text(b).length)[0];
  if (!table) return null;

  const rows: { label: string; values: (number | null)[] }[] = [];
  let unit: number | null = null;
  let end: string | null = null;
  const grid = $(table)
    .find('tr')
    .toArray()
    .map((tr) => $(tr).children('td, th').toArray().map(text));
  // BiznesRadar rozdziela kwoty pustymi kolumnami. Kolumna z samym nagłówkiem zostaje, bo
  // znaczy „brak danych za poprzedni rok” i nie może oddać miejsca kwotom w euro.
  const used = new Set(grid.flatMap((cells) => cells.flatMap((c, i) => (c === '' ? [] : [i]))));
  for (const row of grid) {
    const cells = row.filter((_, i) => used.has(i));
    while (cells[0] === '') cells.shift();
    if (cells.length === 0) continue;
    const line = cells.join(' ');
    const header = /\bw (tys|mln)\b/i.exec(line);
    if (header && !cells.some((c) => cellNumber(c) != null)) {
      unit ??= header[1].toLowerCase() === 'mln' ? 1e6 : 1e3;
    }
    end ??= /okres od \d{4}-\d{2}-\d{2} do (\d{4}-\d{2}-\d{2})/.exec(line)?.[1] ?? null;
    // Kolumny: bieżący i poprzedni rok w złotych, potem to samo w euro.
    const label = cells[0]
      .toLowerCase()
      .replace(/^([ivxlc]+|\d+)[.)]\s*/, '')
      .replace(/^działaln\S* kontyn\S* /, '')
      .replace(/\s*\/\s*/g, '/')
      .replace(/\(\s*(\S+)\s*\)/g, '($1)');
    rows.push({ label, values: cells.slice(1, 3).map(cellNumber) });
  }

  // Dane skonsolidowane stoją przed jednostkowymi, dlatego liczy się pierwsze trafienie.
  const find = (matches: (label: string) => boolean): ReportedPair | null => {
    const values = rows.find((r) => matches(r.label) && r.values[0] != null)?.values;
    return values?.[0] != null && values[1] != null ? { now: values[0], before: values[1] } : null;
  };
  const standalone = rows.findIndex((r, i) => i > 0 && /jednostkow/.test(r.label));
  const group = standalone > 0 ? rows.slice(0, standalone) : rows;
  const parentEquity = find(
    (s) => /^kapitał/.test(s) && PARENT.test(s) && !MINORITY.test(s) && !PER_SHARE.test(s),
  );
  const splitsOwners = group.some((r) => PARENT.test(r.label) || MINORITY.test(r.label));
  const totalEquity = find((s) => /^kapitał\S* własn\S*( razem| ogółem)?$/.test(s));

  const discontinued = find(ROWS.discontinued);
  const report: FiledReport = {
    end,
    unit: unit ?? 1e3,
    revenue: find(ROWS.revenue),
    operatingIncome: find(ROWS.operatingIncome),
    netIncome:
      find(ROWS.parentIncome) ??
      find(ROWS.income) ??
      // Kto nie ma działalności zaniechanej, nazywa tak cały zysk netto.
      (discontinued ? null : find(ROWS.continuing)),
    discontinued,
    eps: find((s) => ROWS.eps(s) && /rozwodnion/.test(s)) ?? find(ROWS.eps),
    averageShares: find(ROWS.averageShares),
    equity: (parentEquity ?? (splitsOwners ? null : totalEquity))?.now ?? null,
    equityWithMinority: !parentEquity && splitsOwners ? (totalEquity?.now ?? null) : null,
  };
  return report.revenue || report.netIncome ? report : null;
}
