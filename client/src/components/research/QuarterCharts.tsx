import { Fragment, type ReactElement, type ReactNode } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { ResearchCompany } from 'shared';
import { formatNumber } from '@/lib/formatters';
import { CompanyReportLink } from './CompanyReportLink';
import {
  byQuarter,
  chartUnit,
  fiscalQuarters,
  isCalendarYear,
  linePoints,
  measuresToShow,
  niceTicks,
  quarterName,
  tickDecimals,
  yearsOf,
  type Quarter,
  type QuarterMeasure,
  type QuarterRatio,
} from '@/lib/quarter-charts';
import { formatBig, formatChange, formatShare } from '@/lib/research-metrics';
import { monthLabel } from '@/lib/valuation-format';

const TITLES: Record<QuarterMeasure, string> = {
  revenue: 'Przychody',
  operatingIncome: 'EBIT',
  ebitda: 'EBITDA',
  netIncome: 'Zysk netto',
};
/** Linia w procentach: tytuł, zapis wartości i kwota, z której wynika. */
const RATIOS = {
  revenueGrowth: {
    title: 'Przychody, zmiana rok do roku',
    label: 'Zmiana',
    format: formatChange,
    amount: 'revenue',
  },
  operatingMargin: {
    title: 'Marża operacyjna (EBIT / przychody)',
    label: 'Marża',
    format: formatShare,
    amount: 'operatingIncome',
  },
} as const satisfies Record<QuarterRatio, object>;
const HEIGHT = 200;
const MARGIN = { top: 20, right: 12, bottom: 0, left: 0 };
const TICK = { fontSize: 11, fill: 'var(--muted-foreground)' };
const GRID = <CartesianGrid vertical={false} stroke="var(--border)" strokeOpacity={0.6} />;
const ZERO = <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeOpacity={0.6} />;

/** Najnowszy rok ma zawsze ten sam, najmocniejszy kolor. */
const yearColor = (i: number, count: number) => `var(--year-${4 - (count - 1 - i)})`;

interface View {
  quarters: Quarter[];
  years: number[];
  yearName: (year: number) => string;
  currency: string;
}

export function QuarterCharts({ company, open }: { company: ResearchCompany; open: boolean }) {
  const { quarterly, reportingCurrency } = company;
  if (!quarterly) return null;
  const quarters = fiscalQuarters(quarterly);
  if (quarters.length < 2) return null;
  const years = yearsOf(quarters);
  const calendar = isCalendarYear(quarterly);
  const yearName = (year: number) => `${calendar ? '' : 'FY'}${year}`;
  const view: View = { quarters, years, yearName, currency: reportingCurrency };
  const mixed = quarters.filter((q) => q.revenue == null);
  const measures = measuresToShow(quarters, company.isFinancial === true);

  return (
    <details open={open} className="mt-3 border-t border-border pt-2">
      <summary className="cursor-pointer py-1.5 text-sm font-semibold">Wyniki kwartalne</summary>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 pb-3 text-xs text-muted-foreground">
        {years.map((year, i) => (
          <li key={year} className="flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 rounded-[2px]"
              style={{ background: yearColor(i, years.length) }}
              aria-hidden
            />
            {yearName(year)}
          </li>
        ))}
      </ul>
      <div className="grid gap-x-8 gap-y-5 md:grid-cols-2">
        <YearBars {...view} measure={measures[0]} />
        <RatioLine {...view} ratio="revenueGrowth" />
        {measures.slice(1).map((measure) => (
          <Fragment key={measure}>
            <YearBars {...view} measure={measure} />
            {measure === 'operatingIncome' && <RatioLine {...view} ratio="operatingMargin" />}
          </Fragment>
        ))}
      </div>
      <div className="space-y-1 pt-2 text-xs text-muted-foreground">
        {!calendar && (
          <p>
            Kwartały roku obrotowego. {yearName(years.at(-1)!)} kończy się:{' '}
            {monthLabel(quarterly.yearEnd, years.at(-1)! - Number(quarterly.yearEnd.slice(0, 4)))}.
          </p>
        )}
        {mixed.length > 0 && (
          <p>
            {mixed.map((q) => `${quarterName(q.number)} ${yearName(q.year)}`).join(', ')}: bez
            przychodów, EBIT-u i EBITDA. Spółka wydzieliła wtedy część firmy, a źródło miesza dane
            sprzed tej zmiany i po niej.
          </p>
        )}
        {quarterly.restated && (
          <p>
            Spółka przeliczyła starsze wyniki, np. po sprzedaży części firmy. Zmiana rok do roku
            porównuje kwoty z jednego raportu, więc może różnić się od tego, co widać na słupkach.
          </p>
        )}
      </div>
      <QuarterTable {...view} measures={measures} />
      <CompanyReportLink report={company.companyReport} />
    </details>
  );
}

