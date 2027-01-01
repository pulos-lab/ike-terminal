/**
 * Spółki z GPW z BiznesRadaru: liczba akcji, rachunek wyników (lata i kwartały),
 * przepływy i bilans. Liczba akcji stoi w nagłówku każdej strony spółki, więc nie
 * kosztuje osobnego żądania.
 *
 * PUŁAPKA: przekierowanie z tickera na adres spółki gubi dopisek `,Q` —
 * `/…/PKN,Q` oddaje tabelę ROCZNĄ Orlenu z kodem 200. Dlatego najpierw ustalamy
 * adres, a parser odrzuca tabelę o innych okresach niż zamówione.
 */
import { detectBiznesradarBlock, getBiznesradarGuard } from '../../biznesradar-guard.js';
import type { SourceGuard } from '../../source-guard.js';
import { stripTickerSuffix } from '../../stooq-utils.js';
import { createConcurrencyLimiter } from '../../concurrency.js';
import { createPacer } from '../pacer.js';
import { monthEnd, type DatedValue, type SourceResult } from './source-result.js';

const BASE = 'https://www.biznesradar.pl';
const INCOME = 'raporty-finansowe-rachunek-zyskow-i-strat';
const CASH_FLOW = 'raporty-finansowe-przeplywy-pieniezne';
const BALANCE = 'raporty-finansowe-bilans';
const FETCH_TIMEOUT_MS = 12_000;
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const MONTHS = 'sty lut mar kwi maj cze lip sie wrz paź lis gru'.split(' ');
const DEBT_FIELDS = [
  'BalanceNoncurrentBorrowings',
  'BalanceNoncurrentObligations',
  'BalanceNoncurrentLeasing',
  'BalanceCurrentBorrowings',
  'BalanceCurrentObligations',
  'BalanceCurrentLeasing',
];

/** Jedna kolejka na cały serwis, także dla raportów (`br-reports.ts`). */
export const brPaced = createPacer(500);
/** Spółka po spółce, żeby przy długiej liście pierwsze kafle nie czekały na ostatnie. */
const oneCompany = createConcurrencyLimiter(1);

export interface BrTable {
  periods: { end: string; quarterly: boolean }[];
  rows: Map<string, (number | null)[]>;
}

const text = (html: string): string =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** „2025 (gru 25)” → rok, „2026/Q3 (wrz 26)” → kwartał; „O4K…” (suma 4 kwartałów) → null. */
function parsePeriod(label: string): BrTable['periods'][number] | null {
  const m = /^(\d{4})(\/Q[1-4])?\s*\(\s*([a-zź]{3})\s*(\d{2})\s*\)$/i.exec(label);
  const month = m ? MONTHS.indexOf(m[3].toLowerCase()) + 1 : 0;
  if (!m || !month) return null;
  // Rok z nawiasu, bo numer roku obrotowego nie musi być rokiem kalendarzowym końca.
  // Różnica ponad rok to pomyłka serwisu: PKO miało w 2026 „2026/Q3 (wrz 28)”.
  const [named, inBrackets] = [Number(m[1]), 2000 + Number(m[4])];
  const year = Math.abs(named - inBrackets) > 1 ? named : inBrackets;
  return { end: monthEnd(year, month), quarterly: Boolean(m[2]) };
}

/** Tabela w pełnych złotych; `null`, gdy to nie sprawozdanie „w tys. PLN”. */
export function parseBrTable(html: string): BrTable | null {
  if (!/dane w tys\.\s*PLN/i.test(text(html))) return null;
  const all = [...html.matchAll(/<th class="thq[^"]*"[^>]*>(.*?)<\/th>/gs)].map((m) =>
    parsePeriod(text(m[1])),
  );
  const kept = all.flatMap((p, i) => (p ? [i] : []));
  if (kept.length === 0) return null;

  const rows: BrTable['rows'] = new Map();
  for (const [, field, row] of html.matchAll(/<tr[^>]*data-field="([^"]+)"[^>]*>(.*?)<\/tr>/gs)) {
    const cells = [...row.matchAll(/<td class="h[^"]*"[^>]*>(.*?)<\/td>/gs)].map((m) => {
      const value = /class="value"[^>]*>(.*?)<\/span>/s.exec(m[1]);
      const raw = value ? text(value[1]).replace(/\s/g, '') : '';
      return /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) * 1000 : null;
    });
    // Przesunięta kolumna przypisałaby liczby do złych lat — taki wiersz odrzucamy.
    if (cells.length !== all.length) continue;
    rows.set(
      field,
      kept.map((i) => cells[i]),
    );
  }
  return rows.size > 0 ? { periods: kept.map((i) => all[i]!), rows } : null;
}

