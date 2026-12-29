import { penceFactor, type CheckedMetric, type ResearchCompany } from 'shared';
import type { SortDir } from '@/hooks/useSortableData';
import { formatDate, formatNumber } from './formatters';

const NBSP = '\u00a0';

/** Kwota lub liczba sztuk skrócona: „3,40 bln”, „361,8 mld”, „368 mln”. */
export function formatBig(value: number | null): string {
  if (value == null) return '—';
  const abs = Math.abs(value);
  const [divisor, unit, decimals] =
    abs >= 1e12
      ? [1e12, 'bln', 2]
      : abs >= 1e9
        ? [1e9, 'mld', 1]
        : abs >= 1e6
          ? [1e6, 'mln', abs < 1e7 ? 1 : 0]
          : [1e3, 'tys.', 0];
  return `${formatNumber(value / divisor, decimals)}${NBSP}${unit}`;
}

export const formatMultiple = (value: number | null, decimals = 1): string =>
  value == null ? '—' : `${formatNumber(value, decimals)}×`;

/** Udział albo marża — bez plusa. */
export const formatShare = (value: number | null, decimals = 1): string =>
  value == null ? '—' : `${formatNumber(value * 100, decimals)}%`;

/** Zmiana — ze znakiem. */
export const formatChange = (value: number | null, decimals = 1): string =>
  value == null ? '—' : `${value > 0 ? '+' : ''}${formatShare(value, decimals)}`;

export interface MetricCell {
  text: string;
  /** Liczba, od której znaku zależy kolor; brak = bez koloru. */
  change?: number | null;
  /** Dopisek ciszej, np. „(0,71%)”. */
  note?: string;
  noteChange?: number | null;
  /** Źródła się różnią — zdanie do podpowiedzi. */
  doubt?: string;
}

export interface MetricRow extends MetricCell {
  label: string;
}

const change = (value: number | null, decimals = 1): MetricCell => ({
  text: formatChange(value, decimals),
  change: value,
});
const plain = (value: number | null, decimals = 2): MetricCell => ({
  text: value == null ? '—' : formatNumber(value, decimals),
});

const doubtOf = (metric: CheckedMetric, format: (v: number) => string): string | undefined =>
  metric.range && `Źródła podają od ${format(metric.range[0])} do ${format(metric.range[1])}`;

export function peCell({ valuation, results }: ResearchCompany): MetricCell {
  const loss = results.netIncome != null && results.netIncome <= 0;
  return {
    text: loss ? 'strata' : formatMultiple(valuation.pe.value),
    doubt: doubtOf(valuation.pe, formatMultiple),
  };
}

export const salesGrowthCell = ({ results }: ResearchCompany): MetricCell => ({
  ...change(results.salesGrowthQuarter.value),
  doubt: doubtOf(results.salesGrowthQuarter, formatChange),
});

function salesLabel(period: string): string {
  if (period === 'TTM') return 'Sales TTM';
  const [year, month] = period.split('-');
  return `Sales ${month === '12' ? '' : 'FY'}${year}`;
}

export interface MetricGroup {
  title: string;
  rows: MetricRow[];
}

