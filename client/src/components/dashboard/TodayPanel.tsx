import { useSeen } from '@/lib/use-seen';
import { LiveNumber } from '@/components/ui/live-number';
import { useMemo, useRef, useState, type CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Clock } from 'lucide-react';
import type { PortfolioHistoryPoint } from 'shared';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { InfoPopover } from '@/components/ui/info-popover';
import { api } from '@/lib/api-client';
import { formatCurrency, formatPercent } from '@/lib/formatters';
import { describeDayChange, formatSessionDay } from '@/lib/day-change';
import {
  selectDayContributions,
  type DayContribution,
  type StaleContributions,
} from '@/lib/day-contributions';
import { buildWaterfall, type WaterfallStep } from '@/lib/day-waterfall';
import { athBadgeNote, athDetails, detectAllTimeHigh, type AllTimeHigh } from '@/lib/day-ath';
import {
  compareWithBenchmark,
  describeDayInHistory,
  localIsoDate,
  type BenchmarkComparison,
  type DayFact,
} from '@/lib/day-fact';
import {
  buildPortfolioEvents,
  eventDateParts,
  EVENTS_WINDOW_DAYS,
  formatEventWhen,
  type PortfolioEvent,
} from '@/lib/portfolio-events';
import { QUERY_KEYS } from '@/lib/query-keys';
import { usePositionsQuery } from '@/lib/use-positions-query';
import { cn } from '@/lib/utils';

/** Ile wydarzeń mieści się w kolumnie obok pięciu wierszy wkładu. */
const MAX_EVENTS = 4;

const SECTION_LABEL = 'mb-3 text-xs font-medium text-muted-foreground';

// ── Kolory ───────────────────────────────────────────────────────────────────

/**
 * Zysk i strata w tych samych kolorach co reszta aplikacji (pasek metryk,
 * tabela Portfela). Bursztyn zostaje kolorem PORTFELA (linia wykresu, słupek
 * porównania z indeksem), nie kierunku: w trybie ciemnym ma odcień --warning,
 * więc wzrost w bursztynie czytałby się jak alarm.
 */
const GAIN = 'var(--gain)';
const LOSS = 'var(--loss)';

function directionColor(value: number): string {
  return value >= 0 ? GAIN : LOSS;
}

/** Kolor w przezroczystości — tła plakietek, kolumny pozycji, pasek percentyla. */
function wash(base: string, percent: number): string {
  return `color-mix(in oklch, ${base} ${percent}%, transparent)`;
}

// ── Panel ────────────────────────────────────────────────────────────────────

interface TodayPanelProps {
  /** Pełna historia portfela (nie przycięta do zakresu wykresu) — tło dla ciekawostki. */
  history?: PortfolioHistoryPoint[];
  /** Klucz benchmarku wybranego na wykresie; 'none' wyłącza porównanie. */
  benchmark: string;
  benchmarkLabel: string;
}

/**
 * „Dziś w portfelu" — skąd wziął się wynik dnia i co czeka posiadane spółki.
 *
 * Wynik dnia i wkład pozycji idą z tego samego zapytania pozycji co pasek metryk
 * i strona Portfel. Nie renderuje się, gdy żadna pozycja nie ma danych o zmianie
 * dziennej — pusta karta byłaby tylko szumem.
 */
