/** Kursy walut: Yahoo, a gdy nie odpowie, średnie kursy NBP przeliczone przez złotego. */
import { fetchFxRate } from '../../yahoo-finance.js';
import { finite, type SourceResult } from './source-result.js';

const NBP_URL = 'https://api.nbp.pl/api/exchangerates/tables';
const FETCH_TIMEOUT_MS = 8_000;

/** Ile złotych kosztuje jednostka waluty. Tabela B (np. TWD) wychodzi raz w tygodniu. */
export function parseNbpTable(json: any): Record<string, number> {
  const rows = json?.[0]?.rates;
  if (!Array.isArray(rows)) return {};
  return Object.fromEntries(
    rows.flatMap((r: any) => {
      const mid = finite(r?.mid);
      return typeof r?.code === 'string' && mid && mid > 0 ? [[r.code, mid]] : [];
    }),
  );
}

export async function fetchNbpTables(
  fetchFn: typeof fetch = fetch,
): Promise<SourceResult<Record<string, number>>> {
  const rates: Record<string, number> = { PLN: 1 };
  try {
    for (const table of ['B', 'A']) {
      const resp = await fetchFn(`${NBP_URL}/${table}?format=json`, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!resp.ok) throw new Error(`NBP HTTP ${resp.status}`);
      Object.assign(rates, parseNbpTable(await resp.json()));
    }
    return { status: 'ok', data: rates };
  } catch (err) {
    console.warn('[valuation/nbp]', (err as Error).message);
    return { status: 'failed' };
  }
}

/** Ile `to` kosztuje jedna jednostka `from`. */
export async function fetchCrossRate(
  from: string,
  to: string,
  nbp: () => Promise<Record<string, number> | null>,
): Promise<SourceResult<number>> {
  const yahoo = await fetchFxRate(`${from}${to}`);
  if (yahoo != null && yahoo > 0) return { status: 'ok', data: yahoo };
  const rates = await nbp();
  return rates?.[from] && rates[to]
    ? { status: 'ok', data: rates[from] / rates[to] }
    : { status: 'failed' };
}
