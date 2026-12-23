import type { Position, ResultFxScope } from 'shared';

/**
 * Wspólny opis dla zestawu pozycji: czy ich wynik zawiera wpływ walut.
 *
 * `null` = nie ma czego tłumaczyć (wszystko w walucie, w której pokazujemy wynik) —
 * wtedy dymka nie pokazujemy wcale.
 */
export function summarizeResultFx(
  positions: ReadonlyArray<Pick<Position, 'currency' | 'resultFx'>>,
  baseCurrency = 'PLN',
): ResultFxScope | null {
  const base = baseCurrency.toUpperCase();
  const scopes = new Set<ResultFxScope>();
  for (const p of positions) {
    if (p.resultFx && p.currency.toUpperCase() !== base) scopes.add(p.resultFx);
  }
  if (scopes.size === 0) return null;
  return scopes.size === 1 ? [...scopes][0] : 'mixed';
}
