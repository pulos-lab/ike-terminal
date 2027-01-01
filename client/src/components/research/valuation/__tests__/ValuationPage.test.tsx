import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ValuationResponse } from 'shared';
import { api } from '@/lib/api-client';
import * as demo from '@/lib/demo';
import { ValuationPage } from '../ValuationPage';

// W środowisku testowym `localStorage` bywa atrapą Node'a bez metod (jak w use-theme.test.ts).
const stored = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => stored.set(key, value),
});

const response = (over: Partial<ValuationResponse> = {}): ValuationResponse => ({
  symbol: 'AAA',
  name: 'Alfa',
  findings: [{ level: 'warn', message: 'Mało analityków.' }],
  sources: [{ what: 'Kurs', from: 'Yahoo Finance' }],
  companyReport: null,
  saved: null,
  loading: false,
  quoteRefreshAt: '2027-01-01T00:00:00Z',
  sheet: {
    currency: 'USD',
    priceCurrency: 'USD',
    priceDate: '2026-12-28',
    firstYearEnd: '2026-12-31',
    yearsToFirstYearEnd: 0,
    lastRevenue: 100e6,
    known: { price: 10, shares: 10e6, taxRate: 0.2, netCash: 0 },
    suggested: {
      growth1: [0, 0, 0],
      growth2: [0, 0, 0],
      growth3: [0, 0, 0],
      margin1: [0.1, 0.125, 0.15],
      margin2: [0.1, 0.125, 0.15],
      margin3: [0.1, 0.125, 0.15],
      margin: [0.1, 0.125, 0.15],
      laterGrowth: [0, 0, 0],
      exitPe: [10, 20, 30],
      cashYield: [0, 0, 0],
      years: 1,
    },
    history: [{ end: '2025-12-31', revenue: 100e6, growth: null, operatingMargin: 0.1 }],
    ttm: null,
    forecasts: {
      revenue: [],
      eps: [],
      epsThirdYear: null,
      revenueThirdYear: null,
      broker: null,
      priceTarget: null,
      brokerTarget: null,
    },
    hints: {
      analystMargins: [0.125, 0.13],
      marginRange: [0.1, 0.1],
      salesGrowth: null,
      dilution: null,
      cashYield: null,
      openEnded: false,
      replacedTaxRate: null,
      isFinancial: false,
    },
  },
  ...over,
});

const renderPage = (path = '/app/research/valuation/AAA') =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/app/research/valuation" element={<ValuationPage />} />
          <Route path="/app/research/valuation/:symbol" element={<ValuationPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
const field = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name });
const baseReturn = () =>
  within(screen.getByRole('region', { name: 'Zwrot roczny' })).getByText('Bazowy')
    .nextElementSibling!.textContent;
const type = (name: string, value: string) => {
  fireEvent.focus(field(name));
  fireEvent.change(field(name), { target: { value } });
};

let save: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.restoreAllMocks();
  stored.clear();
  vi.spyOn(demo, 'isDemoMode').mockReturnValue(false);
  vi.spyOn(api, 'getWatchlist').mockResolvedValue({
    items: [{ symbol: 'AAA', name: 'Alfa', owned: true, watched: false }],
    limit: 50,
    incomplete: false,
  });
  vi.spyOn(api, 'getValuation').mockResolvedValue(response());
  save = vi.spyOn(api, 'saveValuation').mockResolvedValue({ success: true });
});
afterEach(cleanup);

