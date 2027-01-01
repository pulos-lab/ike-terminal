import type { ReactNode } from 'react';
import type { ForecastRow, ValuationResponse, ValuationSheet } from 'shared';
import { cn } from '@/lib/utils';
import { formatChange } from '@/lib/research-metrics';
import { explainProposals } from '@/lib/valuation-explain';
import { yearLabel } from '@/lib/valuation-format';
import { CompanyReportLink } from '../CompanyReportLink';
import { Facts } from '../Facts';
import { plain } from './sheet-ui';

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

/** Zastrzeżenia do danych: poważne stoją nad arkuszem, drobne wśród wyjaśnień. */
export function Warnings({ data, shifted }: { data: ValuationResponse; shifted: number }) {
  const warnings = data.findings.filter((f) => f.level === 'warn');
  if (warnings.length === 0 && shifted === 0) return null;
  return (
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
      </ul>
    </Panel>
  );
}

/** Wyjaśnienia pod arkuszem. */
export function ValuationInfo({ data }: { data: ValuationResponse }) {
  const { sheet, findings, sources, symbol } = data;
  const infos = findings.filter((f) => f.level === 'info');
  return (
    <div className="-mb-4 columns-[280px] gap-4 [&>*]:mb-4 [&>*]:break-inside-avoid">
      {sheet && (
        <Panel title="Jak powstały propozycje">
          <p className="mb-1 text-muted-foreground">
            To punkt wyjścia, który możesz zmienić w każdym żółtym polu.
          </p>
          <Facts rows={explainProposals(sheet).map(({ what, how }) => [what, how])} />
        </Panel>
      )}
      {sheet && <EpsPanel sheet={sheet} />}
      {infos.length > 0 && (
        <Panel title="Warto wiedzieć">
          <ul className="space-y-2">
            {infos.map((f) => (
              <li key={f.message}>{f.message}</li>
            ))}
          </ul>
        </Panel>
      )}
      <Panel title="Skąd dane">
        <Facts rows={sources.map(({ what, from }) => [what, from])} />
        <CompanyReportLink report={data.companyReport} />
      </Panel>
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

/** Wzrost prognozowanego EPS i ta sama prognoza z drugiego źródła. */
function EpsPanel({ sheet: { forecasts } }: { sheet: ValuationSheet }) {
  const { eps, epsThirdYear: third, broker } = forecasts;
  if (eps.length === 0 && !third) return null;
  const second =
    eps.some((e) => e.nasdaq != null) || third?.from === 'nasdaq' ? 'nasdaq' : 'broker';
  const name = second === 'nasdaq' ? 'Nasdaq' : broker?.name;
  const compared = !broker?.only && (third != null || eps.some((e) => e[second] != null));
  const row = ({ end, growth }: ForecastRow, first: number | null, other: number | null) => (
    <tr key={end} className="[&>*]:border-t [&>*]:border-border/60 [&>*]:py-1">
      <th scope="row" className="text-left font-normal">
        {yearLabel(end)}
      </th>
      <td>{formatChange(growth[1])}</td>
      <td>{plain(first)}</td>
      {compared && <td>{plain(other)}</td>}
    </tr>
  );
  return (
    <Panel title="Prognozy EPS: wzrost i porównanie">
      <table className="w-full text-right tabular-nums">
        <thead className="text-xs text-muted-foreground">
          <tr className="align-bottom [&>*]:pb-1 [&>*]:pl-2 [&>*]:font-normal">
            <td />
            <th scope="col">Wzrost</th>
            <th scope="col">{broker?.only ? broker.name : 'Yahoo'}</th>
            {compared && <th scope="col">{name}</th>}
          </tr>
        </thead>
        <tbody>
          {eps.map((e) => row(e, e.values[1], e[second]))}
          {third && row(third, compared ? null : third.values[1], third.values[1])}
        </tbody>
      </table>
    </Panel>
  );
}
