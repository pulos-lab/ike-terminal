import { formatShare } from '@/lib/research-metrics';
import { cn } from '@/lib/utils';
import { monthLabel, yearsText } from '@/lib/valuation-format';
import { SCENARIOS, sheetTools, tone, type SheetProps } from './sheet-ui';

/** Zwrot roczny, zawsze na wierzchu. */
export function ReturnBar(props: SheetProps) {
  const { sheet } = props;
  const { results, at } = sheetTools(props);
  const years = at('years');
  return (
    // Przewija się `main`, a jego odstęp od góry liczy się do miejsca przyklejenia.
    <section
      aria-label="Zwrot roczny"
      className="sticky -top-4 z-20 rounded-xl border border-border bg-card px-3 py-2.5 md:-top-6 md:grid md:grid-cols-[1.5fr_3fr] md:items-center md:px-[18px]"
    >
      <div>
        <h2 className="text-sm font-semibold">Zwrot roczny</h2>
        <p className="text-xs text-muted-foreground">
          {years == null
            ? 'wpisz liczbę lat'
            : `przez ${yearsText(years + sheet.yearsToFirstYearEnd)}, do ${monthLabel(sheet.firstYearEnd, Math.round(years))}`}
        </p>
      </div>
      <dl className="mt-1 grid grid-cols-3 gap-3 tabular-nums md:mt-0 md:text-right">
        {results.map((r, i) => (
          <div key={i}>
            <dt className="text-[13px]">{SCENARIOS[i]}</dt>
            <dd
              className={cn(
                'text-lg font-semibold leading-tight tracking-tight md:text-[22px]',
                tone(r.annualReturn),
              )}
            >
              {formatShare(r.annualReturn)}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
