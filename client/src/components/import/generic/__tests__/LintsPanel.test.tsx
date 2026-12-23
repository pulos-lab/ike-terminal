import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ProfileLint } from 'shared';
import { LintsPanel } from '../LintsPanel';

describe('LintsPanel', () => {
  it('nic nie renderuje bez lintów', () => {
    const { container } = render(<LintsPanel lints={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('pokazuje ostrzeżenie i nagłówek „Do sprawdzenia"', () => {
    const lints: ProfileLint[] = [
      {
        code: 'payment-currency-assumed',
        severity: 'warning',
        message: 'Waluta rozliczenia przyjęta z instrumentu.',
      },
    ];
    render(<LintsPanel lints={lints} />);
    expect(screen.getByText('Do sprawdzenia (1)')).toBeInTheDocument();
    expect(screen.getByText(/Waluta rozliczenia przyjęta/)).toBeInTheDocument();
  });

  it('przy samych info pokazuje „Warto wiedzieć"', () => {
    const lints: ProfileLint[] = [
      { code: 'needs-name-resolution', severity: 'info', message: 'Brak ISIN — rozpoznanie po nazwie.' },
    ];
    render(<LintsPanel lints={lints} />);
    expect(screen.getByText('Warto wiedzieć')).toBeInTheDocument();
  });

  it('ostrzeżenia przed uwagami, pierwsze zdanie wyróżnione; „np." go nie kończy', () => {
    const lints: ProfileLint[] = [
      { code: 'needs-name-resolution', severity: 'info', message: 'Plik nie ma kodów ISIN.' },
      {
        code: 'payment-currency-assumed',
        severity: 'warning',
        message: 'Kupujesz np. akcje w USD. Wynik wyjdzie błędnie.',
      },
    ];
    render(<LintsPanel lints={lints} />);
    const items = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual([
      'Kupujesz np. akcje w USD. Wynik wyjdzie błędnie.',
      'Plik nie ma kodów ISIN.',
    ]);
    expect(screen.getByText('Kupujesz np. akcje w USD.')).toHaveClass('font-medium');
  });

  it('dokleja etykietę arkusza', () => {
    const lints: ProfileLint[] = [
      { code: 'ticker-via-regex', severity: 'warning', message: 'Ticker z regexa.', sheet: 'Dywidendy' },
    ];
    render(<LintsPanel lints={lints} />);
    expect(screen.getByText(/\[Dywidendy\]/)).toBeInTheDocument();
  });
});
