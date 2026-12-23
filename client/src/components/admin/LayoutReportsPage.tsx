import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BrokerLayoutReport,
  LayoutChangeKind,
  LayoutMatchRecord,
  LayoutMatchStatus,
  LayoutReportStatus,
} from 'shared';
import { BROKER_LABELS } from 'shared';
import { api } from '@/lib/api-client';
import { errorToast } from '@/lib/error-toast';
import { countPl, formatDate } from '@/lib/formatters';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/loading-spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

// Panel admina: zmiany formatów u znanych brokerów, zgłaszane automatycznie przy imporcie.

const REPORTS_KEY = ['admin-layout-reports'] as const;
const MATCHES_KEY = ['admin-layout-matches'] as const;

const KIND: Record<LayoutChangeKind, { label: string; variant: 'destructive' | 'info' }> = {
  critical: { label: 'Import zatrzymany', variant: 'destructive' },
  data_loss: { label: 'Wiersze nieodczytane', variant: 'destructive' },
  unrecognized: { label: 'Plik nierozpoznany', variant: 'destructive' },
  extra: { label: 'Import przeszedł', variant: 'info' },
};

const STATUS_LABELS: Record<LayoutReportStatus, string> = {
  open: 'Otwarte',
  resolved: 'Załatwione',
  ignored: 'Zignorowane',
};

export function LayoutReportsPage() {
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const { data, isLoading, error } = useQuery({
    queryKey: [...REPORTS_KEY, filter],
    queryFn: () => api.adminListLayoutReports(filter === 'open' ? 'open' : undefined),
  });

  if (error) {
    return (
      <div className="rounded-md border border-destructive/20 bg-destructive/10 px-4 py-3 text-sm text-destructive">
        {error instanceof Error ? error.message : 'Brak dostępu'}
      </div>
    );
  }
  const reports = data?.reports ?? [];

  return (
    <div className="max-w-4xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Zmiany formatów u brokerów</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Zgłoszenia powstają same, gdy wgrany plik różni się od znanego formatu. Zawierają nazwy
          kolumn, bez danych z wierszy. Mail przychodzi przy pierwszym wystąpieniu.
        </p>
      </div>

      <MatchesSection />

      <Tabs value={filter} onValueChange={(v) => setFilter(v as 'open' | 'all')}>
        <TabsList>
          <TabsTrigger value="open">Otwarte</TabsTrigger>
          <TabsTrigger value="all">Wszystkie</TabsTrigger>
        </TabsList>
      </Tabs>

      {isLoading ? (
        <div className="py-6 text-sm text-muted-foreground">Ładowanie...</div>
      ) : reports.length === 0 ? (
        <EmptyState message="Brak zgłoszeń. Pliki od brokerów mają znany układ." />
      ) : (
        <div className="space-y-3">
          {reports.map((r) => (
            <ReportCard key={r.id} report={r} />
          ))}
        </div>
      )}
    </div>
  );
}