function YearBars({
  quarters,
  years,
  yearName,
  currency,
  measure,
}: View & { measure: QuarterMeasure }) {
  const amounts = quarters.map((q) => q[measure]);
  const unit = chartUnit(amounts);
  const ticks = niceTicks(amounts);
  const decimals = tickDecimals(ticks.map((t) => t / unit.size));
  const withMargin = (q: Quarter) =>
    measure === 'operatingIncome' && q.operatingMargin != null
      ? ` (${formatShare(q.operatingMargin)})`
      : '';
  return (
    <Panel title={`${TITLES[measure]}, ${unit.name} ${currency}`}>
      <BarChart
        data={byQuarter(quarters, measure)}
        margin={MARGIN}
        barGap={2}
        barCategoryGap="18%"
        accessibilityLayer
      >
        {GRID}
        <XAxis
          dataKey="number"
          tickFormatter={quarterName}
          tick={TICK}
          tickLine={false}
          axisLine={false}
        />
        <YAxis
          ticks={ticks}
          domain={[ticks[0], ticks.at(-1)!]}
          tickFormatter={(v: number) => formatNumber(v / unit.size, decimals)}
          tick={TICK}
          tickLine={false}
          axisLine={false}
          width={48}
        />
        <Tooltip
          cursor={{ fill: 'var(--muted)', fillOpacity: 0.5 }}
          content={({ active, label }) =>
            active ? (
              <Hint title={`${TITLES[measure]}, ${quarterName(Number(label))}`}>
                {quarters
                  .filter((q) => q.number === Number(label))
                  .map((q) => (
                    <HintRow
                      key={q.year}
                      color={yearColor(years.indexOf(q.year), years.length)}
                      label={yearName(q.year)}
                      value={`${formatBig(q[measure])}${withMargin(q)}`}
                    />
                  ))}
              </Hint>
            ) : null
          }
        />
        {years.map((year, i) => (
          <Bar
            key={year}
            dataKey={String(year)}
            fill={yearColor(i, years.length)}
            radius={[4, 4, 0, 0]}
            maxBarSize={24}
            isAnimationActive={false}
          />
        ))}
        {ZERO}
      </BarChart>
    </Panel>
  );
}

