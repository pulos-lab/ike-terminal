import { Fragment, type ReactNode } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatNumber } from '@/lib/formatters';
import {
  WATCHLIST_COLUMNS,
  type WatchlistColumnId,
  type WatchlistSort,
} from '@/lib/research-metrics';
import { cn } from '@/lib/utils';
import { CompanyDetails } from './CompanyDetails';
import { researchError, StillLoading, type CompanyViewProps } from './CompanyTile';
import { MetricValue } from './MetricValue';
import { Sparkline } from './Sparkline';

/** Na węższym ekranie znikają kolumny od końca; wszystkie liczby są w otwartej spółce. */
const COLUMNS: [WatchlistColumnId, string][] = [
  ['pe', 'hidden sm:table-cell'],
  ['forwardPe', 'hidden md:table-cell'],
  ['sales', 'hidden lg:table-cell'],
  ['margin', 'hidden xl:table-cell'],
  ['earnings', 'hidden xl:table-cell'],
];
const CHART = 'hidden lg:table-cell';
/** Na telefonie miejsce potrzebne jest na nazwę, a usuwa się w otwartej spółce. */
const REMOVE = 'hidden sm:table-cell';
/** Spółka, kurs, dziś, wykres, usuwanie. */
const COLUMN_COUNT = COLUMNS.length + 5;

export function CompanyTable({
  rows,
  sort,
  onSort,
}: {
  rows: CompanyViewProps[];
  sort: WatchlistSort;
  onSort: (sort: WatchlistSort) => void;
}) {
  const head = (by: WatchlistSort['by'], label: string, className?: string) => (
    <SortableTableHead
      key={by}
      label={label}
      active={sort.by === by}
      dir={sort.dir}
      align={by === 'name' ? 'left' : 'right'}
      className={className}
      onToggle={() => {
        const first = by === 'name' ? 'asc' : WATCHLIST_COLUMNS[by].first;
        const flipped = sort.dir === 'asc' ? 'desc' : 'asc';
        onSort({ by, dir: sort.by === by ? flipped : first });
      }}
    />
  );
  return (
    <div className="rounded-xl border border-border bg-card">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {head('name', 'Spółka', 'pl-4')}
            <TableHead className="text-right">Kurs</TableHead>
            {head('day', WATCHLIST_COLUMNS.day.label)}
            <TableHead className={cn('text-center', CHART)}>Ostatni rok</TableHead>
            {COLUMNS.map(([id, className]) => head(id, WATCHLIST_COLUMNS[id].label, className))}
            <TableHead className={REMOVE}>
              <span className="sr-only">Usuwanie</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <CompanyRow key={row.item.symbol} {...row} />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function CompanyRow({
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
    <>
      <span className="block truncate font-semibold">{name}</span>
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="truncate">
          {item.symbol}
          {item.owned && ' · w portfelu'}
        </span>
        {company?.loading && <StillLoading />}
      </span>
    </>
  );
  const row = (cells: ReactNode) => (
    <TableRow
      data-symbol={item.symbol}
      aria-busy={!company && !error}
      // Klika się cały wiersz; klawiatura trafia na przycisk z nazwą, którego kliknięcie dochodzi tutaj.
      onClick={company ? onToggle : undefined}
      className={cn('scroll-mt-3', company && 'cursor-pointer', open && 'border-b-0')}
    >
      {cells}
      <TableCell className={cn('w-10 pr-2 text-right', REMOVE)}>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-muted-foreground"
          disabled={removing}
          aria-label={`Usuń ${name} z watchlisty`}
          title="Usuń z watchlisty"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </TableCell>
    </TableRow>
  );

  if (!company) {
    return row(
      <>
        <TableCell className="w-full max-w-0 pl-4">{heading}</TableCell>
        <TableCell colSpan={COLUMN_COUNT - 2} className="whitespace-normal">
          {error ? (
            <span className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
              {researchError(error)}
              <Button
                variant="outline"
                size="icon"
                className="h-8 w-8 shrink-0"
                onClick={onRetry}
                disabled={retrying}
                aria-label={`Spróbuj ponownie: ${name}`}
              >
                <RefreshCw className={cn('h-3.5 w-3.5', retrying && 'animate-spin')} aria-hidden />
              </Button>
            </span>
          ) : (
            <span className="block h-5 min-w-32 animate-pulse rounded bg-muted" />
          )}
        </TableCell>
      </>,
    );
  }

  return (
    <Fragment>
      {row(
        <>
          <TableCell className="w-full max-w-0 pl-4">
            <button
              type="button"
              aria-expanded={open}
              className="block w-full min-w-0 cursor-pointer rounded text-left focus-visible:outline-2 focus-visible:outline-ring"
            >
              {heading}
            </button>
          </TableCell>
          <TableCell className="text-right font-medium tabular-nums">
            {formatNumber(company.price)}{' '}
            <span className="text-xs font-normal text-muted-foreground">
              {company.priceCurrency}
            </span>
          </TableCell>
          <TableCell className="text-right">
            <MetricValue cell={WATCHLIST_COLUMNS.day.cell(company)} />
          </TableCell>
          <TableCell className={CHART}>
            <Sparkline points={company.spark} className="h-8 w-28" />
          </TableCell>
          {COLUMNS.map(([id, className]) => (
            <TableCell key={id} className={cn('text-right', className)}>
              <MetricValue cell={WATCHLIST_COLUMNS[id].cell(company)} />
            </TableCell>
          ))}
        </>,
      )}
      {open && (
        <TableRow className="hover:bg-transparent">
          <TableCell colSpan={COLUMN_COUNT} className="whitespace-normal p-0">
            {/* Bez tego szerokie tabele w środku rozpychałyby całą listę. */}
            <div className="contain-inline-size">
              <CompanyDetails company={company} onRemove={onRemove} removing={removing} />
            </div>
          </TableCell>
        </TableRow>
      )}
    </Fragment>
  );
}
