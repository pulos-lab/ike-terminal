import { cn } from '@/lib/utils';

interface Props {
  ccy: string;
  className?: string;
}

/** Kod waluty przy kwocie: zwykły wyciszony tekst — pudełko w każdym wierszu tylko szumiało. */
export function CcyChip({ ccy, className }: Props) {
  return <span className={cn('text-xs font-normal text-muted-foreground', className)}>{ccy}</span>;
}
