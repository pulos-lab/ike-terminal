/** Pobranie strony serwisu z kolejką i bezpiecznikiem, wspólne dla Bankiera, Money.pl i BiznesRadaru. */
import type { SourceGuard } from '../../source-guard.js';
import type { createPacer } from '../pacer.js';
import type { SourceResult } from './source-result.js';

const FETCH_TIMEOUT_MS = 15_000;
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

export interface FetchOptions {
  fetchFn?: typeof fetch;
  guard?: SourceGuard;
}

export interface Site {
  /** Do logów. */
  name: string;
  paced: ReturnType<typeof createPacer>;
  guard: SourceGuard;
  isBlock: (status: number, body: string) => boolean;
  fetchFn?: typeof fetch;
}

export async function fetchPage<T>(
  site: Site,
  url: string,
  read: (html: string, guard: SourceGuard, finalUrl: string) => SourceResult<T>,
): Promise<SourceResult<T>> {
  const { guard } = site;
  try {
    return await site.paced(async (): Promise<SourceResult<T>> => {
      if (guard.isBlocked()) return { status: 'failed' };
      const resp = await (site.fetchFn ?? fetch)(url, {
        headers: { 'User-Agent': USER_AGENT },
        redirect: 'follow',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      const html = await resp.text();
      if (site.isBlock(resp.status, resp.ok ? '' : html)) {
        guard.registerBlock();
        return { status: 'failed' };
      }
      if (resp.status === 404) return { status: 'missing' };
      return resp.ok ? read(html, guard, resp.url || url) : { status: 'failed' };
    });
  } catch (err) {
    console.warn(`[valuation/${site.name}] ${url}:`, (err as Error).message);
    return { status: 'failed' };
  }
}
