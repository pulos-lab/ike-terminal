import type { ReactNode } from 'react';
import type { KnownField, Triple, ValuationSheet } from 'shared';
import { InfoPopover } from '@/components/ui/info-popover';
import { formatDate, formatNumber } from '@/lib/formatters';
import { formatShare } from '@/lib/research-metrics';
import { cn } from '@/lib/utils';
import { plain, sheetTools, UNDERLINE, type SheetProps } from './sheet-ui';

/** Co wiemy o spółce dziś: wartość, dane do obliczeń i ceny docelowe. */
export function TodayCard(props: SheetProps) {
  const { sheet, values } = props;
  const { known, hints, forecasts, currency } = sheet;
  const { results, at, unit, amount, field } = sheetTools(props);
  const { priceTarget, brokerTarget } = forecasts;
  const price = at('price');

  /** Wartość z danych pod polem, gdy użytkownik wpisał własną. */
  const hint = (name: KnownField, text: string, usual: string) =>
    values[name] == null ? usual : `z danych: ${text}`;

  return (
    <section
      aria-label="Dziś"
      className="grid rounded-xl border border-border bg-card py-1 lg:grid-cols-[1.2fr_1fr_1fr] lg:py-3.5"
    >
      <Group title="Wartość spółki dziś">
        <Line
          label={`Kurs, ${currency}`}
          hint={hint(
            'price',
            plain(known.price),
            [
              `na ${formatDate(sheet.priceDate)}`,
              sheet.priceCurrency !== currency && 'na giełdzie podawany w pensach',
            ]
              .filter(Boolean)
              .join(', '),
          )}
        >
          {field('price', 'Kurs')}
        </Line>
        <Line
          label="Liczba akcji, mln"
          hint={hint(
            'shares',
            formatNumber((known.shares ?? 0) / 1e6, 1),
            hints.dilution
              ? `w tym ${formatNumber(hints.dilution / 1e6, 1)} z opcji, warrantów i akcji pracowniczych`
              : '',
          )}
        >
          {field('shares', 'Liczba akcji w milionach')}
        </Line>
        <Line label={`Kapitalizacja, ${unit}`} hint="kurs × liczba akcji" result>
          <strong className="pr-2 text-[15px] font-semibold">
            {amount(results[1].marketCap, 1)}
          </strong>
        </Line>
      </Group>

      <Group title="Dane do obliczeń">
        <Line
          label="Podatek, %"
          hint={hint(
            'taxRate',
            formatShare(known.taxRate),
            hints.replacedTaxRate == null
              ? 'średnia z ostatnich lat'
              : `stawka CIT; średnia z ostatnich lat to tylko ${formatShare(hints.replacedTaxRate)}`,
          )}
        >
          {field('taxRate', 'Podatek')}
        </Line>
        <Line
          label={`Gotówka netto, ${unit}`}
          hint={
            hints.isFinancial
              ? 'spółka finansowa: część pieniędzy należy do klientów, więc przyjęliśmy 0'
              : hint(
                  'netCash',
                  amount(known.netCash, 1),
                  known.netCash == null
                    ? 'nie znamy jej, wpisz gotówkę minus dług'
                    : 'gotówka minus dług',
                )
          }
        >
          {field('netCash', 'Gotówka netto')}
        </Line>
      </Group>

      <Group title="Ceny docelowe">
        {priceTarget && (
          <Target
            label={`${priceTarget.analysts > 1 ? 'Średnia analityków' : 'Jeden analityk'}, ${currency}`}
            values={priceTarget.values}
            count={priceTarget.analysts}
            price={price}
            note={`analityków: ${priceTarget.analysts}, ${
              priceTarget.latest
                ? `najnowsza ${formatDate(priceTarget.latest)}`
                : 'Yahoo nie podaje dat'
            }`}
          />
        )}
        {brokerTarget && (
          <Target
            label={`${brokerTarget.brokers > 1 ? 'Średnia domów maklerskich' : 'Jeden dom maklerski'}, ${currency}`}
            values={brokerTarget.values}
            count={brokerTarget.brokers}
            price={price}
            note={
              brokerTarget.brokers > 1
                ? `domów maklerskich: ${brokerTarget.brokers}, najnowsza ${formatDate(brokerTarget.latest)}`
                : `${brokerTarget.items[0].broker}, „${brokerTarget.items[0].rating}”, ${formatDate(brokerTarget.latest)}`
            }
            details={<BrokerList items={brokerTarget.items} />}
          />
        )}
        {!priceTarget && !brokerTarget && (
          <p className="text-[13px] text-muted-foreground">Nie znamy cen docelowych tej spółki.</p>
        )}
      </Group>
    </section>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-w-0 border-border px-3 py-3 not-first:border-t md:px-[18px] lg:py-0 lg:not-first:border-l lg:not-first:border-t-0">
      <h2 className="mb-1.5 text-[15px] font-semibold">{title}</h2>
      {children}
    </div>
  );
}

