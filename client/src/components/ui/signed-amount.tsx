import { PLBadge, plColor } from '@/components/ui/pl-badge';
import { cn } from '@/lib/utils';
import { formatSignedAmount } from '@/lib/formatters';

/**
 * Kwota wyniku: liczba ze znakiem w kolorze zysku/straty + wyciszony kod waluty
 * (ten sam rytm co `CcyChip` w kolumnie kursu, ale bez pudełka). Kolor idzie ze
 * znaku KWOTY — dla pozycji krótkiej procent i kwota potrafią mieć różne znaki.
 */
export function SignedAmount({ value, currency }: { value: number; currency: string }) {
  const { number, code } = formatSignedAmount(value, currency);
  return (
    <span className="whitespace-nowrap tabular-nums">
      <span className={plColor(value)}>{number}</span>
      <span className="ml-1 text-[11px] font-normal text-muted-foreground">{code}</span>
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
}: {
  amount: number;
  currency: string;
  pct: number;
  showAmount?: boolean;
  showPct?: boolean;
  /** Wiersze potomne (loty, pojedyncze transakcje w grupie). */
  muted?: boolean;
}) {
  return (
    <div className={cn('leading-tight', muted && 'opacity-60')}>
      {showAmount && (
        <div>
          <SignedAmount value={amount} currency={currency} />
        </div>
      )}
      {showPct && (
        <div className={showAmount ? 'text-xs' : undefined}>
          <PLBadge value={pct} />
        </div>
      )}
    </div>
  );
}
