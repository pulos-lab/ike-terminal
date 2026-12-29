import type { ReactNode } from 'react';
import type { ValuationResponse } from 'shared';
import { cn } from '@/lib/utils';
import { explainProposals } from '@/lib/valuation-explain';
import { Facts } from '../Facts';

function Panel({
  title,
  children,
  className,
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn('rounded-xl border border-border bg-card px-4 py-3.5 text-[13px]', className)}
    >
      <h2 className="mb-2 text-[15px] font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function serviceLinks(symbol: string): [string, string][] {
  const yahoo: [string, string] = [
    'Yahoo Finance',
    `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}/analysis/`,
  ];
  if (symbol.endsWith('.WA')) {
    const ticker = encodeURIComponent(symbol.slice(0, -3));
    return [['BiznesRadar', `https://www.biznesradar.pl/notowania/${ticker}`], yahoo];
  }
  if (symbol.includes('.')) return [yahoo];
  return [
    ['Finviz', `https://finviz.com/quote.ashx?t=${encodeURIComponent(symbol)}`],
    [
      'StockAnalysis',
      `https://stockanalysis.com/stocks/${encodeURIComponent(symbol.toLowerCase().replace('-', '.'))}/forecast/`,
    ],
    yahoo,
  ];
}

export function ValuationSidebar({ data, shifted }: { data: ValuationResponse; shifted: number }) {
  const { sheet, findings, sources, symbol } = data;
  const warnings = findings.filter((f) => f.level === 'warn');
  const infos = findings.filter((f) => f.level === 'info');
  return (
    <div className="grid content-start gap-4">
      {(warnings.length > 0 || infos.length > 0 || shifted > 0) && (
        <Panel title="Na co uważać" className="bg-primary/[0.07]">
          <ul className="space-y-2">
            {shifted > 0 && (
              <li>
                Od Twojego zapisu zaczął się nowy rok obrotowy. Wpisane wzrosty zostały przy swoich
                latach, a w ostatnim roku jest nasza propozycja.
              </li>
            )}
            {warnings.map((f) => (
              <li key={f.message}>{f.message}</li>
            ))}
            {infos.map((f) => (
              <li key={f.message} className="text-muted-foreground">
                {f.message}
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <Panel title="Skąd dane">
        <Facts rows={sources.map(({ what, from }) => [what, from])} />
      </Panel>
      {sheet && (
        <Panel title="Jak powstały propozycje">
          <p className="mb-1 text-muted-foreground">
            To punkt wyjścia, który możesz zmienić w każdym żółtym polu.
          </p>
          <Facts rows={explainProposals(sheet).map(({ what, how }) => [what, how])} />
        </Panel>
      )}
      <Panel title="Porównaj w serwisach">
        <p className="flex flex-wrap gap-x-4 gap-y-1.5">
          {serviceLinks(symbol).map(([name, href]) => (
            <a
              key={name}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary underline underline-offset-4"
            >
              {name}
            </a>
          ))}
        </p>
      </Panel>
    </div>
  );
}
