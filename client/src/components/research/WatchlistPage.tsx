import { useEffect, useMemo, useRef, useState } from 'react';
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type Query,
} from '@tanstack/react-query';
import type { ResearchCompany } from 'shared';
import { Input } from '@/components/ui/input';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { QueryErrorState } from '@/components/ui/query-error-state';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { api, ApiError } from '@/lib/api-client';
import { errorToast } from '@/lib/error-toast';
import { QUERY_KEYS } from '@/lib/query-keys';
import { untilQuoteRefresh } from '@/lib/quote-refresh';
import { sortValue, type WatchlistSort } from '@/lib/research-metrics';
import { useLocalStorage } from '@/lib/use-local-storage';
import { cn } from '@/lib/utils';
import { AddCompanyDialog } from './AddCompanyDialog';
import { CompanyTile } from './CompanyTile';

const FILTERS = [
  ['all', 'Wszystkie'],
  ['owned', 'W portfelu'],
  ['watched', 'Obserwowane'],
] as const;
type Filter = (typeof FILTERS)[number][0];

const SORTS: [WatchlistSort, string][] = [
  ['name', 'Nazwa'],
  ['day', 'Zmiana dziś'],
  ['sales', 'Sales Q/Q'],
  ['forwardPe', 'Forward P/E'],
  ['earnings', 'Najbliższe wyniki'],
];

export function WatchlistPage() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useLocalStorage<WatchlistSort>('watchlist-sort', 'name');
  const [expanded, setExpanded] = useState<string | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);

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

  const remove = useMutation({
    mutationFn: api.removeFromWatchlist,
    onSuccess: () => {
      setExpanded(null);
      return queryClient.invalidateQueries({ queryKey: QUERY_KEYS.watchlist });
    },
    onError: (err) => errorToast('Nie udało się usunąć spółki', err),
  });

  // Rozwinięty kafel przeskakuje do własnego wiersza — bez tego ucieka sprzed oczu.
  useEffect(() => {
    if (!expanded) return;
    gridRef.current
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
  const visible = items
    .map((item, i) => ({ item, query: companies[i], name: companies[i]?.data?.name || item.name }))
    .filter(
      ({ item, name }) =>
        (filter === 'all' || (filter === 'owned') === item.owned) &&
        `${name} ${item.name} ${item.symbol}`.toLowerCase().includes(needle),
    )
    .sort((a, b) => {
      const [x, y] = [a, b].map(({ query }) => sortValue(query?.data, sort) ?? Infinity);
      return (x === y ? 0 : x - y) || a.name.localeCompare(b.name, 'pl');
    });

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
          <div
            role="group"
            aria-label="Które spółki"
            className="flex flex-1 rounded-lg bg-muted p-0.5 md:flex-none"
          >
            {FILTERS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
                className={cn(
                  'h-8 flex-1 whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors',
                  filter === id
                    ? 'bg-primary/15 text-primary'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <Select value={sort} onValueChange={(v) => setSort(v as WatchlistSort)}>
            <SelectTrigger className="h-9 w-40 flex-1 md:flex-none" aria-label="Kolejność">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SORTS.map(([id, label]) => (
                <SelectItem key={id} value={id}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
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
      ) : visible.length === 0 ? (
        <p className="py-16 text-center text-sm text-muted-foreground">
          {items.length === 0
            ? 'Lista jest pusta. Dodaj pierwszą spółkę albo zaimportuj portfel.'
            : 'Żadna spółka nie pasuje do wyboru.'}
        </p>
      ) : (
        <div
          ref={gridRef}
          className="grid grid-flow-dense grid-cols-[repeat(auto-fill,minmax(min(270px,100%),1fr))] gap-3.5"
        >
          {visible.map(({ item, query }) => (
            <CompanyTile
              key={item.symbol}
              item={item}
              company={query?.data}
              error={query?.data ? null : query?.error}
              retrying={query?.isFetching ?? false}
              onRetry={() => query?.refetch()}
              expanded={expanded === item.symbol}
              onToggle={() => setExpanded((s) => (s === item.symbol ? null : item.symbol))}
              onRemove={() => remove.mutate(item.symbol)}
              removing={remove.isPending}
            />
          ))}
        </div>
      )}
    </div>
  );
}
