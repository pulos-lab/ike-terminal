/**
 * Wspólne opcje liczb w całej aplikacji.
 *
 * `useGrouping: 'always'` — polska norma CLDR NIE grupuje liczb czterocyfrowych
 * („4465,66" obok „20 865,00"), przez co w kolumnach wyrównanych do prawej cyfry
 * tych samych rzędów nie stały pod sobą. W tabelach finansowych grupujemy zawsze.
 * Lib `ES2022` z tsconfig zna tylko `boolean`, stąd rzutowanie (silniki wspierają
 * wartość `'always'` od Intl.NumberFormat v3 — Chrome 106, Safari 15.4, Firefox 116).
 */
const GROUP_ALWAYS = 'always' as unknown as boolean;

/** Minus typograficzny (U+2212) — ma szerokość plusa, więc znaki stoją w pionie. */
const MINUS = '\u2212';

function nf(options: Intl.NumberFormatOptions): Intl.NumberFormat {
  return new Intl.NumberFormat('pl-PL', { useGrouping: GROUP_ALWAYS, ...options });
}

const PLN_FMT = nf({
  style: 'currency',
  currency: 'PLN',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * Format number as PLN currency
 */
export function formatPLN(value: number): string {
  return PLN_FMT.format(value).replace('-', MINUS);
}

/**
 * Format currency by code
 */
export function formatCurrency(value: number, currency: string): string {
  if (currency === 'PLN') return formatPLN(value);
  return nf({ style: 'currency', currency, minimumFractionDigits: 2 })
    .format(value)
    .replace('-', MINUS);
}

/**
 * Kwota do wiersza podsumowań: od 1000 w górę bez groszy („223 095 zł”), niżej
 * dokładnie („584,12 zł”). `signed` dokłada plus przy zysku.
 */
export function formatCurrencyShort(value: number, currency: string, signed = false): string {
  const digits = Math.abs(value) >= 1000 ? 0 : 2;
  return nf({
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    signDisplay: signed ? 'exceptZero' : 'auto',
  })
    .format(value)
    .replace('-', MINUS);
}

/**
 * Format number with Polish locale
 */
export function formatNumber(value: number, decimals = 2): string {
  // Minus typograficzny jak w kwotach i procentach („Beta −0,12”, nie „-0,12”).
  return nf({ minimumFractionDigits: decimals, maximumFractionDigits: decimals })
    .format(value)
    .replace('-', MINUS);
}

/**
 * Skrócona kwota na oś wykresu: „275 tys. zł”, „1,2 mln zł”, „800 zł”.
 * Polskie skróty zamiast „275k PLN”; dla innej waluty zostaje kod („12 tys. USD”).
 */
export function formatAxisAmount(value: number, currency = 'PLN'): string {
  const unit = currency === 'PLN' ? 'zł' : currency;
  const abs = Math.abs(value);
  const sign = value < 0 ? MINUS : '';
  if (abs >= 1_000_000) return `${sign}${formatNumber(abs / 1_000_000, 1)} mln ${unit}`;
  if (abs >= 1_000) return `${sign}${formatNumber(abs / 1_000, 0)} tys. ${unit}`;
  // Ułamek złotówki poniżej zera zaokrągla się do „0” — bez minusa, inaczej oś
  // płaskiego wykresu pokazywała „−0 zł” pod „0 zł”.
  return `${Math.round(abs) === 0 ? '' : sign}${formatNumber(abs, 0)} ${unit}`;
}

const SIGNED_2 = nf({
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  signDisplay: 'exceptZero',
});

/** „+1 234,56" / „−0,98" / „0,00" — liczba ze znakiem, polski przecinek, minus U+2212. */
export function formatSignedNumber(value: number): string {
  return SIGNED_2.format(value).replace('-', MINUS);
}

/**
 * Format percentage: „+41,80%", „−0,98%", „0,00%".
 * Przecinek dziesiętny jak w kwotach — wcześniej `toFixed` dawał kropkę i w jednym
 * wierszu tabeli stały obok siebie dwa systemy zapisu.
 */
export function formatPercent(value: number | null | undefined): string {
  if (value == null || isNaN(value)) return '—';
  return `${formatSignedNumber(value)}%`;
}

const WEIGHT_FMT = nf({ minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Udział / stopa bez znaku: „31,4%". */
export function formatWeight(value: number | null | undefined): string {
  if (value == null || isNaN(value)) return '—';
  return `${WEIGHT_FMT.format(value).replace('-', MINUS)}%`;
}

/**
 * Kwota wyniku rozbita na liczbę ze znakiem i kod waluty — UI wycisza kod
 * (ten sam rytm co `CcyChip` w kolumnie kursu), a liczba niesie kolor.
 * Kod zamiast symbolu: `pl-PL` pisze „€" dla EUR, ale „USD" dla dolara.
 */
export function formatSignedAmount(
  value: number,
  currency: string,
): { number: string; code: string } {
  return { number: formatSignedNumber(value), code: currency.toUpperCase() };
}

/**
 * Format date as DD.MM.YYYY.
 *
 * Czysty string slicing zamiast `new Date()` — `new Date('2024-05-03')` parsuje
 * jako UTC midnight, więc `toLocaleDateString` w strefach na zachód od UTC
 * pokazywało POPRZEDNI dzień. Daty domenowe (data transakcji/dywidendy) są
 * kalendarzowe, nie chwilowe — nie wolno ich przepuszczać przez strefę czasową.
 *
 * Akceptuje 'YYYY-MM-DD' oraz ISO datetime ('YYYY-MM-DDTHH:MM:SS[Z]' /
 * 'YYYY-MM-DD HH:MM:SS'). Nierozpoznany input przechodzi bez zmian.
 */
export function formatDate(dateStr: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})($|[T ])/.exec(dateStr);
  if (!m) return dateStr;
  return `${m[3]}.${m[2]}.${m[1]}`;
}

/**
 * Ile dni kalendarzowych dzieli DZIŚ od `dateStr` (ujemne = przeszłość).
 * Arytmetyka na UTC-północy, świadomie bez lokalnego `new Date()` na obu końcach —
 * inaczej zmiana czasu potrafi zgubić albo dorzucić dobę.
 */
export function daysUntilDate(dateStr: string): number {
  const today = new Date().toISOString().slice(0, 10);
  const target = Date.parse(`${dateStr.slice(0, 10)}T00:00:00Z`);
  const from = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(target)) return Number.NaN;
  return Math.round((target - from) / 86_400_000);
}

/**
 * SQLite CURRENT_TIMESTAMP zapisuje UTC bez oznaczenia strefy
 * ('YYYY-MM-DD HH:MM:SS'). Tu Date round-trip jest CELOWY: normalizujemy do
 * ISO + 'Z' i pokazujemy datę w lokalnej strefie użytkownika (timestamp to
 * moment w czasie, w przeciwieństwie do dat kalendarzowych w formatDate).
 * Nieparsowalny input przechodzi bez zmian.
 */
export function formatTimestampLocal(timestamp: string): string {
  const iso = timestamp.replace(' ', 'T');
  const withZone = /(Z|[+-]\d{2}:\d{2})$/.test(iso) ? iso : `${iso}Z`;
  const d = new Date(withZone);
  if (isNaN(d.getTime())) return timestamp;
  return d.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/**
 * Format quantity — integer if whole, up to 4 decimal places for small
 * fractional values (CFD volumes like 0.035), 2 for larger values.
 */
export function formatQuantity(qty: number): string {
  if (qty % 1 === 0) return qty.toString();
  return qty < 1 ? parseFloat(qty.toFixed(4)).toString() : qty.toFixed(2);
}

/**
 * Procent na osi / w etykiecie wykresu w polskim formacie („90,00%”, „+5,9%”).
 * Wykresy formatowały przez `toFixed`, więc pokazywały kropkę dziesiętną obok
 * przecinków w całej reszcie aplikacji. Bez grupowania tysięcy — oś ma być wąska.
 */
export function formatChartPct(value: number, decimals = 2, signed = false): string {
  const s = new Intl.NumberFormat('pl-PL', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: false,
  })
    .format(value)
    .replace('-', MINUS);
  return `${signed && value >= 0 ? '+' : ''}${s}%`;
}

/**
 * Polska odmiana rzeczownika po liczebniku: 1 pozycja, 2–4 pozycje (ale 12–14
 * pozycji), 5+ pozycji, 22 pozycje. Nagłówki wklejały na sztywno dopełniacz
 * liczby mnogiej, więc przy dwóch pozycjach wychodziło „2 pozycji”.
 */
export function pluralPl(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n);
  if (abs === 1) return one;
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  return mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? few : many;
}

/** Liczba z odmienionym rzeczownikiem: `countPl(2, 'transakcja', 'transakcje', 'transakcji')` → „2 transakcje”. */
export function countPl(n: number, one: string, few: string, many: string): string {
  return `${n} ${pluralPl(n, one, few, many)}`;
}

/** Najczęstsze rzeczowniki liczone w UI — jedno miejsce na formy. */
export const PL_TX = ['transakcja', 'transakcje', 'transakcji'] as const;
export const PL_OPS = ['operacja', 'operacje', 'operacji'] as const;
export const PL_POSITIONS = ['pozycja', 'pozycje', 'pozycji'] as const;
