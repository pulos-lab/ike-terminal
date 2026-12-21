import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { BottomTabBar } from '../BottomTabBar';
import { APP_NAV_ITEMS } from '../nav-items';

/**
 * Menu boczne i dolny pasek na telefonie miały osobne listy i rozjechały się
 * („Transakcje” vs „Trades”). Teraz obie biorą APP_NAV_ITEMS.
 */
describe('nawigacja aplikacji', () => {
  it('dolny pasek pokazuje te same panele co menu boczne, po polsku', () => {
    render(
      <MemoryRouter initialEntries={['/app']}>
        <BottomTabBar />
      </MemoryRouter>,
    );
    const links = screen.getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual(APP_NAV_ITEMS.map((i) => i.to));
    expect(screen.getByText('Transakcje')).toBeTruthy();
    expect(screen.queryByText('Trades')).toBeNull();
  });

  it('skrót tylko tam, gdzie pełna nazwa nie mieści się w zakładce', () => {
    expect(APP_NAV_ITEMS.filter((i) => i.shortLabel).map((i) => i.label)).toEqual([
      'Korekty i koszty',
    ]);
  });
});
