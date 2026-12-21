import { useMemo, type ReactNode } from 'react';
import { Info } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { formatPercent, formatNumber, formatDate } from '@/lib/formatters';
import {
  computeMetrics,
  pickBest,
  FALLBACK_RISK_FREE_PCT,
  type PerformanceMetrics,
  type BetterDirection,
} from '@/lib/performance-metrics';
import type { CompareSeries } from '@/lib/compare-series';
import { cn } from '@/lib/utils';
import { Card } from '@/components/ui/card';

interface ChartDataPoint {
  date: string;
  portfolioValue: number;
  returnPct: number;
  twrPct: number;
  benchmarkValue: number;
  benchmarkReturnPct: number;
  benchmarkTwrPct: number;
  investedCumulative: number;
  cumulativeDepositsPln: number;
  cumulativeWithdrawalsPln: number;
}

interface Props {
  data: ChartDataPoint[];
  benchmarkLabel: string;
  showBenchmark?: boolean;
  /** Roczna stopa wolna od ryzyka w % (z /history); fallback do 5% gdy brak. */
  riskFreeRatePct?: number;
  /** Tryb porównania (dashboard): aktywny portfel pierwszy; length ≥ 2 włącza
   *  kafle wielowartościowe — wiersz per portfel w każdym kaflu. */
  compareSeries?: CompareSeries[];
}

/** Definicja kafla w trybie porównania — lustro kafli trybu pojedynczego. */
interface CompareTile {
  key: string;
  label: (benchmarkLabel: string) => string;
  tooltip?: string;
  value: (m: PerformanceMetrics) => number | null;
  format: (v: number) => string;
  /** 'none' = brak wyróżniania (beta ~1 jest neutralna, nie ma „lepiej"). */
  better: BetterDirection | 'none';
  /** Wartość barwiona gain/loss po znaku (zwroty). */
  colorized?: boolean;
  needsBenchmark?: boolean;
  showRfSubtext?: boolean;
  /** Szczegół per portfel doklejany do tooltipa (np. data najlepszego dnia). */
  detail?: (m: PerformanceMetrics) => string;
}

const BEST_DAY_TOOLTIP = 'Najwyższy dzienny zwrot (TWR) w wybranym okresie.';
const WORST_DAY_TOOLTIP = 'Najniższy dzienny zwrot (TWR) w wybranym okresie.';