describe('ValuationPage', () => {
  it('bez symbolu w adresie otwiera pierwszą spółkę z listy', async () => {
    renderPage('/app/research/valuation');
    // 100 mln × 12,5% × 0,8 × P/E 20 = 200 mln wobec 100 mln kapitalizacji.
    expect(await screen.findByText('Mało analityków.')).toBeTruthy();
    expect(baseReturn()).toBe('100,0%');
  });

  it('przelicza przy pisaniu, a po chwili zapisuje tylko zmienione pole', async () => {
    renderPage();
    await screen.findByText('Mało analityków.');
    type('P/E na koniec, bazowy', '15,25');
    expect(baseReturn()).toBe('52,5%');
    expect(save).not.toHaveBeenCalled();
    fireEvent.blur(field('P/E na koniec, bazowy'));
    expect(field('P/E na koniec, bazowy').value).toBe('15,25');
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(save).toHaveBeenCalledWith('AAA', {
      firstYearEnd: '2026-12-31',
      values: { 'exitPe.1': 15.25 },
    });
  });

  it('wyjście z ekranu nie gubi świeżej zmiany', async () => {
    const { unmount } = renderPage();
    await screen.findByText('Mało analityków.');
    type('Ile lat', '3');
    unmount();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][1]).toMatchObject({ values: { years: 3 } });
  });

  it('nieczytelny wpis oznacza pole i nie psuje wyniku', async () => {
    renderPage();
    await screen.findByText('Mało analityków.');
    type('Ile lat', '-');
    expect(field('Ile lat').getAttribute('aria-invalid')).toBe('true');
    type('Ile lat', '99');
    expect(field('Ile lat').getAttribute('aria-invalid')).toBe('true');
    expect(baseReturn()).toBe('100,0%');
    fireEvent.blur(field('Ile lat'));
    expect(field('Ile lat').value).toBe('1');
  });

  it('puste założenie zostaje puste, puste pole z danych wraca do danych', async () => {
    renderPage();
    await screen.findByText('Mało analityków.');
    type('Kurs', '20');
    expect(baseReturn()).toBe('0,0%');
    type('Kurs', '');
    fireEvent.blur(field('Kurs'));
    expect(field('Kurs').value).toBe('10,00');
    fireEvent.click(screen.getByRole('button', { name: 'Wyczyść żółte' }));
    expect(field('P/E na koniec, pesymistyczny').value).toBe('');
    expect(baseReturn()).toBe('—');
    fireEvent.click(screen.getByRole('button', { name: 'Wstaw propozycje' }));
    expect(baseReturn()).toBe('100,0%');
  });

  it('strata na start liczy się dalej, a strata na koniec daje powód zamiast ceny', async () => {
    renderPage();
    await screen.findByText('Mało analityków.');
    type('Marża operacyjna 2026, bazowy', '-10');
    expect(field('Marża operacyjna 2028, bazowy').value).toBe('−10,0');
    expect(baseReturn()).toBe('—');
    expect(screen.getByText('strata')).toBeTruthy();
    expect(screen.getByText(/Wpisz dodatnią marżę na koniec/)).toBeTruthy();
    type('Marża operacyjna na koniec, bazowy', '12,5');
    expect(baseReturn()).toBe('100,0%');
    expect(screen.queryByText('strata')).toBeNull();
  });

  it('Enter przechodzi do następnego pola', async () => {
    renderPage();
    await screen.findByText('Mało analityków.');
    field('P/E na koniec, pesymistyczny').focus();
    fireEvent.keyDown(field('P/E na koniec, pesymistyczny'), { key: 'Enter' });
    expect(document.activeElement).toBe(field('Wolna gotówka rocznie, pesymistyczny'));
    // Także między tabelami.
    field('Marża operacyjna na koniec, optymistyczny').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(document.activeElement).toBe(field('P/E na koniec, pesymistyczny'));
  });

  it('przy średniej analityków dymek podaje zakres, liczbę osób i źródło', async () => {
    const base = response();
    const row = { end: '2026-12-31', growth: [0.1, 0.2, 0.3] as [number, number, number] };
    base.sheet!.forecasts.revenue = [
      { ...row, values: [110e6, 120e6, 130e6], analysts: 12, broker: null },
    ];
    base.sheet!.forecasts.epsThirdYear = {
      ...row,
      end: '2028-12-31',
      values: [2, 2, 2],
      analysts: 1,
      from: 'nasdaq',
    };
    vi.spyOn(api, 'getValuation').mockResolvedValue(base);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '120, szczegóły prognozy na 2026' }));
    const hint = screen.getByText('Prognozy 12 analityków').parentElement!;
    expect(hint.textContent).toContain('Najniższa110');
    expect(hint.textContent).toContain('Najwyższa130');
    expect(hint.textContent).toContain('Yahoo Finance');
    fireEvent.click(screen.getByRole('button', { name: '2,00, szczegóły prognozy na 2028' }));
    const single = screen.getByText('Jedna prognoza').parentElement!;
    expect(single.textContent).toContain('Nasdaq');
    expect(single.textContent).not.toContain('Najniższa');
  });

  it('strzałka przywraca jedno pole, a pozostałe zmiany zostają', async () => {
    renderPage();
    await screen.findByText('Mało analityków.');
    expect(screen.queryByRole('button', { name: /Przywróć/ })).toBeNull();
    type('P/E na koniec, bazowy', '10');
    fireEvent.blur(field('P/E na koniec, bazowy'));
    type('Kurs', '20');
    fireEvent.blur(field('Kurs'));
    fireEvent.click(
      screen.getByRole('button', { name: 'P/E na koniec, bazowy: Przywróć propozycję: 20,0' }),
    );
    expect(field('P/E na koniec, bazowy').value).toBe('20,0');
    expect(field('Kurs').value).toBe('20,00');
    expect(screen.getByRole('button', { name: 'Kurs: Przywróć dane: 10,00' })).toBeTruthy();
  });

  it('przy cenie docelowej domów maklerskich dymek wymienia, kto co zalecił', async () => {
    const base = response();
    const [a, b] = [
      { broker: 'Dom A', date: '2026-11-26', rating: 'Sprzedaj', target: 80, priceAtIssue: 110.08 },
      { broker: 'Dom B', date: '2026-07-30', rating: 'Kupuj', target: 120, priceAtIssue: null },
    ];
    base.sheet!.forecasts.brokerTarget = {
      values: [80, 100, 120],
      brokers: 2,
      latest: a.date,
      items: [a, b],
    };
    vi.spyOn(api, 'getValuation').mockResolvedValue(base);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '100,00, lista rekomendacji' }));
    const rows = within(screen.getByText('Dom maklerski').closest('table')!).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(rows[1].textContent).toContain('przy kursie 110,08');
    expect(rows[1].textContent).toContain('Sprzedaj80,00');
    expect(rows[2].textContent).toContain('Kupuj120,00');
  });

  it('w demo liczy, ale nie zapisuje', async () => {
    vi.spyOn(demo, 'isDemoMode').mockReturnValue(true);
    const { unmount } = renderPage();
    await screen.findByText('W demo zmiany nie są zapisywane');
    type('P/E na koniec, bazowy', '10');
    expect(baseReturn()).toBe('0,0%');
    unmount();
    expect(save).not.toHaveBeenCalled();
  });

  it('nie ogłasza blokady, dopóki brakuje części źródeł', async () => {
    const get = vi.spyOn(api, 'getValuation').mockResolvedValue(
      response({
        sheet: null,
        loading: true,
        findings: [{ level: 'block', message: 'Tylko jedno źródło.' }],
      }),
    );
    renderPage();
    await waitFor(() => expect(get).toHaveBeenCalled());
    await waitFor(() => expect(localStorage.getItem('valuation-last')).toContain('AAA'));
    expect(screen.queryByText('Tylko jedno źródło.')).toBeNull();
  });

  it('zablokowana spółka pokazuje powód zamiast wyniku', async () => {
    vi.spyOn(api, 'getValuation').mockResolvedValue(
      response({ sheet: null, findings: [{ level: 'block', message: 'Źródła się różnią.' }] }),
    );
    renderPage();
    expect(await screen.findByText('Źródła się różnią.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
