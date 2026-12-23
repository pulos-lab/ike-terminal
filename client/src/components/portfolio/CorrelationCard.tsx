import { useMemo, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Info, Loader2 } from 'lucide-react';
import type {
  CorrelationCurrencyMode,
  CorrelationFrequency,
  CorrelationIndexResult,
  CorrelationPeriod,
  CorrelationResponse,
  CorrelationSkipReason,
  Position,
} from 'shared';
import { api } from '@/lib/api-client';
import { QUERY_KEYS } from '@/lib/query-keys';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Tooltip as UITooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { formatNumber } from '@/lib/formatters';
import { cn } from '@/lib/utils';
import {
  STRONG_CORRELATION,
  bestDiversifiers,
  correlationCellBackground,
  describeDiversificationAction,
  describeMarketShare,
  diversificationActions,
  heatmapCellHeightRem,
  type DiversificationAction,
  mainIndexForPortfolio,
  HEATMAP_MAX_POSITIONS,
  HEATMAP_NUMBERS_MAX,
  heatmapMaxWidthRem,
  limitMatrixToLargest,
  normalizedWeights,
  sameDirectionShare,
  strongPairs,
} from '@/lib/correlation-stats';

interface Props {
  positions: Position[];
}

const PERIOD_OPTIONS: Array<{ value: CorrelationPeriod; label: string; title: string }> = [
  { value: '6m', label: '6M', title: '6 miesięcy' },
  { value: '1y', label: '1R', title: '12 miesięcy' },
  { value: '3y', label: '3L', title: '3 lata' },
];
const FREQUENCY_OPTIONS: Array<{ value: CorrelationFrequency; label: string }> = [
  { value: 'weekly', label: 'Tyg.' },
  { value: 'daily', label: 'Dzien.' },
];
const CURRENCY_OPTIONS: Array<{ value: CorrelationCurrencyMode; label: string }> = [
  { value: 'local', label: 'Waluta notowania' },
  { value: 'pln', label: 'PLN' },
];

const SKIP_LABEL: Record<CorrelationSkipReason, string> = {
  'too-short': 'za krótka historia cen',
  flat: 'brak obrotu w okresie',
  'no-fx': 'brak historii kursu waluty',
};

/** Do tylu instrumentów komórki są powiększone. */
const LARGE_CELLS_MAX = 8;
/**
 * Powyżej tylu instrumentów pełna macierz na telefonie się nie mieści (zmierzone: 7–8
 * pozycji = 321–359 px przy ~309 px miejsca, przewijanie w bok). Wtedy telefon pokazuje
 * macierz tylu NAJWIĘKSZYCH pozycji — wcześniej znikała w całości i zostawały same listy.
 */
const MAX_MOBILE_MATRIX = 6;
const PHONE_QUERY = '(max-width: 639px)';

/** Telefon = poniżej progu `sm` Tailwinda (640 px), czyli tam, gdzie macierz się nie mieści. */
function useIsPhone(): boolean {
  return useSyncExternalStore(
    (cb) => {
      if (typeof window.matchMedia !== 'function') return () => {};
      const mql = window.matchMedia(PHONE_QUERY);
      mql.addEventListener('change', cb);
      return () => mql.removeEventListener('change', cb);
    },
    () => typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches,
    () => false,
  );
}

/** Podpis kolumny bez sufiksu giełdy (`VWCE.DE` → `VWCE`) — wąska kolumna; pełny ticker w `title` i w wierszach. */
function shortTicker(ticker: string): string {
  const dot = ticker.indexOf('.');
  return dot > 0 ? ticker.slice(0, dot) : ticker;
}

/** „−0,01” z typograficznym minusem, jak wszystkie liczby ze znakiem w aplikacji. */
function formatRho(rho: number): string {
  return formatNumber(rho, 2).replace('-', '\u2212');
}

