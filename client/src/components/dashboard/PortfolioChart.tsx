import { useEffect, useMemo, useRef } from 'react';
import { Info } from 'lucide-react';
import { InfoPopover } from '@/components/ui/info-popover';
import { fxNeutralReturn } from '@/lib/returns';
import {
  ACTIVE_SERIES_COLOR,
  BENCHMARK_COLOR,
  CHART_AXIS_BORDER,
  CHART_GRID,
  CHART_LABEL_BG,
  CHART_TEXT,
} from '@/lib/chart-palette';
import { formatChartPct } from '@/lib/formatters';
import { createChart, LineSeries, type IChartApi } from 'lightweight-charts';
import { useTheme } from '@/lib/use-theme';
import {
  CHART_ATTRIBUTION_LOGO,
  CHART_LOCALIZATION,
  CHART_RIGHT_OFFSET_PX,
  CHART_MIN_BAR_SPACING,
} from '@/lib/chart-options';

interface ChartDataPoint {
  date: string;
  portfolioValue: number;
  returnPct: number;
  twrPct: number;
  returnPctFxNeutral?: number;
  twrPctFxNeutral?: number;
  benchmarkValue: number;
  benchmarkReturnPct: number;
  benchmarkTwrPct: number;
  investedCumulative: number;
}

interface Props {
  data: ChartDataPoint[];
  benchmarkLabel: string;
  mode?: 'mwr' | 'twr';
  showBenchmark?: boolean;
}

/**
 * Legenda serii. Nazwy NIE siedzą już w etykietach przy osi (`title` serii):
 * lightweight-charts dokleja je po lewej stronie etykiety, czyli na polu wykresu,
 * gdzie zasłaniały ostatnie punkty obu linii. Przy osi zostaje sama wartość
 * w kolorze serii, a nazwę niesie legenda — na desktopie na płótnie (jak
 * w TradingView, nie blokuje crosshaira), na telefonie w wierszu NAD wykresem,
 * bo tam każdy piksel pola wykresu jest potrzebny.
 */
function ChartLegend({
  portfolioPct,
  fxNeutralPct,
  benchmarkPct,
  benchmarkLabel,
}: {
  portfolioPct: number;
  /** Zwrot portfela bez wpływu walut; `null` = kursy nic nie zmieniły, nie pokazuj. */
  fxNeutralPct: number | null;
  benchmarkPct: number | null;
  benchmarkLabel: string;
}) {
  const pfmt = (v: number) => formatChartPct(v, 1, true);
  return (
    <div className="pointer-events-none mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs tabular-nums md:absolute md:left-2 md:top-2 md:z-10 md:mb-0 md:rounded-md md:border md:bg-background/80 md:px-2.5 md:py-1">
      <span className="flex items-center gap-1.5">
        <span className="inline-block w-3 h-0.5 rounded-full bg-primary" />
        <span className="text-muted-foreground">portfel</span>
        <span className="font-medium text-primary">{pfmt(portfolioPct)}</span>
      </span>
      {fxNeutralPct !== null && (
        <span className="flex items-center gap-1.5">
          <span className="text-muted-foreground">fx neutral</span>
          <span className="font-medium">{pfmt(fxNeutralPct)}</span>
          <InfoPopover
            label="Zwrot bez wpływu walut — wyjaśnienie"
            // Legenda przepuszcza mysz do wykresu; ikona musi ją odzyskać.
            triggerClassName="pointer-events-auto -m-1.5 inline-flex p-1.5"
            trigger={
              <Info
                className="h-3 w-3 text-muted-foreground/60 transition-colors hover:text-muted-foreground"
                aria-hidden
              />
            }
          >
            <div className="max-w-56 space-y-0.5 text-left font-normal">
              <p className="font-semibold">Zwrot bez wpływu walut</p>
              <p>Tak, jakby kursy walut stały w miejscu.</p>
            </div>
          </InfoPopover>
        </span>
      )}
      {benchmarkPct !== null && (
        <span className="flex items-center gap-1.5">
          <span
            className="inline-block w-3 h-[2px]"
            style={{
              background:
                'repeating-linear-gradient(90deg, currentColor 0 3px, transparent 3px 6px)',
              color: 'var(--muted-foreground)',
            }}
          />
          <span className="text-muted-foreground">{benchmarkLabel}</span>
          <span className="font-medium">{pfmt(benchmarkPct)}</span>
        </span>
      )}
    </div>
  );
}