export interface BrProfile {
  shares: number;
  /** Z kapitalizacji podanej na tej samej stronie. */
  price: number | null;
}

/** Nagłówek spółki. Rozwodnienia BiznesRadar nie podaje. */
export function parseBrProfile(html: string): BrProfile | null {
  const plain = text(html.replace(/<(script|style)\b.*?<\/\1>/gs, ''));
  const count = (label: string) => {
    const m = new RegExp(`${label}:\\s*(\\d{1,3}(?: \\d{3})+|\\d+)(?![\\d,.])`).exec(plain);
    return m ? Number(m[1].replace(/ /g, '')) : null;
  };
  const shares = count('Liczba akcji');
  const marketCap = count('Kapitalizacja');
  return shares ? { shares, price: marketCap ? marketCap / shares : null } : null;
}

export interface BrCompany {
  /** Nazwa z tytułu strony. */
  name: string;
  profile: BrProfile | null;
  annual: {
    end: string;
    revenue: number;
    operatingIncome: number | null;
    netIncome: number | null;
    freeCashFlow: number | null;
    /** Podatek / zysk brutto z działalności kontynuowanej. */
    taxRate: number | null;
  }[];
  quarterlyRevenue: DatedValue[];
  /** Zysk akcjonariuszy jednostki dominującej. */
  quarterlyNetIncome: DatedValue[];
  quarterlyOperatingIncome: DatedValue[];
  quarterlyEbitda: DatedValue[];
  /** Zysk z części firmy sprzedanej albo zamykanej, w tym zysk na jej sprzedaży. */
  quarterlyDiscontinued: DatedValue[];
  cash: DatedValue | null;
  debt: DatedValue | null;
}

export function buildBrCompany(tables: {
  annual: BrTable | null;
  quarterly: BrTable | null;
  cashFlow: BrTable | null;
  balance: BrTable | null;
}): Omit<BrCompany, 'name' | 'profile'> {
  const value = (t: BrTable | null, field: string, end: string, quarterly = false) => {
    const i = t?.periods.findIndex((p) => p.end === end && p.quarterly === quarterly) ?? -1;
    return i < 0 ? null : (t!.rows.get(field)?.[i] ?? null);
  };
  const annual = (tables.annual?.periods ?? [])
    .filter((p) => !p.quarterly)
    .flatMap(({ end }) => {
      const revenue = value(tables.annual, 'IncomeRevenues', end);
      if (revenue == null) return [];
      const before = value(tables.annual, 'IncomeBeforeTaxProfit', end);
      const net = value(tables.annual, 'IncomeNetProfit', end);
      const discontinued = value(tables.annual, 'IncomeDiscontinuedProfit', end) ?? 0;
      return [
        {
          end,
          revenue,
          operatingIncome: value(tables.annual, 'IncomeEBIT', end),
          netIncome: value(tables.annual, 'IncomeShareholderNetProfit', end),
          freeCashFlow: value(tables.cashFlow, 'CashflowFCM', end),
          taxRate:
            before != null && before > 0 && net != null ? 1 - (net - discontinued) / before : null,
        },
      ];
    });
  const { balance } = tables;
  const last = balance ? balance.periods.length - 1 : -1;
  const at = (field: string) => balance?.rows.get(field)?.[last] ?? null;
  const end = balance?.periods[last]?.end;
  const cash = at('BalanceCash');
  const debts = DEBT_FIELDS.map(at);
  const quarters = (field: string): DatedValue[] =>
    (tables.quarterly?.periods ?? []).flatMap((p, i) => {
      const v = tables.quarterly!.rows.get(field)?.[i];
      return p.quarterly && v != null ? [{ end: p.end, value: v }] : [];
    });
  return {
    annual,
    quarterlyRevenue: quarters('IncomeRevenues'),
    quarterlyNetIncome: quarters('IncomeShareholderNetProfit'),
    quarterlyOperatingIncome: quarters('IncomeEBIT'),
    quarterlyEbitda: quarters('IncomeEBITDA'),
    quarterlyDiscontinued: quarters('IncomeDiscontinuedProfit'),
    cash: end && cash != null ? { end, value: cash } : null,
    // Puste pola długu to brak danych, nie brak długu.
    debt:
      end && debts.some((d) => d != null)
        ? { end, value: debts.reduce<number>((sum, d) => sum + (d ?? 0), 0) }
        : null,
  };
}

