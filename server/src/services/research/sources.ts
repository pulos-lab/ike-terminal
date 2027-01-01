/** Skąd są pokazane liczby, zdaniami dla użytkownika. Zawsze to, czego naprawdę użyliśmy. */
import { currencyBucket, type BrokerForecast, type DataSource } from 'shared';
import type { SharesOrigin } from '../valuation/data-checks.js';
import type { FiledCurrent } from '../valuation/filed-reports.js';
import type { CompanySnapshot, SourceName } from '../valuation/company-snapshot.js';
import type { DatedValue } from '../valuation/sources/source-result.js';
import type { PriceChart } from './price-chart.js';

const date = (iso: string) => iso.split('-').reverse().join('.');
const FULL_NAMES: Record<string, string> = {
  Yahoo: 'Yahoo Finance',
  ESPI: 'raport spółki',
};
const fullName = (source: string) => FULL_NAMES[source] ?? source;

/** Część źródeł jeszcze nie odpowiedziała, więc ekran ma niedługo zapytać ponownie. */
export const isLoading = ({ data }: CompanySnapshot): boolean =>
  (data.pendingSources?.length ?? 0) > 0;

const YAHOO_FORECASTS = 'Yahoo Finance: średnia, którą zbiera S&P Global, bez nazwisk i dat';
const reportOf = ({ broker, date: day }: BrokerForecast) =>
  `${broker}, raport z ${date(day)} (program GPW)`;

/** Ceny docelowe, które wolno pokazać obok siebie. */
export const targetsOf = (r: CompanySnapshot['facts']['recommendations']) =>
  (r?.items ?? []).flatMap((x) => (x.target == null ? [] : [{ ...x, target: x.target }]));

export const pickRevenue = (bySource: Record<string, number>): number | undefined =>
  bySource.SEC ?? bySource.BiznesRadar ?? bySource.Yahoo;

/** Zgodne źródła podają tę samą liczbę; wymieniamy wszystkie, które ją potwierdzają. */
const revenueSources = (years: CompanySnapshot['data']['annual']) =>
  ['SEC', 'BiznesRadar', 'Yahoo'].filter((s) =>
    years.some((y) => pickRevenue(y.revenue) === y.revenue[s]),
  );

/** Zysk, marża i przepływy roku pochodzą z jednego rachunku wyników. */
const incomeSource = (year: CompanySnapshot['data']['annual'][number] | undefined) =>
  ['BiznesRadar', 'Yahoo'].find((s) => year && s in year.revenue) ?? 'SEC';

function describeShares({ source, asOf, outstanding, dilution }: SharesOrigin): string {
  const mln = (x: number) =>
    `${(x / 1e6).toLocaleString('pl-PL', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} mln`;
  if (!asOf) return 'kapitalizacja podzielona przez kurs, bo żaden raport jej nie podaje';
  const from = `${source}, na ${asOf.split('-').reverse().join('.')}`;
  if (dilution == null) {
    return `${from}: ${mln(outstanding)}. To źródło nie podaje opcji ani warrantów.`;
  }
  return dilution > 0
    ? `${from}: ${mln(outstanding)} w obrocie i ${mln(dilution)} z opcji, warrantów i akcji pracowniczych`
    : `${from}: ${mln(outstanding)}. Raport nie dolicza żadnych opcji ani warrantów.`;
}

/** Liczba akcji, gotówka i dług oraz kursy walut: wspólne dla kafla i wyceny. */
function balanceSources({ data, facts, report }: CompanySnapshot): DataSource[] {
  const out: DataSource[] = [];
  if (report.use.sharesFrom) {
    out.push({ what: 'Liczba akcji', from: describeShares(report.use.sharesFrom) });
  }
  const { cash, debt } = facts;
  if (report.use.netCash && cash && debt) {
    out.push({
      what: 'Gotówka i dług',
      from:
        cash.source === debt.source && cash.end === debt.end
          ? `${fullName(cash.source)}, na ${date(cash.end)}`
          : `gotówka: ${fullName(cash.source)}, na ${date(cash.end)}. Dług: ${fullName(debt.source)}, na ${date(debt.end)}`,
    });
  }
  for (const [currency, rate] of Object.entries(data.fx)) {
    out.push({
      what: `Kurs ${currency}`,
      from: `1 ${currencyBucket(data.price.currency)} = ${rate.toLocaleString('pl-PL', { maximumFractionDigits: 4 })} ${currency}`,
    });
  }
  return out;
}

