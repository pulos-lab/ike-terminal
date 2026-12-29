import { LiveNumber } from '@/components/ui/live-number';
import { PLBadge, plColor } from '@/components/ui/pl-badge';
import { cn } from '@/lib/utils';
import { formatSignedAmount } from '@/lib/formatters';

/**
 * Kwota wyniku: liczba ze znakiem w kolorze zysku/straty + wyciszony kod waluty
 * (jak `CcyChip` w kolumnie kursu). Kolor idzie ze
 * znaku KWOTY — dla pozycji krótkiej procent i kwota potrafią mieć różne znaki.
 */
export function SignedAmount({
  value,
  currency,
  live,
}: {
  value: number;
  currency: string;
  live?: boolean;
}) {
  const { number, code } = formatSignedAmount(value, currency);
  return (
    <span className="whitespace-nowrap tabular-nums">
      <span className={plColor(value)}>
        {live ? (
          <LiveNumber value={value} format={(v) => formatSignedAmount(v, currency).number} />
        ) : (
          number
        )}
      </span>
      <span className="ml-1 text-xs font-normal text-muted-foreground">{code}</span>
    </span>
  );
}

/**
 * Zawartość komórki „Wynik": kwota w walucie papieru nad procentem (mniejszym, ten
 * sam kolor). Jeden wzór dla Portfela, Transakcji i Zamkniętych — kwota i procent
 * opisują ten sam wynik, więc stoją razem zamiast w dwóch kolumnach.
 */
export function ResultStack({
  amount,
  currency,
  pct,
  showAmount = true,
  showPct = true,
  muted,
  live,
}: {
  amount: number;
  currency: string;
  pct: number;
  showAmount?: boolean;
  showPct?: boolean;
  /** Wiersze potomne (loty, pojedyncze transakcje w grupie). */
  muted?: boolean;
  /** Wynik liczony z bieżącego kursu — po odświeżeniu zmienia się płynnie. */
  live?: boolean;
}) {
  return (
    <div className={cn('leading-tight', muted && 'opacity-60')}>
      {showAmount && (
        <div>
          <SignedAmount value={amount} currency={currency} live={live} />
        </div>
      )}
      {showPct && (
        <div className={showAmount ? 'text-xs' : undefined}>
          <PLBadge value={pct} live={live} />
        </div>
      )}
    </div>
  );
}
