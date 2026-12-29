import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SortableTableHead } from '../sortable-table-head';
import { Table, TableHead, TableHeader, TableRow } from '../table';
import { CcyChip } from '../ccy-chip';

/** Nagłówki zwykłe i sortowalne mają wyglądać tak samo; waluta to tekst, nie plakietka. */
describe('jednolite tabele', () => {
  it('nagłówki bez wersalików, w jednym rozmiarze', () => {
    const { container } = render(
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Nazwa</TableHead>
            <SortableTableHead label="Kwota" active={false} dir="asc" onToggle={() => {}} />
          </TableRow>
        </TableHeader>
      </Table>,
    );
    expect(container.querySelector('[class*="uppercase"]')).toBeNull();
    for (const th of screen.getAllByRole('columnheader')) expect(th.className).toContain('text-xs');
  });

  it('waluta bez tła', () => {
    render(<CcyChip ccy="USD" />);
    expect(screen.getByText('USD').className).not.toContain('bg-');
  });
});
