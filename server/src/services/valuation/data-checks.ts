/**
 * Kontrole danych wejściowych wyceny spółki.
 *
 * Zasada: ważną liczbę potwierdza drugie źródło, a gdy źródła się nie zgadzają,
 * wyniku nie pokazujemy. Błędny wynik jest gorszy niż jego brak.
 *
 * Moduł jest czysty (bez sieci i zegara): dostaje zebrane dane, oddaje listę
 * ustaleń oraz wartości, których wolno użyć. Kontrola, której nie dało się
 * wykonać z braku danych, NIE przechodzi po cichu — zgłasza ostrzeżenie.
 *
 * Poziomy:
 *  - `info`  — rozbieżność była, ale znamy jej powód (split, ADR, inna waluta),
 *  - `warn`  — wynik wolno pokazać razem z ostrzeżeniem,
 *  - `block` — wyniku nie pokazujemy.
 */
import { currencyBucket, penceFactor } from 'shared';
import { daysBetween } from './sources/source-result.js';

export type CheckId =
  | 'price-date'
  | 'currency'
  | 'shares'
  | 'share-classes'
  | 'dilution'
  | 'fiscal-year'
  | 'revenue'
  | 'revenue-history'
  | 'restated'
  | 'quarters-unchecked'
  | 'quarter-outlier'
  | 'eps-units'
  | 'eps-definition'
  | 'eps-second-source'
  | 'analysts'
  | 'estimate-spread'
  | 'balance-date'
  | 'financial-company'
  | 'margin-swings'
  | 'source-unavailable'
  | 'source-pending'
  | 'source-stale';

export type CheckLevel = 'info' | 'warn' | 'block';

export interface CheckFinding {
  id: CheckId;
  level: CheckLevel;
  message: string;
}

export interface EstimateRange {
  low: number;
  avg: number;
  high: number;
  analysts: number;
  /** Wartość za poprzedni rok wg tego samego źródła prognoz. */
  yearAgo: number | null;
  currency: string | null;
}

export interface ReportedShares {
  source: string;
  /** Akcje w obrocie, bez rozwodnienia. */
  outstanding: number;
  asOf: string;
  /** Dodatkowe akcje z opcji, warrantów i akcji pracowniczych; `null` = źródło nie podaje. */
  dilution: number | null;
  /** Papiery, których raport nie doliczył, bo spółka ma stratę. */
  excluded: number | null;
}

export interface CompanyData {
  symbol: string;
  /** Dzień, na który liczymy (YYYY-MM-DD) — wstrzykiwany, moduł nie czyta zegara. */
  today: string;
  price: { value: number; currency: string; asOf: string };
  /** W walucie kursu; przy kursie w pensach — w funtach, tak podaje Yahoo. */
  marketCap: number;
  reportingCurrency: string;
  /** Ile jednostek danej waluty kosztuje 1 jednostka waluty kursu (np. TWD: 33,06 za 1 USD). */
  fx: Record<string, number>;
  shares: {
    /** Główne źródło: raport w SEC albo BiznesRadar. */
    reported?: ReportedShares | null;
    /** Zapas: liczba akcji z bilansu w Yahoo. */
    balance: number | null;
    asOf: string | null;
    /** Pole, które bywa jedną klasą akcji. */
    oneClass?: number | null;
  };
  /** `null` = nie udało się pobrać; pusta lista = splitów nie było. */
  splits: { date: string; ratio: number }[] | null;
  /** Lata obrotowe rosnąco, kwoty w walucie sprawozdań. Klucz `revenue` = nazwa źródła. */
  annual: {
    end: string;
    revenue: Record<string, number>;
    /** Najlepiej z tego samego źródła co przychody — mieszanie źródeł zniekształca marżę. */
    operatingIncome: number | null;
    netIncome: number | null;
  }[];
  /** Prognozy rosnąco, pierwsza = pierwszy niezakończony raportem rok obrotowy; bywa pusta. */
  estimates: { end: string; revenue: EstimateRange; eps: EstimateRange }[];
  /** Prognozy z jednego raportu domu maklerskiego, a nie średnia analityków. */
  estimatesFrom?: { broker: string; date: string };
  epsSecondSource?: { end: string; avg: number; currency: string | null }[];
  /** Kwoty przychodów podane za ten sam okres w kolejnych raportach; brak pola = nie sprawdzono. */
  reportedPeriods?: { end: string; values: number[] }[];
  /** Przychody kolejnych kwartałów ostatniego pełnego roku (Q1–Q4). */
  lastYearQuarters?: number[];
  /** Sumę 4 kwartałów policzyliśmy z raportów spółki, w jednej wersji jej danych. */
  ttmFromReports?: boolean;
  balance: { cashAsOf: string | null; debtAsOf: string | null };
  /** Koniec okresu, którego dotyczy najnowszy opublikowany raport. */
  lastReportEnd: string | null;
  /** Bank, broker, ubezpieczyciel — gotówka w bilansie może należeć do klientów. */
  isFinancial: boolean | null;
  /** Źródła, które nie odpowiedziały. Brak ich danych to nie to samo co brak zastrzeżeń. */
  failedSources?: string[];
  /** Źródła, na których odpowiedź jeszcze czekamy. */
  pendingSources?: string[];
  /** Źródła, które teraz nie odpowiadają, więc mamy z nich starszy zapis. */
  staleSources?: { source: string; since: string }[];
}