const COMPARE_TILES: CompareTile[] = [
  {
    key: 'totalReturn',
    label: () => 'Stopa zwrotu',
    value: (m) => m.totalReturn,
    format: (v) => formatPercent(v),
    better: 'high',
    colorized: true,
  },
  {
    key: 'benchmarkReturn',
    label: (b) => `vs ${b || 'benchmark'}`,
    tooltip:
      'Każda wartość to osobna symulacja DCA benchmarku dla wpłat/wypłat danego portfela — dlatego mogą się różnić mimo wspólnego indeksu.',
    value: (m) => m.benchmarkReturn,
    format: (v) => formatPercent(v),
    better: 'high',
    colorized: true,
    needsBenchmark: true,
  },
  {
    key: 'cagr',
    label: () => 'CAGR',
    tooltip:
      'Skumulowana roczna stopa wzrostu. Pokazuje, o ile % rocznie rósł portfel przy założeniu równomiernego wzrostu przez cały okres.',
    value: (m) => m.cagr,
    format: (v) => formatPercent(v),
    better: 'high',
    colorized: true,
  },
  {
    key: 'volatility',
    label: () => 'Volatility',
    tooltip:
      'Zmienność — odchylenie standardowe rocznych zwrotów. Im wyższa, tym większe wahania wartości portfela i ryzyko.',
    value: (m) => m.volatility,
    format: (v) => `${v.toFixed(2)}%`,
    better: 'low',
  },
  {
    key: 'sharpe',
    label: () => 'Sharpe Ratio',
    tooltip:
      'Zwrot ponad stopę wolną od ryzyka na jednostkę zmienności. Wartość >1 dobra, >2 bardzo dobra. Stopa wolna od ryzyka z rentowności rocznych obligacji skarbowych USA (przybliżenie dla PLN).',
    value: (m) => m.sharpeRatio,
    format: (v) => formatNumber(v),
    better: 'high',
    showRfSubtext: true,
  },
  {
    key: 'sortino',
    label: () => 'Sortino Ratio',
    tooltip:
      'Jak Sharpe, ale uwzględnia wyłącznie zmienność ujemnych odchyleń (downside deviation) — dokładniej odzwierciedla realne ryzyko straty.',
    value: (m) => m.sortinoRatio,
    format: (v) => formatNumber(v),
    better: 'high',
  },
  {
    key: 'maxDrawdown',
    label: () => 'Max Drawdown',
    tooltip: 'Największe procentowe obsunięcie od szczytu (liczone na indeksie TWR).',
    // Wartość ujemna (jak wyświetlana) — dzięki temu kolor po znaku i wybór
    // najlepszego („mniej ujemne = płytsze obsunięcie") liczą to samo co widać.
    value: (m) => -m.maxDrawdown,
    format: (v) => formatPercent(v),
    better: 'high',
    colorized: true,
  },
  {
    key: 'maxDdDuration',
    label: () => 'Max DD Duration',
    tooltip: 'Najdłuższy czas przebywania poniżej wcześniejszego szczytu.',
    value: (m) => m.maxDrawdownDuration,
    format: (v) => `${v} dni`,
    better: 'low',
  },
  {
    key: 'calmar',
    label: () => 'Calmar Ratio',
    tooltip:
      'Roczny zwrot podzielony przez maksymalne obsunięcie (Max Drawdown). Mierzy zysk w stosunku do najgorszego scenariusza straty.',
    value: (m) => m.calmarRatio,
    format: (v) => formatNumber(v),
    better: 'high',
  },
  {
    key: 'bestDay',
    label: () => 'Najlepszy dzień',
    tooltip: BEST_DAY_TOOLTIP,
    detail: (m) => formatDate(m.bestDayDate),
    value: (m) => m.bestDay,
    format: (v) => formatPercent(v),
    better: 'high',
    colorized: true,
  },
  {
    // Mniej ujemny najgorszy dzień = lepszy, więc kierunek 'high'.
    key: 'worstDay',
    label: () => 'Najgorszy dzień',
    tooltip: WORST_DAY_TOOLTIP,
    detail: (m) => formatDate(m.worstDayDate),
    value: (m) => m.worstDay,
    format: (v) => formatPercent(v),
    better: 'high',
    colorized: true,
  },
  {
    key: 'winRate',
    label: () => 'Win Rate',
    tooltip: 'Odsetek dni z dodatnim zwrotem.',
    value: (m) => m.winRate,
    format: (v) => `${formatNumber(v, 1)}%`,
    better: 'high',
  },
  {
    key: 'beta',
    label: (b) => `Beta vs ${b || 'benchmark'}`,
    tooltip:
      'Wrażliwość portfela na ruchy benchmarku (regresja dziennych zwrotów TWR). Beta 1 = portfel faluje jak indeks; 1.3 = ruchy o ~30% mocniejsze w obie strony; <1 = spokojniej niż rynek.',
    value: (m) => m.beta,
    format: (v) => formatNumber(v),
    better: 'none',
    needsBenchmark: true,
  },
  {
    key: 'alpha',
    label: () => 'Alfa (rocznie)',
    tooltip:
      'Alfa Jensena — roczna nadwyżka zwrotu ponad to, co wynikałoby z samej ekspozycji na benchmark (bety). Dodatnia = dobór pozycji dodaje wartość względem pasywnego trzymania indeksu.',
    value: (m) => m.alphaAnnualPct,
    format: (v) => formatPercent(v),
    better: 'high',
    colorized: true,
    needsBenchmark: true,
    showRfSubtext: true,
  },
];

