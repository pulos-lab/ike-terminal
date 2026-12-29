import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api-client';
import { QUERY_KEYS } from '@/lib/query-keys';
import { countPl, formatNumber, formatPercent, formatPLN, pluralPl } from '@/lib/formatters';
import { plColor } from '@/components/ui/pl-badge';
import { TILE_NUMBER } from '@/lib/number-styles';
import { cn } from '@/lib/utils';
import { groupClosedTrades, lotCostBasis } from '@/lib/closed-trades-grouping';
import type { Position } from 'shared';
import { displayOptionTicker } from 'shared';

interface Props {
  tab: 'all' | 'open' | 'closed';
  positions: Position[];
  /** Closed tab date filter (mirrored from ClosedTradesPage, lifted up in TradesPage) */
  closedDateRange?: string;
  closedCustomFrom?: string;
  closedCustomTo?: string;
}

export function TradesSummary({
  tab,
  positions,
  closedDateRange,
  closedCustomFrom,
  closedCustomTo,
}: Props) {
  if (tab === 'all') return <AllTilesView />;
  if (tab === 'closed')
    return (
      <ClosedTilesView
        dateRange={closedDateRange ?? 'ALL'}
        customFrom={closedCustomFrom ?? ''}
        customTo={closedCustomTo ?? ''}
      />
    );
  return <OpenTilesView positions={positions} />;
}

/** waluta / waluty / walut */
const PL_CCY = ['waluta', 'waluty', 'walut'] as const;

// ═══════════════════════ WSZYSTKIE ═══════════════════════

function AllTilesView() {
  const { data } = useQuery({
    queryKey: QUERY_KEYS.transactions,
    queryFn: () => api.getTransactions(),
  });

  const stats = useMemo(() => {
    const txs = data?.transactions || [];
    const buys = txs.filter((t) => t.side === 'K').length;
    const sells = txs.filter((t) => t.side === 'S').length;
    // Agregaty PLN tylko z transakcji przeliczalnych — wiersze w walucie obcej
    // bez kursu FX pomijamy zamiast sumować surowe kwoty jak złotówki.
    let turnover = 0;
    let commissionPln = 0;
    let unconvertible = 0;
    for (const t of txs) {
      const fx = fxFor(t);
      if (fx == null) {
        unconvertible += 1;
        continue;
      }
      turnover += (t.total ?? 0) * fx;
      commissionPln += (t.commission ?? 0) * fx;
    }
    const commissionPct = turnover > 0 ? (commissionPln / turnover) * 100 : 0;
    const tickers = new Set(txs.map((t) => t.ticker)).size;
    const currencies = new Set(txs.map((t) => t.currency)).size;
    const categories = new Set(txs.map((t) => t.category || 'stock')).size;
    return {
      count: txs.length,
      buys,
      sells,
      turnover,
      commissionPln,
      commissionPct,
      unconvertible,
      tickers,
      currencies,
      categories,
    };
  }, [data]);

  return (
    <Grid>
      <Tile
        label="Transakcje"
        value={String(stats.count)}
        sub={`kupno ${stats.buys} · sprzedaż ${stats.sells}`}
      />
      <Tile
        label="Obrót"
        value={formatPLN(stats.turnover)}
        sub={
          stats.unconvertible > 0
            ? `łącznie; pominięto ${stats.unconvertible} ${pluralPl(stats.unconvertible, 'transakcję', 'transakcje', 'transakcji')} bez kursu`
            : 'łącznie'
        }
      />
      <Tile
        label="Prowizje"
        value={formatPLN(stats.commissionPln)}
        sub={`${formatNumber(stats.commissionPct, 2)}% obrotu`}
      />
      <Tile
        label="Instrumenty"
        value={String(stats.tickers)}
        sub={`${countPl(stats.currencies, ...PL_CCY)} · ${countPl(stats.categories, 'kategoria', 'kategorie', 'kategorii')}`}
      />
    </Grid>
  );
}

// ═══════════════════════ OTWARTE ═══════════════════════

