import { render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { QuarterlyResults, ResearchCompany } from 'shared';
import { QuarterCharts } from '../QuarterCharts';

const show = (quarterly: Partial<QuarterlyResults> | null) =>
  render(
    <QuarterCharts
      open
      company={
        {
          reportingCurrency: 'PLN',
          isFinancial: false,
          quarterly: quarterly && { yearEnd: '2025-12-31', restated: false, items, ...quarterly },
        } as ResearchCompany
      }
    />,
  );
const items = ['2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30'].map(
  (end, i) => ({
    end,
    revenue: (100 + i) * 1e6,
    revenueGrowth: i === 4 ? -0.05 : null,
    operatingIncome: -2e6,
    ebitda: null,
    netIncome: 3e6,
  }),
);

it('pokazuje wykresy, na które są dane, i te same liczby w tabeli', () => {
  show({});
  expect(screen.getByText('Przychody, mln PLN')).toBeInTheDocument();
  expect(screen.getByText('EBIT, mln PLN')).toBeInTheDocument();
  expect(screen.getByText('Marża operacyjna (EBIT / przychody)')).toBeInTheDocument();
  expect(screen.getByText('Zysk netto, mln PLN')).toBeInTheDocument();
  expect(screen.queryByText(/^EBITDA/)).toBeNull();
  // Jeden punkt to nie dynamika.
  expect(screen.queryByText('Przychody, zmiana rok do roku')).toBeNull();
  const newest = screen.getByText('III kw. 2026').closest('tr')!;
  expect(
    within(newest)
      .getAllByRole('cell')
      .map((c) => c.textContent),
  ).toEqual(['III kw. 2026', '104\u00a0mln', '−5,0%', '−2,0\u00a0mln', '−1,9%', '3,0\u00a0mln']);
});

it('mówi o przesuniętym roku obrotowym i przeliczonych wynikach', () => {
  show({ yearEnd: '2026-06-30', restated: true });
  expect(screen.getByText(/FY2027 kończy się: cze 2027/)).toBeInTheDocument();
  expect(screen.getByText(/przeliczyła starsze wyniki/)).toBeInTheDocument();
});

it('bez EBIT-u nie ma marży operacyjnej', () => {
  show({ items: items.map((q) => ({ ...q, operatingIncome: null })) });
  expect(screen.queryByText(/^Marża/)).toBeNull();
});

it('mówi, dlaczego kwartału brakuje', () => {
  show({
    items: items.map((q, i) =>
      i === 1 ? { ...q, revenue: null, operatingIncome: null, ebitda: null } : q,
    ),
  });
  expect(screen.getByText(/^IV kw\. 2025: bez przychodów/)).toBeInTheDocument();
});

it('bez kwartałów milczy', () => {
  expect(show(null).container).toBeEmptyDOMElement();
});
