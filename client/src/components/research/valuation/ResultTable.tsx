import { InfoPopover } from '@/components/ui/info-popover';
import { formatMultiple, formatShare } from '@/lib/research-metrics';
import { cn } from '@/lib/utils';
import { Card, plain, SCENARIOS, sheetTools, tone, type Index, type SheetProps } from './sheet-ui';

/** Od P/E na koniec do rocznego zwrotu, wariant w wierszu. */
export function ResultTable(props: SheetProps) {
  const { hints, currency } = props.sheet;
  const { results, years, unit, amount, scenarioField } = sheetTools(props);
  const cash = hints.isFinancial ? 'Dywidenda' : 'Wolna gotówka';
  const problems = new Set(results.map((r) => r.problem));

  return (
    <Card title="Cena na koniec i zwrot">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[860px] table-fixed border-separate border-spacing-0 text-right text-sm tabular-nums">
          <colgroup>
            <col className="w-[118px] md:w-[136px]" />
          </colgroup>
          <thead className="text-[13px] leading-tight text-muted-foreground">
            <tr className="[&>*]:px-2 [&>*]:py-2 [&>*]:align-bottom [&>*]:font-normal [&>*:last-child]:pr-3 md:[&>*:last-child]:pr-[18px]">
              <td className="sticky left-0 z-10 bg-card" />
              <th scope="col">
                P/E dziś
                <br />
                na {years[0]}
              </th>
              <th scope="col">
                P/S dziś
                <br />
                na {years[0]}
              </th>
              <th scope="col">P/E na koniec</th>
              <th scope="col">
                Wycena końcowa,
                <br />
                {unit}
              </th>
              <th scope="col">
                Cena akcji
                <br />
                na koniec, {currency}
              </th>
              <th scope="col">Zmiana kursu łącznie</th>
              <th scope="col">
                <InfoPopover
                  label={`${cash} rocznie, wyjaśnienie`}
                  trigger={`${cash} rocznie, %`}
                  triggerClassName="text-right underline decoration-dotted underline-offset-4"
                >
                  <div className="max-w-60 space-y-1">
                    <p>
                      Procent kapitalizacji, doliczamy go do zwrotu.
                      {!hints.isFinancial &&
                        ' To FCF: pieniądze na dywidendę, skup akcji lub do kasy spółki.'}
                    </p>
                    {hints.cashYield && <p>Ostatni rok: {formatShare(hints.cashYield.value)}</p>}
                  </div>
                </InfoPopover>
              </th>
              <th scope="col">Zwrot roczny</th>
            </tr>
          </thead>
          <tbody>
            {results.map((r, i) => (
              <tr
                key={i}
                className={cn(
                  '[&>*]:border-t [&>*]:border-border [&>*]:px-2 [&>*]:py-[7px] [&>*:last-child]:pr-3 md:[&>*:last-child]:pr-[18px]',
                  i === 1 && 'font-semibold',
                )}
              >
                <th
                  scope="row"
                  className={cn(
                    'sticky left-0 z-10 bg-card !pl-3 text-left md:!pl-[18px]',
                    i === 1 ? 'font-semibold' : 'font-normal',
                  )}
                >
                  {SCENARIOS[i]}
                </th>
                <td>{formatMultiple(r.pe)}</td>
                <td>{formatMultiple(r.ps)}</td>
                <td>{scenarioField('exitPe', i as Index, 'P/E na koniec')}</td>
                <td>{r.problem === 'loss' ? 'strata' : amount(r.finalValue, 1)}</td>
                <td>{plain(r.finalPrice)}</td>
                <td className={tone(r.totalChange)}>{formatShare(r.totalChange)}</td>
                <td>{scenarioField('cashYield', i as Index, `${cash} rocznie`)}</td>
                <td className={cn('text-[17px] font-semibold', tone(r.annualReturn))}>
                  {formatShare(r.annualReturn)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="space-y-1 px-3 pb-3.5 pt-2.5 text-xs text-muted-foreground md:px-[18px]">
        {problems.has('loss') && (
          <p className="text-foreground">
            Na koniec wychodzi strata, a z niej nie da się policzyć ceny. Wpisz dodatnią marżę na
            koniec.
          </p>
        )}
        {problems.has('debt') && (
          <p className="text-foreground">
            Dług jest większy niż wartość firmy, więc nie liczymy ceny.
          </p>
        )}
        <p>
          Wycena końcowa = zysk netto na koniec × P/E + gotówka netto. Zwrot roczny = średnia roczna
          zmiana kursu + {cash.toLowerCase()}. To kalkulator, a nie rekomendacja.
        </p>
      </div>
    </Card>
  );
}
