import { LiveNumber } from '@/components/ui/live-number';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { useMetricsQuery } from '@/lib/use-metrics-query';
import { plColor } from '@/components/ui/pl-badge';
import {
  formatCurrency,
  formatCurrencyShort,
  formatNumber,
  formatPercent,
  formatPLN,
} from '@/lib/formatters';
import { InfoPopover } from '@/components/ui/info-popover';
import { ChevronDown, Gauge } from 'lucide-react';
import { useMatch } from 'react-router-dom';
import type { FxImpact, LeverageInfo, PortfolioPositionsResponse } from 'shared';
import { usePositionsQuery } from '@/lib/use-positions-query';
import { describeDayChange, quoteFreshnessText, type DayChangeView } from '@/lib/day-change';
import { cn } from '@/lib/utils';

/**
 * Wynik w pasku: kwota neutralna, kolor tylko na procencie. Pogrubione i w całości
 * kolorowe liczby biły po oczach, a żadna nie wychodziła na pierwszy plan.
 * Bez procentu (brak podstawy) kolor przejmuje kwota.
 */
function ResultValue({
  amount,
  pct,
  currency,
}: {
  amount: number;
  pct: number | null;
  currency: string;
}) {
  return (
    <span className="flex items-baseline gap-2 tabular-nums">
      <span className={cn('font-medium', pct === null && plColor(amount))}>
        <LiveNumber value={amount} format={(v) => formatCurrencyShort(v, currency, true)} />
      </span>
      {pct !== null && (
        <span className={plColor(pct)}>
          <LiveNumber value={pct} format={formatPercent} />
        </span>
      )}
    </span>
  );
}

const METRIC = 'flex items-baseline gap-2';
const METRIC_LABEL = 'text-xs text-muted-foreground';

export function MetricsBar() {
  const { data, isError } = useMetricsQuery();
  // Dzienna zmiana idzie z widoku pozycji (jedno źródło liczby dla Portfela,
  // paska i dashboardu) — to samo zapytanie co strona Portfel, bez duplikatu.
  const { data: positions } = usePositionsQuery();
  // Na telefonie pasek jest jednym przewijanym wierszem. Na samym dashboardzie
  // chowamy go poniżej `md`, bo te same liczby pokazuje tam HeroKPI.
  const onDashboard = useMatch({ path: '/app', end: true }) !== null;
  const barVisibility = onDashboard ? 'hidden md:flex' : 'flex';

  // Błąd bez danych: pasek znika zamiast pulsować szkieletem w nieskończoność —
  // komunikat i ponowienie pokazuje strona pod spodem, tu nie ma czego dublować.
  if (!data && isError) return null;

  if (!data)
    return (
      <div className={cn(barVisibility, 'border-b px-4 md:px-6 py-3 gap-6 text-sm animate-pulse')}>
        <div className="h-4 w-32 bg-muted rounded" />
        <div className="h-4 w-32 bg-muted rounded" />
        <div className="h-4 w-24 bg-muted rounded" />
      </div>
    );

  // Badge dźwigni tylko przy realnej dźwigni — próg 1.01× odcina drobne ujemne
  // rezydua gotówkowe (literówki cen itp.) na kontach bez marginu.
  const leverage = data.leverage && data.leverage.ratio >= 1.01 ? data.leverage : null;

  // Waluta portfela — PLN dla polskich/mixed, USD/EUR dla XTB single-currency.
  const ccy: string = data.baseCurrency || 'PLN';
  const fmt = (v: number) => formatCurrency(v, ccy);
  // Procent zysku liczy się względem wpłat netto — bez wpłat (kupno „na kredyt”,
  // świeży portfel) nie ma podstawy i serwer oddaje 0, co przy zysku 584 zł
  // czytało się jak „0,00%”. Wtedy zostaje sama kwota.
  const returnPct = data.totalInvested > 0 ? data.totalReturnPct : null;

  return (
    // Zewnętrzny element jest kontenerem zapytań, wiersz metryk — jego dzieckiem:
    // element nie może odpytywać sam siebie, a odstępy zależą od szerokości paska.
    <div className={cn(barVisibility, '@container items-center gap-3 border-b px-4 md:px-6')}>
      <div
        className={cn(
          'flex min-w-0 flex-1 items-baseline py-3 text-sm',
          // Pasek to ZAWSZE jeden wiersz — zawinięty do dwóch zabierał wysokość każdej
          // stronie. Stoją w nim tylko trzy liczby i ostrzeżenie o dźwigni, reszta jest
          // pod „Więcej”. Gdy mimo to brakuje szerokości (telefon, wąskie okno), wiersz
          // przewija się w poziomie, a „Więcej” zostaje na miejscu.
          'gap-x-5 @min-[820px]:gap-x-10',
          'flex-nowrap overflow-x-auto whitespace-nowrap [&>*]:shrink-0',
          '[&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]',
          // Wygaszenie przy krawędzi: ucięte „+9” z „+90 977 zł” wyglądało jak cała kwota.
          // `pr-8` odsuwa ostatnią liczbę od wygaszenia po przewinięciu do końca.
          'pr-8 [mask-image:linear-gradient(to_right,#000_calc(100%-2rem),transparent)]',
        )}
      >
        <div className={METRIC}>
          <span className={METRIC_LABEL}>Wartość</span>
          <span className="font-semibold tabular-nums">
            <LiveNumber value={data.currentValue} format={(v) => formatCurrencyShort(v, ccy)} />
          </span>
        </div>
        <DayChangeSlot
          view={describeDayChange(positions?.dayChange, positions?.quotes, new Date())}
          quotes={positions?.quotes}
        />
        <InfoPopover
          label="Zysk od początku — z czego wynika"
          triggerClassName={METRIC}
          trigger={
            <>
              <span className={METRIC_LABEL}>Zysk od początku</span>
              <ResultValue amount={data.totalReturn} pct={returnPct} currency={ccy} />
            </>
          }
        >
          <ReturnTooltipBody
            currentValue={fmt(data.currentValue)}
            invested={fmt(data.totalInvested)}
            totalReturn={fmt(data.totalReturn)}
            totalReturnPct={returnPct !== null ? formatPercent(returnPct) : ''}
          />
        </InfoPopover>
        {/* Ostrzeżenie, nie wskaźnik: nie wolno go schować pod „Więcej”. */}
        {leverage && (
          <InfoPopover
            label="Dźwignia — szczegóły"
            triggerClassName={METRIC}
            trigger={
              <>
                <Gauge
                  className={cn(
                    'h-3.5 w-3.5 self-center',
                    leverage.ratio >= 2 ? 'text-loss' : 'text-warning',
                  )}
                />
                <span className={METRIC_LABEL}>Dźwignia</span>
                <span
                  className={cn(
                    'font-medium tabular-nums',
                    leverage.ratio >= 2 ? 'text-loss' : 'text-warning',
                  )}
                >
                  {formatNumber(leverage.ratio, 2)}×
                </span>
              </>
            }
          >
            <LeverageTooltipBody leverage={leverage} />
          </InfoPopover>
        )}
      </div>
      <MoreMetrics
        currentValue={fmt(data.currentValue)}
        invested={fmt(data.totalInvested)}
        xirr={formatPercent(data.xirr)}
        fxImpact={data.fxImpact ?? null}
      />
    </div>
  );
}

