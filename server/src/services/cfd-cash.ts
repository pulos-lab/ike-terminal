import type { Transaction } from 'shared';
import { roundTo2 } from '../parsers/utils.js';

/**
 * Gotówka z kontraktów CFD.
 *
 * Kontrakt jest zapisany jako para K/S po cenach instrumentu, bez mnożnika kontraktu
 * i kursu waluty, więc różnica obu nóg nie jest jego wynikiem (0,1 lota GOLD z zyskiem
 * 400 PLN daje w parze 1 PLN). Prawdziwy wynik podaje broker w `cfdGrossProfit` i tylko
 * on, pomniejszony o prowizję i punkty swapowe, trafia na rachunek.
 *
 * Zwraca transakcje, w których `total` nogi zamykającej dopełnia nogę otwarcia do wyniku
 * netto. Noga otwarcia zostaje: do zamknięcia równoważy wycenę otwartej pozycji.
 * Transformacja tylko do liczenia gotówki — musi ją wołać KAŻDY tor, który sumuje `total`.
 */
export function settleCfdCash(transactions: Transaction[]): Transaction[] {
  if (!transactions.some(isSettledClose)) return transactions;

  const opened = new Map<string, { quantity: number; total: number }>();
  for (const tx of transactions) {
    if (!tx.cfdPositionId || isSettledClose(tx)) continue;
    const key = `${tx.cfdPositionId}|${tx.side}`;
    const sum = opened.get(key) ?? { quantity: 0, total: 0 };
    opened.set(key, { quantity: sum.quantity + tx.quantity, total: sum.total + tx.total });
  }

  return transactions.map((tx) => {
    if (!isSettledClose(tx)) return tx;
    const open = opened.get(`${tx.cfdPositionId}|${tx.side === 'S' ? 'K' : 'S'}`);
    if (!open || !(open.quantity > 0)) return tx;
    const net = tx.cfdGrossProfit! - tx.commission - (tx.swap ?? 0) - (tx.rollover ?? 0);
    // Pozycja zamykana w częściach: na każdą przypada jej udział w nodze otwarcia.
    const openTotal = open.total * (tx.quantity / open.quantity);
    // Long: K zabrało openTotal, S oddaje openTotal + wynik. Short: odwrotnie.
    return { ...tx, total: roundTo2(tx.side === 'S' ? openTotal + net : openTotal - net) };
  });
}

const isSettledClose = (tx: Transaction) => !!tx.cfdPositionId && tx.cfdGrossProfit !== undefined;