/**
 * Czy strona dotyczy zamówionego tickera: „… ORLEN (PKN)- BiznesRadar.pl”. Gdy skrót
 * nazwy jest tickerem, nawiasu nie ma: „… XTB- …”, „… APS AUTOMATYKA POMIARY…- …”.
 */
export function isBrPageFor(html: string, ticker: string): boolean {
  const title = text(/<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? '').toUpperCase();
  const inBrackets = /\(([^()]+)\)\s*-\s*BIZNESRADAR/.exec(title)?.[1];
  return inBrackets
    ? inBrackets.trim() === ticker
    : new RegExp(`\\s${ticker.replace(/[^A-Z0-9]/g, '')}(\\s.*)?-\\s*BIZNESRADAR`).test(title);
}

interface BrOptions {
  /** `false` = sama liczba akcji, jedno żądanie zamiast czterech. */
  withReports?: boolean;
  fetchFn?: typeof fetch;
  guard?: SourceGuard;
}

export const fetchBrCompany = (
  symbol: string,
  options: BrOptions = {},
): Promise<SourceResult<BrCompany>> => oneCompany(() => loadCompany(symbol, options));

async function loadCompany(symbol: string, options: BrOptions): Promise<SourceResult<BrCompany>> {
  const ticker = stripTickerSuffix(symbol).toUpperCase().trim();
  const guard = options.guard ?? getBiznesradarGuard();
  const fetchFn = options.fetchFn ?? fetch;

  type Page = { status: 'ok'; html: string; url: string } | { status: 'missing' | 'failed' };
  const page = (path: string): Promise<Page> =>
    brPaced(async (): Promise<Page> => {
      if (guard.isBlocked()) return { status: 'failed' };
      const resp = await fetchFn(`${BASE}/${path}`, {
        headers: { 'User-Agent': USER_AGENT },
        redirect: 'follow',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (resp.status === 404) return { status: 'missing' };
      const html = await resp.text();
      if (detectBiznesradarBlock(resp.status, resp.ok ? html : '')) {
        guard.registerBlock();
        return { status: 'failed' };
      }
      return resp.ok ? { status: 'ok', html, url: resp.url } : { status: 'failed' };
    });

  try {
    const first = await page(`${INCOME}/${encodeURIComponent(ticker)}`);
    if (first.status !== 'ok') return { status: first.status };
    if (!isBrPageFor(first.html, ticker)) return { status: 'missing' };
    const annual = parseBrTable(first.html);
    const profile = parseBrProfile(first.html);
    const name = text(/<title>([^<]*)/i.exec(first.html)?.[1] ?? '')
      .replace(/^.*?:\s*(Rachunek zysków i strat\s+)?/, '')
      .replace(/(\s*\([^()]*\))?\s*-\s*BiznesRadar.*$/i, '');
    const none = { annual: null, quarterly: null, cashFlow: null, balance: null };
    if (!annual) {
      // Banki mają inny układ sprawozdań, ale liczba akcji jest i u nich.
      if (!profile) {
        guard.registerParseMiss(`reports:${ticker}`);
        return { status: 'failed' };
      }
      return { status: 'ok', data: { name, profile, ...buildBrCompany(none) } };
    }
    guard.registerSuccess(`reports:${ticker}`);
    if (options.withReports === false) {
      return { status: 'ok', data: { name, profile, ...buildBrCompany(none) } };
    }

    const slug = /\/([^/,?#]+)(?:,[^/]*)?$/.exec(first.url)?.[1] ?? encodeURIComponent(ticker);
    const others = await Promise.all(
      [`${INCOME}/${slug},Q`, `${CASH_FLOW}/${slug}`, `${BALANCE}/${slug}`].map(page),
    );
    if (others.some((p) => p.status === 'failed')) return { status: 'failed' };
    const [quarterly, cashFlow, balance] = others.map((p) =>
      p.status === 'ok' ? parseBrTable(p.html) : null,
    );
    return {
      status: 'ok',
      data: { name, profile, ...buildBrCompany({ annual, quarterly, cashFlow, balance }) },
    };
  } catch (err) {
    console.warn(`[valuation/biznesradar] ${symbol}:`, (err as Error).message);
    return { status: 'failed' };
  }
}
