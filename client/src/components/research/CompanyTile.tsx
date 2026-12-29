import { LoaderCircle, RefreshCw, X } from 'lucide-react';
import type { ResearchCompany, WatchlistItem } from 'shared';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api-client';
import { describeError } from '@/lib/error-toast';
import { formatNumber } from '@/lib/formatters';
import { formatChange, WATCHLIST_COLUMNS } from '@/lib/research-metrics';
import { cn } from '@/lib/utils';
import { CompanyDetails } from './CompanyDetails';
import { MetricValue } from './MetricValue';
import { Sparkline } from './Sparkline';

/** Wspólne dla kafla i wiersza listy. */
export interface CompanyViewProps {
  item: WatchlistItem;
  company: ResearchCompany | undefined;
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
  expanded: boolean;
  onToggle: () => void;
  onRemove: () => void;
  removing: boolean;
}

/** Kafel już widać, ale część źródeł jeszcze nie odpowiedziała. */
export const StillLoading = () => (
  <LoaderCircle
    className="h-3 w-3 shrink-0 animate-spin text-muted-foreground"
    role="img"
    aria-label="Uzupełniamy dane"
  />
);

const TILE_METRICS = [WATCHLIST_COLUMNS.pe, WATCHLIST_COLUMNS.forwardPe, WATCHLIST_COLUMNS.sales];

/** Trasy research odpowiadają pełnym zdaniem po polsku; reszta idzie przez wspólny słownik. */
export const researchError = (error: unknown): string =>
  error instanceof ApiError && [404, 409, 422, 503].includes(error.status)
    ? error.message
    : describeError(error);

export function CompanyTile({
  item,
  company,
  error,
  retrying,
  onRetry,
  expanded,
  onToggle,
  onRemove,
  removing,
}: CompanyViewProps) {
  const open = expanded && company != null;
  const name = company?.name || item.name;

  const heading = (
    <span className="flex justify-between gap-3">
      <span className="min-w-0">
        <span className="block truncate text-[15px] font-semibold">{name}</span>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {item.symbol}
          {item.owned && (
            <span className="rounded border border-border px-1 text-[11px] font-medium">
              w portfelu
            </span>
          )}
          {company?.loading && <StillLoading />}
        </span>
      </span>
      {company && (
        <span className="shrink-0 text-right tabular-nums">
          <span className="block text-[15px] font-semibold">
            {formatNumber(company.price)}{' '}
            <span className="text-xs font-normal text-muted-foreground">
              {company.priceCurrency}
            </span>
          </span>
          <span
            className={cn(
              'block text-[13px] font-medium',
              company.dayChange && (company.dayChange > 0 ? 'text-gain' : 'text-loss'),
            )}
          >
            {formatChange(company.dayChange, 2)}
          </span>
        </span>
      )}
    </span>
  );

  if (!company) {
    return (
      <section className="rounded-xl border border-border bg-card p-4" aria-busy={!error}>
        {heading}
        {error ? (
          <div className="mt-3 space-y-2">
            <p className="text-sm text-muted-foreground">{researchError(error)}</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={onRetry} disabled={retrying}>
                <RefreshCw className={cn('h-3.5 w-3.5', retrying && 'animate-spin')} aria-hidden />
                Spróbuj ponownie
              </Button>
              <Button variant="ghost" size="sm" onClick={onRemove} disabled={removing}>
                Usuń
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-3 h-[108px] animate-pulse rounded-md bg-muted" />
        )}
      </section>
    );
  }

  return (
    <section
      data-symbol={item.symbol}
      className={cn(
        'group relative scroll-mt-3 rounded-xl border border-border bg-card',
        open ? 'col-span-full' : 'transition-colors hover:border-muted-foreground/60',
      )}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="block w-full cursor-pointer rounded-xl px-4 pb-3 pt-3.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        {heading}
        {!open && (
          <>
            <span className="my-2.5 block">
              <Sparkline points={company.spark} />
            </span>
            <span className="grid grid-cols-3 gap-2 text-sm">
              {TILE_METRICS.map(({ label, cell }) => (
                <span key={label} className="min-w-0">
                  <span className="block text-xs text-muted-foreground">{label}</span>
                  <MetricValue cell={cell(company)} />
                </span>
              ))}
            </span>
          </>
        )}
      </button>
      {open ? (
        <CompanyDetails company={company} onRemove={onRemove} removing={removing} />
      ) : (
        // Na telefonie nie ma najechania, tam usuwa się w otwartej spółce.
        <button
          type="button"
          onClick={onRemove}
          disabled={removing}
          aria-label={`Usuń ${name} z watchlisty`}
          title="Usuń z watchlisty"
          className="absolute -right-2 -top-2 hidden h-6 w-6 items-center justify-center rounded-full border border-border bg-card text-muted-foreground hover:text-foreground group-focus-within:flex group-hover:flex focus-visible:outline-2 focus-visible:outline-ring"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      )}
    </section>
  );
}
