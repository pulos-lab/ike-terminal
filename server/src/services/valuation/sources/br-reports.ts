/**
 * Raporty okresowe spółek z GPW z BiznesRadaru — zapas na czas awarii Money.pl.
 *
 * Lista miesza raporty z artykułami po kilka–kilkanaście wpisów na stronę, więc raport
 * kwartalny bywa na 1.–3. stronie, a półroczny na 5. Dalej nie szukamy: raport roczny
 * CD Projektu nie pojawił się nawet na 15. stronie (sprawdzone 2027-01-01).
 */
import * as cheerio from 'cheerio';
import { detectBiznesradarBlock, getBiznesradarGuard } from '../../biznesradar-guard.js';
import { stripTickerSuffix } from '../../stooq-utils.js';
import { brPaced } from './biznesradar.js';
import { parseReport, type FiledReport, type ReportLink } from './espi-report.js';
import { fetchPage, type FetchOptions, type Site } from './report-page.js';
import type { SourceResult } from './source-result.js';

const BASE = 'https://www.biznesradar.pl';
const MAX_PAGES = 5;

const site = (options: FetchOptions): Site => ({
  name: 'biznesradar',
  paced: brPaced,
  guard: options.guard ?? getBiznesradarGuard(),
  isBlock: detectBiznesradarBlock,
  fetchFn: options.fetchFn,
});

/** Wpisy ze strony; `null`, gdy nie ma na niej żadnego. */
export function parseBrReportList(html: string): ReportLink[] | null {
  const $ = cheerio.load(html);
  const records = $('.record').toArray();
  if (records.length === 0) return null;
  return records.flatMap((record): ReportLink[] => {
    const link = $(record).find('.record-header a').first();
    const published = /^\d{4}-\d{2}-\d{2}/.exec($(record).find('.record-date').text().trim())?.[0];
    const title = link.text().replace(/\s+/g, ' ').trim();
    // „CD PROJEKT SA Raport okresowy kwartalny skonsolidowany 3/2026 QSr”. Komunikat bieżący
    // ma po nazwie spółki numer w nawiasie, więc korekty sprawozdań tu nie wpadają.
    const kind = / Raport okresowy (kwartalny|półroczny|roczny)\b(.*)$/i.exec(title);
    const href = link.attr('href') ?? '';
    if (!published || !kind || !href.startsWith('/a/')) return [];
    const quarter = Number(/ ([1-4])\/\d{4}/.exec(kind[2])?.[1]);
    const type = kind[1].toLowerCase();
    const months = type === 'kwartalny' ? 3 * quarter : type === 'półroczny' ? 6 : 12;
    if (!months) return [];
    return [
      {
        url: `${BASE}${href}`,
        months,
        consolidated: /skonsolidowany|\b(QS|PS|S?RS|SRR)r?\b/i.test(kind[2]),
        published,
      },
    ];
  });
}

/** Najnowszy raport i poprzedni z tego samego roku, o ile leżą na pierwszych stronach. */
export async function fetchBrReportList(
  symbol: string,
  options: FetchOptions = {},
): Promise<SourceResult<ReportLink[]>> {
  const found: ReportLink[] = [];
  // Adres z tickerem serwis przekierowuje, a przekierowanie gubi numer strony.
  let slug = encodeURIComponent(stripTickerSuffix(symbol).toUpperCase().trim());
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const url = `${BASE}/wiadomosci/${slug}${page > 1 ? `,${page}` : ''}`;
    const result = await fetchPage<ReportLink[]>(site(options), url, (html, guard, finalUrl) => {
      slug = /\/wiadomosci\/([^/,?#]+)/.exec(finalUrl)?.[1] ?? slug;
      const data = parseBrReportList(html);
      if (data) return { status: 'ok', data };
      if (page > 1) return { status: 'missing' };
      guard.registerParseMiss('espi-list', { structural: true });
      return { status: 'failed' };
    });
    if (result.status === 'failed') return result;
    if (result.status === 'missing') break;
    found.push(...result.data);
    const newest = found[0];
    if (newest && (newest.months === 3 || found.some((r) => r.months === newest.months - 3))) break;
  }
  return found.length > 0 ? { status: 'ok', data: found } : { status: 'missing' };
}

export const fetchBrReport = (
  url: string,
  options: FetchOptions = {},
): Promise<SourceResult<FiledReport>> =>
  fetchPage<FiledReport>(site(options), url, (html) => {
    const data = parseReport(html);
    return data ? { status: 'ok', data } : { status: 'missing' };
  });