/** Nazwy wskaźników zostają angielskie, jak na Finvizie; grupy są po polsku. */
export function metricGroups(c: ResearchCompany): MetricGroup[] {
  const { valuation: v, results: r, profitability: p, shares: s, trading: t } = c;
  const major = c.price * penceFactor(c.priceCurrency);
  const dividend = (amount: number | null): MetricCell => ({
    ...plain(amount),
    note: amount == null ? undefined : `(${formatShare(amount / major, 2)})`,
  });
  const extreme = (level: number | null): MetricCell => {
    const distance = level ? c.price / level - 1 : null;
    return {
      ...plain(level),
      note: distance == null ? undefined : formatChange(distance),
      noteChange: distance,
    };
  };
  const hasShort = s.shortFloat != null || s.shortRatio != null;
  return [
    {
      title: 'Wycena',
      rows: [
        { label: 'Market Cap', text: formatBig(v.marketCap) },
        { label: 'Enterprise Value', text: formatBig(v.enterpriseValue) },
        { label: 'P/E', ...peCell(c) },
        { label: 'Forward P/E', text: formatMultiple(v.forwardPe) },
        { label: 'PEG', ...plain(v.peg) },
        { label: 'P/S', text: formatMultiple(v.ps, 2) },
        { label: 'P/B', text: formatMultiple(v.pb, 2) },
        { label: 'P/FCF', text: formatMultiple(v.pFcf) },
        { label: 'EV/EBITDA', text: formatMultiple(v.evEbitda) },
        { label: 'EV/Sales', text: formatMultiple(v.evSales, 2) },
      ],
    },
    {
      title: 'Wyniki i wzrost',
      rows: [
        { label: salesLabel(r.salesPeriod), text: formatBig(r.sales) },
        { label: 'Income TTM', text: formatBig(r.netIncome) },
        { label: 'EPS TTM', ...plain(r.eps) },
        { label: 'EPS next Q', ...plain(r.epsNextQuarter) },
        { label: 'EPS this Y', ...change(r.epsGrowthThisYear) },
        { label: 'EPS next Y', ...change(r.epsGrowthNextYear) },
        { label: 'Sales Q/Q', ...salesGrowthCell(c) },
        { label: 'EPS Q/Q', ...change(r.epsGrowthQuarter) },
        { label: 'Sales past 3Y', ...change(r.salesGrowth3Y) },
        { label: 'EPS Surprise', ...change(r.epsSurprise) },
        { label: 'Earnings', text: r.nextEarnings ? formatDate(r.nextEarnings) : '—' },
      ],
    },
    {
      title: 'Rentowność i bilans',
      rows: [
        { label: 'Gross Margin', text: formatShare(p.grossMargin) },
        { label: 'Oper. Margin', text: formatShare(p.operatingMargin) },
        { label: 'Profit Margin', text: formatShare(p.profitMargin) },
        { label: 'ROE', text: formatShare(p.roe) },
        { label: 'Current Ratio', ...plain(p.currentRatio) },
        { label: 'Quick Ratio', ...plain(p.quickRatio) },
        { label: 'Debt/Eq', ...plain(p.debtToEquity) },
      ],
    },
    {
      title: 'Dywidenda i akcje',
      rows: [
        { label: 'Dividend Est.', ...dividend(s.dividend) },
        { label: 'Dividend TTM', ...dividend(s.dividendTtm) },
        { label: 'Ex-Date', text: s.exDate ? formatDate(s.exDate) : '—' },
        { label: 'Payout', text: formatShare(s.payout) },
        { label: 'Shs Outstanding', text: formatBig(s.outstanding) },
        { label: 'Shs Float', text: formatBig(s.float) },
        { label: 'Insider Own', text: formatShare(s.insiders) },
        { label: 'Inst Own', text: formatShare(s.institutions) },
        ...(hasShort
          ? [
              { label: 'Short Float', text: formatShare(s.shortFloat) },
              { label: 'Short Ratio', ...plain(s.shortRatio, 1) },
            ]
          : []),
      ],
    },
    {
      title: 'Kurs',
      rows: [
        { label: '52W High', ...extreme(t.high52) },
        { label: '52W Low', ...extreme(t.low52) },
        { label: 'SMA20', ...change(t.sma20) },
        { label: 'SMA50', ...change(t.sma50) },
        { label: 'SMA200', ...change(t.sma200) },
        { label: 'RSI (14)', ...plain(t.rsi14, 1) },
        { label: 'ATR (14)', ...plain(t.atr14) },
        {
          label: 'Volatility W / M',
          text: `${formatShare(t.volatilityWeek)} / ${formatShare(t.volatilityMonth)}`,
        },
        { label: 'Beta', ...plain(t.beta) },
        { label: 'Avg Volume', text: formatBig(t.averageVolume) },
      ],
    },
  ];
}

/** Kolumna listy. Kwot tu nie ma: spółki mają różne waluty, więc nie da się ich porównać. */
export interface WatchlistColumn {
  label: string;
  cell: (c: ResearchCompany) => MetricCell;
  /** Liczba do sortowania; `null` = brak danych. */
  value: (c: ResearchCompany) => number | null;
  /** Kolejność po pierwszym kliknięciu nagłówka. */
  first: SortDir;
}

export const WATCHLIST_COLUMNS = {
  day: {
    label: 'Dziś',
    cell: (c) => change(c.dayChange, 2),
    value: (c) => c.dayChange,
    first: 'desc',
  },
  pe: { label: 'P/E', cell: peCell, value: (c) => c.valuation.pe.value, first: 'asc' },
  forwardPe: {
    label: 'Forward P/E',
    cell: (c) => ({ text: formatMultiple(c.valuation.forwardPe) }),
    value: (c) => c.valuation.forwardPe,
    first: 'asc',
  },
  sales: {
    label: 'Sales Q/Q',
    cell: salesGrowthCell,
    value: (c) => c.results.salesGrowthQuarter.value,
    first: 'desc',
  },
  margin: {
    label: 'Oper. Margin',
    cell: (c) => ({ text: formatShare(c.profitability.operatingMargin) }),
    value: (c) => c.profitability.operatingMargin,
    first: 'desc',
  },
  earnings: {
    label: 'Wyniki',
    cell: (c) => ({ text: c.results.nextEarnings ? formatDate(c.results.nextEarnings) : '—' }),
    value: (c) => (c.results.nextEarnings ? Date.parse(c.results.nextEarnings) : null),
    first: 'asc',
  },
} as const satisfies Record<string, WatchlistColumn>;

export type WatchlistColumnId = keyof typeof WATCHLIST_COLUMNS;

export interface WatchlistSort {
  by: 'name' | WatchlistColumnId;
  dir: SortDir;
}

export const BY_NAME: WatchlistSort = { by: 'name', dir: 'asc' };

interface Sortable {
  name: string;
  company: ResearchCompany | undefined;
}

/** Spółki bez wartości są na końcu w obu kierunkach. */
export function compareCompanies({ by, dir }: WatchlistSort): (a: Sortable, b: Sortable) => number {
  const sign = dir === 'asc' ? 1 : -1;
  const byName = (a: Sortable, b: Sortable) => a.name.localeCompare(b.name, 'pl');
  // Kolumna zapisana w przeglądarce mogła zniknąć w nowszej wersji.
  if (by === 'name' || !(by in WATCHLIST_COLUMNS)) return (a, b) => sign * byName(a, b);
  const value = ({ company }: Sortable) => (company ? WATCHLIST_COLUMNS[by].value(company) : null);
  return (a, b) => {
    const [x, y] = [value(a), value(b)];
    if (x == null || y == null) return Number(x == null) - Number(y == null) || byName(a, b);
    return sign * (x - y) || byName(a, b);
  };
}
