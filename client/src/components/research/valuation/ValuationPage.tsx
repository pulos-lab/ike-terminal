import { useEffect, type KeyboardEvent } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import {
  SCENARIO_FIELDS,
  type SheetKey,
  type SheetValues,
  type ValuationResponse,
  type ValuationSheet,
} from 'shared';
import { Button } from '@/components/ui/button';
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
import { QUERY_KEYS } from '@/lib/query-keys';
import { untilResearchRefresh } from '@/lib/quote-refresh';
import { useLocalStorage } from '@/lib/use-local-storage';
import { cn } from '@/lib/utils';
import { isKnownField, withValue } from '@/lib/valuation-format';
import { researchError } from '../CompanyTile';
import { ForecastTable } from './ForecastTable';
import { HistoryCard } from './HistoryCard';
import { ResultTable } from './ResultTable';
import { ReturnBar } from './ReturnBar';
import { Card } from './sheet-ui';
import { TodayCard } from './TodayCard';
import { useSheetValues, type SaveState } from './use-sheet-values';
import { ValuationInfo, Warnings } from './ValuationInfo';

const pagePath = (symbol: string) => `/app/research/valuation/${encodeURIComponent(symbol)}`;

export function ValuationPage() {
  const { symbol } = useParams();
  const navigate = useNavigate();
  const [lastSymbol, setLastSymbol] = useLocalStorage<string | null>('valuation-last', null);
  const watchlist = useQuery({ queryKey: QUERY_KEYS.watchlist, queryFn: api.getWatchlist });
  const items = watchlist.data?.items ?? [];

  const valuation = useQuery({
    queryKey: QUERY_KEYS.valuation(symbol ?? ''),
    queryFn: () => api.getValuation(symbol!),
    enabled: symbol != null,
    refetchInterval: untilResearchRefresh,
    retry: (count, error) => count < 1 && !(error instanceof ApiError && error.status < 500),
  });
  const { data } = valuation;
  useEffect(() => {
    if (data) setLastSymbol(data.symbol);
  }, [data, setLastSymbol]);

  if (!symbol) {
    if (watchlist.isPending) return <Loading />;
    if (watchlist.isError && !watchlist.data) {
      return (
        <QueryErrorState
          error={watchlist.error}
          onRetry={() => watchlist.refetch()}
          retrying={watchlist.isFetching}
          title="Nie udało się wczytać listy spółek"
        />
      );
    }
    const first = items.find((i) => i.symbol === lastSymbol) ?? items[0];
    if (first) return <Navigate to={pagePath(first.symbol)} replace />;
    return (
      <div className="space-y-3 py-16 text-center text-sm text-muted-foreground">
        <p>Nie masz jeszcze spółek do wyceny.</p>
        <Button asChild variant="outline" size="sm">
          <Link to="/app/research">Dodaj spółkę do watchlisty</Link>
        </Button>
      </div>
    );
  }

  const companies = [
    ...items,
    ...(items.some((i) => i.symbol === symbol) ? [] : [{ symbol, name: data?.name ?? symbol }]),
  ].sort((a, b) => a.name.localeCompare(b.name, 'pl'));

  return (
    <div className="mx-auto max-w-[1120px] space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="text-lg font-semibold">Wycena</h1>
        <Select value={symbol} onValueChange={(next) => navigate(pagePath(next))}>
          <SelectTrigger className="h-9 w-full min-w-0 md:w-80" aria-label="Spółka">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {companies.map((c) => (
              <SelectItem key={c.symbol} value={c.symbol}>
                <span className="truncate">
                  {c.name} <span className="text-muted-foreground">{c.symbol}</span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {data ? (
        data.sheet ? (
          // Inna spółka albo nowy rok obrotowy = arkusz od nowa, bez cudzych wpisów.
          <Sheet key={`${data.symbol}|${data.sheet.firstYearEnd}`} data={data} sheet={data.sheet} />
        ) : data.loading ? (
          // Kontrola mogła zablokować wycenę tylko dlatego, że brakuje drugiego źródła.
          <Loading />
        ) : (
          <Blocked data={data} />
        )
      ) : valuation.isError ? (
        <div role="alert" className="space-y-3 py-16 text-center text-sm">
          <p>{researchError(valuation.error)}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => valuation.refetch()}
            disabled={valuation.isFetching}
          >
            <RefreshCw className={cn(valuation.isFetching && 'animate-spin')} aria-hidden />
            Spróbuj ponownie
          </Button>
        </div>
      ) : (
        <Loading />
      )}
    </div>
  );
}

const Loading = () => (
  <div className="flex justify-center py-16">
    <LoadingSpinner />
  </div>
);

function Blocked({ data }: { data: ValuationResponse }) {
  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-border bg-card p-5 text-sm">
        <h2 className="text-[15px] font-semibold">Tej spółki nie wyceniamy</h2>
        <p className="mt-1 text-muted-foreground">
          Dane nie przeszły kontroli, więc wynik mógłby być błędny.
        </p>
        <ul className="mt-3 list-disc space-y-1.5 pl-5">
          {data.findings
            .filter((f) => f.level === 'block')
            .map((f) => (
              <li key={f.message}>{f.message}</li>
            ))}
        </ul>
      </section>
      <Warnings data={data} shifted={0} />
      <ValuationInfo data={data} />
    </div>
  );
}

const SAVE_TEXT: Record<SaveState, string> = {
  idle: '',
  saving: 'Zapisuję…',
  saved: 'Zapisano',
  failed: 'Nie zapisano',
  demo: 'W demo zmiany nie są zapisywane',
};

/** Enter przechodzi do następnego pola, jak w arkuszu. */
function focusNext(e: KeyboardEvent<HTMLDivElement>) {
  if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return;
  const fields = [...e.currentTarget.querySelectorAll<HTMLInputElement>('[data-sheet-field]')];
  const next = fields[fields.indexOf(e.target) + (e.shiftKey ? -1 : 1)];
  if (next) next.focus();
  else e.target.blur();
}

function Sheet({ data, sheet }: { data: ValuationResponse; sheet: ValuationSheet }) {
  const { values, update, state, retry, shifted } = useSheetValues(data, sheet.firstYearEnd);

  const knownOnly = Object.fromEntries(
    Object.entries(values).filter(([key]) => isKnownField(key)),
  ) as SheetValues;
  const hasOwnAssumptions = Object.keys(values).length > Object.keys(knownOnly).length;

  const replace = (next: SheetValues, message: string) => {
    update(next);
    toast(message, { action: { label: 'Cofnij', onClick: () => update(values) } });
  };
  const clear = () => {
    let next = knownOnly;
    for (const field of SCENARIO_FIELDS) {
      for (const i of [0, 1, 2]) next = withValue(sheet, next, `${field}.${i}` as SheetKey, null);
    }
    replace(next, 'Założenia wyczyszczone');
  };

  const props = {
    sheet,
    values,
    onChange: (key: SheetKey, value: number | null) => update(withValue(sheet, values, key, value)),
  };

  return (
    <div className="space-y-4" onKeyDown={focusNext}>
      <ReturnBar {...props} />
      <Warnings data={data} shifted={shifted} />
      <TodayCard {...props} />
      <HistoryCard sheet={sheet} />
      <Card title="Prognoza i Twoje założenia" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-3 pb-2 pt-3.5 md:px-[18px]">
          <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[13px] text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="h-3.5 w-[22px] rounded border border-border bg-background" />
              dane
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-3.5 w-[22px] rounded border border-warning/50 bg-warning/15" />
              Twoje założenia
            </span>
            {Object.keys(values).length > 0 && (
              <span className="flex items-center gap-1.5">
                <span className="flex h-3.5 w-[22px] items-center justify-center rounded border border-primary text-primary ring-1 ring-primary">
                  <RotateCcw className="size-2.5" aria-hidden />
                </span>
                zmienione, strzałka przywraca
              </span>
            )}
            <span role="status">
              {SAVE_TEXT[state]}
              {state === 'failed' && (
                <button type="button" onClick={retry} className="ml-1.5 text-primary underline">
                  Ponów
                </button>
              )}
            </span>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!hasOwnAssumptions}
              onClick={() => replace(knownOnly, 'Wstawiliśmy propozycje')}
            >
              Wstaw propozycje
            </Button>
            <Button variant="outline" size="sm" onClick={clear}>
              Wyczyść żółte
            </Button>
          </div>
        </div>
        <ForecastTable {...props} />
      </Card>
      <ResultTable {...props} />
      <ValuationInfo data={data} />
    </div>
  );
}
