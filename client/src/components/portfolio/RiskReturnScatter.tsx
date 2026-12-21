import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import {
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
  usePlotArea,
  useXAxisScale,
  useYAxisScale,
} from 'recharts';
import { api } from '@/lib/api-client';
import { QUERY_KEYS } from '@/lib/query-keys';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Tooltip as UITooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { formatNumber, formatPercent } from '@/lib/formatters';
import type { Position } from 'shared';
import {
  DOT_AREA_RANGE,
  REF_DOT_AREA,
  REF_DOT_RADIUS,
  approxMeasure,
  buildRiskReturnAxes,
  chartHeightFor,
  dotRadius,
  formatTickPct,
  layoutLabels,
  logTransform,
  type LabelSpec,
  type MeasureText,
} from './risk-return-layout';

interface Props {
  positions: Position[];
}

interface ScatterPoint {
  ticker: string;
  paperName: string;
  x: number; // volatilityPct
  y: number; // returnPct
  /** Współrzędne na osiach po przeliczeniu (log / symlog) — tym karmimy recharts. */
  tx: number;
  ty: number;
  z: number; // weight
  currency: string;
  /** Punkt odniesienia (portfel/benchmark) — bez udziału, stały rozmiar. */
  isRef?: boolean;
  refKey?: string;
}

function PointTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload: ScatterPoint }>;
}) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-md">
      <p className="font-semibold mb-1">
        {p.ticker}
        {p.paperName && (
          <span className="ml-2 font-normal text-muted-foreground">{p.paperName}</span>
        )}
      </p>
      <p className="tabular-nums">
        <span className="text-muted-foreground">Zwrot 12M: </span>
        <span className={p.y >= 0 ? 'text-gain' : 'text-loss'}>{formatPercent(p.y)}</span>
        <span className="text-muted-foreground"> ({p.currency})</span>
      </p>
      <p className="tabular-nums">
        <span className="text-muted-foreground">Zmienność: </span>
        {formatNumber(p.x)}%
      </p>
      {!p.isRef && (
        <p className="tabular-nums">
          <span className="text-muted-foreground">Udział: </span>
          {formatNumber(p.z, 1)}%
        </p>
      )}
    </div>
  );
}

/**
 * Kolory punktów odniesienia: portfel amber (jak jego linia na dashboardzie),
 * indeksy niebieskie — obie barwy są poza paletą gain/loss kropek pozycji,
 * więc odniesienia czytają się na pierwszy rzut oka mimo tego samego kształtu.
 */
function refColor(key: string): string {
  return key === 'portfolio' ? 'var(--primary)' : 'var(--info)';
}

// ─── Pomiar tekstu ───────────────────────────────────────────────────────────
// Szerokość podpisu mierzona canvasem fontem strony (cache per tekst+rozmiar);
// bez canvasu (jsdom) — przybliżenie z liczby znaków.
let measureCtx: CanvasRenderingContext2D | null | undefined;
const measureCache = new Map<string, number>();
const measureText: MeasureText = (text, fontSize, fontWeight) => {
  const key = `${fontWeight ?? 400}|${fontSize}|${text}`;
  const hit = measureCache.get(key);
  if (hit !== undefined) return hit;
  if (measureCtx === undefined) {
    try {
      measureCtx = document.createElement('canvas').getContext('2d');
    } catch {
      measureCtx = null;
    }
  }
  let w = approxMeasure(text, fontSize, fontWeight);
  if (measureCtx) {
    const family = getComputedStyle(document.body).fontFamily || 'sans-serif';
    measureCtx.font = `${fontWeight ?? 400} ${fontSize}px ${family}`;
    w = measureCtx.measureText(text).width;
  }
  measureCache.set(key, w);
  return w;
};

/**
 * Warstwa podpisów renderowana bezpośrednio w ScatterChart (recharts 3 pozwala
 * na dowolne dzieci): skale osi z hooków → piksele, jeden przebieg layoutu dla
 * odniesień i pozycji razem, z kropkami jako przeszkodami. Podpisy, dla
 * których nie ma miejsca, nie są rysowane — lista wraca przez `onHidden`.
 */
