import { Fragment, type KeyboardEvent, type ReactNode } from 'react';
import {
  currentValue,
  valueScenarios,
  type ForecastRow,
  type ScenarioField,
  type SheetKey,
  type SheetValues,
  type Triple,
  type ValuationSheet,
} from 'shared';
import { formatNumber } from '@/lib/formatters';
import { formatChange, formatMultiple, formatShare } from '@/lib/research-metrics';
import { cn } from '@/lib/utils';
import { formatDate } from '@/lib/formatters';
import { monthLabel, sheetUnit, yearLabel, yearsText } from '@/lib/valuation-format';
import { SheetField } from './SheetField';

const SCENARIOS = ['Niski', 'Bazowy', 'Wysoki'] as const;
const INDEXES = [0, 1, 2] as const;

const tone = (value: number | null) =>
  value == null ? undefined : value >= 0 ? 'text-gain' : 'text-loss';

/** Enter przechodzi do następnego pola, jak w arkuszu. */
function focusNext(e: KeyboardEvent<HTMLTableElement>) {
  if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return;
  const fields = [...e.currentTarget.querySelectorAll<HTMLInputElement>('[data-sheet-field]')];
  const next = fields[fields.indexOf(e.target) + (e.shiftKey ? -1 : 1)];
  if (next) next.focus();
  else e.target.blur();
}

function Section({
  title,
  columns = ['', '', ''],
}: {
  title: string;
  columns?: readonly string[];
}) {
  return (
    <tr className="[&>*]:border-b [&>*]:border-border [&>*]:pb-1.5 [&>*]:pt-5">
      <th scope="col" className="pl-3 text-left text-sm font-semibold md:pl-[18px]">
        {title}
      </th>
      {columns.map((column, i) => (
        <th
          key={i}
          scope="col"
          className="px-1 text-right align-bottom text-xs font-normal text-muted-foreground last:pr-3 md:px-2 md:last:pr-[18px]"
        >
          {column}
        </th>
      ))}
    </tr>
  );
}

function Row({
  label,
  hint,
  cells,
  strong,
  result,
}: {
  label: string;
  hint?: string;
  /** Trzy komórki albo jedna na wszystkie warianty. */
  cells: Triple<ReactNode> | ReactNode;
  strong?: boolean;
  result?: boolean;
}) {
  return (
    <tr
      className={cn(
        '[&>*]:border-b [&>*]:border-border/60 [&>*]:py-1.5',
        (strong || result) && 'font-semibold',
        result && 'bg-muted',
      )}
    >
      <th
        scope="row"
        className={cn(
          'pl-3 pr-1 text-left md:pl-[18px] md:pr-2',
          strong || result ? 'font-semibold' : 'font-normal',
        )}
      >
        {label}
        {hint && (
          <span className="block text-xs font-normal leading-snug text-muted-foreground">
            {hint}
          </span>
        )}
      </th>
      {Array.isArray(cells) ? (
        cells.map((cell, i) => (
          <td key={i} className="px-1 text-right last:pr-3 md:px-2 md:last:pr-[18px]">
            {cell}
          </td>
        ))
      ) : (
        <td colSpan={3} className="px-1 text-right">
          {cells}
        </td>
      )}
    </tr>
  );
}

