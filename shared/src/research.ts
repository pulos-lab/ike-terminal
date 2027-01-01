/** Moduł Research: lista obserwowanych i wskaźniki spółek. */

export interface WatchlistItem {
  /** Symbol Yahoo, np. `NVDA`, `CDR.WA`. */
  symbol: string;
  name: string;
  /** Jest w którymś z portfeli użytkownika — takiej spółki nie trzeba dodawać. */
  owned: boolean;
  /** Dodana ręcznie. */
  watched: boolean;
}

export interface DataSource {
  what: string;
  from: string;
}

/** Strona w serwisie, na której użytkownik przeczyta raport spółki. */
export interface CompanyReport {
  site: string;
  url: string;
  /** Koniec okresu raportu; `null` = link do listy komunikatów i raportów spółki. */
  end: string | null;
}

export interface WatchlistResponse {
  items: WatchlistItem[];
  /** Ile spółek można dodać ręcznie. */
  limit: number;
  /** Któregoś portfela nie udało się odczytać, więc lista może być niepełna. */
  incomplete: boolean;
}

/**
 * Wskaźnik z niezależnym sprawdzeniem. `range` jest obecne tylko wtedy, gdy
 * źródła wyraźnie się różnią — ekran pokazuje wtedy wartość jako niepewną.
 */
export interface CheckedMetric {
  value: number | null;
  range?: [number, number];
}

/** Rekomendacja domu maklerskiego. Kwoty w walucie kursu, w jego dzisiejszej skali. */
export interface BrokerRecommendation {
  date: string;
  broker: string;
  /** Zalecenie słowami domu maklerskiego, np. „Kupuj”, „Trzymaj”. */
  rating: string;
  target: number | null;
  priceAtIssue: number | null;
}

export interface Recommendations {
  source: string;
  url: string;
  items: BrokerRecommendation[];
}

export interface BrokerForecast {
  broker: string;
  date: string;
  /** PDF na stronie GPW. */
  url: string;
  years: { end: string; revenue: number; netIncome: number }[];
}

/** Kwoty w walucie sprawozdań; `null` = źródło nie podaje. */
export interface QuarterResult {
  end: string;
  /** `null` = źródło miesza dane sprzed i po wydzieleniu części firmy. */
  revenue: number | null;
  /** Do tego samego kwartału rok wcześniej. */
  revenueGrowth: number | null;
  operatingIncome: number | null;
  ebitda: number | null;
  netIncome: number | null;
}

export interface QuarterlyResults {
  /** Koniec ostatniego roku obrotowego: od niego liczymy numery kwartałów. */
  yearEnd: string;
  /** Spółka przeliczyła starsze dane: zmiana porównuje kwoty z jednego raportu, a słupki nie. */
  restated: boolean;
  items: QuarterResult[];
}

/** Ułamki są ułamkami (0,12 = 12%), kwoty w walucie kursu (funty, nie pensy). */
export interface ResearchCompany {
  symbol: string;
  name: string;
  /** Waluta kursu, jak podaje Yahoo (`GBp` = pensy). */
  priceCurrency: string;
  /** Waluta kwot. */
  currency: string;
  /** Waluta kursu różni się od waluty sprawozdań. */
  reportingCurrency: string;
  price: number;
  /** Dzień notowania. */
  priceDate: string;
  isFinancial: boolean | null;
  valuation: {
    marketCap: number;
    enterpriseValue: number | null;
    pe: CheckedMetric;
    forwardPe: number | null;
    peg: number | null;
    ps: number | null;
    pb: number | null;
    pFcf: number | null;
    evEbitda: number | null;
    evSales: number | null;
  };
  results: {
    sales: number | null;
    /** `TTM` albo koniec roku obrotowego, gdy ostatnich 4 kwartałów nie da się policzyć. */
    salesPeriod: string;
    netIncome: number | null;
    eps: number | null;
    epsNextQuarter: number | null;
    epsGrowthThisYear: number | null;
    epsGrowthNextYear: number | null;
    salesGrowthQuarter: CheckedMetric;
    epsGrowthQuarter: number | null;
    salesGrowth3Y: number | null;
    epsSurprise: number | null;
    nextEarnings: string | null;
  };
  profitability: {
    grossMargin: number | null;
    operatingMargin: number | null;
    profitMargin: number | null;
    roe: number | null;
    currentRatio: number | null;
    quickRatio: number | null;
    debtToEquity: number | null;
  };
  shares: {
    dividend: number | null;
    dividendTtm: number | null;
    exDate: string | null;
    payout: number | null;
    outstanding: number | null;
    float: number | null;
    insiders: number | null;
    institutions: number | null;
    shortFloat: number | null;
    shortRatio: number | null;
  };
  trading: {
    high52: number | null;
    low52: number | null;
    sma20: number | null;
    sma50: number | null;
    sma200: number | null;
    rsi14: number | null;
    atr14: number | null;
    volatilityWeek: number | null;
    volatilityMonth: number | null;
    beta: number | null;
    averageVolume: number | null;
  };
  /** Zamknięcia z ostatniego roku, rzadziej niż co dzień — tylko do miniatury. */
  spark: number[];
  /** Do 16 ostatnich kwartałów, rosnąco. */
  quarterly: QuarterlyResults | null;
  /** Ostatnie wydanie każdego domu z 12 miesięcy; `null` = nie mamy ich skąd wziąć. */
  recommendations: Recommendations | null;
  /** Prognozy z najnowszego raportu Programu Wsparcia Pokrycia Analitycznego GPW. */
  brokerForecast: BrokerForecast | null;
  /** `null` = nie znamy strony z raportami (giełdy inne niż USA i GPW). */
  companyReport: CompanyReport | null;
  /** Co w danych jest nie tak, zdaniami dla użytkownika. */
  notes: string[];
  /** Część źródeł jeszcze nie odpowiedziała: liczby mogą się zmienić, warto zapytać ponownie. */
  loading: boolean;
  /** Skąd są pokazane liczby. */
  sources: DataSource[];
  /** ISO: wcześniej kurs się nie zmieni, więc nie ma po co pytać. */
  quoteRefreshAt: string;
}

export interface ResearchChart {
  symbol: string;
  currency: string;
  points: { date: string; close: number }[];
  quoteRefreshAt: string;
}