export function PerformanceStats({
  data,
  benchmarkLabel,
  showBenchmark = true,
  riskFreeRatePct,
  compareSeries,
}: Props) {
  const rfPct = riskFreeRatePct ?? FALLBACK_RISK_FREE_PCT;
  const metrics = useMemo(() => computeMetrics(data, rfPct), [data, rfPct]);
  const multi = !!compareSeries && compareSeries.length >= 2;
  const columns = useMemo(
    () =>
      (compareSeries ?? []).map((s) => ({
        portfolioId: s.portfolioId,
        name: s.name,
        color: s.color,
        metrics: computeMetrics(s.points, rfPct),
      })),
    [compareSeries, rfPct],
  );

  const rfLabel = `rf = ${formatNumber(rfPct, 1)}%`;

  if (multi) {
    if (!columns.some((c) => c.metrics)) return null;
    return (
      <TooltipProvider>
        <div className="space-y-1.5">
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2">
            {COMPARE_TILES.map((tile) => {
              const disabled = !!tile.needsBenchmark && !showBenchmark;
              const values = columns.map((c) =>
                disabled || !c.metrics ? null : tile.value(c.metrics),
              );
              const best = tile.better === 'none' ? null : pickBest(values, tile.better);
              const details =
                tile.detail && !disabled
                  ? columns.flatMap((c) =>
                      c.metrics
                        ? [{ color: c.color, name: c.name, text: tile.detail!(c.metrics) }]
                        : [],
                    )
                  : [];
              return (
                <MultiStatTile
                  key={tile.key}
                  label={tile.label(benchmarkLabel)}
                  tooltip={
                    details.length > 0 ? (
                      <>
                        {tile.tooltip && <p className="mb-1">{tile.tooltip}</p>}
                        {details.map((d) => (
                          <p key={`${d.color}-${d.name}`} className="flex items-center gap-1.5">
                            <span
                              className="h-1.5 w-1.5 shrink-0 rounded-full"
                              style={{ background: d.color }}
                            />
                            <span className="truncate">{d.name}:</span>
                            <span className="font-semibold tabular-nums">{d.text}</span>
                          </p>
                        ))}
                      </>
                    ) : (
                      tile.tooltip
                    )
                  }
                  subtext={tile.showRfSubtext && !disabled ? rfLabel : undefined}
                  disabled={disabled}
                  rows={columns.map((c, i) => {
                    const v = values[i];
                    return {
                      color: c.color,
                      name: c.name,
                      display: v === null ? '—' : tile.format(v),
                      best: best !== null && v === best,
                      // Kolor NIGDY nie oznacza „najlepszy" — wyłącznie znak wartości
                      // (zysk/strata) i tylko dla metryk zwrotowych. Zwycięzcę
                      // pokazuje podświetlenie wiersza, żeby oba sygnały się nie zlewały,
                      // gdy np. obie wartości są dodatnie (obie zielone).
                      className: cn(
                        v === null && 'text-muted-foreground',
                        tile.colorized &&
                          v !== null &&
                          (v > 0 ? 'text-gain' : v < 0 ? 'text-loss' : ''),
                      ),
                    };
                  })}
                />
              );
            })}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Podświetlony wiersz = najlepsza wartość metryki wśród porównywanych portfeli. Kolor
            wartości oznacza wyłącznie zysk/stratę.
          </p>
        </div>
      </TooltipProvider>
    );
  }

  if (!metrics) {
    return null;
  }

  const hasBenchmark = showBenchmark && metrics.benchmarkReturn !== 0;
  const hasBetaAlpha = showBenchmark && metrics.beta !== null;
  // Kolor wyłącznie dla wyniku (zysk/strata) — wskaźniki ryzyka zostają neutralne.
  const tone = (v: number): Tone => (v > 0 ? 'gain' : v < 0 ? 'loss' : 'neutral');
  const benchName = benchmarkLabel || 'benchmark';
  const vsBenchPp = hasBenchmark ? metrics.totalReturn - metrics.benchmarkReturn : null;

  return (
    <TooltipProvider>
      <Card className="gap-0 py-0 overflow-hidden">
        {/* Cztery liczby, które odpowiadają na „jak mi idzie" — reszta niżej, w grupach. */}
        <div className="grid grid-cols-2 md:grid-cols-4 border-b border-border divide-border md:divide-x">
          <Headline
            label="Stopa zwrotu"
            value={formatPercent(metrics.totalReturn)}
            tone={tone(metrics.totalReturn)}
            note="w wybranym okresie"
          />
          <Headline
            label="Średnio rocznie"
            value={formatPercent(metrics.cagr)}
            tone={tone(metrics.cagr)}
            note="CAGR"
            tooltip={COMPARE_TILES.find((t) => t.key === 'cagr')!.tooltip}
          />
          <Headline
            label="Największe obsunięcie"
            value={formatPercent(-metrics.maxDrawdown)}
            tone="loss"
            note={`${metrics.maxDrawdownDuration} dni pod szczytem`}
            tooltip="Największy spadek od szczytu (indeks TWR) i najdłuższy czas, przez jaki portfel był poniżej wcześniejszego maksimum."
          />
          <Headline
            label={`Te same wpłaty w ${benchName}`}
            value={hasBenchmark ? formatPercent(metrics.benchmarkReturn) : '—'}
            tone="neutral"
            note={
              vsBenchPp === null
                ? 'porównanie wyłączone'
                : `portfel ${vsBenchPp >= 0 ? 'lepiej' : 'gorzej'} o ${formatNumber(Math.abs(vsBenchPp))} pp`
            }
            noteTone={vsBenchPp === null ? 'neutral' : tone(vsBenchPp)}
            tooltip={COMPARE_TILES.find((t) => t.key === 'benchmarkReturn')!.tooltip}
          />
        </div>

        <div className="grid gap-x-10 gap-y-6 px-6 py-5 sm:grid-cols-2 xl:grid-cols-3">
          <StatGroup title="Ryzyko">
            <StatRow
              label="Zmienność roczna"
              value={`${formatNumber(metrics.volatility)}%`}
              tooltip={COMPARE_TILES.find((t) => t.key === 'volatility')!.tooltip}
            />
            <StatRow
              label="Najlepszy dzień"
              value={formatPercent(metrics.bestDay)}
              tone="gain"
              tooltip={<DayTooltip text={BEST_DAY_TOOLTIP} date={metrics.bestDayDate} />}
            />
            <StatRow
              label="Najgorszy dzień"
              value={formatPercent(metrics.worstDay)}
              tone="loss"
              tooltip={<DayTooltip text={WORST_DAY_TOOLTIP} date={metrics.worstDayDate} />}
            />
            <StatRow
              label="Sesje na plusie"
              value={`${formatNumber(metrics.winRate, 1)}%`}
              tooltip="Odsetek sesji z dodatnim zwrotem dziennym (TWR)."
            />
          </StatGroup>

          <StatGroup title="Zwrot za podjęte ryzyko" note={rfLabel}>
            <StatRow
              label="Sharpe"
              value={formatNumber(metrics.sharpeRatio)}
              tooltip={COMPARE_TILES.find((t) => t.key === 'sharpe')!.tooltip}
            />
            <StatRow
              label="Sortino"
              value={formatNumber(metrics.sortinoRatio)}
              tooltip={COMPARE_TILES.find((t) => t.key === 'sortino')!.tooltip}
            />
            <StatRow
              label="Calmar"
              value={formatNumber(metrics.calmarRatio)}
              tooltip={COMPARE_TILES.find((t) => t.key === 'calmar')!.tooltip}
            />
          </StatGroup>

          <StatGroup title={`Względem ${benchName}`} note={hasBetaAlpha ? rfLabel : undefined}>
            <StatRow
              label="Beta"
              value={hasBetaAlpha ? formatNumber(metrics.beta!) : '—'}
              tooltip={COMPARE_TILES.find((t) => t.key === 'beta')!.tooltip}
            />
            <StatRow
              label="Alfa rocznie"
              value={hasBetaAlpha ? formatPercent(metrics.alphaAnnualPct!) : '—'}
              tone={hasBetaAlpha ? tone(metrics.alphaAnnualPct!) : 'neutral'}
              tooltip={COMPARE_TILES.find((t) => t.key === 'alpha')!.tooltip}
            />
          </StatGroup>
        </div>
      </Card>
    </TooltipProvider>
  );
}