function RiskReturnLabels({
  points,
  refPoints,
  onHidden,
}: {
  points: ScatterPoint[];
  refPoints: ScatterPoint[];
  onHidden: (key: string) => void;
}) {
  const xScale = useXAxisScale();
  const yScale = useYAxisScale();
  const plot = usePlotArea();

  const layout = useMemo(() => {
    if (!xScale || !yScale || !plot) return null;
    const zs = points.map((p) => p.z);
    const zMin = Math.min(...zs);
    const zMax = Math.max(...zs);
    const px = (p: ScatterPoint) => ({ cx: xScale(p.tx) ?? 0, cy: yScale(p.ty) ?? 0 });

    // Odniesienia najpierw (kotwice wykresu — mają pierwszeństwo wyboru miejsca),
    // potem pozycje od największego udziału.
    const specs: LabelSpec[] = [
      ...refPoints.map((p) => ({
        id: `ref:${p.refKey}`,
        text: p.ticker,
        ...px(p),
        r: REF_DOT_RADIUS,
        fontSize: 10,
        className: 'fill-foreground',
        fontWeight: 600,
        mustShow: true,
      })),
      ...[...points]
        .sort((a, b) => b.z - a.z)
        .map((p) => ({
          id: p.ticker,
          text: p.ticker,
          ...px(p),
          r: dotRadius(p.z, zMin, zMax),
          fontSize: 10,
          className: 'fill-muted-foreground',
        })),
    ];
    return layoutLabels(specs, specs, plot, measureText);
  }, [xScale, yScale, plot, points, refPoints]);

  const hiddenKey = layout?.hidden.join(', ') ?? '';
  useEffect(() => onHidden(hiddenKey), [hiddenKey, onHidden]);

  if (!layout) return null;
  return (
    <g pointerEvents="none">
      {layout.placed.map((l) => (
        <g key={l.id}>
          {l.leader && (
            <line
              x1={l.leader.x1}
              y1={l.leader.y1}
              x2={l.leader.x2}
              y2={l.leader.y2}
              stroke="var(--muted-foreground)"
              strokeOpacity={0.5}
              strokeWidth={1}
            />
          )}
          <text
            x={l.tx}
            y={l.ty}
            textAnchor={l.anchor}
            fontSize={l.fontSize}
            fontWeight={l.fontWeight}
            className={l.className}
          >
            {l.text}
          </text>
        </g>
      ))}
    </g>
  );
}

// Geometria wykresu — muszą się zgadzać z propsami ScatterChart/osi niżej,
// bo z nich szacujemy rozmiar pola wykresu dla marginesu na kropki i podziałek.
const MARGIN = { top: 16, right: 16, bottom: 4, left: 0 };
const Y_AXIS_WIDTH = 44;
const X_AXIS_HEIGHT = 30;

/**
 * Karta „Ryzyko vs zwrot" — każda pozycja jako kropka: X = annualizowana
 * zmienność, Y = zwrot ceny za ~12M (w walucie notowania — czysty risk
 * instrumentu, bez FX), wielkość = udział w portfelu. Metryki liczy backend
 * z cache historii cen; pozycje bez wystarczającej historii wypisane pod
 * wykresem zamiast cichego zniknięcia. Skale osi: `risk-return-layout.ts`.
 */
