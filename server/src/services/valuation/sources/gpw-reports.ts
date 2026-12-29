/**
 * Raporty analityczne z Giełdowego Programu Wsparcia Pokrycia Analitycznego: lista
 * na gpw.pl i tabele prognoz z PDF-ów. Pisze je 11 domów maklerskich, każdy w swoim
 * układzie, więc szukamy tabeli po nagłówku z latami, a nie po miejscu w dokumencie.
 * Czy liczby są dobre, sprawdza dopiero `broker-forecast.ts`.
 */
import * as cheerio from 'cheerio';
import { detectEarningsSourceBlock, getGpwGuard } from '../../earnings/earnings-guards.js';
import type { SourceGuard } from '../../source-guard.js';
import { createPacer } from '../pacer.js';
import { readPdfLines, type PdfItem, type PdfLine } from './pdf-lines.js';
import type { SourceResult } from './source-result.js';

const BASE = 'https://www.gpw.pl';
// GPW zrywa połączenia klientów udających przeglądarkę, a zwykłe przepuszcza.
const USER_AGENT = 'ResearchReader/1.0';
const FETCH_TIMEOUT_MS = 20_000;
const MAX_PDF_BYTES = 15e6;
const MAX_PAGES = 20;
const ROWS_BELOW_HEADER = 45;
const paced = createPacer(1000);

export interface AnalystReport {
  date: string;
  broker: string;
  url: string;
}

/** Najnowszy pełny raport każdej spółki, kluczem jest ticker z GPW. */
export function parseAnalystReports(html: string): Record<string, AnalystReport> {
  const $ = cheerio.load(`<table>${html}</table>`);
  const out: Record<string, AnalystReport> = {};
  for (const tr of $('tr').toArray()) {
    const cells = $(tr)
      .find('td')
      .toArray()
      .map((td) => $(td).text().replace(/\s+/g, ' ').trim());
    const href = $(tr).find('a').attr('href') ?? '';
    const [date, ticker] = cells;
    if (!/^20\d{2}-\d{2}-\d{2}$/.test(date) || !ticker || !/^\/pub\/pwpa\/.+\.pdf$/.test(href)) {
      continue;
    }
    if (out[ticker] && out[ticker].date >= date) continue;
    out[ticker] = {
      date,
      broker: cells.at(-1)!,
      url: new URL(href, BASE).href,
    };
  }
  return out;
}

export interface ForecastTable {
  /** `year` = rok kalendarzowy, w którym kończy się rok obrotowy (2026/27 to 2027). */
  columns: { year: number; forecast: boolean }[];
  rows: {
    kind: 'revenue' | 'netIncome';
    values: (number | null)[];
    /** Do ilu zaokrąglono liczby w wierszu: 0,1 przy „37,2”, 1 przy „325”. */
    step: number;
  }[];
}

const YEAR = /^(20\d{2})(?:\/(\d{2}))?\s?([PEF])?$/i;
const ROWS: [ForecastTable['rows'][number]['kind'], RegExp, RegExp][] = [
  [
    'revenue',
    /^(skonsolidowane )?(przychody|sprzedaż|revenues?\b|sales\b)/i,
    /r\/r|y\/y|%|kraj|eksport|zagran|finans|inne|pozosta|zmian|dynamik|odset|prowizj|segment|\/|vs/i,
  ],
  [
    'netIncome',
    /^(skonsolidowany )?(zysk|wynik|strata|zysk\/strata|zysk \(strata\)) netto|^net (profit|income)/i,
    /skor|r\/r|y\/y|%|marż|vs|mniejszo|na akcj|kontynu|dług|\/ ?przych/i,
  ],
];

function cellOf(text: string): { value: number; step: number } | null {
  let raw = text.replace(/[\s\u00a0]/g, '').replace(/[–—−]/g, '-');
  if (/^\(.+\)$/.test(raw)) raw = `-${raw.slice(1, -1)}`;
  // „1,446” u Santandera to tysiące, a „0,446” już nie.
  if (/^-?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(raw)) raw = raw.replace(/,/g, '');
  raw = raw.replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(raw)) return null;
  return { value: Number(raw), step: 10 ** -(raw.split('.')[1]?.length ?? 0) };
}

/** Lata stojące obok siebie; dwie tabele w jednym wierszu dają dwa nagłówki. */
function headersOf(line: PdfLine): { item: PdfItem; year: number; forecast: boolean }[][] {
  const runs: { item: PdfItem; year: number; forecast: boolean }[][] = [];
  for (const item of line) {
    const m = YEAR.exec(item.text);
    if (!m) continue;
    const year = Number(m[1]) + (m[2] ? 1 : 0);
    const last = runs.at(-1);
    if (last && last.at(-1)!.year + 1 === year) last.push({ item, year, forecast: !!m[3] });
    else runs.push([{ item, year, forecast: !!m[3] }]);
  }
  return runs.filter((run) => {
    const first = run.findIndex((c) => c.forecast);
    return first > 0 && run.length - first >= 2 && run.slice(first).every((c) => c.forecast);
  });
}

