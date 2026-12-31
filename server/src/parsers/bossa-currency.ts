import type { LayoutReport } from 'shared';
import { isValidIsin } from 'shared';
import { markCritical } from './layout-guard.js';

/**
 * Eksport Bossy bywa bez kolumny „waluta" (konto IKZE, grudzień 2026). Przyjmujemy wtedy
 * PLN, ale tylko gdy nic w pliku nie wskazuje na obcą walutę — inaczej zakup w USD
 * zapisałby się jako złotowy.
 */

/**
 * Skrót z GPW, NewConnect lub Catalyst: „KERNEL", „HUUUGE-C", „RBIFS311B". Papiery z giełd
 * zagranicznych Bossa zapisuje pełną nazwą („Reddit, Inc.", „Crocs").
 */
const GPW_NAME = /^[A-Z0-9]{2,12}(-[A-Z]+)*(_IPO)?$/;
const FOREIGN_CURRENCY = /\b(USD|EUR|GBP|CHF|CAD|AUD|JPY|NOK|SEK|DKK|CZK|HUF)\b|Wymiana waluty/i;
/** Kod rynku w opłacie („Opłata za transakcję (XNYS)") inny niż GPW i NewConnect. */
const FOREIGN_MARKET = /\(X(?!WAR|NCO)[A-Z0-9]{3}\)/;

/** Zagraniczny ISIN nie wystarcza: Kernel czy Pepco są notowane na GPW w złotych. */
const isForeignPaper = (name: string, isin: string): boolean =>
  !!isin && !isin.startsWith('PL') && !GPW_NAME.test(name);

/**
 * Transakcje Bossa eksportuje osobno dla każdej waluty, więc jeden polski papier dowodzi, że
 * cały plik jest złotowy, razem z Netfliksem kupionym za złotówki. Dowodem jest tylko polski
 * ISIN: sam skrót nazwy to za słaba podstawa, by przyjąć PLN dla pozostałych wierszy.
 */
export function hasForeignPapersOnly(rows: string[][], paperCol: number, isinCol: number): boolean {
  const papers = rows.map((r) => [r[paperCol]?.trim() ?? '', r[isinCol]?.trim() ?? '']);
  return (
    papers.some(([name, isin]) => isForeignPaper(name, isin)) &&
    !papers.some(([, isin]) => isin.startsWith('PL'))
  );
}

/** ISIN-u szukamy tylko w szczegółach: w tytule jego kształt mają certyfikaty (INTLW2012104). */
export const isForeignOperation = (title = '', details = ''): boolean =>
  [FOREIGN_CURRENCY, FOREIGN_MARKET].some((re) => re.test(`${title} ${details}`)) ||
  details.split(/\s+/).some((word) => isValidIsin(word) && !word.startsWith('PL'));

/**
 * Zatrzymuje import pliku bez kolumny „waluta", jeśli kwoty mogą nie być w PLN.
 * `mayBeForeign` liczyć ze wszystkich wierszy pliku, także pominiętych przez parser.
 */
export function guardMissingCurrency(
  layout: LayoutReport,
  col: Record<string, number>,
  rows: string[][],
  mayBeForeign: boolean,
): void {
  // Brak waluty RAZEM z nową kolumną zatrzymał już strażnik układu (rola `expected`).
  if (col.currency >= 0 || layout.missing.includes('waluta')) return;

  const read = new Set(Object.values(col));
  // Kody walut mogły zostać w pliku bez nagłówka; kolumny bez liczb strażnik nie zgłasza.
  const hasUnnamed = rows.some((r) => r.some((cell, i) => !read.has(i) && cell.trim() !== ''));
  if (!hasUnnamed && !mayBeForeign) return;

  layout.missing.push('waluta');
  markCritical(
    layout,
    hasUnnamed
      ? 'nie ma kolumny „waluta", a w pliku są dane w kolumnie bez nazwy.'
      : 'nie ma kolumny „waluta", a w pliku są same zagraniczne papiery lub operacje w ' +
          'obcej walucie, więc nie wiadomo, w jakiej walucie są kwoty.',
  );
}

/** Ostrzeżenie o przyjętej walucie: inne dla braku całej kolumny, inne dla pustych komórek. */
export function assumedPlnWarning(count: number, what: string, hasColumn: boolean): string {
  return hasColumn
    ? `Bossa: ${count} ${what} bez podanej waluty — przyjęto PLN. Sprawdź je w historii.`
    : `Bossa: plik nie ma kolumny „waluta" — dla ${count} ${what} przyjęto PLN.`;
}
