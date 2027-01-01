import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Calculator, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { ResearchCompany } from 'shared';
import { PriceMarkerChart } from '@/components/shared/PriceMarkerChart';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { QueryErrorState } from '@/components/ui/query-error-state';
import { api } from '@/lib/api-client';
import { formatDate } from '@/lib/formatters';
import { QUERY_KEYS } from '@/lib/query-keys';
import { untilQuoteRefresh } from '@/lib/quote-refresh';
import { metricGroups } from '@/lib/research-metrics';
import { BrokerForecast } from './BrokerForecast';
import { CompanyReportLink } from './CompanyReportLink';
import { Facts } from './Facts';
import { MetricValue } from './MetricValue';
import { QuarterCharts } from './QuarterCharts';
import { Recommendations } from './Recommendations';

const NO_MARKERS: [] = [];

export function CompanyDetails({
  company,
  onRemove,
  removing,
}: {
  company: ResearchCompany;
  onRemove: () => void;
  removing: boolean;
}) {
  const chart = useQuery({
    queryKey: QUERY_KEYS.researchChart(company.symbol),
    queryFn: () => api.getResearchChart(company.symbol),
    refetchInterval: (query) => untilQuoteRefresh(query.state.data?.quoteRefreshAt, false),
  });
  // Na telefonie pięć otwartych grup to kilka ekranów przewijania.
  const [allOpen] = useState(() => window.matchMedia?.('(min-width: 768px)').matches ?? true);

  return (
    <div className="border-t border-border px-4 pb-4 pt-3">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <Button asChild size="sm">
          <Link to={`/app/research/valuation/${encodeURIComponent(company.symbol)}`}>
            <Calculator aria-hidden />
            Wyceń spółkę
          </Link>
        </Button>
        <Button variant="ghost" size="sm" onClick={onRemove} disabled={removing}>
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
          Usuń z watchlisty
        </Button>
      </div>
      {chart.data ? (
        <PriceMarkerChart
          points={chart.data.points}
          currency={company.priceCurrency}
          markers={NO_MARKERS}
          height={280}
          showRangePresets
          initialRange="1Y"
          ariaLabel={`Wykres kursu ${company.name}`}
        />
      ) : chart.isError ? (
        <QueryErrorState
          error={chart.error}
          onRetry={() => chart.refetch()}
          retrying={chart.isFetching}
          title="Nie udało się wczytać wykresu"
        />
      ) : (
        <div className="flex h-[308px] items-center justify-center">
          <LoadingSpinner />
        </div>
      )}

      <div className="mt-3 gap-x-8 md:columns-2 xl:columns-3">
        {metricGroups(company).map((group, i) => (
          <details key={group.title} open={allOpen || i === 0} className="break-inside-avoid pt-2">
            <summary className="cursor-pointer py-1.5 text-sm font-semibold">{group.title}</summary>
            <dl className="text-[13px]">
              {group.rows.map((row) => (
                <div
                  key={row.label}
                  className="flex justify-between gap-3 border-t border-border/60 py-1.5"
                >
                  <dt className="text-muted-foreground">{row.label}</dt>
                  <dd className="text-right">
                    <MetricValue cell={row} />
                  </dd>
                </div>
              ))}
            </dl>
          </details>
        ))}
      </div>

      <QuarterCharts company={company} open={allOpen} />
      <BrokerForecast company={company} open={allOpen} />
      <Recommendations company={company} open={allOpen} />

      {company.notes.length > 0 && (
        <ul className="mt-4 space-y-1 text-xs text-muted-foreground">
          {company.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      <p className="mt-4 text-xs text-muted-foreground">
        Kurs z {formatDate(company.priceDate)}. Kwoty w {company.currency}.
      </p>
      <details open={allOpen} className="mt-3 border-t border-border pt-2">
        <summary className="cursor-pointer py-1.5 text-sm font-semibold">Skąd dane</summary>
        <Facts
          rows={company.sources.map(({ what, from }) => [what, from])}
          className="gap-x-8 text-[13px] md:columns-2 xl:columns-3"
        />
        <CompanyReportLink report={company.companyReport} />
      </details>
    </div>
  );
}