/** Skąd jest `use.shares`; liczby już po splitach i na ADR, jeśli to ADR. */
export interface SharesOrigin {
  source: string;
  asOf: string | null;
  outstanding: number;
  dilution: number | null;
}

export interface CheckReport {
  status: 'ok' | 'warn' | 'blocked';
  findings: CheckFinding[];
  /** Wartości dopuszczone do liczenia; `null` = nie wolno użyć. */
  use: {
    /** Razem z rozwodnieniem — tak samo liczą EPS analitycy. */
    shares: number | null;
    sharesFrom: SharesOrigin | null;
    /** Przychody ostatniego pełnego roku, w walucie sprawozdań. */
    lastRevenue: number | null;
    /** Czy wolno liczyć TTM i zmianę rok do roku z raportów kwartalnych. */
    ttm: boolean;
    /** Czy wolno wstawić gotówkę netto bez udziału użytkownika. */
    netCash: boolean;
  };
}

export const LIMITS = {
  priceMaxAgeDays: 7,
  sharesMatch: 0.02,
  /** Do tej różnicy tłumaczy ją skup, emisja albo rozwodnienie; powyżej to błąd danych. */
  sharesDrift: 0.1,
  splitMatch: 0.05,
  /** Od tej części akcji nieuwzględnione opcje i warranty mogą zmienić wynik. */
  excludedShares: 0.03,
  staleWarnDays: 7,
  /** Korekty kursu po wydzieleniu spółki (np. 1,057) nie zmieniają liczby akcji. */
  realSplitMin: 1.25,
  revenueMatch: 0.005,
  yearDaysMin: 350,
  yearDaysMax: 380,
  estimateMaxOverdueDays: 150,
  epsDefinition: 0.3,
  epsUnits: 50,
  epsSecondSource: 0.1,
  minAnalysts: 3,
  revenueSpread: 1.5,
  balanceMaxLagDays: 40,
  restatedMaxAgeDays: 730,
  quarterLow: 0.5,
  quarterHigh: 2,
  marginSwing: 0.25,
} as const;

const isPositive = (x: number | null | undefined): x is number =>
  typeof x === 'number' && Number.isFinite(x) && x > 0;
const within = (a: number, b: number, tolerance: number): boolean =>
  Math.abs(a / b - 1) <= tolerance;