/** Reszta wskaźników pod przyciskiem: potrzebne rzadziej niż trzy liczby z paska. */
function MoreMetrics({
  currentValue,
  invested,
  xirr,
  fxImpact,
}: {
  currentValue: string;
  invested: string;
  xirr: string;
  fxImpact: FxImpact | null;
}) {
  const row = 'flex items-baseline justify-between gap-6 py-1';
  return (
    <PopoverPrimitive.Root>
      <PopoverPrimitive.Trigger
        aria-label="Więcej wskaźników"
        className="group flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        Więcej
        <ChevronDown
          className="h-3.5 w-3.5 transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none"
          aria-hidden
        />
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="end"
          sideOffset={6}
          collisionPadding={8}
          aria-label="Więcej wskaźników"
          className="z-50 max-h-(--radix-popover-content-available-height) w-[min(22rem,calc(100vw-1rem))] overflow-y-auto rounded-lg border bg-popover px-4 py-2.5 text-sm text-popover-foreground shadow-md outline-none animate-in fade-in-0 zoom-in-95"
        >
          <dl className="tabular-nums [&_dd]:font-medium [&_dt]:text-muted-foreground">
            <div className={row}>
              <dt>Dokładna wartość</dt>
              <dd>{currentValue}</dd>
            </div>
            <div className={row}>
              <dt>Wpłaty netto</dt>
              <dd>{invested}</dd>
            </div>
            <div className={row}>
              <dt>XIRR rocznie</dt>
              <dd>{xirr}</dd>
            </div>
            {fxImpact && (
              <div className={row}>
                <dt>Wpływ walut</dt>
                <dd>{formatPercent(fxImpact.fxImpactPct)}</dd>
              </div>
            )}
          </dl>
          {/* Rozwijane na miejscu, nie w drugim dymku nad pierwszym. */}
          {fxImpact && (
            <details className="mt-1 border-t border-border pt-1.5">
              <summary className="cursor-pointer rounded-sm py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                Skąd wpływ walut
              </summary>
              <div className="pt-1.5 pb-1">
                <FxImpactTooltipBody fxImpact={fxImpact} />
              </div>
            </details>
          )}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

/**
 * „Dziś +1 235 zł +0,62%” — z dopiskiem pokrycia, gdy część pozycji nie
 * ma danych. Przy zerowym pokryciu pokazujemy „brak danych”, nigdy 0.
 */
function DayChangeSlot({
  view,
  quotes,
}: {
  view: DayChangeView | null;
  quotes: PortfolioPositionsResponse['quotes'];
}) {
  if (!view) return null;
  return (
    <InfoPopover
      label={`${view.label} — jak liczona jest zmiana`}
      triggerClassName={METRIC}
      trigger={
        <>
          <span className={METRIC_LABEL}>{view.label}</span>
          {view.amount !== null ? (
            <ResultValue amount={view.amount} pct={view.pct} currency={view.currency} />
          ) : (
            <span className="text-muted-foreground">brak danych</span>
          )}
          {view.coverageNote && view.amount !== null && (
            <span className="text-[10px] text-muted-foreground">· {view.coverageNote}</span>
          )}
          {view.staleNote && view.amount !== null && (
            <span className="text-[10px] text-muted-foreground">· {view.staleNote}</span>
          )}
        </>
      }
    >
      <div className="text-xs space-y-1.5">
        <p className="font-semibold">
          {view.label === 'Dziś'
            ? 'Zmiana wartości pozycji od poprzedniego zamknięcia'
            : 'Zmiana wartości pozycji na ostatniej sesji'}
        </p>
        <p className="text-muted-foreground">
          Pozycje kupione w dniu sesji liczone są od ceny zakupu. Sprzedane tego dnia nie wchodzą do
          wyniku{view.fxNote ? `; liczba jest ${view.fxNote}` : ''}.
        </p>
        {view.coverageNote && (
          <p className="text-muted-foreground">
            Bez danych o zmianie dziennej ({view.coverageNote.replace('bez danych: ', '')}):{' '}
            {view.missingTickers.join(', ')}
            {view.missingTickers.length > 0 ? '.' : ''} Ich ruch nie jest w tej liczbie.
          </p>
        )}
        {view.staleNote && (
          <p className="text-muted-foreground">
            {view.label === 'Dziś' ? 'Jeszcze bez dzisiejszej sesji' : 'Bez notowań z tej sesji'} (
            {view.staleNote.replace('bez sesji: ', '')}): {view.staleTickers.join(', ')}
            {view.staleTickers.length > 0 ? '.' : ''} Ich ostatni ruch jest z wcześniejszego dnia,
            więc nie jest w tej liczbie.
          </p>
        )}
        {quotes && (
          <p className="text-muted-foreground text-[10px] pt-1 border-t border-border">
            {quoteFreshnessText(quotes, new Date())}
          </p>
        )}
      </div>
    </InfoPopover>
  );
}

/** Rozbicie zysku od początku, z dokładnymi kwotami (pasek pokazuje je bez groszy). */
function ReturnTooltipBody({
  currentValue,
  invested,
  totalReturn,
  totalReturnPct,
}: {
  currentValue: string;
  invested: string;
  totalReturn: string;
  totalReturnPct: string;
}) {
  return (
    <div className="text-xs space-y-1.5">
      <p className="font-semibold">Zysk od początku = wartość portfela − wpłaty netto</p>
      <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 tabular-nums">
        <dt className="text-muted-foreground">Wartość portfela</dt>
        <dd className="text-right">{currentValue}</dd>
        <dt className="text-muted-foreground">Wpłaty netto</dt>
        <dd className="text-right">{invested}</dd>
        <dt className="text-muted-foreground">Zysk</dt>
        <dd className="text-right font-semibold">
          {totalReturn}
          {totalReturnPct && ` (${totalReturnPct})`}
        </dd>
      </dl>
      <p className="text-muted-foreground text-[10px] pt-1 border-t border-border">
        Wpłaty netto to wpłaty pomniejszone o wypłaty. Procent liczony względem wpłat netto.
      </p>
    </div>
  );
}

function LeverageTooltipBody({ leverage }: { leverage: LeverageInfo }) {
  return (
    <div className="text-xs space-y-2">
      <p className="font-semibold">
        Dźwignia {formatNumber(leverage.ratio, 2)}× — pozycje brutto / kapitał własny
      </p>
      <ul className="space-y-0.5 text-muted-foreground">
        <li>• Pozycje brutto (long + |short|): {formatPLN(leverage.grossExposurePln)}</li>
        {leverage.shortExposurePln > 0 && (
          <li className="pl-2">w tym krótkie: {formatPLN(leverage.shortExposurePln)}</li>
        )}
        <li>• Kapitał własny (pozycje netto + gotówka): {formatPLN(leverage.equityPln)}</li>
        {leverage.marginDebtPln > 0 && (
          <li>• Kredyt margin (ujemna gotówka): {formatPLN(leverage.marginDebtPln)}</li>
        )}
      </ul>
      <p className="text-muted-foreground text-[10px] pt-1 border-t border-border">
        Wskaźnik liczony z historii transakcji. Nie uwzględnia wymogów depozytowych brokera (buying
        power / odległość od margin call).
      </p>
    </div>
  );
}

function FxImpactTooltipBody({ fxImpact }: { fxImpact: FxImpact }) {
  const positive = fxImpact.fxImpactPct >= 0;
  const absPctPortfolio = Math.abs(fxImpact.fxImpactPct);
  const absPln = Math.abs(fxImpact.fxImpactPln);

  const interpretation = positive
    ? `Od czasu wpłat i wymian walut PLN osłabł w stosunku do walut obcych w portfelu. Gdybyś dziś sprzedał cały portfel i przewalutował na PLN, dostałbyś ~${formatPLN(absPln)} więcej (+${absPctPortfolio.toFixed(2)}% wartości portfela) niż przy średnich kursach zakupu.`
    : `Od czasu wpłat i wymian walut PLN wzmocnił się w stosunku do walut obcych w portfelu. Gdybyś dziś sprzedał cały portfel i przewalutował na PLN, dostałbyś ~${formatPLN(absPln)} mniej (−${absPctPortfolio.toFixed(2)}% wartości portfela) niż przy średnich kursach zakupu.`;

  return (
    <div className="text-xs space-y-2">
      <p className="font-semibold">
        Wpływ walut na portfel: {formatPercent(fxImpact.fxImpactPct)} (
        {formatPLN(fxImpact.fxImpactPln)})
      </p>
      <p>{interpretation}</p>

      <div className="pt-1 border-t border-border">
        <p className="font-medium mb-1">Kontekst:</p>
        <ul className="space-y-0.5 text-muted-foreground">
          <li>• Wartość portfela: {formatPLN(fxImpact.totalPortfolioValuePln)}</li>
          <li>
            • Część zagraniczna: {formatPLN(fxImpact.foreignExposurePln)} (
            {fxImpact.foreignExposurePctOfPortfolio.toFixed(1)}% portfela)
          </li>
          <li>
            • Zmiana kursów ważona: {formatPercent(fxImpact.fxImpactPctOfForeign)} (impact na część
            walutową)
          </li>
          {Math.abs(fxImpact.fxRealizedPln) >= 0.01 && (
            <li>
              • Zrealizowany wynik walutowy:{' '}
              <span className={plColor(fxImpact.fxRealizedPln)}>
                {formatPLN(fxImpact.fxRealizedPln)}
              </span>{' '}
              (z wymian, wypłat i sprzedaży — poza główną metryką)
            </li>
          )}
        </ul>
      </div>

      <div className="pt-1 border-t border-border">
        <p className="font-medium mb-1">Per waluta:</p>
        <ul className="space-y-1.5">
          {fxImpact.breakdown.map((e) => (
            <li key={e.currency} className="text-muted-foreground">
              <div className="font-medium text-foreground">
                {e.currency}:{' '}
                {e.avgPlnPerCurrency !== null
                  ? `${formatPercent(e.impactPct)} kursu (${formatPLN(e.impactPln)})`
                  : 'wpływ kursu nieznany'}
              </div>
              <div className="text-[10px] pl-2">
                • Ekspozycja: {e.exposureNative.toFixed(2)} {e.currency} ({formatPLN(e.exposurePln)}
                , {e.exposurePctOfPortfolio.toFixed(1)}% portfela)
              </div>
              {e.avgPlnPerCurrency !== null ? (
                <div className="text-[10px] pl-2">
                  • Średni kurs nabycia (bieżące saldo): {e.avgPlnPerCurrency.toFixed(3)} → dziś:{' '}
                  {e.todayPlnPerCurrency.toFixed(3)}
                </div>
              ) : (
                <div className="text-[10px] pl-2 italic text-muted-foreground/70">
                  • Brak danych o kursie wejścia (broker rozliczał wewnętrznie)
                </div>
              )}
              {Math.abs(e.realizedPln) >= 0.01 && (
                <div className="text-[10px] pl-2">
                  • Zrealizowane:{' '}
                  <span className={plColor(e.realizedPln)}>{formatPLN(e.realizedPln)}</span>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>

      <p className="text-muted-foreground text-[10px] pt-1 border-t border-border">
        Średni kurs liczony księgą walutową (średnia krocząca) z pełnej historii przepływów:
        wymiany, wpłaty/wypłaty, dywidendy i transakcje przewalutowane przez brokera. Rozchody
        zdejmują saldo po bieżącej średniej — waluta wymieniona z powrotem nie zniekształca kursu
        obecnych zasobów, a jej wynik trafia do pozycji „zrealizowane". Metryka nie uwzględnia
        zwrotu z rynku.
      </p>
    </div>
  );
}
