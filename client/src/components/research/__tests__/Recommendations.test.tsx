import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ResearchCompany } from 'shared';
import { Recommendations } from '../Recommendations';

const item = (broker: string, target: number | null) => ({
  date: '2026-11-29',
  broker,
  rating: 'Trzymaj',
  target,
  priceAtIssue: 90,
});
const show = (recommendations: ResearchCompany['recommendations']) =>
  render(
    <Recommendations
      open
      company={{ price: 100, currency: 'PLN', recommendations } as ResearchCompany}
    />,
  );

describe('Recommendations', () => {
  it('liczy różnicę do dzisiejszego kursu i średnią z podanych cen', () => {
    show({
      source: 'Bankier',
      url: 'https://example.test',
      items: [item('A', 80), item('B', 130), item('C', null)],
    });
    expect(screen.getByText('−20,0%')).toBeInTheDocument();
    expect(screen.getByText('+30,0%')).toBeInTheDocument();
    expect(screen.getByText('105,00 PLN')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Bankier' })).toHaveAttribute(
      'href',
      'https://example.test',
    );
  });

  it('długą listę skraca do ośmiu najnowszych', () => {
    const items = Array.from({ length: 11 }, (_, i) => item(`Firma ${i}`, 100));
    show({ source: 'Yahoo Finance', url: 'https://example.test', items });
    expect(screen.queryByText('Firma 8')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pokaż wszystkie (11)' }));
    expect(screen.getByText('Firma 10')).toBeInTheDocument();
  });

  it('mówi, że rekomendacji nie ma, a poza GPW milczy', () => {
    const { unmount } = show({ source: 'Bankier', url: 'https://example.test', items: [] });
    expect(screen.getByText('Brak rekomendacji z ostatnich 12 miesięcy.')).toBeInTheDocument();
    unmount();
    expect(show(null).container).toBeEmptyDOMElement();
  });
});
