import type { ReactElement } from 'react';
import {
  Bar,
  BarChart,
  Cell,
  LabelList,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from 'recharts';
import type { ValuationSheet } from 'shared';
import { formatNumber } from '@/lib/formatters';
import { formatChange } from '@/lib/research-metrics';
import { monthLabel, sheetUnit, yearLabel } from '@/lib/valuation-format';
import { Card, percent } from './sheet-ui';

interface Point {
  label: string;
  value: number | null;
}

const MARGIN = { top: 24, right: 0, bottom: 0, left: 0 };
/** Oś zawsze od zera, żeby wysokości dało się porównywać. */
const DOMAIN: [(min: number) => number, (max: number) => number] = [
  (min) => Math.min(0, min),
  (max) => Math.max(0, max),
];
const X_AXIS = (
  <XAxis
    dataKey="label"
    // Punkty linii na środku pól, jak słupki obok; inaczej skrajne podpisy są ucięte.
    scale="band"
    interval={0}
    tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }}
    tickLine={false}
    axisLine={false}
  />
);
/** Pod ujemnymi wartościami jest miejsce na podpis. */
const yAxis = (points: Point[]) => (
  <YAxis
    hide
    domain={DOMAIN}
    padding={{ bottom: points.some((p) => (p.value ?? 0) < 0) ? 22 : 0 }}
  />
);
const ZERO = <ReferenceLine y={0} stroke="var(--border)" />;

export function HistoryCard({ sheet }: { sheet: ValuationSheet }) {
  const { history, ttm, currency } = sheet;
  const last = history.at(-1);
  if (!last) return null;
  const { size, name } = sheetUnit(sheet);
  const points = (key: 'revenue' | 'growth' | 'operatingMargin'): Point[] =>
    history.map((year) => ({ label: yearLabel(year.end), value: year[key] }));
  const revenue = [...points('revenue'), ...(ttm ? [{ label: 'TTM', value: ttm.revenue }] : [])];
  const amount = (value: number | null) =>
    value == null ? '—' : formatNumber(value / size, size === 1e6 ? 0 : 1);

  return (
    <Card title="Historia">
      <div className="grid gap-x-7 gap-y-3 px-3 pb-3.5 pt-2 md:grid-cols-3 md:px-[18px]">
        <Chart
          title={`Przychody, ${name} ${currency}`}
          note={
            ttm
              ? `TTM: 12 miesięcy do ${monthLabel(ttm.end)}${
                  ttm.growth == null
                    ? ''
                    : `, ${formatChange(ttm.growth)} od ${yearLabel(last.end)}`
                }`
              : 'w roku obrotowym'
          }
          points={revenue}
          format={amount}
        >
          <BarChart data={revenue} margin={MARGIN} accessibilityLayer={false}>
            {X_AXIS}
            {yAxis(revenue)}
            {ZERO}
            <Bar dataKey="value" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false}>
              {revenue.map(({ label }) => (
                // Jaśniejszy słupek: to nie jest pełny rok obrotowy.
                <Cell key={label} fill={label === 'TTM' ? 'var(--year-1)' : 'var(--year-3)'} />
              ))}
              {valueLabels(amount, 6)}
            </Bar>
          </BarChart>
        </Chart>
        <RatioChart title="Wzrost przychodów, %" note="rok do roku" points={points('growth')} />
        <RatioChart
          title="Marża operacyjna, %"
          note="zysk operacyjny / przychody"
          points={points('operatingMargin')}
        />
      </div>
    </Card>
  );
}

/** Podpis nad punktem, a przy wartości ujemnej pod nim, żeby nie wchodził na linię. */
const valueLabels = (format: (value: number | null) => string, offset: number) => (
  <LabelList
    dataKey="value"
    content={({ x, y, width, height, value }) => {
      if (typeof value !== 'number') return null;
      const [top, size] = [Number(y), Number(height ?? 0)];
      const below = value < 0;
      return (
        <text
          x={Number(x) + Number(width ?? 0) / 2}
          y={below ? Math.max(top, top + size) + offset + 9 : Math.min(top, top + size) - offset}
          textAnchor="middle"
          fontSize={12}
          className="fill-foreground"
        >
          {format(value)}
        </text>
      );
    }}
  />
);

function RatioChart({ title, note, points }: { title: string; note: string; points: Point[] }) {
  // Np. bank nie ma marży operacyjnej, a pierwszy rok nie ma wzrostu.
  if (points.every((p) => p.value == null)) return null;
  return (
    <Chart title={title} note={note} points={points} format={percent}>
      <LineChart data={points} margin={MARGIN} accessibilityLayer={false}>
        {X_AXIS}
        {yAxis(points)}
        {ZERO}
        <Line
          dataKey="value"
          stroke="var(--year-3)"
          strokeWidth={2}
          dot={{ r: 5, fill: 'var(--year-3)', stroke: 'var(--card)', strokeWidth: 2 }}
          activeDot={false}
          isAnimationActive={false}
        >
          {valueLabels(percent, 10)}
        </Line>
      </LineChart>
    </Chart>
  );
}

function Chart({
  title,
  note,
  points,
  format,
  children,
}: {
  title: string;
  note: string;
  points: Point[];
  format: (value: number | null) => string;
  children: ReactElement;
}) {
  return (
    <figure className="min-w-0">
      <figcaption className="text-[13px] font-semibold">
        {title}
        <span className="block text-xs font-normal text-muted-foreground">{note}</span>
      </figcaption>
      <div
        role="img"
        aria-label={`${title}: ${points.map((p) => `${p.label} ${format(p.value)}`).join('; ')}`}
        className="tabular-nums"
      >
        <ResponsiveContainer width="100%" height={150}>
          {children}
        </ResponsiveContainer>
      </div>
    </figure>
  );
}
