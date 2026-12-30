import type { ReactNode } from 'react';
import type { ForecastRow, ScenarioField, Triple } from 'shared';
import { InfoPopover } from '@/components/ui/info-popover';
import { formatDate } from '@/lib/formatters';
import { cn } from '@/lib/utils';
import { yearLabel } from '@/lib/valuation-format';
import {
  INDEXES,
  percent,
  plain,
  SCENARIOS,
  sheetTools,
  type Index,
  type SheetProps,
} from './sheet-ui';

/** Trzy lata prognozy i ostatni rok inwestycji. */
type Cells = [ReactNode, ReactNode, ReactNode, ReactNode];

const GROWTH = ['growth1', 'growth2', 'growth3'] as const satisfies ScenarioField[];
const MARGIN = ['margin1', 'margin2', 'margin3'] as const satisfies ScenarioField[];
const UNDERLINE = 'underline decoration-muted-foreground decoration-dotted underline-offset-4';

/** Lata w kolumnach; przy każdym wskaźniku prognoza analityków i trzy warianty. */
export function ForecastTable(props: SheetProps) {
  const { forecasts, hints, history, currency } = props.sheet;
  const { results, years, unit, amount, field, scenarioField } = sheetTools(props);
  const [y1, , y3] = years;
  const lastYear = history.at(-1);
  const { broker } = forecasts;
  const report = broker ? `raport ${broker.name} z ${formatDate(broker.date)}` : '';
  const source = broker?.only ? report : 'Yahoo Finance';

  const eps = [forecasts.eps[0], forecasts.eps[1], forecasts.epsThirdYear];
  const revenue = [forecasts.revenue[0], forecasts.revenue[1], forecasts.revenueThirdYear];
  const revenueSource = (i: number) => (i === 2 ? report : source);
  const hasForecasts = [...eps, ...revenue].some(Boolean);

  const fields = (keys: Triple<ScenarioField>, last: ScenarioField, name: string, end: string) =>
    SCENARIOS.map((_, s): Cells => {
      const cell = (y: Index) => scenarioField(keys[y], s as Index, `${name} ${years[y]}`);
      return [cell(0), cell(1), cell(2), scenarioField(last, s as Index, end)];
    });
  const average = (cells: ReactNode[], label: ReactNode = broker?.only ? 'Raport' : AVERAGE) =>
    hasForecasts ? { label, cells } : null;
  const last = (value: string | null) =>
    lastYear && value != null ? `${yearLabel(lastYear.end)}: ${value}` : null;

  return (
    <div className="overflow-x-auto">
      {!hasForecasts && (
        <p className="px-3 pb-2.5 text-[13px] text-muted-foreground md:px-[18px]">
          Brak prognoz analityków dla tej spółki. Wpisz własne założenia.
        </p>
      )}
      <table className="w-full min-w-[532px] table-fixed border-separate border-spacing-0 text-right text-sm tabular-nums md:min-w-[620px]">
        <colgroup>
          <col className="w-24 md:w-[21%]" />
          <col className="w-20 md:w-[16%]" />
          <col span={4} />
        </colgroup>
        <thead className="text-[13px]">
          <tr className="[&>*]:border-b [&>*]:border-border [&>*]:pb-1.5 [&>*]:align-bottom [&>*]:font-normal">
            <td className="sticky left-0 z-10 bg-card" />
            <td className={cn(SCENARIO_CELL, 'z-10')} />
            {years.map((year) => (
              <th key={year} scope="col" className={cn(CELL, 'bg-muted/40')}>
                {year}
              </th>
            ))}
            <th scope="col" className={END_CELL}>
              <span className="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5">
                Koniec za {field('years', 'Ile lat', 'w-12 md:w-12')}
              </span>
              <span className="block pt-0.5 text-xs text-muted-foreground">lat od {y1}</span>
            </th>
          </tr>
        </thead>
        <Group
          name="Wzrost przychodów"
          unit="%"
          note={last(lastYear?.growth == null ? null : percent(lastYear.growth))}
          analysts={average(
            revenue.map((row, i) => (
              <Forecast
                key={i}
                row={row}
                values={row?.growth}
                format={percent}
                source={revenueSource(i)}
              />
            )),
          )}
          rows={fields([...GROWTH], 'laterGrowth', 'Wzrost', `Wzrost rocznie po ${y3}`)}
        />
        <Group
          name="Przychody"
          unit={unit}
          note={last(lastYear?.revenue == null ? null : amount(lastYear.revenue))}
          analysts={average(
            revenue.map((row, i) => (
              <Forecast
                key={i}
                row={row}
                values={row?.values}
                format={amount}
                source={revenueSource(i)}
                other={
                  i < 2 && broker && forecasts.revenue[i]?.broker != null
                    ? [broker.name, amount(forecasts.revenue[i].broker)]
                    : undefined
                }
              />
            )),
          )}
          rows={results.map((r) => [...r.revenue.map((v) => amount(v)), amount(r.finalRevenue)])}
        />
        <Group
          name="Marża operacyjna"
          unit="%"
          note={last(lastYear?.operatingMargin == null ? null : percent(lastYear.operatingMargin))}
          analysts={average(
            INDEXES.map((i) => {
              const margin = i === 2 ? null : hints.analystMargins[i];
              return margin == null ? NONE : percent(margin);
            }),
            <InfoPopover
              label="Marża z prognoz, wyjaśnienie"
              trigger="Z prognoz"
              triggerClassName={cn('whitespace-nowrap', UNDERLINE)}
            >
              <p className="max-w-56">
                Prognozy nie podają marży. Wyliczamy ją z prognozowanych przychodów i EPS.
              </p>
            </InfoPopover>,
          )}
          rows={fields([...MARGIN], 'margin', 'Marża operacyjna', 'Marża operacyjna na koniec')}
        />
        <Group
          name="Zysk netto"
          unit={unit}
          note={
            results.some((r) => r.netIncome.some((v) => (v ?? 0) < 0))
              ? 'od straty nie ma podatku'
              : null
          }
          rows={results.map((r) => [
            <>
              {amount(r.netIncome[0])}
              <span className="block text-xs font-normal text-muted-foreground">
                oper. {amount(r.operatingIncome)}
              </span>
            </>,
            amount(r.netIncome[1]),
            amount(r.netIncome[2]),
            amount(r.finalNetIncome),
          ])}
        />
        <Group
          name="EPS"
          unit={currency}
          note={last(
            eps[0] && forecasts.eps[0].yearAgo != null ? plain(forecasts.eps[0].yearAgo) : null,
          )}
          analysts={average(
            eps.map((row, i) => (
              <Forecast
                key={i}
                row={row}
                values={row?.values}
                format={plain}
                source={
                  i < 2 ? source : forecasts.epsThirdYear?.from === 'nasdaq' ? 'Nasdaq' : report
                }
              />
            )),
          )}
          rows={results.map((r) => [...(r.eps.map(plain) as Triple<string>), null])}
        />
      </table>
    </div>
  );
}