function OpenTilesView({ positions }: { positions: Position[] }) {
  const stats = useMemo(() => {
    const totalValue = positions.reduce((s, p) => s + p.currentValuePln, 0);
    const totalPL = positions.reduce((s, p) => s + p.profitLossPln, 0);
    const invested = totalValue - totalPL;
    const plPct = invested > 0 ? (totalPL / invested) * 100 : 0;
    const currencies = new Set(positions.map((p) => p.currency));

    // Najlepsza / Najgorsza by profitLossPct
    let best: Position | null = null;
    let worst: Position | null = null;
    for (const p of positions) {
      if (!best || p.profitLossPct > best.profitLossPct) best = p;
      if (!worst || p.profitLossPct < worst.profitLossPct) worst = p;
    }

    return {
      count: positions.length,
      totalValue,
      totalPL,
      plPct,
      invested,
      currencies: currencies.size,
      best,
      worst,
    };
  }, [positions]);

  return (
    <Grid>
      <Tile
        label="Pozycje"
        value={String(stats.count)}
        sub={countPl(stats.currencies, ...PL_CCY)}
      />
      <Tile label="Wartość" value={formatPLN(stats.totalValue)} />
      <Tile
        label="P/L niezrealizowany"
        value={formatPLN(stats.totalPL)}
        valueClass={stats.invested > 0 ? undefined : plColor(stats.totalPL)}
        sub={stats.invested > 0 ? formatPercent(stats.plPct) : undefined}
        subClass={plColor(stats.plPct)}
      />
      <BestWorstTile best={stats.best} worst={stats.worst} />
    </Grid>
  );
}

