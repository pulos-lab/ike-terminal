import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api-client';
import { errorToast } from '@/lib/error-toast';
import { QUERY_KEYS, invalidateFx } from '@/lib/query-keys';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { LoadingSpinner, EmptyState } from '@/components/ui/loading-spinner';
import { CcyChip } from '@/components/ui/ccy-chip';
import { ConfirmDeleteDialog } from '@/components/ui/confirm-delete-dialog';
import { AddFxExchangeDialog } from './AddFxExchangeDialog';
import { FxRateChart } from './FxRateChart';
import { FX_PAIR_META } from './fx-chart-data';
import { formatNumber, formatDate } from '@/lib/formatters';
import { Plus, Trash2, LineChart, X } from 'lucide-react';
import { ExpandableCard, ExpandableCardSubRow } from '@/components/ui/expandable-card';
import { toast } from 'sonner';
import { useToggleSet } from '@/hooks/useToggleSet';
import type { FxChartPair, FxExchangeRecord } from 'shared';

export function CurrencyExchangePage() {
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: QUERY_KEYS.fxHistory,
    queryFn: api.getFxHistory,
  });

  const { data: pricesData } = useQuery({
    queryKey: QUERY_KEYS.livePrices,
    queryFn: api.getLivePrices,
    staleTime: 5 * 60 * 1000,
  });

  const [addOpen, setAddOpen] = useState(false);
  const [deleting, setDeleting] = useState<FxExchangeRecord | null>(null);
  const [expandedFx, toggleFx] = useToggleSet<string>();
  // Wykres kursu pokazujemy dopiero po kliknięciu kafla pary — bez wyboru
  // nie montujemy komponentu, więc historia kursu nie jest pobierana.
  const [chartPair, setChartPair] = useState<FxChartPair | null>(null);

  const fx = pricesData?.fx;
  const usdEur = fx?.USDPLN && fx?.EURPLN ? fx.USDPLN / fx.EURPLN : null;

  const rateTiles: { pair: FxChartPair; value: number | null }[] = [
    { pair: 'USDPLN', value: fx?.USDPLN ?? null },
    { pair: 'EURPLN', value: fx?.EURPLN ?? null },
    { pair: 'USDEUR', value: usdEur },
  ];

  const deleteMutation = useMutation({
    mutationFn: ({ fromId, toId }: { fromId: number; toId: number }) =>
      api.deleteFxExchange(fromId, toId),
    onSuccess: () => {
      invalidateFx(queryClient);
      const ex = deleting;
      if (ex) {
        toast.success(
          `Usunięto wymianę ${ex.currencyFrom} → ${ex.currencyTo} (${formatNumber(ex.amountFrom)} ${ex.currencyFrom})`,
        );
      } else {
        toast.success('Usunięto wymianę.');
      }
      setDeleting(null);
    },
    onError: (e: Error) => errorToast('Nie udało się usunąć', e),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-end">
        <Button size="sm" onClick={() => setAddOpen(true)}>
          <Plus className="h-4 w-4" />
          Dodaj wymianę
        </Button>
      </div>

      <div className="grid grid-cols-3 gap-2 md:gap-3">
        {rateTiles.map(({ pair, value }) => {
          const active = chartPair === pair;
          return (
            <Card
              key={pair}
              // py-0: domyślne py-6 karty plus padding treści dawały kafel ~150 px
              // z liczbą zawieszoną w pustce — teraz rytm jak kafle w Transakcjach.
              className={`cursor-pointer py-0 transition-colors hover:border-primary/40 ${
                active ? 'border-primary/60 bg-primary/5' : ''
              }`}
            >
              <button
                type="button"
                aria-pressed={active}
                aria-label={`${FX_PAIR_META[pair].label} — ${active ? 'ukryj wykres kursu' : 'pokaż wykres kursu'}`}
                onClick={() => setChartPair(active ? null : pair)}
                className="w-full text-left"
              >
                <CardContent className="px-3 py-2.5 md:px-4 md:py-3">
                  <div className="flex items-center gap-1 text-[11px] md:text-sm text-muted-foreground">
                    {FX_PAIR_META[pair].label}
                    <LineChart className="h-3 w-3 md:h-3.5 md:w-3.5 opacity-60" />
                  </div>
                  <div className="text-base md:text-2xl font-bold tabular-nums tracking-tight">
                    {value !== null ? formatNumber(value, 4) : '—'}
                  </div>
                </CardContent>
              </button>
            </Card>
          );
        })}
      </div>

      {chartPair && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-base">
              Wykres kursu {FX_PAIR_META[chartPair].label}
            </CardTitle>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Zamknij wykres"
              onClick={() => setChartPair(null)}
            >
              <X className="h-4 w-4" />
            </Button>
          </CardHeader>
          <CardContent>
            {/* key = reset stanu „pełna historia" przy zmianie pary */}
            <FxRateChart key={chartPair} pair={chartPair} />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Historia wymian walut</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <LoadingSpinner />
          ) : !data?.exchanges?.length ? (
            <EmptyState
              message="Brak operacji walutowych. Zaimportuj historię transakcji lub dodaj wymianę ręcznie."
              action={{ label: 'Dodaj wymianę', onClick: () => setAddOpen(true) }}
            />
          ) : (
            <>
              <div className="md:hidden flex flex-col gap-2">
                {data.exchanges.map((ex: FxExchangeRecord, i: number) => {
                  const key = `${ex.fromOperationId ?? i}-${ex.toOperationId ?? i}`;
                  const isExpanded = expandedFx.has(key);
                  return (
                    <ExpandableCard
                      key={key}
                      expanded={isExpanded}
                      onToggle={() => toggleFx(key)}
                      expandedClassName="gap-1"
                      headerLeft={
                        <>
                          <CcyChip ccy={ex.currencyFrom} />
                          <span className="text-muted-foreground text-xs">→</span>
                          <CcyChip ccy={ex.currencyTo} />
                        </>
                      }
                      headerRight={
                        <span className="font-semibold text-sm tabular-nums shrink-0">
                          {formatNumber(ex.rate, 4)}
                        </span>
                      }
                      subHeader={
                        <ExpandableCardSubRow>
                          <span className="tabular-nums truncate">
                            <span className="text-muted-foreground">
                              −{formatNumber(ex.amountFrom)} {ex.currencyFrom}
                            </span>
                            <span className="text-muted-foreground mx-1">→</span>
                            <span className="text-gain">
                              +{formatNumber(ex.amountTo)} {ex.currencyTo}
                            </span>
                          </span>
                          <span className="text-muted-foreground tabular-nums shrink-0">
                            {formatDate(ex.date)}
                          </span>
                        </ExpandableCardSubRow>
                      }
                    >
                      <div className="flex justify-between gap-3 items-baseline">
                        <span className="text-muted-foreground">Wydano</span>
                        <span className="tabular-nums text-right text-muted-foreground">
                          −{formatNumber(ex.amountFrom)} {ex.currencyFrom}
                        </span>
                      </div>
                      <div className="flex justify-between gap-3 items-baseline">
                        <span className="text-muted-foreground">Otrzymano</span>
                        <span className="tabular-nums text-right text-gain">
                          +{formatNumber(ex.amountTo)} {ex.currencyTo}
                        </span>
                      </div>
                      <div className="flex justify-between gap-3 items-baseline">
                        <span className="text-muted-foreground">Kurs</span>
                        <span className="tabular-nums text-right">{formatNumber(ex.rate, 4)}</span>
                      </div>
                      {ex.source === 'manual' && (
                        <div className="flex justify-end pt-1">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={deleteMutation.isPending}
                            onClick={() => setDeleting(ex)}
                            className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
                          >
                            <Trash2 className="h-3 w-3 mr-1" />
                            Usuń
                          </Button>
                        </div>
                      )}
                    </ExpandableCard>
                  );
                })}
              </div>
              <div className="hidden md:block overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Data</TableHead>
                      <TableHead>Para</TableHead>
                      <TableHead className="text-right">Kurs</TableHead>
                      {/* Wymiana to zamiana jednej waluty na drugą, nie zysk ani strata —
                          kwoty bez czerwieni i zieleni, znak mówi o kierunku. */}
                      <TableHead className="text-right">Wydano</TableHead>
                      <TableHead className="text-right">Otrzymano</TableHead>
                      <TableHead className="w-[60px]"></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.exchanges.map((ex: FxExchangeRecord, i: number) => (
                      <TableRow key={i}>
                        <TableCell className="tabular-nums">{formatDate(ex.date)}</TableCell>
                        <TableCell>
                          <span className="inline-flex items-center gap-1">
                            <CcyChip ccy={ex.currencyFrom} />
                            <span className="text-muted-foreground text-xs">→</span>
                            <CcyChip ccy={ex.currencyTo} />
                          </span>
                        </TableCell>
                        <TableCell className="text-right font-medium tabular-nums">
                          {formatNumber(ex.rate, 4)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-muted-foreground">
                          −{formatNumber(ex.amountFrom)} {ex.currencyFrom}
                        </TableCell>
                        {/* Otrzymana kwota na zielono (decyzja użytkownika, wariant D):
                            widać, co wpłynęło na konto; wydana zostaje przygaszona. */}
                        <TableCell className="text-right tabular-nums text-gain">
                          +{formatNumber(ex.amountTo)} {ex.currencyTo}
                        </TableCell>
                        <TableCell>
                          {ex.source === 'manual' && (
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7 text-muted-foreground hover:text-destructive"
                              disabled={deleteMutation.isPending}
                              onClick={() => setDeleting(ex)}
                              aria-label="Usuń wymianę"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <AddFxExchangeDialog open={addOpen} onClose={() => setAddOpen(false)} />
      <ConfirmDeleteDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting?.fromOperationId && deleting?.toOperationId) {
            deleteMutation.mutate({
              fromId: deleting.fromOperationId,
              toId: deleting.toOperationId,
            });
          }
        }}
        description={
          deleting
            ? `Usunąć wymianę ${deleting.currencyFrom} → ${deleting.currencyTo} z ${formatDate(deleting.date)} (−${formatNumber(deleting.amountFrom)} ${deleting.currencyFrom})?`
            : ''
        }
        loading={deleteMutation.isPending}
      />
    </div>
  );
}
