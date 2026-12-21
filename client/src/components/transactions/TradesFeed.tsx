import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { api } from '@/lib/api-client';
import { describeError } from '@/lib/error-toast';
import { QUERY_KEYS, invalidatePortfolio } from '@/lib/query-keys';
import { countPl, formatNumber, formatDate, formatQuantity, PL_TX } from '@/lib/formatters';
import { LoadingSpinner, EmptyState } from '@/components/ui/loading-spinner';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { CcyChip } from '@/components/ui/ccy-chip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { DeleteTransactionDialog } from './DeleteTransactionDialog';
import { cn } from '@/lib/utils';
import { Search, Info, Pencil, Trash2, Check, X, Loader2 } from 'lucide-react';
import { ArrowLeftRight } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { TransactionWithMeta } from 'shared';
import { ExportCsvButton } from '@/components/shared/ExportCsvButton';
import { TRANSACTION_COLUMNS } from '@/lib/csv-columns';
import { TickerLabel } from '@/components/ui/ticker-label';

// useSyncExternalStore na matchMedia — idiomatic React 18. Tailwind md: breakpoint = 768px.
// Renderujemy TYLKO jeden widok (desktop ALBO mobile), a nie oba z display hacks — eliminuje
// podwójny render-tree (6340 rows × 2 views = 12680 zbędnych nodów + 12680 buttonów).
function useIsDesktop(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const mql = window.matchMedia('(min-width: 768px)');
      mql.addEventListener('change', cb);
      return () => mql.removeEventListener('change', cb);
    },
    () => window.matchMedia('(min-width: 768px)').matches,
    () => true, // SSR fallback (nieużywane, ale wymagane)
  );
}

/**
 * Tooltip z opisem syntetycznej transakcji (Radix zamiast native `title` — native
 * miał 1-2s delay zanim się pokazał). Parsuje URL jako klikalny link.
 */