function Line({
  label,
  hint,
  children,
  result,
}: {
  label: string;
  hint: string;
  children: ReactNode;
  /** Wynik zamiast pola. */
  result?: boolean;
}) {
  const Tag = result ? 'div' : 'label';
  return (
    <Tag
      className={cn(
        'grid min-h-11 grid-cols-[minmax(0,1fr)_104px] items-center gap-3.5 py-[3px] text-right text-[13px] tabular-nums',
        result && 'mt-1 border-t border-border',
      )}
    >
      <span className="text-left">
        {label}
        <span className="block text-xs leading-snug text-muted-foreground">{hint}</span>
      </span>
      {children}
    </Tag>
  );
}

/** Średnia cena docelowa i skala od najniższej do najwyższej z dzisiejszym kursem. */
function Target({
  label,
  values: [low, average, high],
  count,
  price,
  note,
  details,
}: {
  label: string;
  values: Triple<number>;
  count: number;
  price: number | null;
  note: string;
  /** Treść dymka przy średniej. */
  details?: ReactNode;
}) {
  // Kurs bywa poza widełkami, więc skala obejmuje i jego.
  const from = Math.min(low, price ?? low);
  const to = Math.max(high, price ?? high);
  const at = (value: number) => ((value - from) / (to - from)) * 100;
  const position = price == null ? null : at(price);
  return (
    <div className="text-xs tabular-nums text-muted-foreground not-first:mt-3">
      <p className="flex min-h-8 items-baseline justify-between gap-3 text-[13px] text-foreground">
        {label}
        <strong className="text-xl font-semibold">
          {details ? (
            <InfoPopover
              label={`${plain(average)}, lista rekomendacji`}
              trigger={plain(average)}
              triggerClassName={UNDERLINE}
            >
              {details}
            </InfoPopover>
          ) : (
            plain(average)
          )}
        </strong>
      </p>
      {count > 1 && high > low && (
        <>
          <div className="relative mb-1.5 mt-7 h-1.5 rounded-full bg-muted">
            <span
              className="absolute inset-y-0 rounded-full bg-(--year-1)"
              style={{ left: `${at(low)}%`, right: `${100 - at(high)}%` }}
            />
            <Tick at={at(average)} className="bg-(--year-3)" />
            {position != null && (
              <>
                <Tick at={position} className="bg-foreground" />
                <span
                  className="absolute bottom-3.5 whitespace-nowrap text-foreground"
                  style={{
                    left: `${position}%`,
                    // Przy krawędzi podpis nie może wyjść poza kartę.
                    transform: `translateX(${position < 15 ? 0 : position > 85 ? -100 : -50}%)`,
                  }}
                >
                  kurs {plain(price)}
                </span>
              </>
            )}
          </div>
          <p className="mb-1.5 flex flex-wrap justify-between gap-x-3">
            <span>najniższa {plain(low)}</span>
            <span>najwyższa {plain(high)}</span>
          </p>
        </>
      )}
      <p>{note}</p>
    </div>
  );
}

type BrokerItems = NonNullable<ValuationSheet['forecasts']['brokerTarget']>['items'];

/** Kto, kiedy i co zalecił. */
const BrokerList = ({ items }: { items: BrokerItems }) => (
  <>
    <table className="tabular-nums">
      <thead>
        <tr className="[&>th]:pb-1 [&>th]:font-semibold">
          <th className="text-left">Dom maklerski</th>
          <th className="px-3 text-left">Zalecenie</th>
          <th className="text-right">Cena docelowa</th>
        </tr>
      </thead>
      <tbody>
        {items.map((r) => (
          <tr key={r.broker} className="align-top [&>td]:border-t [&>td]:border-border [&>td]:py-1">
            <td>
              {r.broker}
              <span className="block opacity-70">
                {formatDate(r.date)}
                {r.priceAtIssue != null && `, przy kursie ${plain(r.priceAtIssue)}`}
              </span>
            </td>
            <td className="px-3">{r.rating}</td>
            <td className="text-right">{plain(r.target)}</td>
          </tr>
        ))}
      </tbody>
    </table>
    <p className="mt-1 max-w-72 opacity-70">
      Ostatnia rekomendacja każdego domu z 12 miesięcy. Źródło: Bankier
    </p>
  </>
);

const Tick = ({ at, className }: { at: number; className: string }) => (
  <span
    className={cn('absolute -top-1 -ml-[1.5px] h-3.5 w-[3px] rounded-sm', className)}
    style={{ left: `${at}%` }}
  />
);