function ReportCard({ report }: { report: BrokerLayoutReport }) {
  const queryClient = useQueryClient();
  const [showHeaders, setShowHeaders] = useState(false);
  const setStatus = useMutation({
    mutationFn: (status: LayoutReportStatus) => api.adminSetLayoutReportStatus(report.id, status),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: REPORTS_KEY }),
    onError: (err) => errorToast('Nie udało się zmienić statusu', err),
  });
  const kind = KIND[report.kind];
  const lines: Array<[string, string[]]> = [
    ['Brakuje', report.missing],
    ['Nowe w pliku', report.extra],
    ['Zmienione nazwy', report.renamed.map((r) => `${r.from} → ${r.to}`)],
    ['Szczegóły', report.details],
  ];

  return (
    <Card className="py-0">
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{BROKER_LABELS[report.broker]}</span>
          <Badge variant={kind.variant}>{kind.label}</Badge>
          {report.status !== 'open' && (
            <Badge variant="secondary">{STATUS_LABELS[report.status]}</Badge>
          )}
          <span className="text-xs text-muted-foreground">
            {report.occurrenceCount}× ·{' '}
            {countPl(report.reporterCount, 'użytkownik', 'użytkowników', 'użytkowników')} · ostatnio{' '}
            {formatDate(report.lastReportedAt.slice(0, 10))}
          </span>
        </div>

        <dl className="space-y-1 text-sm">
          {lines
            .filter(([, values]) => values.length > 0)
            .map(([label, values]) => (
              <div key={label} className="flex flex-wrap gap-x-2">
                <dt className="text-muted-foreground">{label}:</dt>
                <dd className="min-w-0 break-words">{values.join(', ')}</dd>
              </div>
            ))}
        </dl>
        {showHeaders && (
          <p className="break-words rounded-md border p-2 font-mono text-xs">
            {report.headers.map((h) => h || '(bez nazwy)').join(' · ')}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          {report.status === 'open' ? (
            <>
              <Button
                size="sm"
                onClick={() => setStatus.mutate('resolved')}
                disabled={setStatus.isPending}
              >
                Załatwione
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setStatus.mutate('ignored')}
                disabled={setStatus.isPending}
              >
                Ignoruj
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setStatus.mutate('open')}
              disabled={setStatus.isPending}
            >
              Otwórz ponownie
            </Button>
          )}
          {report.headers.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => setShowHeaders((v) => !v)}>
              {showHeaders ? 'Ukryj nagłówek pliku' : 'Pokaż nagłówek pliku'}
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

const MATCH_STATUS: Record<
  LayoutMatchStatus,
  { label: string; variant: 'warning' | 'success' | 'secondary' }
> = {
  pending: { label: 'Do decyzji', variant: 'warning' },
  approved: { label: 'Działa u wszystkich', variant: 'success' },
  rejected: { label: 'Odrzucone', variant: 'secondary' },
};

/** Nowe nazwy kolumn, które użytkownicy wskazali i z którymi zaimportowali plik. */
function MatchesSection() {
  const queryClient = useQueryClient();
  const { data } = useQuery({ queryKey: MATCHES_KEY, queryFn: () => api.adminListLayoutMatches() });
  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: number; status: LayoutMatchStatus }) =>
      api.adminSetLayoutMatchStatus(id, status),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: MATCHES_KEY }),
    onError: (err) => errorToast('Nie udało się zapisać decyzji', err),
  });
  const matches = data?.matches ?? [];
  if (matches.length === 0) return null;

  const action = (m: LayoutMatchRecord, status: LayoutMatchStatus, label: string) => (
    <Button
      size="sm"
      variant={status === 'approved' ? 'default' : 'outline'}
      disabled={setStatus.isPending}
      onClick={() => setStatus.mutate({ id: m.id, status })}
    >
      {label}
    </Button>
  );

  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">Nowe nazwy kolumn od użytkowników</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Zatwierdzone dopasowanie działa od razu u wszystkich, bez pytania. Kontrola kwot i układu
          sprawdza każdy plik tak jak dotąd.
        </p>
      </div>
      {matches.map((m) => (
        <Card key={m.id} className="py-0">
          <CardContent className="space-y-3 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{BROKER_LABELS[m.broker]}</span>
              <Badge variant={MATCH_STATUS[m.status].variant}>{MATCH_STATUS[m.status].label}</Badge>
              <span className="text-xs text-muted-foreground">
                {m.role === 'transactions' ? 'transakcje' : 'operacje'} ·{' '}
                {countPl(m.reporterCount, 'użytkownik', 'użytkowników', 'użytkowników')}
              </span>
            </div>
            <ul className="space-y-1 text-sm">
              {m.columns.map((c) => (
                <li key={c.key} className="break-words">
                  <span className="text-muted-foreground">{c.label || '(bez nazwy)'}</span> →{' '}
                  {c.header}
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              {m.status !== 'approved' && action(m, 'approved', 'Zatwierdź dla wszystkich')}
              {m.status !== 'rejected' &&
                action(m, 'rejected', m.status === 'approved' ? 'Wycofaj' : 'Odrzuć')}
            </div>
          </CardContent>
        </Card>
      ))}
    </section>
  );
}