const center = (i: PdfItem) => (i.x + i.right) / 2;

export function findForecastTables(pages: PdfLine[][]): ForecastTable[] {
  const tables: ForecastTable[] = [];
  for (const lines of pages) {
    lines.forEach((line, at) => {
      for (const header of headersOf(line)) {
        const centers = header.map((c) => center(c.item));
        const gap = (centers.at(-1)! - centers[0]) / (centers.length - 1);
        const rows: ForecastTable['rows'] = [];
        for (const below of lines.slice(at + 1, at + 1 + ROWS_BELOW_HEADER)) {
          const label = below.filter((i) => center(i) < centers[0] - gap / 2);
          const kind = kindOf(label);
          if (!kind) continue;
          const cells = centers.map((c) => {
            const hit = below.filter(
              (i) => !label.includes(i) && Math.abs(center(i) - c) < gap / 2,
            );
            return hit.length > 0 ? cellOf(hit.map((i) => i.text).join('')) : null;
          });
          if (cells.filter((c) => c).length < 3) continue;
          rows.push({
            kind,
            values: cells.map((c) => c?.value ?? null),
            step: Math.min(...cells.flatMap((c) => (c ? [c.step] : []))),
          });
        }
        if (rows.length > 0) {
          tables.push({ columns: header.map(({ year, forecast }) => ({ year, forecast })), rows });
        }
      }
    });
  }
  return tables;
}

/** Przed nazwą wiersza bywa tekst z sąsiedniej szpalty, więc próbujemy od każdego słowa. */
function kindOf(label: PdfItem[]): ForecastTable['rows'][number]['kind'] | null {
  for (let i = 0; i < label.length; i++) {
    const text = label
      .slice(i)
      .map((l) => l.text)
      .join(' ')
      .replace(/\s+/g, ' ');
    const row = ROWS.find(([, is]) => is.test(text));
    if (row) return row[2].test(text) ? null : row[0];
  }
  return null;
}

interface FetchOptions {
  fetchFn?: typeof fetch;
  guard?: SourceGuard;
}

async function request<T>(
  url: string,
  init: RequestInit,
  options: FetchOptions,
  read: (resp: Response, guard: SourceGuard) => Promise<SourceResult<T>>,
): Promise<SourceResult<T>> {
  const guard = options.guard ?? getGpwGuard();
  try {
    return await paced(async (): Promise<SourceResult<T>> => {
      if (guard.isBlocked()) return { status: 'failed' };
      const resp = await (options.fetchFn ?? fetch)(url, {
        ...init,
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (resp.status === 404) return { status: 'missing' };
      if (!resp.ok) {
        if (detectEarningsSourceBlock(resp.status, await resp.text())) guard.registerBlock();
        return { status: 'failed' };
      }
      return await read(resp, guard);
    });
  } catch (err) {
    console.warn(`[valuation/gpw] ${url}:`, (err as Error).message);
    return { status: 'failed' };
  }
}

/** Jedno zapytanie o wszystkie spółki: ok. 300 raportów od początku programu. */
export const fetchAnalystReports = (
  options: FetchOptions = {},
): Promise<SourceResult<Record<string, AnalystReport>>> =>
  request<Record<string, AnalystReport>>(
    `${BASE}/ajaxindex.php`,
    {
      method: 'POST',
      body: new URLSearchParams({
        action: 'GPWPWPA',
        start: 'list',
        ajax: '1',
        limit: '500',
        offset: '0',
        sort: 'file_date',
        dir: 'DESC',
        report_type: 'RA,RI',
      }),
    },
    options,
    async (resp, guard) => {
      const data = parseAnalystReports(await resp.text());
      if (Object.keys(data).length === 0) {
        guard.registerParseMiss('pwpa', { structural: true });
        return { status: 'failed' };
      }
      guard.registerSuccess('pwpa');
      return { status: 'ok', data };
    },
  );

export const fetchForecastTables = (
  url: string,
  options: FetchOptions = {},
): Promise<SourceResult<ForecastTable[]>> =>
  request<ForecastTable[]>(url, {}, options, async (resp) => {
    if (Number(resp.headers.get('content-length')) > MAX_PDF_BYTES) return { status: 'missing' };
    const bytes = new Uint8Array(await resp.arrayBuffer());
    if (bytes.length > MAX_PDF_BYTES) return { status: 'missing' };
    const data = findForecastTables(await readPdfLines(bytes, MAX_PAGES));
    return data.length > 0 ? { status: 'ok', data } : { status: 'missing' };
  });