/** Segment jak „Słupki/Mapa" w zwrotach miesięcznych. */
function Segment<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: Array<{ value: T; label: string; title?: string }>;
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
}) {
  return (
    <div
      className="flex items-center rounded-md bg-muted p-0.5"
      role="group"
      aria-label={ariaLabel}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          aria-pressed={value === o.value}
          className={cn(
            'px-2 py-0.5 rounded text-xs font-medium transition-colors',
            value === o.value ? 'bg-background text-foreground' : 'text-muted-foreground',
          )}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Legenda skali: −1 … 0 … +1 tymi samymi tłami co komórki. */
function ScaleLegend() {
  const stops = [-1, -0.5, 0, 0.5, 1];
  return (
    <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
      <span>przeciwnie</span>
      <div className="flex overflow-hidden rounded-sm border border-border/60">
        {stops.map((s) => (
          <div
            key={s}
            className="h-3 w-6"
            style={{ backgroundColor: correlationCellBackground(s) }}
            title={formatRho(s)}
          />
        ))}
      </div>
      <span>razem</span>
    </div>
  );
}

/** Przykłady „jak często w tę samą stronę" liczone tym samym wzorem co w lib (Sheppard). */
const SAME_DIRECTION_EXAMPLES = [0.9, 0.5].map((rho) => ({
  rho,
  pct: Math.round(sameDirectionShare(rho) * 100),
}));

/**
 * Jedyna podpowiedź karty (przy tytule): czym jest korelacja, jak ją czytać
 * („0,9 ≠ 90% czasu" — poprawnie przez odsetek ruchów w tę samą stronę), skąd
 * biorą się wnioski i jak działają przełączniki.
 */
function CorrelationHelp({ frequency }: { frequency: CorrelationFrequency }) {
  const periods = frequency === 'weekly' ? 'tygodni' : 'sesji';
  const [high, mid] = SAME_DIRECTION_EXAMPLES;
  return (
    <div className="space-y-1.5">
      <p>
        Korelacja mówi, jak bardzo ceny dwóch pozycji poruszają się razem: od −1 (zawsze
        przeciwnie), przez 0 (niezależnie), do +1 (zawsze razem). Dla wyczucia: przy{' '}
        {formatNumber(high.rho, 1)} idą w tę samą stronę w ok. {high.pct}% {periods}, przy{' '}
        {formatNumber(mid.rho, 1)} — w ok. {mid.pct}%, a przy 0 — w połowie, jak przy rzucie monetą.
      </p>
      <p>
        Pozycje, które chodzą razem, to w praktyce jeden zakład. Wnioski obok macierzy wskazują
        takie grupy i pozycje, które wyraźnie przeważają; ciepłe bloki w macierzy to grupy podobnie
        zachowujących się pozycji.
      </p>
      <p>
        Widok „Z indeksem" pokazuje, jak mocno każda pozycja chodzi z głównym indeksem — WIG, gdy
        największa część portfela jest w PLN, w przeciwnym razie S&P 500. „X% wahań portfela
        wyjaśnia indeks" to kwadrat korelacji portfela z indeksem (R²) — dla dzisiejszych udziałów
        pozycji.
      </p>
      <p className="opacity-75">
        Zwroty tygodniowe są domyślne, bo różne dni wolne i godziny sesji GPW/USA zaniżają korelację
        dzienną. „Waluta notowania" pokazuje zależność samych pozycji, „PLN" — także wpływ kursu
        złotego. Bez opcji i obligacji.
      </p>
    </div>
  );
}

/**
 * Zamiast „portfel N pozycji zachowuje się jak portfel K" (mylące: pełne N
 * wymaga równych udziałów i zerowych korelacji, nieosiągalnych dla akcji) —
 * konkretne wnioski, co zwiększyłoby dywersyfikację, wyliczone z danych.
 */
function DiversificationActions({ actions }: { actions: DiversificationAction[] }) {
  return (
    <section className="max-w-md">
      <h3 className="mb-2 text-xs font-medium text-muted-foreground">
        Co zwiększyłoby dywersyfikację
      </h3>
      <ul className="space-y-2.5">
        {actions.map((a, i) => {
          const { title, detail } = describeDiversificationAction(a);
          return (
            <li key={`${a.kind}-${i}`} className="leading-snug">
              <p className="text-sm font-medium">{title}</p>
              <p className="text-xs text-muted-foreground">{detail}</p>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 text-[11px] text-muted-foreground/80">
        Wnioski z historycznych korelacji — nie rekomendacja inwestycyjna.
      </p>
    </section>
  );
}

function Heatmap({
  data,
  hover,
  onHover,
}: {
  data: CorrelationResponse;
  hover: { i: number; j: number } | null;
  onHover: (h: { i: number; j: number } | null) => void;
}) {
  const n = data.tickers.length;
  const showNumbers = n <= HEATMAP_NUMBERS_MAX;
  // Tabela ma w-full — kolumny dzielą szerokość swojej części karty (sufit
  // `heatmapMaxWidthRem`), a wysokość komórki to ¾ szerokości kolumny — przy
  // wielu pozycjach komórki są bliżej kwadratu niż szerokie paski.
  const large = n <= LARGE_CELLS_MAX;
  const cell = cn(showNumbers ? 'min-w-[2.25rem]' : 'min-w-[1.25rem]', large && '@3xl:text-xs');
  const cellHeight = `${heatmapCellHeightRem(n)}rem`;
  const unit = data.frequency === 'weekly' ? 'tyg.' : 'sesji';

  return (
    <div className="overflow-x-auto" onMouseLeave={() => onHover(null)}>
      <table
        className={cn(
          'w-full border-separate border-spacing-0.5 text-[10px]',
          large && '@3xl:text-[11px]',
        )}
        aria-label="Macierz korelacji pozycji portfela"
      >
        <tbody>
          {data.tickers.map((rowTicker, i) => (
            <tr key={rowTicker}>
              <th
                scope="row"
                className={cn(
                  'w-px pr-1.5 text-right font-medium whitespace-nowrap',
                  hover && (hover.i === i || hover.j === i)
                    ? 'text-foreground'
                    : 'text-muted-foreground',
                )}
              >
                {rowTicker}
              </th>
              {data.tickers.slice(0, i + 1).map((colTicker, j) => {
                const rho = data.matrix[i][j];
                const diag = i === j;
                // Słabe korelacje — przygaszona liczba, żeby oko szło do silnych.
                // Tekst zawsze w kolorach motywu (bez białego): tło jest półprzezroczyste,
                // więc biały na różowym w trybie jasnym byłby nieczytelny.
                const weak = rho !== null && Math.abs(rho) < 0.25;
                const title = diag
                  ? rowTicker
                  : rho === null
                    ? `${rowTicker} ↔ ${colTicker}: za mało wspólnej historii`
                    : `${rowTicker} ↔ ${colTicker}: ${formatRho(rho)} (${data.observations[i][j]} ${unit})`;
                return (
                  <td
                    key={colTicker}
                    title={title}
                    onMouseEnter={() => onHover(diag ? null : { i, j })}
                    // Ekrany dotykowe nie mają najechania — stuknięcie wybiera parę.
                    onClick={() => onHover(diag ? null : { i, j })}
                    className={cn(
                      cell,
                      'rounded-sm text-center tabular-nums',
                      diag && 'bg-muted/30',
                      rho === null && !diag && 'text-muted-foreground/50',
                      weak && 'text-muted-foreground',
                      hover && hover.i === i && hover.j === j && 'ring-2 ring-foreground/70',
                    )}
                    style={{
                      height: cellHeight,
                      ...(diag ? {} : { backgroundColor: correlationCellBackground(rho) }),
                    }}
                  >
                    {showNumbers && (diag ? '' : rho === null ? '·' : formatRho(rho))}
                  </td>
                );
              })}
            </tr>
          ))}
          {/* Podpisy kolumn pod macierzą — przy wielu tickerach pionowo */}
          <tr>
            <td className="w-px" />
            {data.tickers.map((t, j) => (
              <th
                key={t}
                scope="col"
                className={cn(
                  'pt-1 font-medium align-top',
                  hover && (hover.i === j || hover.j === j)
                    ? 'text-foreground'
                    : 'text-muted-foreground',
                )}
              >
                {showNumbers ? (
                  <span className={cn('block truncate', !large && 'max-w-[2.75rem]')} title={t}>
                    {shortTicker(t)}
                  </span>
                ) : (
                  <span className="inline-block whitespace-nowrap [writing-mode:vertical-rl] rotate-180">
                    {t}
                  </span>
                )}
              </th>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/**
 * Karta „Korelacje" — które pozycje portfela naprawdę chodzą razem. Macierz
 * Pearsona zwrotów (tygodniowych domyślnie: różne kalendarze i godziny sesji
 * PL/USA zaniżają korelację dzienną) w kolejności klastrów, lista silnie
 * powiązanych par, najlepsze dywersyfikatory i efektywna liczba niezależnych
 * pozycji. Dane z cache historii cen (bez sieci) — jak „Ryzyko vs zwrot".
 */
type CorrelationView = 'pairs' | 'index';

const VIEW_OPTIONS: Array<{ value: CorrelationView; label: string }> = [
  { value: 'pairs', label: 'Między pozycjami' },
  { value: 'index', label: 'Z indeksem' },
];

/** Słupek ρ od środka (0) w lewo (ujemna) lub w prawo (dodatnia); długość = |ρ|. */
function RhoBar({ rho }: { rho: number }) {
  const width = `${Math.min(1, Math.abs(rho)) * 50}%`;
  const color =
    rho >= 0
      ? 'color-mix(in srgb, var(--loss) 75%, transparent)'
      : 'color-mix(in srgb, var(--info) 75%, transparent)';
  return (
    <div className="relative h-2.5 rounded-sm bg-muted/50" aria-hidden>
      <div className="absolute inset-y-0 left-1/2 w-px bg-border" />
      <div
        className="absolute inset-y-0 rounded-sm"
        style={{
          width,
          backgroundColor: color,
          ...(rho >= 0 ? { left: '50%' } : { right: '50%' }),
        }}
      />
    </div>
  );
}

/** Lista pozycji uszeregowana po korelacji z indeksem (od najbardziej „rynkowych"). */
function IndexPositions({ result }: { result: CorrelationIndexResult }) {
  return (
    <div>
      <h3 className="mb-2 text-xs font-medium text-muted-foreground">
        Korelacja pozycji z {result.label}
      </h3>
      <ul className="space-y-1.5">
        {result.positions.map((p) => (
          <li
            key={p.ticker}
            className="grid grid-cols-[5.5rem_minmax(0,1fr)_3rem] items-center gap-3 text-sm"
            title={
              p.rho === null
                ? `${p.ticker}: za mało wspólnej historii z ${result.label}`
                : `${p.ticker} ↔ ${result.label}: ${formatRho(p.rho)} (${p.observations} wspólnych okresów)`
            }
          >
            <span className="truncate">{p.ticker}</span>
            {p.rho === null ? (
              <span className="text-xs text-muted-foreground">za mało historii</span>
            ) : (
              <RhoBar rho={p.rho} />
            )}
            <span className="text-right tabular-nums text-muted-foreground">
              {p.rho === null ? '—' : formatRho(p.rho)}
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-1.5 grid grid-cols-[5.5rem_minmax(0,1fr)_3rem] gap-3 text-[10px] text-muted-foreground">
        <span />
        <div className="flex justify-between tabular-nums">
          <span>−1</span>
          <span>0</span>
          <span>+1</span>
        </div>
        <span />
      </div>
    </div>
  );
}

/** „X% wahań portfela wyjaśnia indeks" (R² dla dzisiejszych udziałów) + ocena słowna. */
function IndexSummary({ result }: { result: CorrelationIndexResult }) {
  if (!result.portfolio) {
    return (
      <p className="max-w-md text-sm text-muted-foreground">
        Za mało wspólnej historii, by policzyć korelację portfela z {result.label}.
      </p>
    );
  }
  const { pct, verdict } = describeMarketShare(result.portfolio.rho);
  return (
    <div className="max-w-md space-y-1.5">
      <p className="text-sm leading-snug text-muted-foreground">
        <span className="text-xl font-bold tracking-tight text-foreground tabular-nums">
          {pct}%
        </span>{' '}
        wahań Twojego portfela wyjaśnia{' '}
        <span className="font-medium text-foreground">{result.label}</span>
      </p>
      <p className="text-xs leading-snug text-muted-foreground">{verdict}</p>
      <p className="text-xs leading-snug text-muted-foreground">
        Korelacja portfela z {result.label}: {formatRho(result.portfolio.rho)} — dla dzisiejszych
        udziałów pozycji.
      </p>
    </div>
  );
}

export function CorrelationCard({ positions }: Props) {
  const [period, setPeriod] = useState<CorrelationPeriod>('1y');
  const [frequency, setFrequency] = useState<CorrelationFrequency>('weekly');
  const [currency, setCurrency] = useState<CorrelationCurrencyMode>('local');
  const [hover, setHover] = useState<{ i: number; j: number } | null>(null);
  const isPhone = useIsPhone();
  const [view, setView] = useState<CorrelationView>('pairs');

  // Opcje (nieliniowe, krótkie) i obligacje (prawie płaska cena) nic tu nie mówią;
  // shorty pomijamy — ich udział jest ujemny.
  const { instruments, weightByTicker, etfTickers, hasNonEquity } = useMemo(() => {
    const weights = new Map<string, number>();
    const currencies = new Map<string, string>();
    for (const p of positions) {
      if (p.category === 'option' || p.category === 'bond' || p.shares <= 0) continue;
      weights.set(p.ticker, (weights.get(p.ticker) ?? 0) + p.weight);
      if (!currencies.has(p.ticker)) currencies.set(p.ticker, p.currency);
    }
    const list = [...currencies.entries()]
      .map(([ticker, ccy]) => ({ ticker, currency: ccy }))
      .sort((a, b) => a.ticker.localeCompare(b.ticker));
    const etfs = new Set(positions.filter((p) => p.category === 'etf').map((p) => p.ticker));
    const nonEquity = positions.some((p) => p.category === 'bond' || p.category === 'cfd');
    return {
      instruments: list,
      weightByTicker: weights,
      etfTickers: etfs,
      hasNonEquity: nonEquity,
    };
  }, [positions]);

  const instrumentsKey = instruments.map((i) => `${i.ticker}:${i.currency}`).join('|');
  const { data, isLoading, isError, isFetching } = useQuery({
    queryKey: [...QUERY_KEYS.correlation, instrumentsKey, period, frequency, currency],
    queryFn: () => api.postCorrelation({ instruments, period, frequency, currency }),
    enabled: instruments.length > 1,
    staleTime: 60 * 60 * 1000,
    placeholderData: keepPreviousData,
  });

  // Jeden główny indeks dobrany do portfela: większość w PLN → WIG, inaczej S&P 500.
  const mainIndex = useMemo(
    () =>
      mainIndexForPortfolio(
        instruments.map((i) => ({
          currency: i.currency,
          weight: weightByTicker.get(i.ticker) ?? 0,
        })),
      ),
    [instruments, weightByTicker],
  );
  const indexKey = mainIndex.key;

  // Widok indeksu: osobne zapytanie (z udziałami — korelacja PORTFELA od nich zależy).
  const weightsKey = instruments
    .map((i) => `${i.ticker}:${(weightByTicker.get(i.ticker) ?? 0).toFixed(2)}`)
    .join('|');
  const indexQuery = useQuery({
    queryKey: [
      ...QUERY_KEYS.correlation,
      'index',
      indexKey,
      weightsKey,
      period,
      frequency,
      currency,
    ],
    queryFn: () =>
      api.postCorrelation({
        instruments: instruments.map((i) => ({ ...i, weight: weightByTicker.get(i.ticker) ?? 0 })),
        period,
        frequency,
        currency,
        index: indexKey,
      }),
    enabled: view === 'index' && instruments.length > 1,
    staleTime: 60 * 60 * 1000,
    placeholderData: keepPreviousData,
  });

  const stats = useMemo(() => {
    if (!data || data.tickers.length < 2) return null;
    const w = normalizedWeights(data.tickers, weightByTicker);
    return {
      actions: diversificationActions({
        tickers: data.tickers,
        matrix: data.matrix,
        weights: w,
        etfTickers,
        hasNonEquity,
      }),
      pairs: strongPairs(data.tickers, data.matrix),
      diversifiers: bestDiversifiers(data.tickers, data.matrix, w),
    };
  }, [data, weightByTicker, etfTickers, hasNonEquity]);

  if (instruments.length < 2) return null;

  const periodTitle = PERIOD_OPTIONS.find((o) => o.value === period)?.title ?? '';
  const unit = data?.frequency === 'weekly' ? 'tygodni' : 'sesji';
  const n = data?.tickers.length ?? 0;
  // Widok macierzy: powyżej 20 pozycji tylko największe udziałem (karta rosła
  // liniowo w pionie — 30 pozycji = wyższa niż ekran). Wnioski i listy liczą się
  // na pełnej macierzy (`stats`).
  const matrixView = data
    ? limitMatrixToLargest(
        data.tickers,
        data.matrix,
        data.observations,
        weightByTicker,
        isPhone ? MAX_MOBILE_MATRIX : HEATMAP_MAX_POSITIONS,
      )
    : null;
  const heatmapData =
    data && matrixView
      ? {
          ...data,
          tickers: matrixView.tickers,
          matrix: matrixView.matrix,
          observations: matrixView.observations,
        }
      : null;
  const viewN = heatmapData?.tickers.length ?? 0;
  const heatmapMax = `${heatmapMaxWidthRem(viewN)}rem`;
  // Indeksy najechania mogą wskazywać poza macierz po zmianie okresu — stąd `?.`.
  const hoverRho = (hover && heatmapData?.matrix[hover.i]?.[hover.j]) ?? null;
  const hoverPair =
    hover && heatmapData && hover.i < viewN && hover.j < viewN
      ? `${heatmapData.tickers[hover.i]} ↔ ${heatmapData.tickers[hover.j]}`
      : null;

  return (
    <Card>
      <CardHeader className="pb-2">
        <TooltipProvider>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              Korelacje pozycji ({periodTitle})
              <UITooltip>
                <TooltipTrigger asChild>
                  <Info className="h-3.5 w-3.5 cursor-help text-muted-foreground/60 hover:text-muted-foreground transition-colors" />
                </TooltipTrigger>
                <TooltipContent className="max-w-[380px] text-xs">
                  <CorrelationHelp frequency={frequency} />
                </TooltipContent>
              </UITooltip>
              {((isFetching && !isLoading) ||
                (view === 'index' && indexQuery.isFetching && !indexQuery.isLoading)) && (
                <Loader2
                  className="h-3 w-3 animate-spin text-muted-foreground"
                  aria-label="Odświeżanie"
                />
              )}
            </CardTitle>
            <div className="flex flex-wrap items-center gap-1.5">
              <Segment
                ariaLabel="Okres"
                options={PERIOD_OPTIONS}
                value={period}
                onChange={setPeriod}
              />
              <Segment
                ariaLabel="Częstotliwość zwrotów"
                options={FREQUENCY_OPTIONS}
                value={frequency}
                onChange={setFrequency}
              />
              <Segment
                ariaLabel="Waluta zwrotów"
                options={CURRENCY_OPTIONS}
                value={currency}
                onChange={setCurrency}
              />
            </div>
          </div>
        </TooltipProvider>
      </CardHeader>

      <CardContent className="pb-4">
        {isLoading ? (
          <LoadingSpinner />
        ) : isError || !data ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            Nie udało się policzyć korelacji.
          </p>
        ) : n < 2 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            Za mało pozycji z historią cen w wybranym okresie — spróbuj krótszego okresu lub zwrotów
            dziennych.
          </p>
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <Segment
                ariaLabel="Rodzaj korelacji"
                options={VIEW_OPTIONS}
                value={view}
                onChange={setView}
              />
              {view === 'index' && (
                <p className="text-xs text-muted-foreground">
                  Porównanie z{' '}
                  <span className="font-medium text-foreground">{mainIndex.label}</span> —
                  największa część portfela jest w {mainIndex.currency} (
                  {Math.round(mainIndex.share * 100)}%)
                  {mainIndex.currency !== 'PLN' && mainIndex.currency !== 'USD'
                    ? '; dla rynków zagranicznych porównujemy z S&P 500.'
                    : '.'}
                </p>
              )}
            </div>

            {view === 'index' ? (
              indexQuery.isLoading ? (
                <LoadingSpinner />
              ) : indexQuery.isError || !indexQuery.data ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  Nie udało się policzyć korelacji z indeksem.
                </p>
              ) : !indexQuery.data.index ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  Brak historii indeksu {mainIndex.label} w wybranym okresie — spróbuj innego
                  okresu.
                </p>
              ) : (
                <div className="@container">
                  <div className="grid gap-x-10 gap-y-5 @3xl:grid-cols-[minmax(0,40rem)_minmax(15rem,1fr)]">
                    <div className="@3xl:col-start-2 @3xl:row-start-1">
                      <IndexSummary result={indexQuery.data.index} />
                    </div>
                    <div className="min-w-0 @3xl:col-start-1 @3xl:row-start-1">
                      <IndexPositions result={indexQuery.data.index} />
                    </div>
                  </div>
                </div>
              )
            ) : (
              <>
                {/* Układ wg szerokości KARTY (container query), nie okna — sidebar i
                szerokość panelu zmieniają miejsce realnie dostępne. Od @3xl macierz ma
                naturalną szerokość (auto) i zajmuje 2 wiersze, a podsumowanie i listy
                wypełniają resztę karty. Kolejność w DOM = kolejność w układzie wąskim
                (podsumowanie → macierz → listy). */}
                <div className="@container">
                  <div
                    className="grid gap-x-10 gap-y-5 @3xl:grid-cols-[minmax(0,var(--heatmap-max))_minmax(15rem,1fr)] @3xl:grid-rows-[auto_1fr]"
                    style={{ '--heatmap-max': heatmapMax } as CSSProperties}
                  >
                    {stats && (
                      <div className="@3xl:col-start-2 @3xl:row-start-1">
                        <DiversificationActions actions={stats.actions} />
                      </div>
                    )}

                    <div
                      className={cn(
                        // min-w-0: element siatki ma domyślnie min-width:auto i szeroka macierz
                        // rozpychałaby kartę zamiast przewijać się w swoim overflow-x-auto.
                        'min-w-0 w-full max-w-[var(--heatmap-max)] @3xl:col-start-1 @3xl:row-start-1 @3xl:row-span-2',
                      )}
                    >
                      {heatmapData && (
                        <Heatmap data={heatmapData} hover={hover} onHover={setHover} />
                      )}
                      <div className="mt-2 space-y-1">
                        <ScaleLegend />
                        <p className="text-[11px] text-muted-foreground tabular-nums min-h-[1rem]">
                          {hoverPair && hover && heatmapData
                            ? hoverRho === null
                              ? `${hoverPair}: za mało wspólnej historii`
                              : `${hoverPair}: ${formatRho(hoverRho)} · ${heatmapData.observations[hover.i][hover.j]} wspólnych ${unit}`
                            : 'Wskaż komórkę, by zobaczyć parę'}
                        </p>
                        {matrixView && matrixView.hidden > 0 && (
                          <p className="text-[11px] text-muted-foreground">
                            Macierz: {viewN} największych pozycji z {n}. Wnioski i listy obok
                            liczone są dla wszystkich.
                          </p>
                        )}
                      </div>
                    </div>

                    {stats && (
                      <div className="grid content-start gap-5 text-sm @md:grid-cols-2 @3xl:col-start-2 @3xl:row-start-2 @3xl:grid-cols-1 @[80rem]:grid-cols-2">
                        <section>
                          <h3 className="mb-1.5 text-xs font-medium text-muted-foreground font-semibold">
                            Silnie powiązane (≥ {formatRho(STRONG_CORRELATION)})
                          </h3>
                          {stats.pairs.length === 0 ? (
                            <p className="max-w-xs text-xs text-muted-foreground">
                              Żadna para nie przekracza progu — pozycje są względnie niezależne.
                            </p>
                          ) : (
                            <ul className="max-w-[15rem] space-y-1">
                              {stats.pairs.map((p) => (
                                <li
                                  key={`${p.a}|${p.b}`}
                                  className="flex items-center justify-between gap-2"
                                >
                                  <span className="truncate">
                                    {p.a} <span className="text-muted-foreground">↔</span> {p.b}
                                  </span>
                                  <span className="flex items-center gap-1.5 tabular-nums font-medium">
                                    <span
                                      className="inline-block h-2.5 w-2.5 rounded-sm"
                                      style={{ backgroundColor: correlationCellBackground(p.rho) }}
                                      aria-hidden
                                    />
                                    {formatRho(p.rho)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </section>
                        {stats.diversifiers.length > 0 && (
                          <section>
                            <h3 className="mb-1.5 text-xs font-medium text-muted-foreground font-semibold">
                              Najlepiej dywersyfikują
                            </h3>
                            <ul className="max-w-[15rem] space-y-1">
                              {stats.diversifiers.map((d) => (
                                <li
                                  key={d.ticker}
                                  className="flex items-center justify-between gap-2"
                                >
                                  <span className="truncate">{d.ticker}</span>
                                  <span className="tabular-nums text-muted-foreground">
                                    śr. {formatRho(d.avgRho)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </section>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}

            {data.skipped.length > 0 && (
              <p className="mt-3 text-[11px] text-muted-foreground">
                Poza analizą:{' '}
                {data.skipped.map((s) => `${s.ticker} (${SKIP_LABEL[s.reason]})`).join(', ')}
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
