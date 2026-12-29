import { beforeEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { BottomTabBar } from '../BottomTabBar';
import { APP_NAV_ITEMS, moduleOf } from '../nav-items';

// W środowisku testowym `localStorage` bywa atrapą Node'a bez metod (jak w use-theme.test.ts).
const stored = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => stored.set(key, value),
});

/**
 * Menu boczne i dolny pasek na telefonie miały osobne listy i rozjechały się
 * („Transakcje” vs „Trades”). Teraz obie biorą APP_NAV_ITEMS.
 */
describe('nawigacja aplikacji', () => {
  beforeEach(() => stored.clear());

  it('dolny pasek pokazuje te same panele co menu boczne, po polsku', () => {
    render(
      <MemoryRouter initialEntries={['/app']}>
        <BottomTabBar />
      </MemoryRouter>,
    );
    const moduleSwitch = screen.getByRole('group', { name: 'Moduł' });
    const links = screen.getAllByRole('link').filter((a) => !moduleSwitch.contains(a));
    expect(links.map((a) => a.getAttribute('href'))).toEqual(APP_NAV_ITEMS.map((i) => i.to));
    expect(screen.getByText('Transakcje')).toBeTruthy();
    expect(screen.queryByText('Trades')).toBeNull();
  });

  it('skrót tylko tam, gdzie pełna nazwa nie mieści się w zakładce', () => {
    expect(APP_NAV_ITEMS.filter((i) => i.shortLabel).map((i) => i.label)).toEqual([
      'Korekty i koszty',
    ]);
  });

  it('przełącznik zmienia zakładki i wraca do ostatniego okna modułu', () => {
    render(
      <MemoryRouter initialEntries={['/app/dividends']}>
        <BottomTabBar />
      </MemoryRouter>,
    );
    const moduleLink = (name: string) =>
      within(screen.getByRole('group', { name: 'Moduł' })).getByRole('link', { name });
    fireEvent.click(moduleLink('Research'));
    expect(screen.getByText('Watchlista')).toBeTruthy();
    expect(screen.queryByText('Transakcje')).toBeNull();
    expect(moduleLink('Portfele').getAttribute('href')).toBe('/app/dividends');
  });

  it('wycena konkretnej spółki podświetla i zapamiętuje zakładkę Wycena, nie Watchlistę', () => {
    render(
      <MemoryRouter initialEntries={['/app/research/valuation/NVDA']}>
        <BottomTabBar />
      </MemoryRouter>,
    );
    const current = screen.getAllByRole('link', { current: 'page' }).map((a) => a.textContent);
    expect(current).toEqual(['Wycena']);
    expect(JSON.parse(stored.get('module-last-path')!)).toEqual({
      research: '/app/research/valuation',
    });
  });

  it('moduł poznaje po całym członie adresu', () => {
    expect(moduleOf('/app/research').id).toBe('research');
    expect(moduleOf('/app/research/NVDA').id).toBe('research');
    expect(moduleOf('/app/researching').id).toBe('portfolio');
    expect(moduleOf('/app').id).toBe('portfolio');
  });
});