/** Treść tooltipa najlepszego/najgorszego dnia: data na pierwszym planie. */
function DayTooltip({ text, date }: { text: string; date: string }) {
  return (
    <>
      <p className="font-semibold tabular-nums">{formatDate(date)}</p>
      <p className="opacity-75">{text}</p>
    </>
  );
}

type Tone = 'neutral' | 'gain' | 'loss';

const TONE_CLASS: Record<Tone, string> = {
  neutral: 'text-foreground',
  gain: 'text-gain',
  loss: 'text-loss',
};

/** Etykieta z ikoną informacji — tooltip wisi na etykiecie, nie na całym bloku. */
function InfoLabel({ label, tooltip }: { label: string; tooltip?: ReactNode }) {
  if (!tooltip) return <span>{label}</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Inline (nie flex): przy zawinięciu etykiety ikona zostaje przy ostatnim słowie. */}
        <span className="cursor-help decoration-dotted underline-offset-4 hover:underline">
          {label}
          <Info className="ml-1 inline-block h-3 w-3 align-[-1px] text-muted-foreground/60" />
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-[320px] text-xs leading-relaxed">{tooltip}</TooltipContent>
    </Tooltip>
  );
}

function Headline({
  label,
  value,
  tone = 'neutral',
  note,
  noteTone = 'neutral',
  tooltip,
}: {
  label: string;
  value: string;
  tone?: Tone;
  note?: string;
  noteTone?: Tone;
  tooltip?: ReactNode;
}) {
  return (
    <div className="px-6 py-4">
      <p className="text-xs text-muted-foreground">
        <InfoLabel label={label} tooltip={tooltip} />
      </p>
      <p
        className={cn('mt-1 text-2xl font-semibold tabular-nums tracking-tight', TONE_CLASS[tone])}
      >
        {value}
      </p>
      {note && (
        <p
          className={cn(
            'mt-0.5 text-xs tabular-nums',
            noteTone === 'neutral' ? 'text-muted-foreground' : TONE_CLASS[noteTone],
          )}
        >
          {note}
        </p>
      )}
    </div>
  );
}