export function describeSheetSources(snapshot: CompanySnapshot, priceSource: string): DataSource[] {
  const { data, facts, ttmRevenue, report } = snapshot;
  const out: DataSource[] = [{ what: 'Kurs', from: priceSource }];
  const add = (what: string, from: string) => out.push({ what, from });
  if (data.estimates.length > 0 && !facts.estimatesFromBroker) add('Prognozy', YAHOO_FORECASTS);
  if (facts.brokerForecast) add('Prognozy domu maklerskiego', reportOf(facts.brokerForecast));
  if (data.symbol.endsWith('.WA') && targetsOf(facts.recommendations).length > 0)
    add('Ceny docelowe domów maklerskich', 'Bankier');
  if (facts.epsOutlook.length > 0) add('EPS na trzeci rok i porównanie', 'Nasdaq');
  const revenueFrom = revenueSources(data.annual);
  if (revenueFrom.length > 0) add('Przychody w historii', revenueFrom.map(fullName).join(', '));
  add('Marża w historii', fullName(incomeSource(data.annual.at(-1))));
  if (ttmRevenue) add('TTM', `${fullName(ttmRevenue.source)}, do ${date(ttmRevenue.end)}`);
  if (!report.use.netCash) add('Gotówka i dług', 'nie wpisujemy automatycznie');
  return [...out, ...balanceSources(snapshot)];
}

export function describeCompanySources(
  snapshot: CompanySnapshot,
  used: {
    price: { source: string; date: string };
    chart: PriceChart | null;
    netIncome: (DatedValue & { source: SourceName }) | null;
    /** Raport spółki, z którego policzyliśmy bieżące wartości. */
    filed: FiledCurrent | null;
    /** Roczny przepływ zamiast ostatnich 4 kwartałów. */
    yearlyCashFlow: boolean;
  },
): DataSource[] {
  const { data, ttmRevenue, sources, facts } = snapshot;
  const out: DataSource[] = [];
  const add = (what: string, from: string) => out.push({ what, from });
  const year = data.annual.at(-1);

  add('Kurs', `${used.price.source}, z ${date(used.price.date)}`);
  const bars = used.chart?.bars ?? [];
  if (used.chart && bars.length > 0) {
    add(
      'Wykres',
      used.chart.splits === null
        ? `zamknięcia zapisane wcześniej w aplikacji, do ${date(bars.at(-1)!.date)}`
        : bars.some((b) => b.high == null)
          ? 'Yahoo Finance, brakujące sesje z BiznesRadaru'
          : 'Yahoo Finance',
    );
  }
  if (ttmRevenue) add('Przychody', `${fullName(ttmRevenue.source)}, do ${date(ttmRevenue.end)}`);
  else if (year) {
    const from = revenueSources([year]).map(fullName).join(', ');
    if (from) add('Przychody', `${from}, do ${date(year.end)}`);
  }
  if (used.netIncome) {
    add('Zysk netto', `${fullName(used.netIncome.source)}, do ${date(used.netIncome.end)}`);
  } else if (facts.stats.netIncomeTtm != null) add('Zysk netto', 'Yahoo Finance');
  if (used.filed) {
    const { quarter, equity, freeCashFlow, operatingIncome, grossProfit } = used.filed;
    const parts = [
      quarter.revenue && 'Sales Q/Q',
      quarter.eps && 'EPS Q/Q',
      (operatingIncome ?? grossProfit) != null && 'marże',
      equity != null && 'kapitał własny',
      freeCashFlow != null && 'przepływy pieniężne',
    ].filter(Boolean);
    if (parts.length > 0) {
      add(
        'Z raportów spółki',
        `${parts.join(', ')}: ${used.filed.source === 'SEC' ? 'SEC' : `komunikaty ESPI z ${used.filed.via === 'BiznesRadar' ? 'BiznesRadaru' : 'Money.pl'}`}, do ${date(used.filed.end)}`,
      );
    }
  }
  if (facts.quarters) {
    const { source, items } = facts.quarters;
    add('Wyniki kwartalne', `${fullName(source)}, do ${date(items.at(-1)!.end)}`);
  }
  if (used.yearlyCashFlow && year) {
    add('Przepływy pieniężne', `${fullName(incomeSource(year))}, do ${date(year.end)}`);
  }
  out.push(...balanceSources(snapshot));
  if (data.estimates.length > 0 && !facts.estimatesFromBroker) {
    add('Prognozy analityków', YAHOO_FORECASTS);
  }
  if (facts.brokerForecast) add('Prognozy domu maklerskiego', reportOf(facts.brokerForecast));
  if (facts.recommendations?.items.length)
    add('Rekomendacje domów maklerskich', facts.recommendations.source);
  if (Object.values(facts.stats).some((v) => v != null)) {
    add('Pozostałe wskaźniki', 'Yahoo Finance albo policzone z danych powyżej');
  }
  const missing = [
    ...(data.staleSources ?? []).map((s) => `${fullName(s.source)}: zapis z ${date(s.since)}`),
    ...(Object.keys(sources) as SourceName[])
      .filter((s) => sources[s] === 'failed')
      .map((s) => `${fullName(s)}: brak danych`),
    ...(data.symbol.endsWith('.WA') &&
    !facts.recommendations &&
    !data.pendingSources?.includes('Bankier')
      ? ['rekomendacje z Bankiera: brak danych']
      : []),
  ];
  if (missing.length > 0) add('Teraz nie odpowiada', missing.join(', '));
  if (isLoading(snapshot)) add('Jeszcze pobieramy', data.pendingSources!.map(fullName).join(', '));
  return out;
}
