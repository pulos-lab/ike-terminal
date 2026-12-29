import { useEffect, useMemo, useRef, useState } from 'react';
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type Query,
} from '@tanstack/react-query';
import { LayoutGrid, List } from 'lucide-react';
import { toast } from 'sonner';
import type { ResearchCompany, WatchlistItem } from 'shared';
import { Input } from '@/components/ui/input';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { QueryErrorState } from '@/components/ui/query-error-state';
import { api, ApiError } from '@/lib/api-client';
import { errorToast } from '@/lib/error-toast';
import { QUERY_KEYS } from '@/lib/query-keys';
import { untilQuoteRefresh } from '@/lib/quote-refresh';
import { BY_NAME, compareCompanies, type WatchlistSort } from '@/lib/research-metrics';
import { useLocalStorage } from '@/lib/use-local-storage';
import { cn } from '@/lib/utils';
import { AddCompanyDialog } from './AddCompanyDialog';
import { CompanyTable } from './CompanyTable';
import { CompanyTile, type CompanyViewProps } from './CompanyTile';

const FILTERS = [
  ['all', 'Wszystkie'],
  ['owned', 'W portfelu'],
  ['other', 'Spoza portfela'],
] as const;
type Filter = (typeof FILTERS)[number][0];

const VIEWS = [
  ['tiles', 'Kafle', LayoutGrid],
  ['list', 'Lista', List],
] as const;
type View = (typeof VIEWS)[number][0];

const SEGMENTS = 'flex rounded-lg bg-muted p-0.5';
const segment = (active: boolean) =>
  cn(
    'h-8 whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors',
    active ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:text-foreground',
  );

export function WatchlistPage() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [view, setView] = useLocalStorage<View>('watchlist-view', 'tiles');
  const [sort, setSort] = useLocalStorage<WatchlistSort>('watchlist-list-sort', BY_NAME);
  const [expanded, setExpanded] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const watchlist = useQuery({ queryKey: QUERY_KEYS.watchlist, queryFn: api.getWatchlist });
  const items = useMemo(() => watchlist.data?.items ?? [], [watchlist.data]);
  const companies = useQueries({
    queries: items.map(({ symbol }) => ({
      queryKey: QUERY_KEYS.researchCompany(symbol),
      queryFn: () => api.getResearchCompany(symbol),
      refetchInterval: (query: Query<ResearchCompany>) =>
        untilQuoteRefresh(query.state.data?.quoteRefreshAt, false),
      // „Nie ma takiej spółki” nie zmieni się od ponowienia.
      retry: (count: number, error: unknown) =>
        count < 1 && !(error instanceof ApiError && error.status < 500),
    })),
  });

  const reload = () => queryClient.invalidateQueries({ queryKey: QUERY_KEYS.watchlist });
  const restore = useMutation({
    mutationFn: api.addToWatchlist,
    onSuccess: reload,
    onError: (err) => errorToast('Nie udało się przywrócić spółki', err),
  });
  const remove = useMutation({
    mutationFn: ({ symbol }: WatchlistItem) => api.removeFromWatchlist(symbol),
    onSuccess: (_, { symbol, name, owned }) => {
      setExpanded((s) => (s === symbol ? null : s));
      toast(`Usunięto z watchlisty: ${name}`, {
        description: owned ? 'Pozycja w portfelu zostaje bez zmian.' : undefined,
        action: { label: 'Cofnij', onClick: () => restore.mutate(symbol) },
      });
      return reload();
    },
    onError: (err) => errorToast('Nie udało się usunąć spółki', err),
  });

  // Rozwinięty kafel przeskakuje do własnego wiersza, a w liście zamyka się poprzednia
  // spółka — bez przewinięcia otwarta uciekałaby sprzed oczu.
  useEffect(() => {
    if (!expanded) return;
    listRef.current
      ?.querySelector(`[data-symbol="${CSS.escape(expanded)}"]`)
      ?.scrollIntoView?.({ block: 'start' });
  }, [expanded]);

  if (watchlist.isError && !watchlist.data) {
    return (
      <QueryErrorState
        error={watchlist.error}
        onRetry={() => watchlist.refetch()}
        retrying={watchlist.isFetching}
        title="Nie udało się wczytać watchlisty"
      />
    );
  }

  const needle = search.trim().toLowerCase();
  // Bez spółek spoza portfela nie ma czego filtrować.
  const mixed = items.some((i) => i.owned) && items.some((i) => !i.owned);
  const rows: CompanyViewProps[] = items
    .map((item, i) => ({ item, query: companies[i], company: companies[i]?.data }))
    .map((row) => ({ ...row, name: row.company?.name || row.item.name }))
    .filter(
      ({ item, name }) =>
        (!mixed || filter === 'all' || (filter === 'owned') === item.owned) &&
        `${name} ${item.name} ${item.symbol}`.toLowerCase().includes(needle),
    )
    .sort(compareCompanies(view === 'list' ? sort : BY_NAME))
    .map(({ item, query, company, name }) => ({
      item,
      company,
      error: company ? null : query?.error,
      retrying: query?.isFetching ?? false,
      onRetry: () => query?.refetch(),
      expanded: expanded === item.symbol,
      onToggle: () => setExpanded((s) => (s === item.symbol ? null : item.symbol)),
      onRemove: () => remove.mutate({ ...item, name }),
      removing: remove.isPending,
    }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold">Watchlista</h1>
        <div className="flex w-full flex-wrap items-center gap-2 md:w-auto">
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Szukaj na liście"
            aria-label="Szukaj na liście"
            className="h-9 w-full md:w-44"
          />
          {mixed && (
            <div
              role="group"
              aria-label="Które spółki"
              className={cn(SEGMENTS, 'w-full md:w-auto')}
            >
              {FILTERS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={filter === id}
                  onClick={() => setFilter(id)}
                  className={cn(segment(filter === id), 'flex-1')}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <div role="group" aria-label="Widok" className={SEGMENTS}>
            {VIEWS.map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                aria-pressed={view === id}
                aria-label={label}
                title={label}
                onClick={() => setView(id)}
                className={segment(view === id)}
              >
                <Icon className="h-4 w-4" aria-hidden />
              </button>
            ))}
          </div>
          <AddCompanyDialog />
        </div>
      </div>

      {watchlist.data?.incomplete && (
        <p className="text-sm text-muted-foreground">
          Nie udało się odczytać jednego z portfeli, więc lista może być niepełna.
        </p>
      )}

      {watchlist.isPending ? (
        <div className="flex justify-center py-16">
          <LoadingSpinner />
        </div>
      ) : rows.length === 0 ? (
        <p className="py-16 text-center text-sm text-muted-foreground">
          {items.length === 0
            ? 'Lista jest pusta. Dodaj pierwszą spółkę albo zaimportuj portfel.'
            : 'Żadna spółka nie pasuje do wyboru.'}
        </p>
      ) : (
        <div ref={listRef}>
          {view === 'list' ? (
            <CompanyTable rows={rows} sort={sort} onSort={setSort} />
          ) : (
            <div className="grid grid-flow-dense grid-cols-[repeat(auto-fill,minmax(min(270px,100%),1fr))] gap-3.5">
              {rows.map((row) => (
                <CompanyTile key={row.item.symbol} {...row} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
