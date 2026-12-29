import { beforeEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PortfolioSelector } from '../PortfolioSelector';

const switchPortfolio = vi.fn();

vi.mock('@/lib/portfolio-context', () => ({
  usePortfolio: () => ({
    portfolios: [
      { id: 'a', name: 'IKE' },
      { id: 'b', name: 'Konto główne' },
    ],
    activeId: 'a',
    activeName: 'IKE',
    activeSettings: { isIKE: true },
    switchPortfolio,
  }),
}));
vi.mock('@/lib/api-client', () => ({
  api: { getDeposits: () => Promise.resolve({ deposits: [] }) },
}));

function openMenu() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PortfolioSelector />
    </QueryClientProvider>,
  );
  fireEvent.keyDown(screen.getByRole('button', { name: 'Portfel: IKE' }), { key: 'Enter' });
}

describe('menu portfela', () => {
  beforeEach(() => switchPortfolio.mockClear());

  it('zaznacza aktywny portfel i przełącza na wybrany', () => {
    openMenu();
    expect(screen.getByRole('menuitemradio', { name: 'IKE' }).ariaChecked).toBe('true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Konto główne' }));
    expect(switchPortfolio).toHaveBeenCalledExactlyOnceWith('b');
  });

  it('klik w aktywny portfel niczego nie przeładowuje', () => {
    openMenu();
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'IKE' }));
    expect(switchPortfolio).not.toHaveBeenCalled();
  });

  it('ustawienia mówią, którego portfela dotyczą, i otwierają okno z jego nazwą', () => {
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ustawienia: IKE' }));
    expect(screen.getByRole('dialog', { name: 'Ustawienia portfela' })).toBeTruthy();
    expect(screen.getByDisplayValue('IKE')).toBeTruthy();
  });

  it('nowy portfel otwiera okno tworzenia', () => {
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Nowy portfel' }));
    expect(screen.getByRole('dialog', { name: 'Nowy portfel' })).toBeTruthy();
  });

  it('po zamknięciu okna fokus wraca na nazwę portfela', async () => {
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ustawienia: IKE' }));
    fireEvent.click(screen.getByRole('button', { name: 'Anuluj' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Portfel: IKE' })),
    );
  });
});
