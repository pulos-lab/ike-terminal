import type { MetricCell } from '@/lib/research-metrics';
import { cn } from '@/lib/utils';

const tone = (change: number | null | undefined) =>
  change == null || change === 0 ? undefined : change > 0 ? 'text-gain' : 'text-loss';

/** Wartość wskaźnika: kolor zmiany, dopisek i przerywane podkreślenie, gdy źródła się różnią. */
export function MetricValue({ cell }: { cell: MetricCell }) {
  return (
    <span className="tabular-nums">
      <span
        className={cn(
          'font-medium',
          tone(cell.change),
          cell.doubt && 'underline decoration-dashed decoration-primary underline-offset-4',
        )}
        title={cell.doubt}
      >
        {cell.text}
        {cell.doubt && <span className="sr-only"> ({cell.doubt})</span>}
      </span>
      {cell.note && (
        <span className={cn('ml-1 text-xs', tone(cell.noteChange) ?? 'text-muted-foreground')}>
          {cell.note}
        </span>
      )}
    </span>
  );
}
