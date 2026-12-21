import { CalendarRange } from 'lucide-react';

/**
 * Znacznik „okres z wykresu" — ten sam przy statystykach i w karcie obsunięcia,
 * żeby było widać, które sekcje zmieniają się z zakresem wybranym nad wykresem
 * (zwrot miesiąc po miesiącu ma własny wybór roku i znacznika nie dostaje).
 */
export function PeriodBadge({ label }: { label: string }) {
  if (!label) return null;
  return (
    <span
      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-border px-2 py-0.5 text-xs font-normal text-muted-foreground tabular-nums"
      title="Zmienia się z zakresem wybranym nad wykresem"
    >
      <CalendarRange className="h-3 w-3" aria-hidden />
      {label}
    </span>
  );
}
