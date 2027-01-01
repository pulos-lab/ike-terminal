import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { CompanyReportLink } from '../CompanyReportLink';

it('prowadzi do raportu z końcem okresu, a bez niego do listy komunikatów', () => {
  const site = { site: 'Serwis', url: 'https://example.test/raport' };
  const { rerender, container } = render(
    <CompanyReportLink report={{ ...site, end: '2026-09-30' }} />,
  );
  expect(
    screen.getByRole('link', { name: 'Ostatni raport spółki, za okres do 30.09.2026' }),
  ).toHaveAttribute('href', site.url);
  rerender(<CompanyReportLink report={{ ...site, end: null }} />);
  expect(screen.getByRole('link', { name: 'Komunikaty i raporty spółki' })).toBeInTheDocument();
  expect(container).toHaveTextContent('(Serwis)');
  rerender(<CompanyReportLink report={null} />);
  expect(container).toBeEmptyDOMElement();
});
