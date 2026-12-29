import type { PublicPositionsResponse } from 'shared';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { PLBadge } from '@/components/ui/pl-badge';
import { CcyChip } from '@/components/ui/ccy-chip';
import { CategoryBadge } from '@/components/ui/category-badge';
import { formatCurrency, formatNumber, formatQuantity, formatWeight } from '@/lib/formatters';
import { SignedAmount } from '@/components/ui/signed-amount';
import { TickerLabel } from '@/components/ui/ticker-label';

/**
 * Tabela otwartych pozycji w widoku publicznym — lekka wersja PortfolioPage,
 * bez owner-only afordancji (kolumny konfigurowane, alerty splitów, edycja).
 * Kolumny kwotowe renderowane tylko gdy payload je zawiera (showAmounts).
 */
export function PublicPositionsTable({
  data,
  showAmounts,
}: {
  data: PublicPositionsResponse;
  showAmounts: boolean;
}) {
  const { positions, cashPositions, baseCurrency } = data;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold">Otwarte pozycje</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Ticker</TableHead>
                {/* Na telefonie nazwa idzie pod ticker, a ilość, kurs i zmiana dnia
                    znikają — inaczej wynik i udział wypadały poza ekran. */}
                <TableHead className="hidden max-w-[200px] sm:table-cell">Nazwa</TableHead>
                {showAmounts && (
                  <TableHead className="hidden text-right sm:table-cell">Ilość</TableHead>
                )}
                <TableHead className="hidden text-right sm:table-cell">Kurs</TableHead>
                {showAmounts && <TableHead className="text-right">Wartość</TableHead>}
                <TableHead className="hidden text-right sm:table-cell">Dziś</TableHead>
                {showAmounts && <TableHead className="text-right">Wynik</TableHead>}
                <TableHead className="text-right">{showAmounts ? 'Wynik %' : 'Wynik'}</TableHead>
                <TableHead className="text-right">Udział</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {positions.map((pos) => (
                <TableRow key={pos.isin}>
                  <TableCell className="font-medium whitespace-nowrap">
                    <TickerLabel ticker={pos.ticker} />
                    <CategoryBadge category={pos.category} />
                    <div
                      className="max-w-[6.5rem] truncate text-xs font-normal text-muted-foreground sm:hidden"
                      title={pos.paperName}
                    >
                      {pos.paperName}
                    </div>
                  </TableCell>
                  <TableCell
                    className="hidden max-w-[200px] truncate text-muted-foreground sm:table-cell"
                    title={pos.paperName}
                  >
                    {pos.paperName}
                  </TableCell>
                  {showAmounts && (
                    <TableCell className="hidden text-right tabular-nums sm:table-cell">
                      {pos.shares != null ? formatQuantity(pos.shares) : '—'}
                    </TableCell>
                  )}
                  <TableCell className="hidden text-right tabular-nums whitespace-nowrap sm:table-cell">
                    {pos.currentPrice != null ? formatNumber(pos.currentPrice) : '—'}{' '}
                    <CcyChip ccy={pos.currency} />
                  </TableCell>
                  {showAmounts && (
                    <TableCell className="text-right tabular-nums whitespace-nowrap">
                      {pos.currentValuePln != null
                        ? formatCurrency(pos.currentValuePln, baseCurrency)
                        : '—'}
                    </TableCell>
                  )}
                  <TableCell className="hidden text-right sm:table-cell">
                    {pos.dailyChangePct != null ? <PLBadge value={pos.dailyChangePct} /> : '—'}
                  </TableCell>
                  {showAmounts && (
                    <TableCell className="text-right font-medium">
                      {pos.profitLoss != null ? (
                        <SignedAmount value={pos.profitLoss} currency={pos.currency} />
                      ) : (
                        '—'
                      )}
                    </TableCell>
                  )}
                  <TableCell className="text-right">
                    <PLBadge value={pos.profitLossPct} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {formatWeight(pos.weight)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>

        {cashPositions.length > 0 && (
          <div className="mt-6">
            <p className="mb-1 text-sm font-medium text-muted-foreground">Wolna gotówka</p>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Waluta</TableHead>
                  {showAmounts && <TableHead className="text-right">Saldo</TableHead>}
                  <TableHead className="text-right">Udział w portfelu</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {cashPositions.map((cp) => (
                  <TableRow key={cp.currency}>
                    <TableCell>
                      <CcyChip ccy={cp.currency} className="text-sm font-medium text-foreground" />
                    </TableCell>
                    {showAmounts && (
                      <TableCell className="text-right tabular-nums">
                        {cp.balance != null ? formatCurrency(cp.balance, cp.currency) : '—'}
                      </TableCell>
                    )}
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {formatWeight(cp.weight)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