export function TodayPanel({ history, benchmark, benchmarkLabel }: TodayPanelProps) {
  const { data } = usePositionsQuery();

  const { data: dividends } = useQuery({
    queryKey: QUERY_KEYS.upcomingDividends,
    queryFn: api.getUpcomingDividends,
    staleTime: 60 * 60 * 1000,
  });
  const { data: benchmarkDay } = useQuery({
    queryKey: QUERY_KEYS.benchmarkDay(benchmark),
    queryFn: () => api.getBenchmarkDay(benchmark),
    enabled: benchmark !== 'none',
    staleTime: 10 * 60 * 1000,
    refetchInterval: 15 * 60 * 1000,
  });

  const baseCurrency = data?.baseCurrency || 'PLN';
  // Wkład w walucie portfela: kolumny kaskady muszą dochodzić do wyniku
  // z nagłówka, a tylko kwoty w jednej walucie da się zsumować.
  const contributions = useMemo(
    () =>
      selectDayContributions(data?.positions ?? [], {
        mode: 'value',
        useNative: baseCurrency !== 'PLN',
      }),
    [data?.positions, baseCurrency],
  );

  const now = new Date();
  const today = localIsoDate(now);
  const events = useMemo(
    () =>
      buildPortfolioEvents({
        earnings: data?.upcomingEarnings ?? [],
        dividends: dividends?.upcoming ?? [],
        today,
      }),
    [data?.upcomingEarnings, dividends?.upcoming, today],
  );

  const dayView = describeDayChange(data?.dayChange, data?.quotes, now);
  if (!data || !dayView || dayView.amount === null) return null;

  // Dzień, którego dotyczy wynik: data notowań, a bez znacznika czasu — dziś.
  const asOf = data.quotes?.asOf ? new Date(data.quotes.asOf) : null;
  const sessionDate = asOf && !Number.isNaN(asOf.getTime()) ? localIsoDate(asOf) : today;
  const isToday = dayView.label === 'Dziś';
  // Wynik jest jeszcze niepełny także wtedy, gdy część pozycji czeka na swoją
  // sesję (USA przed 15:30) — nawet jeśli w tej chwili żaden rynek nie handluje.
  const provisional = Boolean(data.quotes?.marketOpen) || (isToday && contributions.stale !== null);
  const fact = describeDayInHistory(history ?? [], dayView.pct, sessionDate, { provisional });
  const ath = detectAllTimeHigh(history ?? [], dayView.pct, sessionDate, { provisional });
  const comparison =
    benchmark === 'none'
      ? null
      : compareWithBenchmark(benchmarkDay, benchmarkLabel, dayView.pct, sessionDate);
  const notes = [dayView.coverageNote, dayView.fxNote].filter(Boolean).join(' · ');

  return (
    <Card className="gap-5">
      <CardHeader className="gap-0 pb-0">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <CardTitle className="text-sm font-semibold">
            {isToday ? 'Dziś w portfelu' : 'Ostatnia sesja w portfelu'}
          </CardTitle>
          {ath && <AthBadge ath={ath} />}
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid grid-cols-1 gap-x-10 gap-y-4 md:grid-cols-[minmax(0,1fr)_minmax(0,17rem)] md:items-end">
          <div className="min-w-0">
            {/* Kwota neutralna, kolor niesie procent (bez procentu — kwota). Osobne
                elementy flex: przy dłuższej kwocie procent zawija się pod spód. */}
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span
                className="text-2xl font-semibold tracking-tight tabular-nums"
                style={dayView.pct === null ? { color: directionColor(dayView.amount) } : undefined}
              >
                <LiveNumber value={dayView.amount} format={(v) => signed(v, dayView.currency)} />
              </span>
              {dayView.pct !== null && (
                <span
                  className="text-base font-medium tabular-nums"
                  style={{ color: directionColor(dayView.pct) }}
                >
                  <LiveNumber value={dayView.pct} format={formatDayPct} />
                </span>
              )}
            </div>
            {notes && <p className="mt-1 text-[11px] text-muted-foreground">{notes}</p>}
          </div>
          {comparison && dayView.pct !== null && (
            <BenchmarkBars
              portfolioPct={dayView.pct}
              comparison={comparison}
              label={benchmarkLabel}
            />
          )}
        </div>

        {fact && <PercentileTrack fact={fact} />}

        {/* `grid-cols-1` jest konieczne: bez zdefiniowanej kolumny tor siatki rośnie do
            szerokości najdłuższej treści i rozpycha całą stronę w poziomie. */}
        <div className="grid grid-cols-1 gap-y-5 border-t border-border pt-5 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] md:gap-x-10">
          <div className="min-w-0">
            <p className={SECTION_LABEL}>Co złożyło się na wynik</p>
            {contributions.rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">Żadna pozycja nie zmieniła ceny.</p>
            ) : (
              <DayWaterfall
                rows={contributions.rows}
                rest={contributions.rest}
                totalPct={dayView.pct}
                baseCurrency={baseCurrency}
              />
            )}
            {contributions.stale && (
              <StaleNote stale={contributions.stale} isToday={isToday} currency={baseCurrency} />
            )}
          </div>

          <div className="min-w-0 border-t border-border pt-5 md:border-l md:border-t-0 md:pl-10 md:pt-0">
            <p className={SECTION_LABEL}>Najbliższe wydarzenia</p>
            {events.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Bez publikacji wyników i dywidend w najbliższych {EVENTS_WINDOW_DAYS} dniach.
              </p>
            ) : (
              <ul className="space-y-3">
                {events.slice(0, MAX_EVENTS).map((event) => (
                  <EventRow key={event.key} event={event} />
                ))}
              </ul>
            )}
            {events.length > MAX_EVENTS && (
              <p className="mt-3 text-[11px] text-muted-foreground">
                i jeszcze {events.length - MAX_EVENTS} w ciągu {EVENTS_WINDOW_DAYS} dni
              </p>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Procent dnia: ruch mniejszy niż połowa setnej to „+<0.01%", nie „+0.00%"
 * — zero w zielonej plakietce przy dodatniej kwocie wyglądało jak błąd.
 */
function formatDayPct(value: number | null | undefined): string {
  if (value != null && value !== 0 && Math.abs(value) < 0.005) {
    return `${value > 0 ? '+' : '-'}<0.01%`;
  }
  return formatPercent(value);
}

/** Kwota ze znakiem; minus dostawia formatter, plus trzeba dopisać. */
function signed(amount: number, currency: string): string {
  return `${amount > 0 ? '+' : ''}${formatCurrency(amount, currency)}`;
}

/**
 * Góra z proporczykiem na szczycie — znak „ATH". W lucide nie ma takiej ikony
 * (sama `Mountain` czyta się jak „teren", a strzałki w górę jak zwykły wzrost).
 * Obrys w konwencji lucide: viewBox 24, zaokrąglone końce.
 */
function PeakFlagIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <path d="M2 21 10 10l3.5 5 2.5-3 6 9z" />
      <path d="M10 10V3" />
      <path d="M10 3.5 15.5 5 10 6.5" fill="currentColor" />
    </svg>
  );
}

