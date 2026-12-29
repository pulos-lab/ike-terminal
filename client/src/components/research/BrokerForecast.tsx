import type { ResearchCompany } from 'shared';
import { formatDate } from '@/lib/formatters';
import { formatBig, formatChange } from '@/lib/research-metrics';
import { yearLabel } from '@/lib/valuation-format';

/** Prognozy z raportu, który GPW zamawia dla spółek rzadziej opisywanych przez analityków. */
export function BrokerForecast({ company, open }: { company: ResearchCompany; open: boolean }) {
  const forecast = company.brokerForecast;
  if (!forecast) return null;
  const { broker, date, url, years } = forecast;
  const change = (i: number, what: 'revenue' | 'netIncome') => {
    const [before, now] = [years[i - 1]?.[what] ?? 0, years[i][what]];
    return before > 0 && now > 0 ? formatChange(now / before - 1) : null;
  };

  return (
    <details open={open} className="mt-3 border-t border-border pt-2">
      <summary className="cursor-pointer py-1.5 text-sm font-semibold">
        Prognozy: {broker}, {formatDate(date)}
      </summary>
      <table className="w-full max-w-2xl text-[13px] tabular-nums">
        <thead className="text-xs text-muted-foreground">
          <tr className="[&>th]:py-1.5 [&>th]:font-normal">
            <th className="text-left">Rok</th>
            <th className="text-right">Przychody, {company.reportingCurrency}</th>
            <th className="text-right">Zysk netto, {company.reportingCurrency}</th>
          </tr>
        </thead>
        <tbody>
          {years.map((year, i) => (
            <tr
              key={year.end}
              className="align-top [&>td]:border-t [&>td]:border-border/60 [&>td]:py-1.5"
            >
              <td>{yearLabel(year.end)}</td>
              {(['revenue', 'netIncome'] as const).map((what) => (
                <td key={what} className="text-right">
                  {formatBig(year[what])}
                  <span className="block text-xs text-muted-foreground">{change(i, what)}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="pt-1.5 text-xs text-muted-foreground">
        Raport powstał w Programie Wsparcia Pokrycia Analitycznego GPW.{' '}
        <a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-2">
          Pełny raport (PDF)
        </a>
      </p>
    </details>
  );
}