export function ValuationTable({
  sheet,
  values,
  onChange,
}: {
  sheet: ValuationSheet;
  values: SheetValues;
  onChange: (key: SheetKey, value: number | null) => void;
}) {
  const results = valueScenarios(sheet, values);
  const { size, name: unitName } = sheetUnit(sheet);
  const unit = `${unitName} ${sheet.currency}`;
  const big = size === 1e6 ? 0 : 1;
  const { firstYearEnd: end, forecasts, hints, history } = sheet;
  const [y1, y2, y3] = [0, 1, 2].map((add) => yearLabel(end, add));
  const lastYear = history.at(-1);
  const years = currentValue(sheet, values, 'years');

  const amount = (value: number | null, decimals = big) =>
    value == null ? '—' : formatNumber(value / size, decimals);
  const plain = (value: number | null) => (value == null ? '—' : formatNumber(value));
  const each = (fn: (r: (typeof results)[number]) => ReactNode): Triple<ReactNode> => [
    fn(results[0]),
    fn(results[1]),
    fn(results[2]),
  ];
  const shared = { sheet, values, unit: size, onChange };
  const scenarioFields = (field: ScenarioField, label: string): Triple<ReactNode> => {
    const cell = (i: 0 | 1 | 2) => (
      <SheetField
        {...shared}
        name={`${field}.${i}`}
        label={`${label}, ${SCENARIOS[i].toLowerCase()}`}
      />
    );
    return [cell(0), cell(1), cell(2)];
  };
  const single = (name: SheetKey, label: string) => (
    <span className="flex justify-center">
      <SheetField {...shared} name={name} label={label} className="max-w-28 md:max-w-[102px]" />
    </span>
  );
  /** Wartość z danych pod polem, gdy użytkownik wpisał własną. */
  const known = (name: 'price' | 'shares' | 'taxRate' | 'netCash', text: string, hint = '') =>
    values[name] == null ? hint : `z danych: ${text}. Puste pole ją przywraca`;

  const forecastCells = (row: ForecastRow, format: (v: number) => string): Triple<ReactNode> => {
    const cell = (i: 0 | 1 | 2) => (
      <>
        {format(row.values[i])}
        <span className="block text-xs font-medium text-muted-foreground">
          {formatChange(row.growth[i])}
        </span>
      </>
    );
    // Jedna prognoza nie ma minimum ani maksimum.
    if (row.analysts === 1) return [null, cell(1), null];
    return [cell(0), cell(1), cell(2)];
  };
  const cashLabel = hints.isFinancial ? 'Dywidenda' : 'Wolna gotówka';
  const brokerOnly = (row: { end: string }) =>
    `do ${monthLabel(row.end)}, ${forecasts.broker?.name} z ${formatDate(forecasts.broker!.date)}`;
  const analysts = (row: { end: string; analysts: number }) =>
    forecasts.broker?.only
      ? brokerOnly(row)
      : `do ${monthLabel(row.end)}, analityków: ${row.analysts}`;
  const averageGrowth = (i: 0 | 1) => {
    const growth = forecasts.revenue[i]?.growth[1];
    return growth == null ? undefined : `średnia analityków: ${formatShare(growth)}`;
  };
  const thirdEps = forecasts.epsThirdYear;
  const averageEps = [forecasts.eps[0], forecasts.eps[1], thirdEps].map((row) =>
    row ? `średnia analityków: ${plain(row.values[1])}` : undefined,
  );
  const horizon = years == null ? null : years + sheet.yearsToFirstYearEnd;
  const range = hints.marginRange?.map((m) => formatShare(m));

  const marginHint = (i: 0 | 1 | 2) => {
    const expected = i === 2 ? null : hints.analystMargins[i];
    return [
      expected != null && `z prognoz analityków wychodzi ${formatShare(expected)}`,
      i === 0 && range && `w historii od ${range[0]} do ${range[1]}`,
      i === 0 && 'następne lata biorą tę samą, dopóki nie wpiszesz innej',
    ]
      .filter(Boolean)
      .join(', ');
  };
  const problems = new Set(results.map((r) => r.problem));

  return (
    <table
      onKeyDown={focusNext}
      className="w-full table-fixed border-separate border-spacing-0 text-[13px] tabular-nums md:text-sm"
    >
      <colgroup>
        <col />
        {INDEXES.map((i) => (
          <col key={i} className="w-[76px] md:w-[118px]" />
        ))}
      </colgroup>
      <thead>
        {/* Przewija się `main`, a jego odstęp od góry liczy się do miejsca przyklejenia. */}
        <tr className="[&>*]:sticky [&>*]:-top-4 md:[&>*]:-top-6 [&>*]:z-10 [&>*]:border-b [&>*]:border-border [&>*]:bg-card [&>*]:py-2.5 [&>*]:align-bottom">
          <th scope="col" className="pl-3 text-left font-normal md:pl-[18px]">
            <span className="block text-[13px] font-semibold">Zwrot roczny</span>
            <span className="block text-xs text-muted-foreground">
              {horizon == null
                ? 'wpisz liczbę lat'
                : `przez ${yearsText(horizon)}, do ${monthLabel(end, Math.round(years!))}`}
            </span>
          </th>
          {results.map((r, i) => (
            <th key={i} scope="col" className="px-1 text-right last:pr-3 md:px-2 md:last:pr-[18px]">
              <span className="block text-[13px] font-semibold">{SCENARIOS[i]}</span>
              <span
                className={cn(
                  'text-base font-semibold tracking-tight md:text-[19px]',
                  tone(r.annualReturn),
                )}
              >
                {formatShare(r.annualReturn)}
              </span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        <Section title={`Prognozy analityków, ${unit}`} columns={['Min.', 'Średnia', 'Maks.']} />
        {forecasts.revenue.length === 0 && (
          <Row label="Brak prognoz" hint="wpisz własne założenia" cells={['—', '—', '—']} />
        )}
        {forecasts.revenue.map((row) => (
          <Row
            key={`r${row.end}`}
            label={`Przychody ${yearLabel(row.end)}`}
            hint={[
              analysts(row),
              row.broker != null && `${forecasts.broker?.name}: ${amount(row.broker)}`,
            ]
              .filter(Boolean)
              .join(', ')}
            cells={forecastCells(row, (v) => amount(v))}
          />
        ))}
        {forecasts.revenueThirdYear && (
          <Row
            label={`Przychody ${yearLabel(forecasts.revenueThirdYear.end)}`}
            hint={brokerOnly(forecasts.revenueThirdYear)}
            cells={forecastCells(forecasts.revenueThirdYear, (v) => amount(v))}
          />
        )}
        {forecasts.eps.map((row) => (
          <Row
            key={`e${row.end}`}
            label={`EPS ${yearLabel(row.end)}, ${sheet.currency}`}
            hint={[
              analysts(row),
              row.yearAgo != null &&
                lastYear &&
                `${yearLabel(lastYear.end)}: ${plain(row.yearAgo)}`,
              row.nasdaq != null && `Nasdaq: ${plain(row.nasdaq)}`,
              row.broker != null && `${forecasts.broker?.name}: ${plain(row.broker)}`,
            ]
              .filter(Boolean)
              .join(', ')}
            cells={forecastCells(row, plain)}
          />
        ))}
        {thirdEps && (
          <Row
            label={`EPS ${yearLabel(thirdEps.end)}, ${sheet.currency}`}
            hint={
              thirdEps.from === 'broker'
                ? brokerOnly(thirdEps)
                : `${analysts(thirdEps)}, tylko Nasdaq`
            }
            cells={forecastCells(thirdEps, plain)}
          />
        )}
        {forecasts.priceTarget && (
          <Row
            label={`Cena docelowa, ${sheet.currency}`}
            hint={`analityków: ${forecasts.priceTarget.analysts}, ${
              forecasts.priceTarget.latest
                ? `najnowsza ${formatDate(forecasts.priceTarget.latest)}`
                : 'Yahoo nie podaje dat'
            }`}
            cells={forecasts.priceTarget.values.map(plain) as Triple<ReactNode>}
          />
        )}

        {forecasts.brokerTarget && (
          <Row
            label={`Domy maklerskie, ${sheet.currency}`}
            hint={`ceny docelowe: ${forecasts.brokerTarget.brokers}, najnowsza ${formatDate(forecasts.brokerTarget.latest)}`}
            cells={
              forecasts.brokerTarget.values.map((v, i) =>
                forecasts.brokerTarget!.brokers > 1 || i === 1 ? plain(v) : null,
              ) as Triple<ReactNode>
            }
          />
        )}

        <Section title="Dziś" />
        <Row
          label={`Kurs, ${sheet.currency}`}
          hint={known(
            'price',
            plain(sheet.known.price),
            sheet.priceCurrency === sheet.currency ? '' : 'na giełdzie podawany w pensach',
          )}
          cells={single('price', 'Kurs')}
        />
        <Row
          label="Liczba akcji, mln"
          hint={known(
            'shares',
            formatNumber((sheet.known.shares ?? 0) / 1e6, 1),
            hints.dilution
              ? `w tym ${formatNumber(hints.dilution / 1e6, 1)} z opcji, warrantów i akcji pracowniczych`
              : '',
          )}
          cells={single('shares', 'Liczba akcji w milionach')}
        />
        <Row
          label={`Kapitalizacja, ${unit}`}
          cells={['', amount(results[1].marketCap, 1), '']}
          strong
        />

        <Section title={`Historia, ${unit}`} columns={['Przychody', 'Wzrost', 'Marża oper.']} />
        {history.map((year) => (
          <Row
            key={year.end}
            label={yearLabel(year.end)}
            cells={[
              amount(year.revenue),
              formatShare(year.growth),
              formatShare(year.operatingMargin),
            ]}
          />
        ))}
        {sheet.ttm && lastYear && (
          <Row
            label="TTM"
            hint={`do ${monthLabel(sheet.ttm.end)}, wzrost względem ${yearLabel(lastYear.end)}`}
            cells={[amount(sheet.ttm.revenue), formatShare(sheet.ttm.growth), '']}
            strong
          />
        )}

        <Section title="Przychody na 3 lata" columns={SCENARIOS} />
        <Row
          label={`Wzrost ${y1}, %`}
          hint={averageGrowth(0)}
          cells={scenarioFields('growth1', `Wzrost ${y1}`)}
        />
        <Row label={`Przychody ${y1}`} cells={each((r) => amount(r.revenue[0]))} strong />
        <Row
          label={`Wzrost ${y2}, %`}
          hint={averageGrowth(1)}
          cells={scenarioFields('growth2', `Wzrost ${y2}`)}
        />
        <Row label={`Przychody ${y2}`} cells={each((r) => amount(r.revenue[1]))} strong />
        <Row
          label={`Wzrost ${y3}, %`}
          hint={
            thirdEps?.growth[1] != null
              ? `nasza propozycja z trendu. Analitycy: EPS ${formatChange(thirdEps.growth[1])}`
              : 'nasza propozycja z trendu, nie prognoza analityków'
          }
          cells={scenarioFields('growth3', `Wzrost ${y3}`)}
        />
        <Row label={`Przychody ${y3}`} cells={each((r) => amount(r.revenue[2]))} strong />

        <Section title="Zysk i dzisiejsza wycena" columns={SCENARIOS} />
        <Row
          label="Podatek, %"
          hint={known(
            'taxRate',
            formatShare(sheet.known.taxRate),
            hints.replacedTaxRate == null
              ? 'średnia z ostatnich lat'
              : `stawka CIT; średnia z ostatnich lat to tylko ${formatShare(hints.replacedTaxRate)}`,
          )}
          cells={single('taxRate', 'Podatek')}
        />
        {INDEXES.map((i) => (
          <Fragment key={i}>
            <Row
              label={`Marża operacyjna ${[y1, y2, y3][i]}, %`}
              hint={marginHint(i)}
              cells={scenarioFields(
                (['margin1', 'margin2', 'margin3'] as const)[i],
                `Marża operacyjna ${[y1, y2, y3][i]}`,
              )}
            />
            {i === 0 && (
              <Row label={`Zysk operacyjny ${y1}`} cells={each((r) => amount(r.operatingIncome))} />
            )}
            <Row
              label={`Zysk netto ${[y1, y2, y3][i]}`}
              hint={
                results.some((r) => (r.netIncome[i] ?? 0) < 0)
                  ? 'od straty nie ma podatku'
                  : undefined
              }
              cells={each((r) => amount(r.netIncome[i]))}
            />
            <Row
              label={`EPS ${[y1, y2, y3][i]}`}
              hint={averageEps[i]}
              cells={each((r) => plain(r.eps[i]))}
              strong
            />
          </Fragment>
        ))}
        <Row
          label="Dzisiejsze P/E"
          hint={`na zysku ${y1}`}
          cells={each((r) => formatMultiple(r.pe))}
          strong
        />
        <Row
          label="Dzisiejsze P/S"
          hint={`na przychodach ${y1}`}
          cells={each((r) => formatMultiple(r.ps))}
        />

        <Section title="Okres inwestycji" columns={SCENARIOS} />
        <Row
          label="Ile lat"
          hint={`licząc od końca ${y1}, najwyżej 30`}
          cells={single('years', 'Ile lat')}
        />
        <Row
          label={`Wzrost rocznie po ${y3}, %`}
          hint={
            hints.salesGrowth
              ? `${hints.salesGrowth.years === 1 ? 'ostatni rok' : `ostatnie ${hints.salesGrowth.years} lata`}: ${formatShare(hints.salesGrowth.value)}`
              : undefined
          }
          cells={scenarioFields('laterGrowth', `Wzrost rocznie po ${y3}`)}
        />
        <Row label="Przychody na koniec" cells={each((r) => amount(r.finalRevenue))} strong />
        <Row
          label="Marża operacyjna na koniec, %"
          hint="w ostatnim roku inwestycji"
          cells={scenarioFields('margin', 'Marża operacyjna na koniec')}
        />
        <Row label="Zysk netto na koniec" cells={each((r) => amount(r.finalNetIncome))} />
        <Row
          label="P/E na koniec"
          hint="porównaj z dzisiejszym P/E powyżej"
          cells={scenarioFields('exitPe', 'P/E na koniec')}
        />
        <Row
          label={`Gotówka netto, ${unit}`}
          hint={
            hints.isFinancial
              ? 'spółka finansowa: część pieniędzy należy do klientów, więc przyjęliśmy 0'
              : known(
                  'netCash',
                  amount(sheet.known.netCash, 1),
                  sheet.known.netCash == null
                    ? 'nie znamy jej, wpisz gotówkę minus dług'
                    : 'gotówka minus dług',
                )
          }
          cells={single('netCash', 'Gotówka netto')}
        />
        <Row
          label="Wycena końcowa"
          hint={
            [
              problems.has('loss') &&
                'Na koniec wychodzi strata, a z niej nie da się policzyć ceny. Wpisz dodatnią marżę na koniec.',
              problems.has('debt') && 'Dług jest większy niż wartość firmy, więc nie liczymy ceny.',
            ]
              .filter(Boolean)
              .join(' ') || 'zysk × P/E + gotówka netto'
          }
          cells={each((r) => (r.problem === 'loss' ? 'strata' : amount(r.finalValue, 1)))}
          strong
        />
        <Row
          label={`Cena akcji na koniec, ${sheet.currency}`}
          cells={each((r) => plain(r.finalPrice))}
          strong
        />

        <Section title="Wynik" columns={SCENARIOS} />
        <Row
          label="Zmiana kursu łącznie"
          cells={each((r) => (
            <span className={tone(r.totalChange)}>{formatShare(r.totalChange)}</span>
          ))}
          result
        />
        <Row
          label={`${cashLabel} rocznie, % kapitalizacji`}
          hint={[
            hints.isFinancial
              ? 'Doliczamy do zwrotu.'
              : 'FCF: na dywidendę, skup akcji lub do kasy spółki. Doliczamy do zwrotu.',
            hints.cashYield && `Ostatni rok: ${formatShare(hints.cashYield.value)}`,
          ]
            .filter(Boolean)
            .join(' ')}
          cells={scenarioFields('cashYield', `${cashLabel} rocznie`)}
        />
        <Row
          label="Zwrot roczny"
          cells={each((r) => (
            <span className={tone(r.annualReturn)}>{formatShare(r.annualReturn)}</span>
          ))}
          result
        />
      </tbody>
    </table>
  );
}
