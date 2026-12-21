import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';

/**
 * Szkielety dashboardu na czas wczytywania historii. Wcześniej był sam spinner
 * w karcie wykresu (~100 px), a statystyki pojawiały się dopiero po danych —
 * strona przy każdym wejściu skakała o kilkaset pikseli. Szkielety mają wymiary
 * docelowych sekcji: wykres 400 px, statystyki 4 liczby + 3 grupy.
 */

function Bar({ className }: { className?: string }) {
  return <div className={cn('rounded bg-muted motion-safe:animate-pulse', className)} />;
}

/** Miejsce na wykres: wysokość jak `PortfolioChart` (400 px), siatka i osie. */
export function ChartSkeleton() {
  return (
    <div role="status" aria-label="Wczytywanie wykresu" className="flex h-[400px] gap-3">
      <div className="relative flex-1">
        {Array.from({ length: 6 }, (_, i) => (
          <div
            key={i}
            className="absolute inset-x-0 border-t border-border/60"
            style={{ top: `${(i / 5) * 88}%` }}
          />
        ))}
        <div className="absolute inset-x-0 bottom-0 flex justify-between px-6">
          {Array.from({ length: 5 }, (_, i) => (
            <Bar key={i} className="h-3 w-9" />
          ))}
        </div>
      </div>
      <div className="flex w-14 flex-col justify-between pb-8">
        {Array.from({ length: 6 }, (_, i) => (
          <Bar key={i} className="h-3 w-12" />
        ))}
      </div>
    </div>
  );
}

/** Miejsce na statystyki: układ jak `PerformanceStats` w widoku jednego portfela. */
export function StatsSkeleton() {
  return (
    <Card role="status" aria-label="Wczytywanie statystyk" className="gap-0 overflow-hidden py-0">
      <div className="grid grid-cols-2 divide-border border-b border-border md:grid-cols-4 md:divide-x">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="space-y-2.5 px-6 py-4">
            <Bar className="h-3 w-24" />
            <Bar className="h-7 w-28" />
            <Bar className="h-3 w-16" />
          </div>
        ))}
      </div>
      <div className="grid gap-x-10 gap-y-6 px-6 py-5 sm:grid-cols-2 xl:grid-cols-3">
        {[4, 3, 2].map((rows, g) => (
          <div key={g} className="space-y-3">
            <Bar className="h-4 w-32" />
            {Array.from({ length: rows }, (_, i) => (
              <div key={i} className="flex justify-between">
                <Bar className="h-3.5 w-28" />
                <Bar className="h-3.5 w-12" />
              </div>
            ))}
          </div>
        ))}
      </div>
    </Card>
  );
}