const CELL = 'px-[5px] py-1 md:px-2';
const SCENARIO_CELL =
  'sticky left-24 border-l border-border bg-[color-mix(in_oklab,var(--muted)_40%,var(--card))] py-1 pl-2.5 pr-1 text-left font-normal md:static md:pl-3.5';
const END_CELL = cn(CELL, 'border-l border-border bg-muted/40 pr-3 md:pr-[18px]');
const AVERAGE = 'Analitycy, średnia';
const NONE = <span className="text-xs text-muted-foreground">brak prognoz</span>;

function Group({
  name,
  unit,
  note,
  analysts,
  rows,
}: {
  name: string;
  unit: string;
  note: string | null;
  analysts?: { label: ReactNode; cells: ReactNode[] } | null;
  /** Wariant niski, bazowy i wysoki. */
  rows: ReactNode[][];
}) {
  const all = [
    ...(analysts ? [{ ...analysts, className: 'align-top' }] : []),
    ...rows.map((cells, i) => ({
      label: SCENARIOS[i] as ReactNode,
      cells,
      className: i === 1 ? '[&>*:not([rowspan])]:font-semibold' : '',
    })),
  ];
  return (
    <tbody className="[&>tr:first-child>*]:border-t [&>tr:first-child>*]:border-border [&>tr:first-child>*]:pt-2.5 [&>tr:last-child>*]:pb-2.5 [&:nth-of-type(1)>tr:first-child>*]:border-t-0">
      {all.map(({ label, cells, className }, i) => (
        <tr key={i} className={className}>
          {i === 0 && (
            <th
              scope="rowgroup"
              rowSpan={all.length}
              className="sticky left-0 z-10 bg-card py-2.5 pl-3 pr-1 text-left align-top text-[13px] font-semibold md:static md:pl-[18px] md:text-sm"
            >
              {name}, <span className="font-normal text-muted-foreground">{unit}</span>
              {note && (
                <span className="block text-xs font-normal text-muted-foreground">{note}</span>
              )}
            </th>
          )}
          <th
            scope="row"
            className={cn(SCENARIO_CELL, analysts && i === 0 && 'text-muted-foreground')}
          >
            {label}
          </th>
          {cells.map((cell, y) => (
            <td key={y} className={y === 3 ? END_CELL : cn(CELL, 'bg-muted/40')}>
              {cell}
            </td>
          ))}
          {cells.length < 4 && <td className={END_CELL} />}
        </tr>
      ))}
    </tbody>
  );
}

/** Średnia z prognoz; ilu ich jest, zakres i źródło pokazuje dymek. */
function Forecast({
  row,
  values,
  format,
  source,
  other,
}: {
  row: ForecastRow | null | undefined;
  values: Triple | undefined;
  format: (value: number | null) => string;
  source: string;
  /** Ta sama prognoza z innego źródła: nazwa i wartość. */
  other?: [string, string];
}) {
  if (!row || values?.[1] == null) return NONE;
  const single = row.analysts === 1;
  const lines: [string, string][] = single
    ? [['Prognoza', format(values[1])]]
    : [
        ['Najniższa', format(values[0])],
        ['Średnia', format(values[1])],
        ['Najwyższa', format(values[2])],
      ];
  if (other) lines.push(other);
  return (
    <InfoPopover
      label={`${format(values[1])}, szczegóły prognozy na ${yearLabel(row.end)}`}
      trigger={format(values[1])}
      // Ujemny margines równoważy dopełnienie: większe pole dotyku bez rozpychania wiersza.
      triggerClassName={cn('-my-2 py-2 pl-3', UNDERLINE)}
    >
      <p className="mb-1 font-semibold">
        {single ? 'Jedna prognoza' : `Prognozy ${row.analysts} analityków`}
      </p>
      <dl className="grid grid-cols-[1fr_auto] gap-x-5 gap-y-0.5 tabular-nums">
        {lines.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="opacity-70">{label}</dt>
            <dd className="text-right">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-1 max-w-56 opacity-70">Źródło: {source}</p>
    </InfoPopover>
  );
}
