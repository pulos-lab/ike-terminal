import { LiveNumber } from '@/components/ui/live-number';
import { cn } from '@/lib/utils';
import { formatPercent } from '@/lib/formatters';

/** Klasa koloru wyniku: zysk / strata / zero (neutralne — „0,00%" na zielono było fałszem). */
export function plColor(value: number): string {
  if (value > 0) return 'text-gain';
  if (value < 0) return 'text-loss';
  return 'text-muted-foreground';
}

interface PLBadgeProps {
  value: number;
  formatter?: (v: number) => string;
  /** Wyciszony wariant: sesja jeszcze nie ruszyła / wiersze potomne. */
  muted?: boolean;
  /** Liczba z kursów na żywo — po odświeżeniu dochodzi do nowej wartości płynnie. */
  live?: boolean;
  className?: string;
}

/**
 * Wynik procentowy jako sam kolorowy tekst ze znakiem.
 *
 * Wcześniej była to pigułka (`Badge` z tłem `bg-gain/10`) — jedyne miejsce w
 * aplikacji, gdzie wynik miał tło; dashboard, „Dziś w portfelu" i statystyki
 * pokazują go kolorem tekstu. W ciemnym motywie półprzezroczysta zieleń na
 * ciepłej karcie dawała przy tym zgaszony, oliwkowy owal. Nazwa komponentu
 * zostaje, żeby nie ruszać kilkunastu miejsc wywołania.
 */
export function PLBadge({
  value,
  formatter = formatPercent,
  muted,
  live,
  className,
}: PLBadgeProps) {
  return (
    <span
      className={cn(
        'tabular-nums font-medium whitespace-nowrap',
        plColor(value),
        muted && 'opacity-60',
        className,
      )}
    >
      {live ? <LiveNumber value={value} format={formatter} /> : formatter(value)}
    </span>
  );
}