/**
 * Plakietka „ATH" przy tytule panelu — portfel (indeks TWR) najwyżej w historii.
 *
 * Celowo cicha: ta sama obwódka i szary tekst co znacznik okresu przy
 * statystykach (`PeriodBadge`), jedyny kolor to bursztynowa ikona — kolor
 * portfela, a nie zysku, bo plakietka mówi o POZIOMIE, nie o kierunku dnia
 * (ten niesie już zielona kwota obok). Szczegóły w podpowiedzi.
 */
function AthBadge({ ath }: { ath: AllTimeHigh }) {
  const note = athBadgeNote(ath);
  const details = athDetails(ath);
  return (
    <InfoPopover
      label={`ATH. ${details.join(' ')}`}
      triggerClassName="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-border px-2 py-0.5 text-xs font-normal text-muted-foreground tabular-nums transition-colors hover:text-foreground"
      trigger={
        <>
          <PeakFlagIcon className="h-3 w-3 shrink-0 text-chart-1" />
          <span className="font-semibold tracking-wide text-foreground/85">ATH</span>
          {note && (
            <>
              <span className="opacity-55" aria-hidden>
                ·
              </span>
              <span>{note}</span>
            </>
          )}
        </>
      }
    >
      <div className="max-w-64 space-y-0.5">
        {details.map((line, i) => (
          <p key={line} className={i === 0 ? 'font-semibold' : undefined}>
            {line}
          </p>
        ))}
      </div>
    </InfoPopover>
  );
}

/**
 * Portfel i indeks z tej samej sesji jako dwa słupki — długość względem
 * większego z ruchów, znak niosą liczby.
 */
