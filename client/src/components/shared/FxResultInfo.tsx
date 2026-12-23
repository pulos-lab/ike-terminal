import type { ResultFxScope } from 'shared';
import { Info } from 'lucide-react';
import { InfoPopover } from '@/components/ui/info-popover';
import { cn } from '@/lib/utils';

const CONTENT: Record<ResultFxScope, { title: string; body: string }> = {
  excluded: { title: 'Wynik bez wpływu walut', body: 'Tylko zmiana ceny.' },
  included: { title: 'Wynik z wpływem walut', body: 'Zmiana ceny i kursu waluty.' },
  mixed: {
    title: 'Wynik częściowo z wpływem walut',
    body: 'Kurs waluty liczy się tylko przy zakupach zapisanych w zł.',
  },
};

/** Ikona „i” z wyjaśnieniem, czy wynik obok zawiera wpływ walut. `null` = nic nie pokazuj. */
export function FxResultInfo({
  kind,
  className,
}: {
  kind: ResultFxScope | null;
  className?: string;
}) {
  if (!kind) return null;
  const { title, body } = CONTENT[kind];
  return (
    <InfoPopover
      label={`${title} — wyjaśnienie`}
      // Ujemny margines równoważy dopełnienie: większe pole dotyku bez rozpychania wiersza.
      triggerClassName={cn('-m-1.5 inline-flex p-1.5 align-middle', className)}
      trigger={
        <Info
          className="h-3 w-3 text-muted-foreground/60 transition-colors hover:text-muted-foreground"
          aria-hidden
        />
      }
    >
      <div className="max-w-56 space-y-0.5 text-left font-normal">
        <p className="font-semibold">{title}</p>
        <p>{body}</p>
      </div>
    </InfoPopover>
  );
}
