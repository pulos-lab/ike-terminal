import { useState } from 'react';
import type { ResearchCompany } from 'shared';
import { Button } from '@/components/ui/button';
import { formatDate, formatNumber } from '@/lib/formatters';
import { formatChange } from '@/lib/research-metrics';

const SHOWN = 8;

/** Co dziś radzą domy maklerskie. Zalecenie bez koloru: to ich opinia, a nie wynik. */
export function Recommendations({ company, open }: { company: ResearchCompany; open: boolean }) {
  const [all, setAll] = useState(false);
  const { recommendations, price, currency } = company;
  if (!recommendations) return null;
  const { items, url, source } = recommendations;
  const targets = items.flatMap((r) => (r.target == null ? [] : [r.target]));
  const average = targets.reduce((sum, t) => sum + t, 0) / targets.length;
  const toPrice = (target: number) => formatChange(target / price - 1);

  return (
    <details open={open && items.length > 0} className="mt-3 border-t border-border pt-2">
      <summary className="cursor-pointer py-1.5 text-sm font-semibold">
        Rekomendacje domów maklerskich
      </summary>
      {items.length === 0 ? (
        <p className="py-1.5 text-[13px] text-muted-foreground">
          Brak rekomendacji z ostatnich 12 miesięcy.
        </p>
      ) : (
        <table className="w-full max-w-2xl text-[13px] tabular-nums">
          <thead className="text-xs text-muted-foreground">
            <tr className="[&>th]:py-1.5 [&>th]:font-normal">
              <th className="text-left">Dom maklerski</th>
              <th className="px-2 text-left">Zalecenie</th>
              <th className="text-right">Cena docelowa</th>
            </tr>
          </thead>
          <tbody>
            {(all ? items : items.slice(0, SHOWN)).map((r) => (
              <tr
                key={`${r.date}${r.broker}`}
                className="align-top [&>td]:border-t [&>td]:border-border/60 [&>td]:py-1.5"
              >
                <td>
                  {r.broker}
                  <span className="block text-xs text-muted-foreground">
                    {formatDate(r.date)}
                    {r.priceAtIssue != null && `, przy kursie ${formatNumber(r.priceAtIssue, 2)}`}
                  </span>
                </td>
                <td className="px-2">{r.rating}</td>
                <td className="text-right">
                  {r.target == null ? '—' : `${formatNumber(r.target, 2)} ${currency}`}
                  {r.target != null && (
                    <span className="block text-xs text-muted-foreground">{toPrice(r.target)}</span>
                  )}
                </td>
              </tr>
            ))}
            {targets.length > 1 && (
              <tr className="align-top font-semibold [&>td]:border-t [&>td]:border-border [&>td]:py-1.5">
                <td colSpan={2}>Średnia cena docelowa</td>
                <td className="text-right">
                  {formatNumber(average, 2)} {currency}
                  <span className="block text-xs font-normal text-muted-foreground">
                    {toPrice(average)}
                  </span>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      {!all && items.length > SHOWN && (
        <Button variant="ghost" size="sm" className="mt-1" onClick={() => setAll(true)}>
          Pokaż wszystkie ({items.length})
        </Button>
      )}
      <p className="pt-1.5 text-xs text-muted-foreground">
        {items.length > 0 &&
          'Ostatnia rekomendacja każdego domu z 12 miesięcy. Procent to różnica do dzisiejszego kursu. '}
        Źródło:{' '}
        <a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-2">
          {source}
        </a>
      </p>
    </details>
  );
}
