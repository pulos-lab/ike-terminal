/**
 * Wycena spółki w scenariuszach: przychody → marża → zysk netto → P/E na koniec
 * → zwrot roczny. Czyste funkcje, wspólne dla ekranu (przelicza przy każdej
 * zmianie pola) i testów, żeby wzór istniał w jednym miejscu.
 *
 * Kwoty w jednej walucie i pełnych jednostkach, procenty jako ułamki (0,05 = 5%).
 * Brakujące założenie (`null`) daje `null` w wynikach, które od niego zależą —
 * nigdy zero, bo zero wygląda jak policzony wynik.
 */

type Maybe = number | null;

export interface ValuationInputs {
  price: Maybe;
  shares: Maybe;
  taxRate: Maybe;
  /** Gotówka minus dług. */
  netCash: Maybe;
  /** Przychody ostatniego zakończonego roku. */
  lastRevenue: Maybe;
  /** Wzrost przychodów w trzech kolejnych latach obrotowych. */
  growth: [Maybe, Maybe, Maybe];
  /** Roczny wzrost po trzecim roku. */
  laterGrowth: Maybe;
  /** Marża operacyjna w tych samych trzech latach; ujemna = strata. */
  operatingMargin: [Maybe, Maybe, Maybe];
  /** Marża w ostatnim roku inwestycji — z niej wychodzi cena na koniec. */
  finalMargin: Maybe;
  exitPe: Maybe;
  /** Roczna gotówka dla akcjonariuszy jako część kapitalizacji. */
  cashYield: Maybe;
  /** Okres inwestycji w latach, licząc od końca pierwszego roku prognozy. */
  years: Maybe;
  /** Ile lat zostało od dziś do końca pierwszego roku prognozy. */
  yearsToFirstYearEnd: number;
}

export interface ValuationResult {
  marketCap: Maybe;
  revenue: [Maybe, Maybe, Maybe];
  netIncome: [Maybe, Maybe, Maybe];
  eps: [Maybe, Maybe, Maybe];
  /** Dzisiejsze P/E i P/S na pierwszym roku prognozy. */
  pe: Maybe;
  ps: Maybe;
  finalRevenue: Maybe;
  finalNetIncome: Maybe;
  finalValue: Maybe;
  finalPrice: Maybe;
  /**
   * Dlaczego nie ma ceny na koniec: `loss` = strata, a P/E od straty nic nie znaczy;
   * `debt` = dług większy niż wartość firmy.
   */
  problem: 'loss' | 'debt' | null;
  totalChange: Maybe;
  annualReturn: Maybe;
}

/** Poniżej kwartału roczna stopa zwrotu tylko wyolbrzymia przypadkowy ruch. */
const MIN_HORIZON_YEARS = 0.25;

/** Liczy tylko z kompletu skończonych liczb; w innym razie `null`. */
function calc<A extends Maybe[]>(
  args: [...A],
  fn: (...values: { [K in keyof A]: number }) => number,
): Maybe {
  if (args.some((x) => x == null || !Number.isFinite(x))) return null;
  const result = fn(...(args as unknown as { [K in keyof A]: number }));
  return Number.isFinite(result) ? result : null;
}

/** Od straty nie ma podatku: inaczej wyższa stawka zmniejszałaby stratę. */
export function afterTax(operatingIncome: Maybe, taxRate: Maybe): Maybe {
  if (operatingIncome != null && operatingIncome <= 0) return calc([operatingIncome], (x) => x);
  return calc([operatingIncome, taxRate], (x, t) => x * (1 - t));
}

export function valueCompany(input: ValuationInputs): ValuationResult {
  const { price, shares, taxRate, operatingMargin: margin, years } = input;
  const grow = (base: Maybe, rate: Maybe) => calc([base, rate], (b, r) => b * (1 + r));
  const toNet = (revenue: Maybe, m: Maybe) =>
    afterTax(
      calc([revenue, m], (r, x) => r * x),
      taxRate,
    );
  const perShare = (amount: Maybe) =>
    shares === 0 ? null : calc([amount, shares], (a, s) => a / s);

  const marketCap = calc([price, shares], (p, s) => p * s);
  const r1 = grow(input.lastRevenue, input.growth[0]);
  const r2 = grow(r1, input.growth[1]);
  const r3 = grow(r2, input.growth[2]);
  const revenue: [Maybe, Maybe, Maybe] = [r1, r2, r3];
  const netIncome: [Maybe, Maybe, Maybe] = [
    toNet(r1, margin[0]),
    toNet(r2, margin[1]),
    toNet(r3, margin[2]),
  ];

  const finalRevenue = revenueAfter(r1, years, input);
  const finalNetIncome = toNet(finalRevenue, input.finalMargin);
  const loss = finalNetIncome != null && finalNetIncome <= 0;
  const finalValue = loss
    ? null
    : calc([finalNetIncome, input.exitPe, input.netCash], (n, pe, cash) => n * pe + cash);
  const debt = finalValue != null && finalValue < 0;
  const totalChange =
    marketCap != null && marketCap > 0 && !debt
      ? calc([finalValue, marketCap], (v, m) => v / m - 1)
      : null;
  const horizon = calc([years], (y) => y + input.yearsToFirstYearEnd);

  return {
    marketCap,
    revenue,
    netIncome,
    eps: [perShare(netIncome[0]), perShare(netIncome[1]), perShare(netIncome[2])],
    pe: ratioToPositive(marketCap, netIncome[0]),
    ps: ratioToPositive(marketCap, r1),
    finalRevenue,
    finalNetIncome,
    finalValue,
    finalPrice: debt ? null : perShare(finalValue),
    problem: loss ? 'loss' : debt ? 'debt' : null,
    totalChange,
    annualReturn:
      horizon == null || horizon < MIN_HORIZON_YEARS || totalChange == null || totalChange <= -1
        ? null
        : calc([totalChange, input.cashYield], (c, y) => (1 + c) ** (1 / horizon) - 1 + y),
  };
}

function ratioToPositive(a: Maybe, b: Maybe): Maybe {
  return b != null && b > 0 ? calc([a, b], (x, y) => x / y) : null;
}

/** Przychody po `years` latach od pierwszego roku; ułamek roku = ułamek wzrostu. */
function revenueAfter(first: Maybe, years: Maybe, input: ValuationInputs): Maybe {
  if (first == null || years == null || !(years > 0)) return null;
  const steps: [Maybe, number][] = [
    [input.growth[1], Math.min(1, years)],
    [input.growth[2], Math.min(1, Math.max(0, years - 1))],
    [input.laterGrowth, Math.max(0, years - 2)],
  ];
  return steps.reduce<Maybe>(
    (value, [rate, span]) =>
      span === 0 ? value : calc([value, rate], (v, r) => v * (1 + r) ** span),
    first,
  );
}

/**
 * Marża operacyjna, przy której nasz model daje dokładnie EPS analityków.
 * To zarazem kontrola krzyżowa: zła liczba akcji albo waluta daje marżę bez sensu.
 */
export function marginFromEps(args: {
  eps: number;
  shares: number;
  taxRate: number;
  revenue: number;
}): Maybe {
  if (!(args.revenue > 0) || !(args.taxRate < 1)) return null;
  return calc(
    [args.eps, args.shares, args.taxRate, args.revenue],
    (eps, shares, tax, revenue) => (eps * shares) / (eps > 0 ? 1 - tax : 1) / revenue,
  );
}
