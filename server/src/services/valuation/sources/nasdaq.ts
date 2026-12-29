/**
 * Prognozy EPS z Nasdaq na 3–4 lata — drugie źródło obok Yahoo i jedyne darmowe
 * na trzeci rok. Tylko spółki notowane w USA; kwoty w dolarach także dla spółek,
 * którym Yahoo podaje EPS w walucie sprawozdań. Tu jest też zapas na awarię Yahoo:
 * kurs, kapitalizacja, branża i ceny docelowe, pobierane wyłącznie wtedy.
 */
import { detectEarningsSourceBlock, getNasdaqGuard } from '../../earnings/earnings-guards.js';
import type { SourceGuard } from '../../source-guard.js';
import { createPacer } from '../pacer.js';
import { finite, monthEnd, type SourceResult } from './source-result.js';

const paced = createPacer(500);

const URL_BASE = 'https://api.nasdaq.com/api';
const FETCH_TIMEOUT_MS = 12_000;
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');

export interface EpsForecast {
  end: string;
  low: number;
  avg: number;
  high: number;
  analysts: number;
  currency: 'USD';
}

export function parseNasdaqForecast(json: any): EpsForecast[] {
  const rows = json?.data?.yearlyForecast?.rows;
  if (!Array.isArray(rows)) return [];
  return rows
    .flatMap((r: any): EpsForecast[] => {
      const m = /^([A-Za-z]{3})\s+(\d{4})$/.exec(String(r?.fiscalEnd ?? '').trim());
      const month = m ? MONTHS.indexOf(m[1].toLowerCase()) + 1 : 0;
      const [avg, low, high, analysts] = [
        r?.consensusEPSForecast,
        r?.lowEPSForecast,
        r?.highEPSForecast,
        r?.noOfEstimates,
      ].map((x) => finite(typeof x === 'string' && x.trim() ? Number(x) : x));
      if (!m || !month || avg == null || low == null || high == null || !analysts) return [];
      return [{ end: monthEnd(Number(m[2]), month), low, avg, high, analysts, currency: 'USD' }];
    })
    .sort((a, b) => a.end.localeCompare(b.end));
}

interface NasdaqOptions {
  fetchFn?: typeof fetch;
  guard?: SourceGuard;
}

async function nasdaqJson(
  path: string,
  what: string,
  options: NasdaqOptions,
): Promise<SourceResult<any>> {
  const guard = options.guard ?? getNasdaqGuard();
  try {
    return await paced(async (): Promise<SourceResult<any>> => {
      if (guard.isBlocked()) return { status: 'failed' };
      const resp = await (options.fetchFn ?? fetch)(`${URL_BASE}/${path}`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      const text = await resp.text();
      if (detectEarningsSourceBlock(resp.status, text)) {
        guard.registerBlock();
        return { status: 'failed' };
      }
      if (resp.status === 404) return { status: 'missing' };
      if (!resp.ok) return { status: 'failed' };
      const data = JSON.parse(text);
      guard.registerSuccess(what);
      return { status: 'ok', data };
    });
  } catch (err) {
    console.warn(`[valuation/nasdaq] ${what}:`, (err as Error).message);
    return { status: 'failed' };
  }
}

/** Yahoo pisze klasy akcji z myślnikiem (BRK-B), Nasdaq z kropką. */
const nasdaqTicker = (symbol: string) => encodeURIComponent(symbol.replace('-', '.'));

export async function fetchNasdaqForecast(
  symbol: string,
  options: NasdaqOptions = {},
): Promise<SourceResult<EpsForecast[]>> {
  const result = await nasdaqJson(
    `analyst/${nasdaqTicker(symbol)}/earnings-forecast`,
    `forecast:${symbol}`,
    options,
  );
  if (result.status !== 'ok') return result;
  const data = parseNasdaqForecast(result.data);
  return data.length > 0 ? { status: 'ok', data } : { status: 'missing' };
}

const amount = (raw: unknown): number | null => {
  const m = /^\$?([\d,]+(?:\.\d+)?)$/.exec(String(raw ?? '').trim());
  return m ? finite(Number(m[1].replace(/,/g, ''))) : null;
};

export interface NasdaqQuote {
  name: string;
  price: number;
  asOf: string;
}

/** „Dec 29, 2026 4:48 AM ET” albo „Closed at Dec 28, 2026 4:00 PM ET”. */
export function parseNasdaqQuote(json: any): NasdaqQuote | null {
  const d = json?.data;
  const price = amount(d?.primaryData?.lastSalePrice);
  const m = /([A-Z][a-z]{2}) (\d{1,2}), (\d{4})/.exec(d?.primaryData?.lastTradeTimestamp ?? '');
  const month = m ? MONTHS.indexOf(m[1].toLowerCase()) + 1 : 0;
  if (!price || !m || !month) return null;
  const asOf = `${m[3]}-${String(month).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  const name = String(d.companyName ?? '').replace(
    / (Class [A-Z] )?(Common|Ordinary) (Stock|Shares?).*$/i,
    '',
  );
  return { name, price, asOf };
}

export async function fetchNasdaqQuote(
  symbol: string,
  options: NasdaqOptions = {},
): Promise<SourceResult<NasdaqQuote>> {
  const result = await nasdaqJson(
    `quote/${nasdaqTicker(symbol)}/info?assetclass=stocks`,
    `quote:${symbol}`,
    options,
  );
  if (result.status !== 'ok') return result;
  const data = parseNasdaqQuote(result.data);
  return data ? { status: 'ok', data } : { status: 'missing' };
}

export interface NasdaqMarket {
  marketCap: number;
  /** `null`, gdy Nasdaq nie podaje branży. */
  isFinancial: boolean | null;
  priceTarget: { low: number; avg: number; high: number; analysts: number } | null;
}

export function parseNasdaqMarket(summary: any, targets: any): NasdaqMarket | null {
  const s = summary?.data?.summaryData;
  const marketCap = amount(s?.MarketCap?.value);
  if (!marketCap) return null;
  const t = targets?.data?.consensusOverview;
  const [low, avg, high] = [t?.lowPriceTarget, t?.priceTarget, t?.highPriceTarget].map(finite);
  const analysts = (finite(t?.buy) ?? 0) + (finite(t?.hold) ?? 0) + (finite(t?.sell) ?? 0);
  const sector = s?.Sector?.value;
  return {
    marketCap,
    isFinancial:
      typeof sector === 'string' && !/^(n\/a)?$/i.test(sector.trim()) ? sector === 'Finance' : null,
    priceTarget: low && avg && high && analysts > 0 ? { low, avg, high, analysts } : null,
  };
}

export async function fetchNasdaqMarket(
  symbol: string,
  options: NasdaqOptions = {},
): Promise<SourceResult<NasdaqMarket>> {
  const ticker = nasdaqTicker(symbol);
  const summary = await nasdaqJson(
    `quote/${ticker}/summary?assetclass=stocks`,
    `summary:${symbol}`,
    options,
  );
  if (summary.status !== 'ok') return summary;
  const targets = await nasdaqJson(`analyst/${ticker}/targetprice`, `targets:${symbol}`, options);
  const data = parseNasdaqMarket(summary.data, targets.status === 'ok' ? targets.data : null);
  return data ? { status: 'ok', data } : { status: 'missing' };
}