/** Różnica względem większej z liczb — działa też, gdy któraś jest ujemna. */
const gap = (a: number, b: number): number => {
  const scale = Math.max(Math.abs(a), Math.abs(b));
  return scale === 0 ? 0 : Math.abs(a - b) / scale;
};
const num = (x: number, digits = 2): string =>
  x.toLocaleString('pl-PL', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const pct = (x: number): string => `${num(x * 100, 1)}%`;

/**
 * Kwota przeliczona na walutę kursu, w jednostkach głównych (funty, nie pensy).
 * `null`, gdy nie znamy waluty albo kursu — nigdy nie zakładamy przelicznika 1.
 */
export function toPriceCurrency(
  data: Pick<CompanyData, 'price' | 'fx'>,
  value: number,
  currency: string | null,
): number | null {
  if (!currency) return null;
  const major = value * penceFactor(currency);
  if (currencyBucket(currency) === currencyBucket(data.price.currency)) return major;
  const rate = data.fx[currencyBucket(currency)];
  return isPositive(rate) ? major / rate : null;
}

/** Największa grupa źródeł zgodnych ze sobą; `null`, gdy żadne dwa się nie zgadzają. */
export function agreeingSources(
  bySource: Record<string, number>,
  tolerance: number = LIMITS.revenueMatch,
): { value: number; sources: string[]; outliers: string[] } | null {
  const entries = Object.entries(bySource).filter(([, v]) => isPositive(v));
  const groups = entries.map(([, base]) => entries.filter(([, v]) => within(v, base, tolerance)));
  const size = Math.max(0, ...groups.map((g) => g.length));
  if (size < 2) return null;
  const names = (g: [string, number][]) => g.map(([source]) => source);
  const [chosen, ...rest] = groups.filter((g) => g.length === size);
  // Remis dwóch rozłącznych grup (2 na 2) niczego nie rozstrzyga.
  if (rest.some((g) => !names(g).some((s) => names(chosen).includes(s)))) return null;
  return {
    value: chosen[0][1],
    sources: names(chosen),
    outliers: names(entries).filter((s) => !names(chosen).includes(s)),
  };
}

/** Przychody bez źródeł, które zawiodły w ostatnim roku (o ile coś po nich zostaje). */
function trustedRevenue(
  bySource: Record<string, number>,
  outliers: string[] = [],
): Record<string, number> {
  const kept = Object.entries(bySource).filter(([s, v]) => isPositive(v) && !outliers.includes(s));
  return Object.fromEntries(kept.length > 0 ? kept : Object.entries(bySource));
}

export function checkCompanyData(data: CompanyData): CheckReport {
  const findings: CheckFinding[] = [];
  const add = (id: CheckId, level: CheckLevel, message: string) =>
    findings.push({ id, level, message });

  const lastYear = data.annual.at(-1) ?? null;
  const nextYear = data.estimates[0] ?? null;

  checkSources();
  checkPriceDate();
  checkCurrencies();
  const epsRatio = checkEps();
  const shares = checkShares();
  checkFiscalYears();
  const lastRevenue = checkRevenue();
  const ttm = checkQuarters();
  checkEstimates();
  const netCash = checkBalance();
  checkMargins();

  const blocked = findings.some((f) => f.level === 'block');
  return {
    status: blocked ? 'blocked' : findings.some((f) => f.level === 'warn') ? 'warn' : 'ok',
    findings,
    use: {
      shares: shares && shares.outstanding + (shares.dilution ?? 0),
      sharesFrom: shares,
      lastRevenue,
      ttm,
      netCash,
    },
  };

  function checkSources(): void {
    if (data.failedSources?.length) {
      add(
        'source-unavailable',
        'warn',
        `Nie odpowiedziały źródła: ${data.failedSources.join(', ')}. Części danych nie sprawdziliśmy.`,
      );
    }
    if (data.pendingSources?.length) {
      add(
        'source-pending',
        'info',
        `Jeszcze pobieramy dane z: ${data.pendingSources.join(', ')}. Część liczb może się zmienić.`,
      );
    }
    for (const { source, since } of data.staleSources ?? []) {
      add(
        'source-stale',
        daysBetween(since, data.today) > LIMITS.staleWarnDays ? 'warn' : 'info',
        `${source} teraz nie odpowiada. Pokazujemy dane pobrane ${since}.`,
      );
    }
  }

  /** Martwy kurs to najczęściej zmieniony ticker albo spółka zdjęta z giełdy. */
  function checkPriceDate(): void {
    const age = daysBetween(data.price.asOf, data.today);
    if (!isPositive(data.price.value) || !isPositive(data.marketCap)) {
      add('price-date', 'block', 'Brak kursu albo kapitalizacji.');
    } else if (!(age <= LIMITS.priceMaxAgeDays)) {
      add(
        'price-date',
        'block',
        `Ostatni kurs jest z ${data.price.asOf}. Spółka mogła zmienić ticker albo zniknąć z giełdy.`,
      );
    }
  }

  function checkCurrencies(): void {
    const used: [string, string | null][] = [
      ['sprawozdań', data.reportingCurrency || null],
      ...data.estimates.flatMap((e): [string, string | null][] => [
        ['prognoz przychodów', e.revenue.currency],
        ['prognoz EPS', e.eps.currency],
      ]),
    ];
    const problems = new Set<string>();
    const converted = new Set<string>();
    for (const [what, currency] of used) {
      if (!currency) problems.add(`nie znamy waluty ${what}`);
      else if (toPriceCurrency(data, 1, currency) == null) problems.add(`brak kursu ${currency}`);
      else if (currencyBucket(currency) !== currencyBucket(data.price.currency)) {
        converted.add(`${what}: ${currency}`);
      }
    }
    if (problems.size > 0) add('currency', 'block', `Waluty: ${[...problems].join(', ')}.`);
    if (converted.size > 0) {
      add(
        'currency',
        'info',
        `Kurs jest w ${data.price.currency}, a część danych w innej walucie (${[...converted].join(', ')}). Przeliczamy je.`,
      );
    }
  }

  function impliedShares(): number | null {
    const price = data.price.value * penceFactor(data.price.currency);
    return isPositive(price) && isPositive(data.marketCap) ? data.marketCap / price : null;
  }

  /**
   * EPS analityków za ostatni rok kontra zysk ze sprawozdania na dzisiejszą akcję.
   * Oba liczymy na liczbie akcji z kapitalizacji, więc rozjazd o wielokrotność
   * zdradza prognozy sprzed splitu, pensy albo odwrócony kurs waluty.
   * Oddaje iloraz obu liczb; `null`, gdy się go nie da policzyć albo jest błędny.
   */
  function checkEps(): number | null {
    // Brak prognoz ma własne ostrzeżenie, a porównywać nie ma czego.
    if (data.estimates.length === 0 || data.estimatesFrom) return null;
    const implied = impliedShares();
    const income = lastYear?.netIncome;
    const analyst = nextYear?.eps.yearAgo;
    const net =
      income == null ? null : toPriceCurrency(data, income, data.reportingCurrency || null);
    const eps =
      nextYear == null || analyst == null
        ? null
        : toPriceCurrency(data, analyst, nextYear.eps.currency);
    if (implied == null || net == null || eps == null) {
      add('eps-definition', 'warn', 'Nie da się porównać EPS analityków ze sprawozdaniem.');
      return null;
    }
    const reported = net / implied;
    if (eps > 0 && reported > 0) {
      const ratio = eps / reported;
      const split = data.splits?.find(
        (s) =>
          isRealSplit(s.ratio) &&
          daysBetween(s.date, data.today) <= 365 &&
          (within(ratio, s.ratio, 0.1) || within(ratio, 1 / s.ratio, 0.1)),
      );
      if (split) {
        add(
          'eps-units',
          'block',
          `EPS analityków (${num(eps)}) różni się od sprawozdania (${num(reported)}) tyle razy, ile wynosi split z ${split.date}. Jedna z liczb jest sprzed splitu.`,
        );
        return null;
      }
      if (ratio >= LIMITS.epsUnits || ratio <= 1 / LIMITS.epsUnits) {
        add(
          'eps-units',
          'block',
          `EPS analityków (${num(eps)}) i ze sprawozdania (${num(reported)}) dzieli rząd wielkości. To wygląda na złą walutę albo jednostkę.`,
        );
        return null;
      }
    }
    if (gap(eps, reported) > LIMITS.epsDefinition) {
      add(
        'eps-definition',
        'warn',
        `Analitycy liczą zysk inaczej niż sprawozdanie: EPS za ostatni rok to ${num(eps)} u nich i ${num(reported)} w raporcie.`,
      );
    }
    return eps * reported > 0 ? eps / reported : null;
  }

  /**
   * Liczba akcji z raportu (SEC, BiznesRadar), a kapitalizacja / kurs to niezależny
   * świadek. Raport, który się z nim nie zgadza, ustępuje bilansowi z Yahoo.
   */
  function checkShares(): SharesOrigin | null {
    const implied = impliedShares();
    if (implied == null) return null;
    const { reported, balance, asOf, oneClass } = data.shares;
    if (!data.splits) {
      add('shares', 'warn', 'Nie udało się sprawdzić, czy ostatnio był split.');
    }
    if (isPositive(oneClass) && !within(oneClass, implied, LIMITS.sharesMatch)) {
      add(
        'share-classes',
        'info',
        `Jedno z pól podaje tylko ${pct(oneClass / implied)} akcji, zwykle jedną ich klasę. Liczymy wszystkie.`,
      );
    }
    const candidates: ReportedShares[] = [
      ...(reported && isPositive(reported.outstanding) ? [reported] : []),
      ...(isPositive(balance) && asOf
        ? [{ source: 'Yahoo', outstanding: balance, asOf, dilution: null, excluded: null }]
        : []),
    ];
    if (candidates.length === 0) {
      add('shares', 'warn', 'Brak liczby akcji z raportu, więc liczymy ją z kapitalizacji.');
      return { source: 'Yahoo', asOf: null, outstanding: implied, dilution: null };
    }
    const results = candidates.map((c) => ({ candidate: c, ...matchShares(c, implied) }));
    const chosen = results.find((r) => r.factor != null);
    if (!chosen) {
      add('shares', 'block', results[0].message!);
      return null;
    }
    if (chosen !== results[0]) {
      add(
        'shares',
        'warn',
        `Liczba akcji z ${results[0].candidate.source} nie zgadza się z kapitalizacją. Bierzemy ją z ${chosen.candidate.source}.`,
      );
    }
    if (chosen.message) add('shares', chosen.level, chosen.message);
    const { candidate: c } = chosen;
    const factor = chosen.factor!;
    if (c.excluded && c.excluded / c.outstanding > LIMITS.excludedShares) {
      add(
        'dilution',
        'warn',
        `Spółka ma stratę, więc raport nie dolicza opcji, warrantów i podobnych papierów. Mogą dodać do ${num((c.excluded * factor) / 1e6, 1)} mln akcji (${pct(c.excluded / c.outstanding)}).`,
      );
    }
    return {
      source: c.source,
      asOf: c.asOf,
      outstanding: c.outstanding * factor,
      dilution: c.dilution == null ? null : c.dilution * factor,
    };
  }

  /** `factor` sprowadza liczbę z raportu do dzisiejszych akcji (split, ADR); `null` = nie pasuje. */
  function matchShares(
    { outstanding, asOf }: ReportedShares,
    implied: number,
  ): { factor: number | null; level: CheckLevel; message?: string } {
    const ratio = outstanding / implied;
    const later = (data.splits ?? []).filter((s) => isRealSplit(s.ratio) && s.date > asOf);
    if (later.length > 0) {
      const factor = later.reduce((f, s) => f * s.ratio, 1);
      return within(ratio * factor, 1, LIMITS.splitMatch)
        ? {
            factor,
            level: 'info',
            message: `Raport z ${asOf} jest sprzed splitu (${num(factor, 0)}:1). Liczba akcji już go uwzględnia.`,
          }
        : {
            factor: null,
            level: 'block',
            message: `Po raporcie z ${asOf} był split, ale liczba akcji się z nim nie zgadza.`,
          };
    }
    if (within(ratio, 1, LIMITS.sharesMatch)) return { factor: 1, level: 'info' };
    if (within(ratio, 1, LIMITS.sharesDrift)) {
      return {
        factor: 1,
        level: 'warn',
        message: `Liczba akcji z raportu na ${asOf} różni się od wynikającej z kapitalizacji o ${pct(Math.abs(1 / ratio - 1))}. Możliwy skup albo emisja akcji.`,
      };
    }
    // ADR: kilka zwykłych akcji w jednym kwicie. Uznajemy go tylko wtedy, gdy
    // sprawozdania są w innej walucie, a EPS analityków jest bliżej zysku na ADR
    // niż zysku na zwykłą akcję (zła podstawa dałaby różnicę `perAdr` razy).
    const perAdr = Math.round(ratio);
    const foreign = currencyBucket(data.reportingCurrency) !== currencyBucket(data.price.currency);
    if (
      foreign &&
      perAdr >= 2 &&
      within(ratio, perAdr, LIMITS.sharesMatch) &&
      epsRatio != null &&
      Math.abs(Math.log(epsRatio)) < Math.log(perAdr) / 2
    ) {
      return {
        factor: 1 / perAdr,
        level: 'info',
        message: `1 ADR to ${perAdr} zwykłych akcji. Liczymy na ADR-y.`,
      };
    }
    return {
      factor: null,
      level: 'block',
      message: `Liczba akcji z raportu (${asOf}) to ${num(ratio)}× liczby z kapitalizacji i nie znamy powodu.`,
    };
  }

  /** Lata łączymy po dacie końca, nigdy po numerze: FY2026 kończy się w różnych miesiącach. */
  function checkFiscalYears(): void {
    if (!lastYear) {
      add('fiscal-year', 'block', 'Brak ostatniego roku obrotowego.');
      return;
    }
    const ends = [lastYear.end, ...data.estimates.map((e) => e.end)];
    for (let i = 1; i < ends.length; i++) {
      const days = daysBetween(ends[i - 1], ends[i]);
      if (!(days >= LIMITS.yearDaysMin && days <= LIMITS.yearDaysMax)) {
        add(
          'fiscal-year',
          'block',
          `Lata obrotowe nie następują po sobie: ${ends[i - 1]} i ${ends[i]}.`,
        );
        return;
      }
    }
    // Bez prognoz następny rok kończy się rok po ostatnim znanym.
    const nextEnd = nextYear?.end ?? addYear(lastYear.end);
    if (daysBetween(nextEnd, data.today) > LIMITS.estimateMaxOverdueDays) {
      add(
        'fiscal-year',
        'block',
        `Ostatnie dane roczne są z ${lastYear.end}, a kolejny rok skończył się ${nextEnd}. Dane są nieaktualne.`,
      );
      return;
    }
    if (lastYear.end.slice(5, 7) !== '12') {
      add(
        'fiscal-year',
        'info',
        `Rok obrotowy kończy się ${lastYear.end.slice(8)}.${lastYear.end.slice(5, 7)}, a nie w grudniu.`,
      );
    }
  }

  /**
   * Źródła przychodów ostatniego roku. Baza prognoz analityków to osobny świadek,
   * nawet gdy podaje ją ten sam serwis co sprawozdania: pochodzi od innego dostawcy
   * i to ona ujawniła zaniżone pole przychodów. Porównujemy tylko w tej samej walucie.
   */
  function revenueWitnesses(year: CompanyData['annual'][number]): Record<string, number> {
    const base = nextYear?.revenue;
    const comparable =
      base != null &&
      isPositive(base.yearAgo) &&
      base.currency != null &&
      currencyBucket(base.currency) === currencyBucket(data.reportingCurrency);
    return comparable
      ? { ...year.revenue, 'baza analityków': base.yearAgo as number }
      : { ...year.revenue };
  }

  function checkRevenue(): number | null {
    if (!lastYear) return null;
    const bySource = revenueWitnesses(lastYear);
    const values = Object.entries(bySource).filter(([, v]) => isPositive(v));
    const agreed = agreeingSources(bySource);

    // Pole odrzucone w ostatnim roku jest zwykle zaniżone także wcześniej, więc nie
    // liczymy go drugi raz jako osobnej rozbieżności.
    const disputed = data.annual.slice(0, -1).filter((year) => {
      const trusted = trustedRevenue(year.revenue, agreed?.outliers);
      return Object.keys(trusted).length > 1 && !agreeingSources(trusted);
    });
    if (disputed.length > 0) {
      const worst = Math.max(
        ...disputed.map((y) => {
          const v = Object.values(y.revenue).filter(isPositive);
          return gap(Math.min(...v), Math.max(...v));
        }),
      );
      add(
        'revenue-history',
        'warn',
        `Źródła podają różne przychody za wcześniejsze lata (${disputed.map((y) => y.end.slice(0, 4)).join(', ')}), najwięcej o ${pct(worst)}. Spółka mogła przeliczyć dane wstecz.`,
      );
    }

    if (agreed) {
      if (agreed.outliers.length > 0) {
        add(
          'revenue',
          'info',
          `Przychody ostatniego roku potwierdzają: ${agreed.sources.join(', ')}. Pomijamy: ${agreed.outliers.join(', ')}.`,
        );
      }
      return agreed.value;
    }
    if (values.length === 1) {
      add(
        'revenue',
        'warn',
        `Przychody ostatniego roku podaje tylko jedno źródło (${values[0][0]}).`,
      );
      return values[0][1];
    }
    add(
      'revenue',
      'block',
      values.length === 0
        ? 'Brak przychodów za ostatni rok.'
        : `Źródła nie zgadzają się co do przychodów ostatniego roku: ${values.map(([s, v]) => `${s} ${num(v / 1e6, v < 100e6 ? 2 : 0)} mln`).join(', ')}.`,
    );
    return null;
  }

  /** TTM miesza raporty z różnych lat, więc psuje go każde wydzielenie albo sprzedaż części firmy. */
  function checkQuarters(): boolean {
    if (data.ttmFromReports) return true;
    let allowed = true;
    const restated = (data.reportedPeriods ?? []).filter((p) => {
      // Starsze okresy nie wchodzą ani do TTM, ani do porównania rok do roku.
      if (daysBetween(p.end, data.today) > LIMITS.restatedMaxAgeDays) return false;
      const v = p.values.filter(isPositive);
      return v.length > 1 && !within(Math.max(...v), Math.min(...v), LIMITS.revenueMatch);
    });
    if (restated.length > 0) {
      add(
        'restated',
        'warn',
        `Spółka przeliczyła wstecz przychody (okres do ${restated.at(-1)!.end}). Nie liczymy TTM ani wzrostu rok do roku.`,
      );
      allowed = false;
    }
    const q = data.lastYearQuarters;
    if (!data.reportedPeriods && q?.length !== 4) {
      add(
        'quarters-unchecked',
        'warn',
        'Nie da się sprawdzić, czy dane kwartalne są porównywalne. TTM może być niedokładne.',
      );
    }
    // Bez historii raportów zostaje poszlaka: rok bez sprzedanej części firmy minus
    // kwartały z nią daje nienaturalny 4. kwartał. Przy SEC to zbędne, a karałoby wzrost.
    if (!data.reportedPeriods && q?.length === 4) {
      const ratio = q[3] / ((q[0] + q[1] + q[2]) / 3);
      if (!(ratio >= LIMITS.quarterLow && ratio <= LIMITS.quarterHigh)) {
        add(
          'quarter-outlier',
          'warn',
          `4. kwartał to ${num(ratio)}× średniej z trzech poprzednich. Dane kwartalne mogą być nieporównywalne, więc nie liczymy TTM.`,
        );
        allowed = false;
      }
    }
    return allowed;
  }

  function checkEstimates(): void {
    if (!nextYear) {
      add('analysts', 'warn', 'Brak prognoz analityków. Założenia trzeba wpisać samodzielnie.');
      return;
    }
    const single = data.estimatesFrom;
    if (single) {
      add(
        'analysts',
        'warn',
        `Prognozy pochodzą z jednego raportu: ${single.broker}, ${single.date}. Średniej analityków dla tej spółki nie ma.`,
      );
    }
    for (const e of data.estimates) {
      for (const [what, r] of [
        ['przychodów', e.revenue],
        ['EPS', e.eps],
      ] as const) {
        if (!(r.low <= r.avg && r.avg <= r.high)) {
          add(
            'estimate-spread',
            'block',
            `Prognoza ${what} na ${e.end} ma pomieszane min. i maks.`,
          );
        }
        if (!single && !(r.analysts >= LIMITS.minAnalysts)) {
          add(
            'analysts',
            'warn',
            `Prognozę ${what} na rok do ${e.end} daje mało analityków: ${r.analysts}.`,
          );
        }
      }
      if (e.revenue.low > 0 && e.revenue.high / e.revenue.low > LIMITS.revenueSpread) {
        add(
          'estimate-spread',
          'warn',
          `Prognozy przychodów na rok do ${e.end} różnią się ${num(e.revenue.high / e.revenue.low, 1)}×.`,
        );
      }
    }
    const second = data.epsSecondSource?.find(
      (s) => Math.abs(daysBetween(s.end, nextYear.end)) <= 31,
    );
    if (!second) return;
    const a = toPriceCurrency(data, nextYear.eps.avg, nextYear.eps.currency);
    const b = toPriceCurrency(data, second.avg, second.currency);
    if (a == null || b == null) {
      add('eps-second-source', 'warn', 'Nie znamy waluty EPS z drugiego źródła.');
    } else if (gap(a, b) > LIMITS.epsSecondSource) {
      add(
        'eps-second-source',
        'warn',
        `Dwa źródła podają różny EPS na ten sam rok: ${num(a)} i ${num(b)}.`,
      );
    }
  }

  function checkBalance(): boolean {
    if (data.isFinancial) {
      add(
        'financial-company',
        'warn',
        'To spółka finansowa. Część gotówki może należeć do klientów, więc nie wpisujemy jej sami.',
      );
      return false;
    }
    if (data.isFinancial == null) {
      add(
        'financial-company',
        'warn',
        'Nie znamy branży spółki. Sprawdź, czy gotówka nie należy do klientów.',
      );
      return false;
    }
    const { cashAsOf, debtAsOf } = data.balance;
    if (!cashAsOf || !debtAsOf) {
      add('balance-date', 'warn', 'Brak gotówki albo długu w bilansie.');
      return false;
    }
    const oldest = cashAsOf < debtAsOf ? cashAsOf : debtAsOf;
    if (!data.lastReportEnd) {
      add('balance-date', 'warn', `Nie wiemy, czy bilans z ${oldest} jest najnowszy.`);
    } else if (daysBetween(oldest, data.lastReportEnd) > LIMITS.balanceMaxLagDays) {
      add(
        'balance-date',
        'warn',
        `Gotówka i dług są z ${oldest}, a jest już raport za okres do ${data.lastReportEnd}.`,
      );
    }
    return true;
  }

  function checkMargins(): void {
    const outliers = lastYear ? agreeingSources(revenueWitnesses(lastYear))?.outliers : undefined;
    const margins = data.annual.flatMap((y) => {
      const trusted = trustedRevenue(y.revenue, outliers);
      const revenue = agreeingSources(trusted)?.value ?? Object.values(trusted)[0];
      return isPositive(revenue) && y.operatingIncome != null ? [y.operatingIncome / revenue] : [];
    });
    const min = Math.min(...margins);
    const max = Math.max(...margins);
    if (margins.length > 1 && max - min > LIMITS.marginSwing) {
      add(
        'margin-swings',
        'warn',
        `Marża operacyjna wahała się od ${pct(min)} do ${pct(max)}, więc trudno założyć jedną.`,
      );
    }
  }
}

function addYear(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

function isRealSplit(ratio: number): boolean {
  return ratio >= LIMITS.realSplitMin || (ratio > 0 && ratio <= 1 / LIMITS.realSplitMin);
}