function RatioLine({ quarters, yearName, ratio }: View & { ratio: QuarterRatio }) {
  const points = linePoints(quarters, ratio);
  const last = points.at(-1);
  if (!last) return null;
  const { title, label, format, amount } = RATIOS[ratio];
  const ticks = niceTicks(points.map((q) => q[ratio]));
  const decimals = tickDecimals(ticks.map((t) => t * 100));
  return (
    <Panel title={title}>
      <LineChart data={points} margin={{ ...MARGIN, right: 52 }} accessibilityLayer>
        {GRID}
        <XAxis
          dataKey="end"
          tickFormatter={(end: string) => {
            const q = points.find((x) => x.end === end)!;
            return `${q.number}k${String(q.year).slice(2)}`;
          }}
          tick={TICK}
          tickLine={false}
          axisLine={false}
          minTickGap={8}
        />
        <YAxis
          ticks={ticks}
          domain={[ticks[0], ticks.at(-1)!]}
          tickFormatter={(v: number) => `${formatNumber(v * 100, decimals)}%`}
          tick={TICK}
          tickLine={false}
          axisLine={false}
          width={48}
        />
        {ZERO}
        <Tooltip
          content={({ active, payload }) => {
            const q = payload?.[0]?.payload as Quarter | undefined;
            return active && q ? (
              <Hint title={`${quarterName(q.number)} ${yearName(q.year)}`}>
                <HintRow label={label} value={format(q[ratio])} />
                <HintRow label={TITLES[amount]} value={formatBig(q[amount])} />
              </Hint>
            ) : null;
          }}
        />
        <Line
          dataKey={ratio}
          stroke="var(--year-3)"
          strokeWidth={2}
          dot={{ r: 3, fill: 'var(--year-3)', strokeWidth: 0 }}
          activeDot={{ r: 5, stroke: 'var(--card)', strokeWidth: 2 }}
          isAnimationActive={false}
        >
          <LabelList
            position="right"
            offset={8}
            fontSize={11}
            className="fill-foreground"
            // Podpisujemy tylko ostatni punkt, resztę podaje oś, dymek i tabela.
            valueAccessor={(entry: { payload?: unknown }) =>
              entry.payload === last ? format(last[ratio]) : ''
            }
          />
        </Line>
      </LineChart>
    </Panel>
  );
}

function QuarterTable({ quarters, yearName, measures }: View & { measures: QuarterMeasure[] }) {
  return (
    <details className="pt-1">
      <summary className="cursor-pointer py-1.5 text-xs text-muted-foreground">
        Pokaż liczby w tabeli
      </summary>
      <div className="overflow-x-auto">
        <table className="w-full max-w-3xl text-[13px] tabular-nums">
          <thead className="text-xs text-muted-foreground">
            <tr className="[&>th]:py-1.5 [&>th]:pl-3 [&>th]:text-right [&>th]:font-normal">
              <th className="!pl-0 !text-left">Kwartał</th>
              <th>Przychody</th>
              <th>Rok do roku</th>
              {measures.slice(1).map((m) => (
                <Fragment key={m}>
                  <th>{TITLES[m]}</th>
                  {m === 'operatingIncome' && <th>Marża oper.</th>}
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...quarters].reverse().map((q) => (
              <tr
                key={q.end}
                className="whitespace-nowrap [&>td]:border-t [&>td]:border-border/60 [&>td]:py-1.5 [&>td]:pl-3 [&>td]:text-right"
              >
                <td className="!pl-0 !text-left">
                  {quarterName(q.number)} {yearName(q.year)}
                </td>
                <td>{formatBig(q.revenue)}</td>
                <td>{formatChange(q.revenueGrowth)}</td>
                {measures.slice(1).map((m) => (
                  <Fragment key={m}>
                    <td>{formatBig(q[m])}</td>
                    {m === 'operatingIncome' && <td>{formatShare(q.operatingMargin)}</td>}
                  </Fragment>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Panel({ title, children }: { title: string; children: ReactElement }) {
  return (
    <figure className="min-w-0">
      <figcaption className="text-[13px] font-medium">{title}</figcaption>
      <ResponsiveContainer width="100%" height={HEIGHT}>
        {children}
      </ResponsiveContainer>
    </figure>
  );
}

function Hint({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-semibold">{title}</p>
      {children}
    </div>
  );
}

function HintRow({ color, label, value }: { color?: string; label: string; value: string }) {
  return (
    <p className="flex items-center gap-1.5 tabular-nums">
      {color && (
        <span className="h-2 w-2 rounded-[2px]" style={{ background: color }} aria-hidden />
      )}
      <span className="text-muted-foreground">{label}</span>
      <span className="ml-auto pl-3">{value}</span>
    </p>
  );
}