function StatGroup({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <section>
      <h3 className="mb-1 flex items-baseline justify-between gap-2 text-sm font-semibold">
        {title}
        {note && (
          <span className="shrink-0 whitespace-nowrap text-xs font-normal text-muted-foreground tabular-nums">
            {note}
          </span>
        )}
      </h3>
      <dl>{children}</dl>
    </section>
  );
}

function StatRow({
  label,
  value,
  tone = 'neutral',
  tooltip,
}: {
  label: string;
  value: string;
  tone?: Tone;
  tooltip?: ReactNode;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-border/60 py-1.5 last:border-0">
      <dt className="text-sm text-muted-foreground">
        <InfoLabel label={label} tooltip={tooltip} />
      </dt>
      <dd className={cn('text-sm font-medium tabular-nums', TONE_CLASS[tone])}>{value}</dd>
    </div>
  );
}

/** Kafel trybu porównania: jedna metryka, wiersz per portfel (kropka koloru
 *  serii + wartość). Kafel rośnie tylko w pionie. */
function MultiStatTile({
  label,
  tooltip,
  subtext,
  disabled,
  rows,
}: {
  label: string;
  tooltip?: ReactNode;
  subtext?: string;
  disabled?: boolean;
  rows: { color: string; name: string; display: string; best?: boolean; className?: string }[];
}) {
  const content = (
    <div
      className={cn(
        'rounded-xl bg-card border border-border px-3 py-2.5',
        disabled && 'opacity-50',
      )}
    >
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold mb-1 flex items-center gap-1">
        {label}
        {tooltip && <Info className="h-3 w-3 text-muted-foreground/60" />}
      </p>
      <div className="space-y-0.5">
        {rows.map((r) => (
          <p
            key={`${r.color}-${r.name}`}
            className={cn(
              // Podświetlenie zwycięzcy: sygnał niezależny od koloru wartości
              // (kolor = zysk/strata), czytelny też gdy wszystkie są zielone.
              '-mx-1 flex items-center gap-1.5 rounded-md px-1 py-px',
              r.best && 'bg-accent ring-1 ring-border',
            )}
            title={r.best ? `${r.name} — najlepszy wynik` : r.name}
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: r.color }} />
            <span
              className={cn(
                'text-sm tabular-nums tracking-tight',
                r.best ? 'font-bold' : 'font-medium',
                r.className,
              )}
            >
              {r.display}
            </span>
          </p>
        ))}
      </div>
      {subtext && (
        <p className="text-[10px] text-muted-foreground mt-0.5 tabular-nums">{subtext}</p>
      )}
    </div>
  );

  if (!tooltip) return content;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{content}</TooltipTrigger>
      <TooltipContent className="max-w-[320px] text-xs leading-relaxed">{tooltip}</TooltipContent>
    </Tooltip>
  );
}