export function RiskReturnScatter({ positions }: Props) {
  const [width, setWidth] = useState(0);
  const [hiddenLabels, setHiddenLabels] = useState('');
  const height = chartHeightFor(width);

  const tickers = useMemo(
    () =>
      positions
        .filter((p) => p.category !== 'option' && p.shares > 0)
        .map((p) => p.ticker)
        .sort(),
    [positions],
  );

  const { data } = useQuery({
    queryKey: [...QUERY_KEYS.riskReturn, tickers.join('|')],
    queryFn: () => api.postRiskReturn(tickers),
    enabled: tickers.length > 0,
    staleTime: 60 * 60 * 1000,
  });

  const chart = useMemo(() => {
    if (!data) return null;
    const byTicker = new Map(positions.map((p) => [p.ticker, p]));
    const raw = data.metrics.flatMap((m) => {
      const pos = byTicker.get(m.ticker);
      return pos ? [{ m, pos }] : [];
    });
    const refs = data.references ?? [];
    const plotW = Math.max(200, (width || 800) - Y_AXIS_WIDTH - MARGIN.left - MARGIN.right);
    const plotH = height - MARGIN.top - MARGIN.bottom - X_AXIS_HEIGHT;
    const axes = buildRiskReturnAxes(
      [
        ...raw.map(({ m }) => ({ x: m.volatilityPct, y: m.returnPct })),
        ...refs.map((r) => ({ x: r.volatilityPct, y: r.returnPct })),
      ],
      plotW,
      plotH,
      Math.sqrt(DOT_AREA_RANGE[1] / Math.PI) + 2,
    );
    const { fx, fy, xTicks, yTicks } = axes;

    // Duże kropki pod spodem, małe na wierzchu — małej nie przykryje sąsiad.
    const points: ScatterPoint[] = raw
      .map(({ m, pos }) => ({
        ticker: pos.ticker,
        paperName: pos.paperName,
        x: m.volatilityPct,
        y: m.returnPct,
        tx: fx.fwd(m.volatilityPct),
        ty: fy.fwd(m.returnPct),
        z: pos.weight,
        currency: pos.currency,
      }))
      .sort((a, b) => b.z - a.z);
    const refPoints: ScatterPoint[] = refs.map((r) => ({
      ticker: r.label,
      paperName: '',
      x: r.volatilityPct,
      y: r.returnPct,
      tx: fx.fwd(r.volatilityPct),
      ty: fy.fwd(r.returnPct),
      z: 1,
      currency: r.currency,
      isRef: true,
      refKey: r.key,
    }));

    return {
      points,
      refPoints,
      xDomain: axes.xDomain,
      yDomain: axes.yDomain,
      // recharts dostaje ticki w przestrzeni przeliczonej; podpis z wartości
      xTicks: xTicks.map((v) => fx.fwd(v)),
      yTicks: yTicks.map((v) => fy.fwd(v)),
      xLabel: new Map(xTicks.map((v) => [fx.fwd(v), formatTickPct(v)])),
      yLabel: new Map(yTicks.map((v) => [fy.fwd(v), formatTickPct(v)])),
    };
  }, [data, positions, width, height]);

  if (!data || !chart || chart.points.length < 2) return null;
  const { points, refPoints } = chart;

  return (
    <Card>
      <CardHeader className="pb-1">
        <TooltipProvider>
          <CardTitle className="text-sm font-medium flex items-center gap-2">
            Ryzyko vs zwrot (12 mies.)
            <UITooltip>
              <TooltipTrigger asChild>
                <Info className="h-3.5 w-3.5 cursor-help text-muted-foreground/60 hover:text-muted-foreground transition-colors" />
              </TooltipTrigger>
              <TooltipContent className="max-w-[340px] text-xs">
                Każda kropka to pozycja: oś X — annualizowana zmienność dziennych zwrotów, oś Y —
                zwrot ceny za ostatnie ~12 miesięcy (w walucie notowania, bez wpływu FX), wielkość
                kropki — udział w portfelu. Punkty odniesienia mają własne kolory: Portfel (amber,
                TWR) oraz indeksy WIG i S&P 500 (niebieskie) — pozycje powyżej indeksu biją go przy
                danym ryzyku. Oś zmienności jest logarytmiczna (liczą się proporcje: 20→40% to tyle
                co 40→80%), a oś zwrotu jest prawie liniowa wokół typowych wyników i ściska tylko
                skrajne wartości, żeby pojedynczy outlier nie zgniatał reszty punktów. Uwaga: WIG
                jest indeksem dochodowym (z dywidendami) w PLN, S&P 500 cenowym w USD.
              </TooltipContent>
            </UITooltip>
          </CardTitle>
        </TooltipProvider>
      </CardHeader>
      <CardContent className="pb-4">
        <ResponsiveContainer width="100%" height={height} onResize={(w) => setWidth(w)}>
          <ScatterChart
            margin={MARGIN}
            accessibilityLayer
            aria-label="Wykres punktowy ryzyko-zwrot pozycji portfela"
          >
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
            <XAxis
              type="number"
              dataKey="tx"
              name="Zmienność"
              domain={chart.xDomain}
              allowDataOverflow
              ticks={chart.xTicks}
              height={X_AXIS_HEIGHT}
              tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
              tickFormatter={(v: number) =>
                chart.xLabel.get(v) ?? formatTickPct(Math.round(logTransform.inv(v)))
              }
              axisLine={{ stroke: 'var(--border)' }}
              tickLine={false}
              label={{
                value: 'Zmienność roczna (skala log.)',
                position: 'insideBottomRight',
                offset: -2,
                fontSize: 10,
                fill: 'var(--muted-foreground)',
              }}
            />
            <YAxis
              type="number"
              dataKey="ty"
              name="Zwrot 12M"
              domain={chart.yDomain}
              allowDataOverflow
              ticks={chart.yTicks}
              tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
              tickFormatter={(v: number) => chart.yLabel.get(v) ?? ''}
              axisLine={false}
              tickLine={false}
              width={Y_AXIS_WIDTH}
            />
            <ZAxis type="number" dataKey="z" range={DOT_AREA_RANGE} name="Udział" />
            {/* Stały rozmiar punktów odniesienia (nie mają „udziału") — u górnej
                granicy kropek pozycji, żeby czytały się jako kotwice wykresu. */}
            <ZAxis type="number" dataKey="z" range={[REF_DOT_AREA, REF_DOT_AREA]} zAxisId="ref" />
            <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeDasharray="4 4" />
            <Tooltip cursor={{ strokeDasharray: '3 3' }} content={<PointTooltip />} />
            <Scatter data={points} isAnimationActive={false}>
              {points.map((p) => (
                <Cell
                  key={p.ticker}
                  fill={p.y >= 0 ? 'var(--gain)' : 'var(--loss)'}
                  fillOpacity={0.65}
                  stroke="var(--card)"
                  strokeWidth={1}
                />
              ))}
            </Scatter>
            {refPoints.length > 0 && (
              <Scatter data={refPoints} zAxisId="ref" shape="circle" isAnimationActive={false}>
                {refPoints.map((p) => (
                  <Cell
                    key={p.refKey}
                    fill={refColor(p.refKey ?? '')}
                    fillOpacity={0.95}
                    stroke="var(--card)"
                    strokeWidth={2}
                  />
                ))}
              </Scatter>
            )}
            {/* Podpisy punktów — wspólna warstwa z layoutem kolizyjnym, nad kropkami */}
            <RiskReturnLabels points={points} refPoints={refPoints} onHidden={setHiddenLabels} />
          </ScatterChart>
        </ResponsiveContainer>
        {hiddenLabels && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            Bez podpisu (brak miejsca — najedź na kropkę): {hiddenLabels}
          </p>
        )}
        {data.skipped.length > 0 && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            Poza wykresem (za krótka historia cen): {data.skipped.join(', ')}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