function BestWorstTile({ best, worst }: { best: Position | null; worst: Position | null }) {
  if (!best || !worst || best.ticker === worst.ticker) {
    return (
      <Tile
        label="Najlepsza · Najgorsza"
        value={best ? displayOptionTicker(best.ticker) : '—'}
        sub={best ? formatPercent(best.profitLossPct) : undefined}
        subClass={best ? plColor(best.profitLossPct) : ''}
      />
    );
  }
  return (
    <div className="rounded-xl bg-card border border-border px-3 py-2.5 md:px-4 md:py-3">
      <p className="text-xs font-medium text-muted-foreground mb-1">Najlepsza · Najgorsza</p>
      {/* Dwa wiersze „ticker … wynik” zamiast dwóch kolumn: w kafelku ćwiartki
          szerokości dwa procenty obok siebie („+164,59%+1,94%”) zlewały się
          w jeden ciąg, a po zwężeniu kolumn musiałyby być ucinane. */}
      <dl className="space-y-0.5">
        {[best, worst].map((p) => (
          <div key={p.ticker} className="flex items-baseline justify-between gap-2">
            <dt className="min-w-0 truncate text-xs font-semibold">
              {displayOptionTicker(p.ticker)}
            </dt>
            <dd
              className={cn(
                'shrink-0 text-sm font-medium tabular-nums tracking-tight',
                plColor(p.profitLossPct),
              )}
            >
              {formatPercent(p.profitLossPct)}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

// ═══════════════════════ ZAMKNIĘTE ═══════════════════════

function ClosedTilesView({
  dateRange,
  customFrom,
  customTo,
}: {
  dateRange: string;
  customFrom: string;
  customTo: string;
}) {
  const { data } = useQuery({
    queryKey: QUERY_KEYS.closedTrades,
    queryFn: () => api.getClosedTrades(),
  });

  const stats = useMemo(() => {
    // Zwijamy nogi FIFO w round-tripy (epizody flat→flat) — partial fille i dokupienia
    // tej samej pozycji liczą się jako JEDNA transakcja (win rate, liczniki).
    let groups = groupClosedTrades(data?.trades || []);
    // Filtr dat po dacie DOMKNIĘCIA round-tripu — grupujemy najpierw, potem filtrujemy,
    // żeby round-trip ze sprzedażami po obu stronach granicy nie został rozcięty.
    if (dateRange !== 'ALL') {
      let fromDate: string | undefined;
      let toDate: string | undefined;
      if (dateRange === 'CUSTOM') {
        fromDate = customFrom || undefined;
        toDate = customTo || undefined;
      } else {
        fromDate = `${dateRange}-01-01`;
        toDate = `${dateRange}-12-31`;
      }
      if (fromDate) groups = groups.filter((g) => g.sellDate.slice(0, 10) >= fromDate!);
      if (toDate) groups = groups.filter((g) => g.sellDate.slice(0, 10) <= toDate!);
    }
    // Suma w PLN: serwer przelicza każdą nogę po kursie z jej dnia (profitLossPln)
    // i zwraca costBasisPln (z nominałem obligacji / notionalem CFD). Round-trip z choć
    // jedną nogą bez kursu pomijamy w całości i raportujemy w sub (spójne z licznikiem pozycji).
    let totalPnl = 0;
    let totalCost = 0;
    let unconvertible = 0;
    for (const g of groups) {
      let gPnl = 0;
      let gCost = 0;
      let convertible = true;
      for (const t of g.trades) {
        const pln = t.profitLossPln ?? (t.currency === 'PLN' ? t.profitLoss : null);
        if (pln == null) {
          convertible = false;
          break;
        }
        gPnl += pln;
        gCost += t.costBasisPln ?? (t.currency === 'PLN' ? lotCostBasis(t) : 0);
      }
      if (!convertible) {
        unconvertible += 1;
        continue;
      }
      totalPnl += gPnl;
      totalCost += gCost;
    }
    const pnlPct = totalCost > 0 ? (totalPnl / totalCost) * 100 : 0;
    // Win/loss per round-trip: znak zagregowanego P/L grupy (w walucie instrumentu).
    const profitable = groups.filter((g) => g.totalProfitLoss > 0).length;
    const losers = groups.filter((g) => g.totalProfitLoss < 0).length;
    const winRate = groups.length > 0 ? (profitable / groups.length) * 100 : 0;
    const holdDays = groups.map((g) => g.avgHoldingDays).filter((d) => d >= 0);
    const avgHold = holdDays.length > 0 ? holdDays.reduce((s, d) => s + d, 0) / holdDays.length : 0;
    const minHold = holdDays.length > 0 ? Math.min(...holdDays) : 0;
    const maxHold = holdDays.length > 0 ? Math.max(...holdDays) : 0;
    const uniqueTickers = new Set(groups.map((g) => g.ticker)).size;
    return {
      count: groups.length,
      uniqueTickers,
      totalPnl,
      pnlPct,
      unconvertible,
      profitable,
      losers,
      winRate,
      avgHold,
      minHold,
      maxHold,
    };
  }, [data, dateRange, customFrom, customTo]);

  return (
    <Grid>
      <Tile
        label="Zamknięte pozycje"
        value={String(stats.count)}
        sub={countPl(stats.uniqueTickers, 'instrument', 'instrumenty', 'instrumentów')}
      />
      <Tile
        label="P/L zrealizowany"
        value={formatPLN(stats.totalPnl)}
        // Dopisek bywa bez koloru (pominięte pozycje) albo bez procentu — wtedy kwota.
        valueClass={
          stats.unconvertible > 0 || stats.pnlPct === 0 ? plColor(stats.totalPnl) : undefined
        }
        sub={
          [
            stats.pnlPct !== 0 ? formatPercent(stats.pnlPct) : '',
            stats.unconvertible > 0
              ? `pominięto ${stats.unconvertible} ${pluralPl(stats.unconvertible, 'pozycję', 'pozycje', 'pozycji')} bez kursu`
              : '',
          ]
            .filter(Boolean)
            .join(' · ') || undefined
        }
        subClass={stats.unconvertible > 0 ? undefined : plColor(stats.pnlPct)}
      />
      <Tile
        label="Win rate"
        value={`${stats.winRate.toFixed(0)}%`}
        valueClass={
          stats.winRate >= 50 ? 'text-gain' : stats.winRate >= 40 ? 'text-foreground' : 'text-loss'
        }
        sub={`${countPl(stats.profitable, 'zyskowna', 'zyskowne', 'zyskownych')} · ${countPl(stats.losers, 'stratna', 'stratne', 'stratnych')}`}
      />
      <Tile
        label="Śr. czas trzymania"
        value={`${formatNumber(stats.avgHold, 0)} dni`}
        sub={
          stats.count > 0
            ? `od ${formatNumber(stats.minHold, 0)} do ${formatNumber(stats.maxHold, 0)} dni`
            : undefined
        }
      />
    </Grid>
  );
}

// ═══════════════════════ Shared primitives ═══════════════════════

function Grid({ children }: { children: React.ReactNode }) {
  // Cztery w rzędzie dopiero od lg: na tablecie pasek boczny zostawia kaflowi ok. 100 px
  // na treść i kwota od stu tysięcy wychodziła poza kafel.
  return <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 md:gap-3">{children}</div>;
}

interface TileProps {
  label: string;
  value: string;
  valueClass?: string;
  sub?: string;
  subClass?: string;
}

function Tile({ label, value, valueClass, sub, subClass }: TileProps) {
  return (
    <div className="rounded-xl bg-card border border-border px-3 py-2.5 md:px-4 md:py-3">
      <p className="text-xs font-medium text-muted-foreground mb-1">{label}</p>
      <p className={cn(TILE_NUMBER, valueClass)}>{value}</p>
      {sub && (
        <p className={cn('text-[10px] md:text-xs text-muted-foreground mt-0.5', subClass)}>{sub}</p>
      )}
    </div>
  );
}

// PLN conversion helper — consistent with TradesFeed.valuePln.
// `null` = waluta obca bez kursu FX, nie da się przeliczyć (wiersz pomijamy w agregatach).
function fxFor(tx: { currency: string; fxRate?: number }): number | null {
  if (tx.currency === 'PLN') return 1;
  if (tx.fxRate && tx.fxRate > 0) return tx.fxRate;
  return null;
}
