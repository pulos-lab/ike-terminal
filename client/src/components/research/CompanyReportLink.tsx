import type { CompanyReport } from 'shared';
import { formatDate } from '@/lib/formatters';

/** Link do ostatniego raportu spółki albo do listy jej komunikatów. */
export function CompanyReportLink({ report }: { report: CompanyReport | null }) {
  if (!report) return null;
  const { site, url, end } = report;
  return (
    <p className="pt-1.5 text-xs text-muted-foreground">
      <a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-2">
        {end
          ? `Ostatni raport spółki, za okres do ${formatDate(end)}`
          : 'Komunikaty i raporty spółki'}
      </a>{' '}
      ({site})
    </p>
  );
}