function SyntheticOriginTooltip({ origin }: { origin: string }) {
  // "Wykup w ofercie skupu MOSTALZAB — 333 szt @ 11.50 PLN (cena z tender-offers-map, źródło: https://stockwatch.pl/…)"
  const urlMatch = origin.match(/(https?:\/\/\S+?)(?:[.,;)\s]|$)/);
  const url = urlMatch?.[1];
  const textWithoutUrl = url
    ? origin
        .replace(url, '')
        .replace(/,?\s*źródło:\s*$/i, '')
        .replace(/\s*\(\s*\)\s*$/, '')
        .trim()
    : origin;

  return (
    <Tooltip delayDuration={150}>
      <TooltipTrigger asChild>
        <span className="inline-flex cursor-help">
          <Info
            className="h-3 w-3 text-amber-500/80 shrink-0"
            aria-label="Transakcja wygenerowana automatycznie"
          />
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-sm text-xs">
        <p className="font-medium mb-1">Transakcja wygenerowana automatycznie</p>
        <p className="text-muted-foreground">{textWithoutUrl}</p>
        {url && (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-1 inline-block text-primary underline break-all"
            onClick={(e) => e.stopPropagation()}
          >
            Źródło ↗
          </a>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

/** Badge dla transakcji z przypisania/wykonania opcji — akcje po cenie strike, nie po rynku. */
function OptionEventBadge({ event }: { event: 'assignment' | 'exercise' }) {
  const label = event === 'assignment' ? 'przypisanie' : 'wykonanie';
  return (
    <Tooltip delayDuration={150}>
      <TooltipTrigger asChild>
        <span className="ml-1 inline-flex items-center rounded bg-violet-500/15 px-1 py-0 text-[10px] font-semibold text-violet-400 cursor-help shrink-0">
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs text-xs">
        Akcje objęte z {label === 'przypisanie' ? 'przypisania' : 'wykonania'} opcji — po cenie
        wykonania (strike), nie po kursie rynkowym.
      </TooltipContent>
    </Tooltip>
  );
}

interface EditForm {
  date: string;
  side: 'K' | 'S';
  quantity: string;
  price: string;
  commission: string;
  /** Waluta zakupu — '' = równa walucie notowania (brak przewalutowania). */
  paymentCurrency: string;
  fxRate: string;
  /** Quote currency snapshot (read-only) — żeby UI mogło policzyć showFxRate. */
  quoteCurrency: string;
}

// TradesFeed jest memoizowany — bez tego każdy setTab w parent (TradesPage) re-renderuje
// funkcję body i tworzy 6340 elementów JSX na nowo, przez co React.createElement × 6340
// + reconciliation O(n) = ~100-300ms "zawieszka" na każde przełączenie tabu.
// Komponent nie ma propsów, więc memo zawsze zwraca prev (bail-out) — re-renderuje
// się tylko gdy jego własny state (search, editingId, deleteTarget) się zmieni.
export const TradesFeed = memo(function TradesFeed() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isDesktop = useIsDesktop();
  const { data, isLoading } = useQuery({
    queryKey: QUERY_KEYS.transactions,
    queryFn: () => api.getTransactions(),
  });

  const [search, setSearch] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<EditForm>({
    date: '',
    side: 'K',
    quantity: '',
    price: '',
    commission: '0',
    paymentCurrency: '',
    fxRate: '',
    quoteCurrency: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TransactionWithMeta | null>(null);

  const rows: TransactionWithMeta[] = data?.transactions || [];

  const filtered = useMemo(() => {
    if (!search.trim()) return rows;
    const q = search.toLowerCase();
    return rows.filter(
      (r) =>
        r.ticker?.toLowerCase().includes(q) ||
        r.isin?.toLowerCase().includes(q) ||
        r.paperName?.toLowerCase().includes(q),
    );
  }, [rows, search]);

  // sort descending by date
  const sorted = useMemo(
    () => [...filtered].sort((a, b) => b.date.localeCompare(a.date)),
    [filtered],
  );

  const updateMutation = useMutation({
    mutationFn: ({
      id,
      body,
    }: {
      id: number;
      body: Partial<{
        date: string;
        side: 'K' | 'S';
        quantity: number;
        price: number;
        commission: number;
        paymentCurrency: string;
        fxRate: number;
      }>;
    }) => api.updateTransaction(id, body),
    onSuccess: () => {
      invalidatePortfolio(queryClient);
      setEditingId(null);
      setError(null);
    },
    onError: (err: Error) => setError(describeError(err)),
  });

  // useTransition — state update wrzucany do low-priority queue. React robi reconciliation
  // 6000+ wierszy w tle, browser pozostaje responsywny (scroll, hover, input działają).
  // User nie czuje freezu na 1-2s mimo że React wciąż ma robotę O(n) do zrobienia.
  const [, startTransition] = useTransition();

  // Stabilne handlery przez useCallback — kluczowe, żeby memo NormalRow nie re-renderowała
  // 6000+ wierszy przy każdym setEditingId / setDeleteTarget.
  const startEdit = useCallback((tx: TransactionWithMeta) => {
    if (tx.id == null) return;
    startTransition(() => {
      setEditingId(tx.id!);
      const paymentCcy = tx.paymentCurrency || tx.currency;
      // Prowizja w bazie jest w walucie notowania (quote). Dla edycji konwertujemy na
      // paymentCurrency by user widział kwotę zgodną z tym co broker pobrał.
      const fxNum = tx.fxRate || 0;
      const commDisplay =
        paymentCcy !== tx.currency && fxNum > 0 ? tx.commission * fxNum : tx.commission;
      setEditForm({
        date: tx.date.slice(0, 10),
        side: tx.side,
        quantity: tx.quantity.toString(),
        price: tx.price.toString(),
        commission: (Math.round(commDisplay * 100) / 100).toString(),
        paymentCurrency: paymentCcy === tx.currency ? '' : paymentCcy,
        fxRate: tx.fxRate ? tx.fxRate.toString() : '',
        quoteCurrency: tx.currency,
      });
      setError(null);
    });
  }, []);

  const cancelEdit = useCallback(() => {
    startTransition(() => {
      setEditingId(null);
      setError(null);
    });
  }, []);

  const saveEdit = useCallback(() => {
    if (editingId == null) return;
    const qty = parseFloat(editForm.quantity);
    const prc = parseFloat(editForm.price);
    const comm = parseFloat(editForm.commission) || 0;
    if (!editForm.date || !qty || qty <= 0 || !prc || prc <= 0) {
      setError('Uzupełnij poprawnie wszystkie pola (data, ilość > 0, cena > 0)');
      return;
    }
    // Payment currency: '' = takie samo jak quote (brak FX). Wysyłamy explicit żeby backend mógł
    // wyzerować ewentualne stare przewalutowanie. Backend traktuje pusty string jak fallback do quote.
    const paymentCcy = editForm.paymentCurrency || editForm.quoteCurrency;
    const fxNum = parseFloat(editForm.fxRate);
    const hasFx = paymentCcy !== editForm.quoteCurrency && fxNum > 0;
    const sendFx = hasFx ? fxNum : 0;
    // Pole prowizji w edycji jest w paymentCurrency (gdy ≠ quote). Konwertujemy do quote.
    const commQuote = hasFx ? comm / fxNum : comm;
    updateMutation.mutate({
      id: editingId,
      body: {
        date: editForm.date,
        side: editForm.side,
        quantity: qty,
        price: prc,
        commission: Math.round(commQuote * 100) / 100,
        paymentCurrency: paymentCcy,
        fxRate: sendFx,
      },
    });
  }, [editingId, editForm, updateMutation]);

  const requestDelete = useCallback((tx: TransactionWithMeta) => {
    if (tx.id == null) return;
    startTransition(() => setDeleteTarget(tx));
  }, []);

  if (isLoading) return <LoadingSpinner />;
  if (!rows.length)
    return (
      <EmptyState
        icon={ArrowLeftRight}
        message="Brak transakcji. Wgraj historię od brokera albo dodaj pierwszą transakcję przyciskiem powyżej."
        action={{ label: 'Przejdź do importu', onClick: () => navigate('/app/import') }}
      />
    );

  const isEditValid =
    !!editForm.date && parseFloat(editForm.quantity) > 0 && parseFloat(editForm.price) > 0;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Szukaj ticker, ISIN..."
            className="h-8 pl-8 text-xs"
          />
        </div>
        <span className="text-xs text-muted-foreground ml-auto tabular-nums">
          {countPl(sorted.length, ...PL_TX)}
        </span>
        {/* Eksportuje to, co widać — po wyszukiwaniu, w kolejności listy. */}
        <ExportCsvButton kind="transakcje" rows={sorted} columns={TRANSACTION_COLUMNS} />
      </div>

      {error && (
        <div
          className="rounded-md bg-destructive/10 border border-destructive/20 px-3 py-2 text-xs text-destructive"
          role="alert"
        >
          {error}
        </div>
      )}

      {/* Desktop table — powyżej 500 wierszy wirtualizacja (renderuje ~30
          widocznych), poniżej zwykła tabela (pełny Ctrl+F, natywny scroll). */}
      {isDesktop && sorted.length > 500 ? (
        <VirtualTable
          rows={sorted}
          editingId={editingId}
          editForm={editForm}
          setEditForm={setEditForm}
          isEditValid={isEditValid}
          updatePending={updateMutation.isPending}
          saveEdit={saveEdit}
          cancelEdit={cancelEdit}
          onEdit={startEdit}
          onDelete={requestDelete}
        />
      ) : isDesktop ? (
        <SimpleTable
          rows={sorted}
          editingId={editingId}
          editForm={editForm}
          setEditForm={setEditForm}
          isEditValid={isEditValid}
          updatePending={updateMutation.isPending}
          saveEdit={saveEdit}
          cancelEdit={cancelEdit}
          onEdit={startEdit}
          onDelete={requestDelete}
        />
      ) : null}

      {/* Mobile cards — renderujemy TYLKO gdy wąski viewport */}
      {!isDesktop && (
        <div className="flex flex-col gap-2">
          {sorted.map((tx, i) => {
            const paymentCcy = tx.paymentCurrency || tx.currency;
            const autoFx = paymentCcy !== tx.currency;
            const isEditing = tx.id != null && editingId === tx.id;
            const pln = valuePln(tx);

            if (isEditing) {
              return (
                <div
                  key={tx.id ?? i}
                  className="flex flex-col gap-2 rounded-xl bg-card border border-primary/40 p-3"
                >
                  <div className="flex items-center gap-2">
                    <TickerLabel ticker={tx.ticker} className="font-mono font-semibold text-sm" />
                    <span className="text-[10px] text-muted-foreground">Edycja</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="flex flex-col gap-1">
                      <label className="text-[10px] text-muted-foreground">Data</label>
                      <Input
                        type="date"
                        value={editForm.date}
                        onChange={(e) => setEditForm({ ...editForm, date: e.target.value })}
                        className="h-8 text-xs"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <label className="text-[10px] text-muted-foreground">K/S</label>
                      <Select
                        value={editForm.side}
                        onValueChange={(v: 'K' | 'S') => setEditForm({ ...editForm, side: v })}
                      >
                        <SelectTrigger className="h-8" size="sm">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="K">K</SelectItem>
                          <SelectItem value="S">S</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="flex flex-col gap-1">
                      <label className="text-[10px] text-muted-foreground">Ilość</label>
                      <Input
                        type="number"
                        step="0.0001"
                        min="0"
                        value={editForm.quantity}
                        onChange={(e) => setEditForm({ ...editForm, quantity: e.target.value })}
                        className="h-8 text-right text-xs"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <label className="text-[10px] text-muted-foreground">Cena</label>
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        value={editForm.price}
                        onChange={(e) => setEditForm({ ...editForm, price: e.target.value })}
                        className="h-8 text-right text-xs"
                      />
                    </div>
                    <div className="flex flex-col gap-1 col-span-2">
                      <label className="text-[10px] text-muted-foreground">
                        Prowizja{' '}
                        <span className="opacity-60">
                          ({editForm.paymentCurrency || editForm.quoteCurrency || tx.currency})
                        </span>
                      </label>
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        value={editForm.commission}
                        onChange={(e) => setEditForm({ ...editForm, commission: e.target.value })}
                        className="h-8 text-right text-xs"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <label className="text-[10px] text-muted-foreground">
                        Waluta zakupu{' '}
                        <span className="opacity-60">
                          (notow.: {editForm.quoteCurrency || tx.currency})
                        </span>
                      </label>
                      <Select
                        value={editForm.paymentCurrency || editForm.quoteCurrency || tx.currency}
                        onValueChange={(v) => {
                          const qc = editForm.quoteCurrency || tx.currency;
                          setEditForm({
                            ...editForm,
                            paymentCurrency: v === qc ? '' : v,
                          });
                        }}
                      >
                        <SelectTrigger className="h-8" size="sm">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {Array.from(
                            new Set([
                              editForm.quoteCurrency || tx.currency,
                              'PLN',
                              'USD',
                              'EUR',
                              'GBP',
                            ]),
                          ).map((c) => (
                            <SelectItem key={c} value={c}>
                              {c}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="flex flex-col gap-1">
                      <label className="text-[10px] text-muted-foreground">Kurs FX</label>
                      <Input
                        type="number"
                        step="0.0001"
                        min="0"
                        value={editForm.fxRate}
                        onChange={(e) => setEditForm({ ...editForm, fxRate: e.target.value })}
                        disabled={
                          !editForm.paymentCurrency ||
                          editForm.paymentCurrency === (editForm.quoteCurrency || tx.currency)
                        }
                        placeholder="0.0000"
                        className="h-8 text-right text-xs"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-1">
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={saveEdit}
                      disabled={!isEditValid || updateMutation.isPending}
                      className="text-gain"
                    >
                      {updateMutation.isPending ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Check className="h-3 w-3" />
                      )}
                      Zapisz
                    </Button>
                    <Button size="xs" variant="ghost" onClick={cancelEdit}>
                      <X className="h-3 w-3" />
                      Anuluj
                    </Button>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={tx.id ?? i}
                className="flex items-center gap-3 rounded-xl bg-card border border-border p-3"
              >
                <SideChip side={tx.side} size="lg" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 mb-0.5">
                    <TickerLabel ticker={tx.ticker} className="font-mono font-semibold text-sm" />
                    {tx.syntheticOrigin && <SyntheticOriginTooltip origin={tx.syntheticOrigin} />}
                    {tx.optionEvent && <OptionEventBadge event={tx.optionEvent} />}
                    {autoFx ? (
                      <Tooltip delayDuration={150}>
                        <TooltipTrigger asChild>
                          <span className="inline-flex items-center gap-0.5 text-[9px] text-muted-foreground cursor-help">
                            <CcyChip ccy={paymentCcy} />
                            <span className="text-amber-500/80">⇋</span>
                            <CcyChip ccy={tx.currency} />
                          </span>
                        </TooltipTrigger>
                        <TooltipContent className="text-xs">
                          Auto-przewalutowanie: broker zamienił {paymentCcy} na {tx.currency} przy
                          realizacji zlecenia.
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      <CcyChip ccy={tx.currency} />
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground tabular-nums">
                    {formatDate(tx.date)} · {formatQuantity(tx.quantity)} ×{' '}
                    {formatNumber(quotePrice(tx))}
                  </p>
                </div>
                <div className="text-right flex-shrink-0">
                  <p
                    className="text-sm font-semibold tabular-nums"
                    title={pln == null ? 'Brak kursu FX — nie można przeliczyć na PLN' : undefined}
                  >
                    {pln != null ? `${formatNumber(pln)} zł` : '—'}
                  </p>
                  <p className="text-[10px] text-muted-foreground tabular-nums">
                    {formatNumber(tx.value)} {tx.currency}
                  </p>
                </div>
                {tx.id != null && (
                  <div className="flex flex-col gap-1">
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      onClick={() => startEdit(tx)}
                      aria-label="Edytuj"
                      className="h-6 w-6"
                    >
                      <Pencil className="h-3 w-3" />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      onClick={() => requestDelete(tx)}
                      aria-label="Usuń"
                      className="h-6 w-6 text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <DeleteTransactionDialog
        target={
          deleteTarget && deleteTarget.id != null
            ? {
                id: deleteTarget.id,
                date: deleteTarget.date,
                ticker: deleteTarget.ticker,
                isin: deleteTarget.isin,
                side: deleteTarget.side,
                quantity: deleteTarget.quantity,
                price: deleteTarget.price,
                commission: deleteTarget.commission,
                currency: deleteTarget.currency,
                syntheticOrigin: deleteTarget.syntheticOrigin,
              }
            : null
        }
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
});

// ============ Virtual Table ============
const ROW_HEIGHT = 40;

interface VirtualTableProps {
  rows: TransactionWithMeta[];
  editingId: number | null;
  editForm: EditForm;
  setEditForm: (f: EditForm) => void;
  isEditValid: boolean;
  updatePending: boolean;
  saveEdit: () => void;
  cancelEdit: () => void;
  onEdit: (tx: TransactionWithMeta) => void;
  onDelete: (tx: TransactionWithMeta) => void;
}

function VirtualTable({
  rows,
  editingId,
  editForm,
  setEditForm,
  isEditValid,
  updatePending,
  saveEdit,
  cancelEdit,
  onEdit,
  onDelete,
}: VirtualTableProps) {
  const parentRef = useRef<HTMLDivElement>(null);

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 30,
  });

  return (
    <div ref={parentRef} className="overflow-auto" style={{ maxHeight: 'calc(100vh - 280px)' }}>
      <table className="w-full text-sm">
        {/* bg-card, nie bg-background — tabela siedzi w <Card>; tło strony na sticky
            nagłówku tworzyło czarny pasek widoczny tylko przy >500 wierszach
            (SimpleTable poniżej progu ma przezroczysty nagłówek na tle karty). */}
        <thead className="sticky top-0 bg-card z-10">
          <tr className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold border-b border-border">
            <th className="text-left py-2 pr-4">Data</th>
            <th className="text-left py-2 pr-4">Ticker</th>
            <th className="text-left py-2 pr-4" title="Waluta rozliczenia — co zapłaciłeś">
              Waluta zakupu
            </th>
            <th className="text-left py-2 pr-4">Strona</th>
            <th className="text-right py-2 pr-4">Ilość</th>
            <th className="text-right py-2 pr-4">Cena</th>
            <th className="text-left py-2 pr-4" title="Waluta kwotowania papieru na giełdzie">
              Kwotowanie
            </th>
            <th className="text-right py-2 pr-4">Prow.</th>
            <th className="text-right py-2 pr-4">Wartość PLN</th>
            <th className="text-right py-2 w-[90px]"></th>
          </tr>
        </thead>
        <tbody>
          {rowVirtualizer.getVirtualItems().length > 0 && (
            <tr>
              <td
                colSpan={10}
                style={{
                  height: rowVirtualizer.getVirtualItems()[0].start,
                  padding: 0,
                  border: 'none',
                }}
              />
            </tr>
          )}
          {rowVirtualizer.getVirtualItems().map((virtualRow) => {
            const tx = rows[virtualRow.index];
            const key = tx.id ?? `row-${virtualRow.index}`;
            const isEditing = tx.id != null && editingId === tx.id;
            if (isEditing) {
              return (
                <EditRow
                  key={key}
                  tx={tx}
                  editForm={editForm}
                  setEditForm={setEditForm}
                  isEditValid={isEditValid}
                  updatePending={updatePending}
                  saveEdit={saveEdit}
                  cancelEdit={cancelEdit}
                />
              );
            }
            return <NormalRow key={key} tx={tx} onEdit={onEdit} onDelete={onDelete} />;
          })}
          {rowVirtualizer.getVirtualItems().length > 0 && (
            <tr>
              <td
                colSpan={10}
                style={{
                  height:
                    rowVirtualizer.getTotalSize() -
                    (rowVirtualizer.getVirtualItems().at(-1)?.end ?? 0),
                  padding: 0,
                  border: 'none',
                }}
              />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

// ============ Simple Table (≤500 rows — no virtualization) ============

function SimpleTable({
  rows,
  editingId,
  editForm,
  setEditForm,
  isEditValid,
  updatePending,
  saveEdit,
  cancelEdit,
  onEdit,
  onDelete,
}: VirtualTableProps) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold border-b border-border">
            <th className="text-left py-2 pr-4">Data</th>
            <th className="text-left py-2 pr-4">Ticker</th>
            <th className="text-left py-2 pr-4" title="Waluta rozliczenia — co zapłaciłeś">
              Waluta zakupu
            </th>
            <th className="text-left py-2 pr-4">Strona</th>
            <th className="text-right py-2 pr-4">Ilość</th>
            <th className="text-right py-2 pr-4">Cena</th>
            <th className="text-left py-2 pr-4" title="Waluta kwotowania papieru na giełdzie">
              Kwotowanie
            </th>
            <th className="text-right py-2 pr-4">Prow.</th>
            <th className="text-right py-2 pr-4">Wartość PLN</th>
            <th className="text-right py-2 w-[90px]"></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((tx, i) => {
            const key = tx.id ?? `row-${i}`;
            const isEditing = tx.id != null && editingId === tx.id;
            if (isEditing) {
              return (
                <EditRow
                  key={key}
                  tx={tx}
                  editForm={editForm}
                  setEditForm={setEditForm}
                  isEditValid={isEditValid}
                  updatePending={updatePending}
                  saveEdit={saveEdit}
                  cancelEdit={cancelEdit}
                />
              );
            }
            return <NormalRow key={key} tx={tx} onEdit={onEdit} onDelete={onDelete} />;
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Wartość transakcji w PLN. `null` gdy nie da się przeliczyć (waluta obca bez
 * kursu FX) — UI pokazuje wtedy "—" zamiast udawać, że surowa kwota to złotówki.
 */
function valuePln(tx: TransactionWithMeta): number | null {
  if (tx.currency === 'PLN') return tx.total;
  if (tx.fxRate && tx.fxRate > 0) return tx.total * tx.fxRate;
  return null;
}

// ============ Row components ============
// NormalRow jest memoizowany — to kluczowe dla wydajności. Bez memo każdy setEditingId /
// setDeleteTarget re-renderuje wszystkie 6000+ wierszy (każdy z 10 <td> + 2 <Button>),
// co w dev mode bierze 300-500 ms. Z memo + stabilnymi handlerami (useCallback w parent),
// zmiana editingId re-renderuje tylko jeden wiersz — target.

interface NormalRowProps {
  tx: TransactionWithMeta;
  onEdit: (tx: TransactionWithMeta) => void;
  onDelete: (tx: TransactionWithMeta) => void;
}

/** Cena w walucie kwotowania — gdy autoFx i fxRate dostępny, przelicz z PLN na quote currency. */
function quotePrice(tx: TransactionWithMeta): number {
  const autoFx = (tx.paymentCurrency || tx.currency) !== tx.currency;
  if (autoFx && tx.fxRate && tx.fxRate > 0) return tx.price / tx.fxRate;
  return tx.price;
}

const NormalRow = memo(function NormalRow({ tx, onEdit, onDelete }: NormalRowProps) {
  const paymentCcy = tx.paymentCurrency || tx.currency;
  const autoFx = paymentCcy !== tx.currency;
  const pln = valuePln(tx);
  // content-visibility: auto — browser skipuje layout + paint dla wierszy poza viewportem.
  // contain-intrinsic-size: rezerwuje miejsce w scrollu. Razem to natywny mechanizm
  // "lazy rendering" bez React-level wirtualizacji — skaluje layout z O(n) do O(widocznych).
  return (
    <tr
      className="border-b border-border/50 hover:bg-accent/40"
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 40px' }}
    >
      <td className="py-2.5 pr-4 text-muted-foreground tabular-nums">{formatDate(tx.date)}</td>
      <td className="py-2.5 pr-4 font-mono font-semibold">
        <span className="inline-flex items-center gap-1">
          <TickerLabel ticker={tx.ticker} />
          {tx.syntheticOrigin && <SyntheticOriginTooltip origin={tx.syntheticOrigin} />}
          {tx.optionEvent && <OptionEventBadge event={tx.optionEvent} />}
        </span>
      </td>
      <td className="py-2.5 pr-4">
        <CcyChip ccy={paymentCcy} />
        {autoFx && (
          <Tooltip delayDuration={150}>
            <TooltipTrigger asChild>
              <span className="ml-1 text-[9px] text-amber-500/80 cursor-help">⇋</span>
            </TooltipTrigger>
            <TooltipContent className="text-xs">
              Auto-przewalutowanie: broker zamienił {paymentCcy} na {tx.currency} przy realizacji
              zlecenia.
            </TooltipContent>
          </Tooltip>
        )}
      </td>
      <td className="py-2.5 pr-4">
        <SideChip side={tx.side} />
      </td>
      <td className="py-2.5 pr-4 text-right tabular-nums">{formatQuantity(tx.quantity)}</td>
      <td className="py-2.5 pr-4 text-right tabular-nums">{formatNumber(quotePrice(tx))}</td>
      <td className="py-2.5 pr-4">
        <CcyChip ccy={tx.currency} />
      </td>
      <td className="py-2.5 pr-4 text-right text-muted-foreground tabular-nums text-xs">
        {tx.commission > 0 ? formatNumber(tx.commission) : '—'}
      </td>
      <td
        className="py-2.5 pr-4 text-right tabular-nums font-medium"
        title={pln == null ? 'Brak kursu FX — nie można przeliczyć na PLN' : undefined}
      >
        {pln != null ? formatNumber(pln) : '—'}
      </td>
      <td className="py-2.5 text-right">
        {tx.id != null && (
          <div className="inline-flex gap-0.5">
            <Button
              size="icon-xs"
              variant="ghost"
              onClick={() => onEdit(tx)}
              aria-label="Edytuj"
              title="Edytuj"
              className="h-6 w-6 text-muted-foreground/60 hover:text-foreground"
            >
              <Pencil className="h-3 w-3" />
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              onClick={() => onDelete(tx)}
              aria-label="Usuń"
              title="Usuń"
              className="h-6 w-6 text-muted-foreground/60 hover:text-destructive"
            >
              <Trash2 className="h-3 w-3" />
            </Button>
          </div>
        )}
      </td>
    </tr>
  );
});

interface EditRowProps {
  tx: TransactionWithMeta;
  editForm: EditForm;
  setEditForm: (f: EditForm) => void;
  isEditValid: boolean;
  updatePending: boolean;
  saveEdit: () => void;
  cancelEdit: () => void;
}

function EditRow({
  tx,
  editForm,
  setEditForm,
  isEditValid,
  updatePending,
  saveEdit,
  cancelEdit,
}: EditRowProps) {
  const quoteCcy = editForm.quoteCurrency || tx.currency;
  const selectedPayment = editForm.paymentCurrency || quoteCcy;
  return (
    <tr className="border-b border-border/50 bg-muted/30">
      <td className="py-2 pr-4">
        <Input
          type="date"
          value={editForm.date}
          onChange={(e) => setEditForm({ ...editForm, date: e.target.value })}
          className="h-8 w-[140px] text-xs"
        />
      </td>
      <td className="py-2 pr-4 font-mono text-xs text-muted-foreground">
        <TickerLabel ticker={tx.ticker} />
      </td>
      <td className="py-2 pr-4">
        <Select
          value={selectedPayment}
          onValueChange={(v) =>
            setEditForm({ ...editForm, paymentCurrency: v === quoteCcy ? '' : v })
          }
        >
          <SelectTrigger className="h-8 w-[80px]" size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Array.from(new Set([quoteCcy, 'PLN', 'USD', 'EUR', 'GBP'])).map((c) => (
              <SelectItem key={c} value={c}>
                {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </td>
      <td className="py-2 pr-4">
        <Select
          value={editForm.side}
          onValueChange={(v: 'K' | 'S') => setEditForm({ ...editForm, side: v })}
        >
          <SelectTrigger className="h-8 w-[60px]" size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="K">K</SelectItem>
            <SelectItem value="S">S</SelectItem>
          </SelectContent>
        </Select>
      </td>
      <td className="py-2 pr-4">
        <Input
          type="number"
          step="0.0001"
          min="0"
          value={editForm.quantity}
          onChange={(e) => setEditForm({ ...editForm, quantity: e.target.value })}
          className="h-8 w-[90px] text-right text-xs"
        />
      </td>
      <td className="py-2 pr-4">
        <Input
          type="number"
          step="0.01"
          min="0"
          value={editForm.price}
          onChange={(e) => setEditForm({ ...editForm, price: e.target.value })}
          className="h-8 w-[100px] text-right text-xs"
        />
      </td>
      <td className="py-2 pr-4">
        <CcyChip ccy={tx.currency} />
      </td>
      <td className="py-2 pr-4">
        <div className="flex items-center gap-1">
          <Input
            type="number"
            step="0.01"
            min="0"
            value={editForm.commission}
            onChange={(e) => setEditForm({ ...editForm, commission: e.target.value })}
            title={`Prowizja w ${selectedPayment}`}
            className="h-8 w-[80px] text-right text-xs"
          />
          <span className="text-[10px] text-muted-foreground">{selectedPayment}</span>
        </div>
      </td>
      <td className="py-2 pr-4">
        {selectedPayment !== quoteCcy ? (
          <Input
            type="number"
            step="0.0001"
            min="0"
            value={editForm.fxRate}
            onChange={(e) => setEditForm({ ...editForm, fxRate: e.target.value })}
            placeholder={`${quoteCcy}/${selectedPayment}`}
            title={`Kurs ${quoteCcy}/${selectedPayment}`}
            className="h-8 w-[90px] text-right text-xs"
          />
        ) : null}
      </td>
      <td className="py-2 text-right">
        <div className="inline-flex gap-1">
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={saveEdit}
            disabled={!isEditValid || updatePending}
            className="text-gain hover:text-gain/80"
            aria-label="Zapisz"
          >
            {updatePending ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Check className="h-3 w-3" />
            )}
          </Button>
          <Button size="icon-xs" variant="ghost" onClick={cancelEdit} aria-label="Anuluj">
            <X className="h-3 w-3" />
          </Button>
        </div>
      </td>
    </tr>
  );
}

function SideChip({ side, size = 'sm' }: { side: 'K' | 'S'; size?: 'sm' | 'lg' }) {
  const isBuy = side === 'K';
  const base = isBuy ? 'bg-gain/15 text-gain' : 'bg-loss/15 text-loss';
  return (
    <span
      className={cn(
        'inline-flex items-center justify-center rounded-md font-bold',
        base,
        size === 'lg' ? 'w-8 h-8 text-sm' : 'w-6 h-5 text-[11px]',
      )}
    >
      {side}
    </span>
  );
}
