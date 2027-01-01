/**
 * Raporty okresowe spółek z GPW z Money.pl — główne źródło treści raportów.
 *
 * Automatyczne pobieranie wymaga zgody Wirtualnej Polski (`holding.wp.pl/zasady`).
 * Bez niej zostaje BiznesRadar (`br-reports.ts`).
 *
 * Adres spółki to jej ISIN, a parę ticker–ISIN daje jedna strona z notowaniami.
 * Lista komunikatów spółki mieści 20 ostatnich, zwykle 2–4 raporty, w jednym żądaniu.
 */
import * as cheerio from 'cheerio';
import { detectEarningsSourceBlock, getMoneyGuard } from '../../earnings/earnings-guards.js';
import { createPacer } from '../pacer.js';
import { parseReport, reportKind, type FiledReport, type ReportLink } from './espi-report.js';
import { fetchPage, type FetchOptions, type Site } from './report-page.js';
import type { SourceResult } from './source-result.js';

const BASE = 'https://www.money.pl';
const paced = createPacer(1000);

const site = (options: FetchOptions): Site => ({
  name: 'money',
  paced,
  guard: options.guard ?? getMoneyGuard(),
  isBlock: detectEarningsSourceBlock,
  fetchFn: options.fetchFn,
});

/** Ticker → ISIN małymi literami, z danych wpisanych w stronę z notowaniami. */
export function parseCompanies(html: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [, isin, rest] of html.matchAll(
    /"urlRel":"\/gielda\/spolki-gpw\/([a-z0-9]{12})\.html"([^{}]*)\}/g,
  )) {
    const ticker = /"symbol":"([A-Z0-9]+)"/.exec(rest)?.[1];
    if (ticker) out[ticker] = isin;
  }
  return out;
}

/** Komunikaty spółki od najnowszych; `null`, gdy strona nie ma żadnego wiersza z komunikatem. */
export function parseMoneyList(html: string): ReportLink[] | null {
  const $ = cheerio.load(html);
  const rows = $('tr')
    .toArray()
    .flatMap((tr) => {
      const link = $(tr).find('a[href^="/gielda/komunikaty/"]').first();
      const published = $(tr).children('td').first().text().trim();
      return link.length > 0 && /^\d{4}-\d{2}-\d{2}$/.test(published) ? [{ link, published }] : [];
    });
  if (rows.length === 0) return null;
  return rows.flatMap(({ link, published }): ReportLink[] => {
    // „CDR QSr 3/2026: formularz …”: przed rodzajem raportu stoi ticker.
    const kind = reportKind(link.text().replace(/\s+/g, ' ').trim().replace(/^\S+ /, ''));
    return kind ? [{ url: `${BASE}${link.attr('href')}`, published, ...kind }] : [];
  });
}

export const fetchMoneyCompanies = (
  options: FetchOptions = {},
): Promise<SourceResult<Record<string, string>>> =>
  fetchPage<Record<string, string>>(site(options), `${BASE}/gielda/spolki-gpw/`, (html, guard) => {
    const data = parseCompanies(html);
    if (Object.keys(data).length > 0) {
      guard.registerSuccess('companies');
      return { status: 'ok', data };
    }
    guard.registerParseMiss('companies', { structural: true });
    return { status: 'failed' };
  });

export const fetchMoneyReportList = (
  isin: string,
  options: FetchOptions = {},
): Promise<SourceResult<ReportLink[]>> =>
  fetchPage<ReportLink[]>(
    site(options),
    `${BASE}/gielda/komunikaty/?isin=${encodeURIComponent(isin)}`,
    (html, guard) => {
      const data = parseMoneyList(html);
      if (!data) {
        guard.registerParseMiss('list', { structural: true });
        return { status: 'failed' };
      }
      guard.registerSuccess('list');
      return data.length > 0 ? { status: 'ok', data } : { status: 'missing' };
    },
  );

export const fetchMoneyReport = (
  url: string,
  options: FetchOptions = {},
): Promise<SourceResult<FiledReport>> =>
  fetchPage<FiledReport>(site(options), url, (html, guard) => {
    const data = parseReport(html);
    if (data) guard.registerSuccess('report');
    return data ? { status: 'ok', data } : { status: 'missing' };
  });
