/**
 * Wspólne stałe konfiguracji wykresów lightweight-charts.
 */

/**
 * Dolny kres odstępu między świecami (px na punkt).
 *
 * lightweight-charts@5 ma DOMYŚLNE `minBarSpacing: 0.5`, a `fitContent()`
 * klampuje wyliczony odstęp do tego minimum TRZYMAJĄC PRAWĄ krawędź — wykres
 * o szerokości W px mieści więc najwyżej 2·W punktów. Pełna dzienna historia
 * portfela (np. 2017→dziś ≈ 3400 punktów) nie mieściła się i zakres „All"
 * zaczynał się w ~2018 zamiast na pierwszym punkcie serii (zgłoszenie usera).
 *
 * 0.001 (nie 0): twardy, dodatni kres z zapasem ~1000·W punktów; nadmierny
 * zoom-out i tak ogranicza subscriber klampujący widoczny zakres do danych.
 */
export const CHART_MIN_BAR_SPACING = 0.001;

/**
 * Logo TradingView na wykresie (lightweight-charts `layout.attributionLogo`).
 *
 * Licencja biblioteki (Apache 2.0 + NOTICE) wymaga informacji o autorstwie i linku
 * do https://www.tradingview.com/ na stronie dostępnej dla użytkowników; logo na
 * wykresie jest tylko JEDNYM ze sposobów spełnienia wymogu. Spełniamy go stopką
 * landingu (`LandingPage` → „Wykresy: TradingView Lightweight Charts™”), więc logo
 * na każdym wykresie jest zbędne — konkurowało z danymi w rogu obszaru wykresu.
 * Usunięcie stopki = przywrócić tu `true`.
 */
export const CHART_ATTRIBUTION_LOGO = false;

/**
 * Polskie nazwy miesięcy na osi czasu i w etykiecie celownika (domyślnie
 * lightweight-charts bierze `navigator.language`, w praktyce „Feb”, „Nov”).
 * Format liczb na osi ceny ustawia każdy wykres osobno przez `priceFormat`.
 */
export const CHART_LOCALIZATION = { locale: 'pl-PL' } as const;

/**
 * Margines za ostatnim punktem serii (px). Etykieta osi czasu stoi WYŚRODKOWANA
 * na swoim punkcie, więc przy `fitContent` bez marginesu ostatnia („18”) wchodziła
 * pod skalę cen i była ucięta do połowy.
 */
export const CHART_RIGHT_OFFSET_PX = 24;