function BenchmarkBars({
  portfolioPct,
  comparison,
  label,
}: {
  portfolioPct: number;
  comparison: BenchmarkComparison;
  label: string;
}) {
  const max = Math.max(Math.abs(portfolioPct), Math.abs(comparison.benchmarkPct));
  const width = (v: number) => `${max > 0 ? Math.max(2, (Math.abs(v) / max) * 100) : 2}%`;
  const better = comparison.diffPp !== null && comparison.diffPp >= 0;
  return (
    <div className="space-y-2 text-xs tabular-nums">
      <BarLine
        name="Portfel"
        value={formatDayPct(portfolioPct)}
        width={width(portfolioPct)}
        color="var(--chart-1)"
        strong
      />
      <BarLine
        name={label}
        value={formatPercent(comparison.benchmarkPct)}
        width={width(comparison.benchmarkPct)}
        color="var(--chart-2)"
      />
      {comparison.verdict && (
        <p
          className="text-right font-medium"
          style={{
            color: comparison.diffPp === null ? undefined : better ? GAIN : LOSS,
          }}
        >
          {comparison.verdict}
        </p>
      )}
    </div>
  );
}

function BarLine({
  name,
  value,
  width,
  color,
  strong = false,
}: {
  name: string;
  value: string;
  width: string;
  color: string;
  strong?: boolean;
}) {
  return (
    <div>
      <div className="flex justify-between gap-3">
        <span className="truncate text-muted-foreground">{name}</span>
        <span className={strong ? 'font-semibold' : 'text-muted-foreground'}>{value}</span>
      </div>
      <div className="mt-1 h-1.5 rounded-full bg-muted" aria-hidden>
        <div className="h-1.5 rounded-full" style={{ width, backgroundColor: color }} />
      </div>
    </div>
  );
}

/** Ciekawostka z historii + pasek „najgorsza → najlepsza sesja" ze znacznikiem dnia. */
function PercentileTrack({ fact }: { fact: DayFact }) {
  const color = fact.direction === 'down' ? LOSS : GAIN;
  const left = `${Math.min(100, Math.max(0, fact.position * 100))}%`;
  return (
    <div>
      <p className="text-sm leading-snug">
        <span className="font-semibold">{fact.headline}</span>
        {fact.detail && <span className="text-muted-foreground"> · {fact.detail}</span>}
      </p>
      <div className="relative mt-2.5 h-1.5 rounded-full bg-muted" aria-hidden>
        <div
          className="absolute inset-y-0 left-0 rounded-full"
          style={{ width: left, backgroundColor: wash(color, 30) }}
        />
        <div
          className="absolute -top-1 h-3.5 w-1 -translate-x-1/2 rounded-full"
          style={{ left, backgroundColor: color }}
        />
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
        <span>najgorsza sesja</span>
        <span>najlepsza</span>
      </div>
    </div>
  );
}

// ── Kaskada „Co złożyło się na wynik" ───────────────────────────────────────

/** Wysokość pola wykresu i zapas na etykiety procentów nad/pod kolumnami (px). */
const PLOT_HEIGHT = 176;
const PAD_TOP = 22;
const PAD_BOTTOM = 20;
const REST_COLOR = 'color-mix(in oklch, var(--muted-foreground) 45%, transparent)';
/**
 * Szerokość miejsca na jedną kolumnę (px). Stała, a nie ułamek szerokości
 * panelu — przy dwóch kolumnach rozciągnięcie na całą szerokość dawało
 * kolumny po ~300 px. Wykres stoi od lewej i kończy się na ostatniej kolumnie.
 */
const COLUMN_SLOT = 76;

/**
 * Wkład pozycji jako wykres kaskadowy: każda kolumna zaczyna się tam, gdzie
 * skończyła poprzednia — wzrosty wspinają się, spadki schodzą, ostatnia
 * kolumna to wynik dnia (ta sama kwota co w nagłówku).
 *
 * Wysokość = wkład w walucie portfela, etykieta = ruch ceny w %. Kwota
 * w walucie papieru stoi pod tickerem (od `md`) i w podpowiedzi kolumny —
 * na telefonie zostaje tylko podpowiedź, bo w 40 px się nie mieści.
 */
