import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { ResearchCompany } from 'shared';
import { BrokerForecast } from '../BrokerForecast';

const show = (brokerForecast: ResearchCompany['brokerForecast']) =>
  render(
    <BrokerForecast
      open
      company={{ reportingCurrency: 'PLN', brokerForecast } as ResearchCompany}
    />,
  );

it('pokazuje, czyja i z kiedy jest prognoza, ze zmianą rok do roku', () => {
  show({
    broker: 'DM A',
    date: '2026-11-30',
    url: 'https://example.test/raport.pdf',
    years: [
      { end: '2026-12-31', revenue: 100e6, netIncome: -5e6 },
      { end: '2027-12-31', revenue: 120e6, netIncome: 8e6 },
    ],
  });
  expect(screen.getByText('Prognozy: DM A, 30.11.2026')).toBeInTheDocument();
  expect(screen.getByText('+20,0%')).toBeInTheDocument();
  // Po stracie procent nic by nie znaczył.
  expect(screen.getAllByText(/%$/)).toHaveLength(1);
  expect(screen.getByRole('link', { name: 'Pełny raport (PDF)' })).toHaveAttribute(
    'href',
    'https://example.test/raport.pdf',
  );
});

it('bez raportu milczy', () => {
  expect(show(null).container).toBeEmptyDOMElement();
});
