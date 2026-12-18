import { useMemo, useState, type CSSProperties } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Info, Loader2 } from 'lucide-react';
import type {
  CorrelationCurrencyMode,
  CorrelationFrequency,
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
  effectiveBets,
  equivalentPortfolioSize,
  explainEquivalentPortfolio,
  normalizedWeights,
  positionCountGenitive,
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

/** Powyżej tylu instrumentów liczby w komórkach przestają się mieścić — zostaje kolor + podgląd. */
const MAX_CELLS_WITH_NUMBERS = 12;
/** Do tylu instrumentów komórki są powiększone. */
const LARGE_CELLS_MAX = 8;
/** Powyżej tylu instrumentów macierz na telefonie jest nieczytelna — zostają listy. */
const MAX_MOBILE_MATRIX = 8;

/** Podpis kolumny bez sufiksu giełdy (`VWCE.DE` → `VWCE`) — wąska kolumna; pełny ticker w `title` i w wierszach. */
function shortTicker(ticker: string): string {
  const dot = ticker.indexOf('.');
  return dot > 0 ? ticker.slice(0, dot) : ticker;
}

function formatRho(rho: number): string {
  return formatNumber(rho, 2);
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
 * „portfel K pozycji" i jak działają przełączniki.
 */
function CorrelationHelp({
  frequency,
  nEff,
}: {
  frequency: CorrelationFrequency;
  nEff: number | null;
}) {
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
        Pozycje, które chodzą razem, to w praktyce jeden zakład — dlatego portfel liczy się jak
        mniejszy{nEff !== null && <> (dokładnie: {formatNumber(nEff, 1)})</>}. Duże pozycje ważą
        przy tym więcej niż małe. Ciepłe bloki w macierzy to grupy podobnie zachowujących się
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
 * Główne zdanie karty: „Twój portfel N pozycji zachowuje się tak naprawdę jak
 * portfel K pozycji" + jedna linijka, skąd ta różnica (udziały vs korelacje).
 */
function EquivalentPortfolio({
  n,
  nEff,
  reason,
}: {
  n: number;
  nEff: number;
  reason: string | null;
}) {
  const count = positionCountGenitive(equivalentPortfolioSize(nEff));
  return (
    <div className="max-w-md space-y-1.5">
      <p className="text-sm leading-snug text-muted-foreground">
        Twój portfel {n} pozycji zachowuje się tak naprawdę jak portfel{' '}
        <span className="text-xl font-bold tracking-tight text-foreground tabular-nums">
          {count}
        </span>{' '}
        <span className="font-medium text-foreground">pozycji</span>
      </p>
      {reason && <p className="text-xs leading-snug text-muted-foreground">{reason}</p>}
    </div>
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
  const showNumbers = n <= MAX_CELLS_WITH_NUMBERS;
  // Tabela ma w-full — kolumny dzielą szerokość swojej części karty, więc
  // mała macierz rośnie zamiast ginąć w pustej przestrzeni. Wysokość komórek
  // rośnie razem z kartą (@3xl), żeby szerokie komórki nie były płaskie.
  const large = n <= LARGE_CELLS_MAX;
  const cell = large
    ? 'h-9 min-w-[2.5rem] @3xl:h-11 @3xl:text-xs'
    : showNumbers
      ? 'h-8 min-w-[2.5rem] @3xl:h-10'
      : 'h-5 min-w-[1.25rem]';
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
                const strong = rho !== null && Math.abs(rho) >= 0.55;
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
                      diag && 'bg-muted/60 text-muted-foreground/50',
                      rho === null && !diag && 'text-muted-foreground/50',
                      strong && 'text-white',
                      hover && hover.i === i && hover.j === j && 'ring-2 ring-foreground/70',
                    )}
                    style={diag ? undefined : { backgroundColor: correlationCellBackground(rho) }}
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
export function CorrelationCard({ positions }: Props) {
  const [period, setPeriod] = useState<CorrelationPeriod>('1y');
  const [frequency, setFrequency] = useState<CorrelationFrequency>('weekly');
  const [currency, setCurrency] = useState<CorrelationCurrencyMode>('local');
  const [hover, setHover] = useState<{ i: number; j: number } | null>(null);

  // Opcje (nieliniowe, krótkie) i obligacje (prawie płaska cena) nic tu nie mówią;
  // shorty pomijamy — ich udział jest ujemny.
  const { instruments, weightByTicker } = useMemo(() => {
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
    return { instruments: list, weightByTicker: weights };
  }, [positions]);

  const instrumentsKey = instruments.map((i) => `${i.ticker}:${i.currency}`).join('|');
  const { data, isLoading, isError, isFetching } = useQuery({
    queryKey: [...QUERY_KEYS.correlation, instrumentsKey, period, frequency, currency],
    queryFn: () => api.postCorrelation({ instruments, period, frequency, currency }),
    enabled: instruments.length > 1,
    staleTime: 60 * 60 * 1000,
    placeholderData: keepPreviousData,
  });

  const stats = useMemo(() => {
    if (!data || data.tickers.length < 2) return null;
    const w = normalizedWeights(data.tickers, weightByTicker);
    return {
      nEff: effectiveBets(data.matrix, w),
      reason: explainEquivalentPortfolio({
        tickers: data.tickers,
        matrix: data.matrix,
        weights: w,
      }),
      pairs: strongPairs(data.tickers, data.matrix),
      diversifiers: bestDiversifiers(data.tickers, data.matrix, w),
    };
  }, [data, weightByTicker]);

  if (instruments.length < 2) return null;

  const periodTitle = PERIOD_OPTIONS.find((o) => o.value === period)?.title ?? '';
  const hoverRho = hover && data ? data.matrix[hover.i][hover.j] : null;
  const unit = data?.frequency === 'weekly' ? 'tygodni' : 'sesji';
  const n = data?.tickers.length ?? 0;
  // Sufit szerokości macierzy: kolumna nie szersza niż ~6rem (mała macierz) —
  // inaczej na szerokim monitorze komórki stają się płaskimi paskami.
  const colRem = n <= LARGE_CELLS_MAX ? 6 : n <= MAX_CELLS_WITH_NUMBERS ? 4.5 : 2.5;
  const heatmapMax = `${n * colRem + 6}rem`;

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
                  <CorrelationHelp frequency={frequency} nEff={stats?.nEff ?? null} />
                </TooltipContent>
              </UITooltip>
              {isFetching && !isLoading && (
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
                    {stats.nEff !== null && (
                      <EquivalentPortfolio n={n} nEff={stats.nEff} reason={stats.reason} />
                    )}
                  </div>
                )}

                <div
                  className={cn(
                    // min-w-0: element siatki ma domyślnie min-width:auto i szeroka macierz
                    // rozpychałaby kartę zamiast przewijać się w swoim overflow-x-auto.
                    'min-w-0 w-full max-w-[var(--heatmap-max)] @3xl:col-start-1 @3xl:row-start-1 @3xl:row-span-2',
                    n > MAX_MOBILE_MATRIX && 'hidden sm:block',
                  )}
                >
                  <Heatmap data={data} hover={hover} onHover={setHover} />
                  <div className="mt-2 space-y-1">
                    <ScaleLegend />
                    <p className="text-[11px] text-muted-foreground tabular-nums min-h-[1rem]">
                      {hover
                        ? hoverRho === null
                          ? `${data.tickers[hover.i]} ↔ ${data.tickers[hover.j]}: za mało wspólnej historii`
                          : `${data.tickers[hover.i]} ↔ ${data.tickers[hover.j]}: ${formatRho(hoverRho)} · ${data.observations[hover.i][hover.j]} wspólnych ${unit}`
                        : 'Wskaż komórkę, by zobaczyć parę'}
                    </p>
                  </div>
                </div>

                {stats && (
                  <div className="grid content-start gap-5 text-sm @md:grid-cols-2 @3xl:col-start-2 @3xl:row-start-2 @3xl:grid-cols-1 @[80rem]:grid-cols-2">
                    <section>
                      <h3 className="mb-1.5 text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">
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
                        <h3 className="mb-1.5 text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">
                          Najlepiej dywersyfikują
                        </h3>
                        <ul className="max-w-[15rem] space-y-1">
                          {stats.diversifiers.map((d) => (
                            <li key={d.ticker} className="flex items-center justify-between gap-2">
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