function DayWaterfall({
  rows,
  rest,
  totalPct,
  baseCurrency,
}: {
  rows: DayContribution[];
  rest: { amount: number; count: number } | null;
  totalPct: number | null;
  baseCurrency: string;
}) {
  const { steps, min, max } = buildWaterfall(rows, rest);
  const plotRef = useRef<HTMLDivElement>(null);
  const seen = useSeen(plotRef);
  // Budowanie tylko raz, po wejściu: przy odświeżeniu kursów kolumny zmieniają kolejność,
  // a przestawiony w DOM element zaczynałby animację od nowa.
  const [building, setBuilding] = useState(true);
  // Cały wynik z jednej pozycji: kaskada byłaby kolumną i jej kopią — linijka mówi to samo.
  const [first] = steps;
  if (steps.length === 2 && first.kind === 'position') {
    return <SinglePosition row={first.row} baseCurrency={baseCurrency} />;
  }
  const span = max - min || 1;
  const y = (value: number) =>
    PAD_TOP + ((max - value) / span) * (PLOT_HEIGHT - PAD_TOP - PAD_BOTTOM);
  const columns = { gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` };

  return (
    <div style={{ maxWidth: steps.length * COLUMN_SLOT }}>
      <ul className="sr-only">
        {steps.map((step) => (
          <li key={step.key}>{describeStep(step, totalPct, baseCurrency)}</li>
        ))}
      </ul>
      <div
        ref={plotRef}
        className={cn('relative', building && 'waterfall-build')}
        data-visible={seen}
        onAnimationEnd={(e) => {
          if (e.target instanceof HTMLElement && e.target.dataset.last === 'true')
            setBuilding(false);
        }}
        style={{ height: PLOT_HEIGHT }}
        aria-hidden
      >
        <div className="absolute inset-x-0 border-t border-border" style={{ top: y(0) }} />
        <div className="absolute inset-0 grid" style={columns}>
          {steps.map((step, index) => (
            <WaterfallColumn
              key={step.key}
              step={step}
              index={index}
              y={y}
              totalPct={totalPct}
              baseCurrency={baseCurrency}
              connectNext={index < steps.length - 1}
            />
          ))}
        </div>
      </div>
      <div className="mt-1.5 grid gap-x-1" style={columns} aria-hidden>
        {steps.map((step) => (
          <StepLabel key={step.key} step={step} />
        ))}
      </div>
    </div>
  );
}

/** Wynik dnia z jednej pozycji (np. rano, gdy sesję ma tylko GPW). */
function SinglePosition({ row, baseCurrency }: { row: DayContribution; baseCurrency: string }) {
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">Cały wynik z jednej pozycji</p>
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm tabular-nums">
        {row.linkable ? (
          <Link
            to={`/app/instrument/${encodeURIComponent(row.isin)}`}
            title={row.name}
            className="font-semibold hover:underline"
          >
            {row.ticker}
          </Link>
        ) : (
          <span title={row.name} className="font-semibold">
            {row.ticker}
          </span>
        )}
        <span className="font-semibold" style={{ color: directionColor(row.amount) }}>
          {formatDayPct(row.pct)}
        </span>
        <span className="text-muted-foreground">
          {signed(row.nativeAmount, row.currency)}
          {row.currency !== baseCurrency && ` · ${signed(row.amount, baseCurrency)}`}
        </span>
      </p>
    </div>
  );
}

function stepColor(step: WaterfallStep): string {
  if (step.kind === 'rest') return REST_COLOR;
  const amount = step.end - step.start;
  // Wynik pełnym kolorem, pozycje o stopień lżejsze — suma ma się wyróżniać.
  return step.kind === 'total' ? directionColor(amount) : wash(directionColor(amount), 72);
}

function WaterfallColumn({
  step,
  index,
  y,
  totalPct,
  baseCurrency,
  connectNext,
}: {
  step: WaterfallStep;
  index: number;
  y: (value: number) => number;
  totalPct: number | null;
  baseCurrency: string;
  connectNext: boolean;
}) {
  const top = y(Math.max(step.start, step.end));
  const bottom = y(Math.min(step.start, step.end));
  const up = step.end >= step.start;
  const pct = step.kind === 'position' ? step.row.pct : step.kind === 'total' ? totalPct : null;
  // Etykieta procentu nad kolumną idącą w górę, pod schodzącą w dół. Kolor
  // z wkładu (kwoty), nie z procentu: dla shorta wzrost ceny jest stratą.
  const label =
    step.kind === 'rest' ? `${step.count} poz.` : pct === null ? '—' : formatDayPct(pct);
  const labelColor =
    step.kind === 'rest' || pct === null ? undefined : directionColor(step.end - step.start);

  return (
    <div className="relative" style={{ '--step': index } as CSSProperties}>
      {connectNext && (
        // Kreska do następnej kolumny na poziomie sumy narastającej.
        <span
          className="waterfall-label absolute border-t border-dashed border-muted-foreground/40"
          style={{ top: y(step.end), left: '78%', width: '44%' }}
        />
      )}
      <InfoPopover
        label={describeStep(step, totalPct, baseCurrency)}
        triggerClassName="absolute inset-0 block cursor-pointer"
        trigger={
          <>
            <span
              className={cn(
                'absolute inset-x-[22%] rounded-[3px] transition-opacity hover:opacity-80',
                up ? 'waterfall-up' : 'waterfall-down',
              )}
              style={{
                top,
                height: Math.max(2, bottom - top),
                backgroundColor: stepColor(step),
              }}
            />
            <span
              data-last={!connectNext}
              className={cn(
                'waterfall-label absolute inset-x-0 text-center text-[11px] font-semibold leading-none tabular-nums',
                labelColor === undefined && 'font-medium text-muted-foreground',
              )}
              style={{ top: up ? top - 15 : bottom + 4, color: labelColor }}
            >
              {label}
            </span>
          </>
        }
      >
        <StepDetails step={step} totalPct={totalPct} baseCurrency={baseCurrency} />
      </InfoPopover>
    </div>
  );
}

/** `VWCE.DE` → `VWCE` — na telefonie kolumna ma ok. 40 px. */
function shortTicker(ticker: string): string {
  const dot = ticker.indexOf('.');
  return dot > 0 ? ticker.slice(0, dot) : ticker;
}

/** Kwota w walucie papieru pod tickerem: bez groszy od 10 w górę, żeby się zmieściła. */
function compactSigned(amount: number, currency: string): string {
  const whole = Math.abs(amount) >= 10;
  const text = new Intl.NumberFormat('pl-PL', {
    style: 'currency',
    currency,
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(amount);
  return `${amount > 0 ? '+' : ''}${text}`;
}

function StepLabel({ step }: { step: WaterfallStep }) {
  if (step.kind !== 'position') {
    return (
      <span
        className={cn(
          'truncate text-center text-[11px]',
          step.kind === 'total' ? 'font-semibold' : 'text-muted-foreground',
        )}
      >
        {step.kind === 'total' ? 'Wynik' : 'Reszta'}
      </span>
    );
  }
  const { row } = step;
  const name = (
    <>
      <span className="md:hidden">{shortTicker(row.ticker)}</span>
      <span className="hidden md:inline">{row.ticker}</span>
    </>
  );
  return (
    <span className="flex min-w-0 flex-col items-center leading-tight">
      {row.linkable ? (
        <Link
          to={`/app/instrument/${encodeURIComponent(row.isin)}`}
          title={row.name}
          className="max-w-full truncate text-[11px] font-semibold hover:underline"
        >
          {name}
        </Link>
      ) : (
        <span title={row.name} className="max-w-full truncate text-[11px] font-semibold">
          {name}
        </span>
      )}
      <span className="hidden max-w-full truncate text-[10px] text-muted-foreground tabular-nums md:block">
        {compactSigned(row.nativeAmount, row.currency)}
      </span>
    </span>
  );
}

/** Jedno zdanie o kolumnie — dla czytnika ekranu i jako etykieta przycisku. */
function describeStep(step: WaterfallStep, totalPct: number | null, baseCurrency: string): string {
  if (step.kind === 'total') {
    return `Wynik dnia ${signed(step.end, baseCurrency)}${totalPct === null ? '' : ` (${formatDayPct(totalPct)})`}`;
  }
  if (step.kind === 'rest') {
    return `Reszta, ${step.count} poz.: ${signed(step.amount, baseCurrency)}`;
  }
  const { row } = step;
  const inBase = row.currency === baseCurrency ? '' : ` (${signed(row.amount, baseCurrency)})`;
  return `${row.ticker}: cena ${formatPercent(row.pct)}, ${signed(row.nativeAmount, row.currency)}${inBase}`;
}

function StepDetails({
  step,
  totalPct,
  baseCurrency,
}: {
  step: WaterfallStep;
  totalPct: number | null;
  baseCurrency: string;
}) {
  if (step.kind !== 'position') {
    return <p className="tabular-nums">{describeStep(step, totalPct, baseCurrency)}</p>;
  }
  const { row } = step;
  return (
    <div className="space-y-0.5 tabular-nums">
      <p className="font-semibold">
        {row.ticker} <span className="font-normal opacity-70">· {row.name}</span>
      </p>
      <p>Cena: {formatPercent(row.pct)}</p>
      <p>
        Zmiana: {signed(row.nativeAmount, row.currency)}
        {row.currency !== baseCurrency && (
          <span className="opacity-70"> · {signed(row.amount, baseCurrency)}</span>
        )}
      </p>
    </div>
  );
}

/** „1 inna", „3 inne", „7 innych" — odmiana po liczbie. */
function otherWord(n: number): string {
  if (n === 1) return 'inna';
  const lastTwo = n % 100;
  const last = n % 10;
  return last >= 2 && last <= 4 && !(lastTwo >= 12 && lastTwo <= 14) ? 'inne' : 'innych';
}

/** Ile tickerów wymieniamy z nazwy w dopisku o pozycjach bez sesji. */
const MAX_STALE_TICKERS = 4;

/**
 * Pozycje, których rynek tego dnia jeszcze nie handlował. Ich ostatni ruch jest
 * z wcześniejszej sesji i do wyniku w nagłówku NIE wchodzi — dlatego stoi pod
 * kaskadą, szary, poza kolumnami, które sumują się do wyniku.
 */
function StaleNote({
  stale,
  isToday,
  currency,
}: {
  stale: StaleContributions;
  isToday: boolean;
  currency: string;
}) {
  const named = stale.tickers.slice(0, MAX_STALE_TICKERS).join(', ');
  const more = stale.count - Math.min(stale.count, MAX_STALE_TICKERS);
  return (
    <p className="mt-3.5 flex items-start gap-2 text-xs leading-snug text-muted-foreground">
      <Clock className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>
        <span className="font-medium text-foreground/80">
          {isToday ? 'Jeszcze bez dzisiejszej sesji' : 'Bez notowań z tej sesji'}:
        </span>{' '}
        {named}
        {more > 0 ? ` i ${more} ${otherWord(more)}` : ''}. Poza wynikiem —{' '}
        {stale.sessionDate
          ? `poprzednia sesja (${formatSessionDay(stale.sessionDate)})`
          : 'ich ostatnie sesje'}
        : <span className="tabular-nums">{signed(stale.amount, currency)}</span>.
      </span>
    </p>
  );
}

const EVENT_KIND_LABEL: Record<PortfolioEvent['kind'], string> = {
  earnings: 'Wyniki',
  'ex-dividend': 'Dywidenda',
  'dividend-payment': 'Dywidenda',
};

function EventRow({ event }: { event: PortfolioEvent }) {
  const parts = eventDateParts(event.date);
  // Dziś i jutro — słowem i kolorem ostrzeżenia, jak ikona wyników w tabeli Portfela.
  const soon = event.daysUntil <= 1;
  return (
    <li className="flex items-center gap-3 text-sm">
      <span
        className="flex w-10 shrink-0 flex-col items-center rounded-md bg-muted py-1 leading-none"
        title={EVENT_KIND_LABEL[event.kind]}
      >
        <span className="text-base font-semibold tabular-nums">{parts?.day ?? '—'}</span>
        <span
          className={cn(
            'mt-1 text-[10px] font-medium uppercase',
            soon ? 'text-warning' : 'text-muted-foreground',
          )}
        >
          {soon ? formatEventWhen(event.date, event.daysUntil) : (parts?.weekday ?? '')}
        </span>
      </span>
      <div className="min-w-0 leading-tight">
        {/* Bez przycinania: okres raportu („III kwartał 2026") nie mieścił się w wąskiej
            kolumnie i znikał za wielokropkiem. */}
        <p className="break-words">
          <span className="font-semibold">{event.ticker}</span>{' '}
          <span className="text-muted-foreground">· {event.title}</span>
        </p>
        {event.detail && (
          <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">{event.detail}</p>
        )}
      </div>
    </li>
  );
}