export function PortfolioChart({
  data,
  benchmarkLabel,
  mode = 'mwr',
  showBenchmark = true,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  // Reaktywny motyw — wykres przebudowuje się przy toggle dark/light
  // (isDark jest w deps efektu), zamiast czytać klasę DOM raz przy montowaniu.
  const { isDark } = useTheme();

  const isTwr = mode === 'twr';
  // Benchmark tylko gdy włączony i ma dane (same zera = nieudany fetch) —
  // jedna reguła dla linii i dla legendy.
  const benchmarkField = isTwr ? 'benchmarkTwrPct' : 'benchmarkReturnPct';
  const hasBenchmarkData = showBenchmark && data.some((d) => d[benchmarkField] !== 0);
  const last = data.length > 1 ? data[data.length - 1] : null;
  const fxNeutralPct = useMemo(() => fxNeutralReturn(data, mode), [data, mode]);

  useEffect(() => {
    if (!containerRef.current || !data.length) return;

    if (chartRef.current) {
      chartRef.current.remove();
    }

    const chart = createChart(containerRef.current, {
      height: 400,
      localization: CHART_LOCALIZATION,
      layout: {
        attributionLogo: CHART_ATTRIBUTION_LOGO,
        background: { color: 'transparent' },
        textColor: isDark ? CHART_TEXT.dark : CHART_TEXT.light,
        fontFamily: 'Inter, system-ui, sans-serif',
      },
      grid: {
        vertLines: { color: isDark ? CHART_GRID.dark : CHART_GRID.light },
        horzLines: { color: isDark ? CHART_GRID.dark : CHART_GRID.light },
      },
      rightPriceScale: {
        borderColor: isDark ? CHART_AXIS_BORDER.dark : CHART_AXIS_BORDER.light,
      },
      timeScale: {
        rightOffsetPixels: CHART_RIGHT_OFFSET_PX,
        borderColor: isDark ? CHART_AXIS_BORDER.dark : CHART_AXIS_BORDER.light,
        timeVisible: false,
        minBarSpacing: CHART_MIN_BAR_SPACING,
      },
      crosshair: {
        horzLine: { labelBackgroundColor: isDark ? CHART_LABEL_BG.dark : CHART_LABEL_BG.light },
        vertLine: { labelBackgroundColor: isDark ? CHART_LABEL_BG.dark : CHART_LABEL_BG.light },
      },
    });

    chartRef.current = chart;

    const portfolioSeries = chart.addSeries(LineSeries, {
      color: isDark ? ACTIVE_SERIES_COLOR.dark : ACTIVE_SERIES_COLOR.light,
      lineWidth: 2,
      priceFormat: { type: 'custom', formatter: (v: number) => formatChartPct(v) },
    });

    const portfolioData = data.map((d) => ({
      time: d.date as string,
      value: isTwr ? d.twrPct : d.returnPct,
    }));
    portfolioSeries.setData(portfolioData as any);

    if (hasBenchmarkData) {
      const benchmarkSeries = chart.addSeries(LineSeries, {
        color: isDark ? BENCHMARK_COLOR.dark : BENCHMARK_COLOR.light,
        lineWidth: 1,
        lineStyle: 2,
        priceFormat: { type: 'custom', formatter: (v: number) => formatChartPct(v) },
      });
      const benchmarkData = data.map((d) => ({
        time: d.date as string,
        value: d[benchmarkField],
      }));
      benchmarkSeries.setData(benchmarkData as any);
    }

    chart.timeScale().fitContent();

    // Ograniczenie zakresu — nie wyjeżdżamy poza dane (z małym buforem)
    const maxIdx = data.length - 1;
    const buffer = Math.ceil(data.length * 0.03);
    let clamping = false;
    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (!range || clamping) return;
      const from = Math.max(range.from, -buffer);
      const to = Math.min(range.to, maxIdx + buffer);
      if (from !== range.from || to !== range.to) {
        clamping = true;
        chart.timeScale().setVisibleLogicalRange({ from, to });
        clamping = false;
      }
    });

    const observer = new ResizeObserver(() => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth });
      }
    });
    observer.observe(containerRef.current);

    return () => {
      observer.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [data, isTwr, benchmarkField, hasBenchmarkData, isDark]);

  // Canvas lightweight-charts jest niewidoczny dla czytników ekranu — rola img
  // z opisem to jedyna sensowna reprezentacja.
  return (
    <div className="relative">
      {last && (
        <ChartLegend
          portfolioPct={isTwr ? last.twrPct : last.returnPct}
          fxNeutralPct={fxNeutralPct}
          benchmarkPct={hasBenchmarkData ? last[benchmarkField] : null}
          benchmarkLabel={benchmarkLabel}
        />
      )}
      <div
        ref={containerRef}
        className="w-full"
        role="img"
        aria-label={`Wykres ${isTwr ? 'TWR' : 'MWR'} portfela${showBenchmark ? ` vs ${benchmarkLabel}` : ''}`}
      />
    </div>
  );
}
