/**
 * Rekomendacje domów maklerskich z Bankiera: zalecenie, cena docelowa i kurs z dnia
 * wydania. Prognoz wyników tam nie ma. Strona spółki trzyma całą historię, a wspólna
 * lista 25 najnowszych wydań ze wszystkich spółek.
 */
import * as cheerio from 'cheerio';
import type { BrokerRecommendation } from 'shared';
import { bankierPage } from './bankier-page.js';
import type { FetchOptions } from './report-page.js';
import type { SourceResult } from './source-result.js';

/** Tak jak podaje Bankier: po splicie cena docelowa zostaje w starej skali. */
export type RawRecommendation = BrokerRecommendation;

export const recommendationsUrl = (slug: string): string =>
  `https://www.bankier.pl/gielda/notowania/akcje/${encodeURIComponent(slug)}/rekomendacje`;
export const LATEST_RECOMMENDATIONS_URL = 'https://www.bankier.pl/gielda/rekomendacje';

const zloty = (text: string | undefined): number | null => {
  const raw = (text ?? '').replace(/[\s\u00a0]|zł$/g, '').replace(',', '.');
  const value = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : null;
  return value ? value : null;
};

interface ListedRecommendation extends RawRecommendation {
  /** Skrót spółki; `null` na stronie jednej spółki. */
  slug: string | null;
}

/** Kolumny szukamy po nagłówkach, bo wspólna lista ma o jedną więcej. */
function parseTable(html: string): { rows: ListedRecommendation[]; hasTable: boolean } {
  const $ = cheerio.load(html);
  const text = (el: Parameters<typeof $>[0]) => $(el).text().replace(/\s+/g, ' ').trim();
  for (const table of $('table').toArray()) {
    const heads = $(table).find('th').toArray().map(text);
    const column = (name: RegExp) => heads.findIndex((h) => name.test(h));
    const at = {
      date: column(/^Data/),
      rating: column(/^Charakter/),
      target: column(/^Cena docelowa/),
      issued: column(/^Cena w dn/),
      broker: column(/^Instytucja/),
    };
    if (Object.values(at).some((i) => i < 0)) continue;
    const rows = $(table)
      .find('tr')
      .toArray()
      .flatMap((tr): ListedRecommendation[] => {
        const cells = $(tr).children('td').toArray().map(text);
        const date = cells[at.date] ?? '';
        const [rating, broker] = [cells[at.rating], cells[at.broker]];
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !rating || !broker) return [];
        const href = $(tr).find('a[href*="/rekomendacje"]').attr('href') ?? '';
        return [
          {
            date,
            broker,
            rating,
            target: zloty(cells[at.target]),
            priceAtIssue: zloty(cells[at.issued]),
            slug: /\/akcje\/([^/]+)\/rekomendacje/.exec(href)?.[1] ?? null,
          },
        ];
      });
    return { rows, hasTable: true };
  }
  return { rows: [], hasTable: false };
}

export const parseRecommendations = (html: string): RawRecommendation[] =>
  parseTable(html).rows.map(({ slug: _slug, ...row }) => row);

/** Najnowsze wydania ze wszystkich spółek, pogrupowane po skrócie spółki. */
export function parseLatestRecommendations(html: string): Record<string, RawRecommendation[]> {
  const out: Record<string, RawRecommendation[]> = {};
  for (const { slug, ...row } of parseTable(html).rows) {
    if (slug) (out[decodeURIComponent(slug)] ??= []).push(row);
  }
  return out;
}

export const fetchRecommendations = (
  slug: string,
  options: FetchOptions = {},
): Promise<SourceResult<RawRecommendation[]>> =>
  bankierPage<RawRecommendation[]>(recommendationsUrl(slug), options, (html, guard) => {
    const data = parseRecommendations(html);
    if (data.length > 0) {
      guard.registerSuccess('recommendations:pl');
      return { status: 'ok', data };
    }
    // Spółka bez rekomendacji (większość NewConnect) ma tę samą stronę, tylko bez wierszy.
    if (/<title>\s*Rekomendacje - /.test(html) && !/<td>\d{4}-\d{2}-\d{2}<\/td>/.test(html)) {
      return { status: 'missing' };
    }
    guard.registerParseMiss('recommendations:pl', { structural: true });
    return { status: 'failed' };
  });

export const fetchLatestRecommendations = (
  options: FetchOptions = {},
): Promise<SourceResult<Record<string, RawRecommendation[]>>> =>
  bankierPage<Record<string, RawRecommendation[]>>(
    LATEST_RECOMMENDATIONS_URL,
    options,
    (html, guard) => {
      const data = parseLatestRecommendations(html);
      if (Object.keys(data).length > 0) return { status: 'ok', data };
      guard.registerParseMiss('recommendations:pl', { structural: true });
      return { status: 'failed' };
    },
  );
