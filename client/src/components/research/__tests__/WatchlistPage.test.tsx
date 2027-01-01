import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ResearchCompany } from 'shared';
import { api, ApiError } from '@/lib/api-client';
import { WatchlistPage } from '../WatchlistPage';

vi.mock('@/components/shared/PriceMarkerChart', () => ({
  PriceMarkerChart: ({ ariaLabel }: { ariaLabel: string }) => <div>{ariaLabel}</div>,
}));

const toast = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast }));

// W środowisku testowym `localStorage` bywa atrapą Node'a bez metod (jak w use-theme.test.ts).
const stored = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => stored.set(key, value),
});

const company = (
  symbol: string,
  name: string,
  over: { pe?: ResearchCompany['valuation']['pe']; forwardPe?: number | null; loss?: boolean } = {},
): ResearchCompany => ({
  symbol,
  name,
  priceCurrency: 'USD',
  currency: 'USD',
  reportingCurrency: 'USD',
  price: 100,
  priceDate: '2026-12-28',
  isFinancial: false,
  valuation: {
    marketCap: 3.4e12,
    enterpriseValue: 3.3e12,
    pe: over.pe ?? { value: 20 },
    forwardPe: over.forwardPe === undefined ? 15 : over.forwardPe,
    peg: 1,
    ps: 5,
    pb: 4,
    pFcf: 30,
    evEbitda: 18,
    evSales: 5,
  },
  results: {
    sales: 1e9,
    salesPeriod: 'TTM',
    netIncome: over.loss ? -1e8 : 1e8,
    eps: 5,
    epsNextQuarter: 1.4,
    epsGrowthThisYear: 0.2,
    epsGrowthNextYear: 0.1,
    salesGrowthQuarter: { value: 0.25 },
    epsGrowthQuarter: 0.3,
    salesGrowth3Y: 0.15,
    epsSurprise: 0.02,
    nextEarnings: null,
  },
  profitability: {
    grossMargin: 0.5,
    operatingMargin: 0.3,
    profitMargin: 0.2,
    roe: 0.4,
    currentRatio: 2,
    quickRatio: 1.5,
    debtToEquity: 0.1,
  },
  shares: {
    dividend: null,
    dividendTtm: null,
    exDate: null,
    payout: null,
    outstanding: 1e9,
    float: 9e8,
    insiders: 0.04,
    institutions: 0.7,
    shortFloat: null,
    shortRatio: null,
  },
  trading: {
    high52: 120,
    low52: 80,
    sma20: 0.01,
    sma50: 0.02,
    sma200: 0.1,
    rsi14: 55,
    atr14: 2,
    volatilityWeek: 0.02,
    volatilityMonth: 0.03,
    beta: 1.1,
    averageVolume: 1e7,
  },
  spark: [90, 100],
  recommendations: null,
  quarterly: null,
  brokerForecast: null,
  companyReport: null,
  notes: [],
  loading: false,
  sources: [{ what: 'Liczba akcji', from: 'SEC, na 23.10.2026' }],
  quoteRefreshAt: '2027-01-01T00:00:00Z',
});

const companies: Record<string, ResearchCompany> = {
  AAA: company('AAA', 'Alfa', { forwardPe: 30 }),
  BBB: company('BBB', 'Beta', { forwardPe: null, loss: true, pe: { value: null } }),
  CCC: company('CCC', 'Gamma', { forwardPe: 10, pe: { value: 50, range: [42.8, 96.5] } }),
};

const renderPage = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <WatchlistPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
const names = () =>
  screen.getAllByRole('button', { expanded: false }).flatMap((b) => {
    const match = /Alfa|Beta|Gamma/.exec(b.textContent ?? '');
    return match ? [match[0]] : [];
  });

beforeEach(() => {
  vi.restoreAllMocks();
  toast.mockClear();
  stored.clear();
  vi.spyOn(api, 'getWatchlist').mockResolvedValue({
    items: [
      { symbol: 'AAA', name: 'Alfa', owned: true, watched: false },
      { symbol: 'BBB', name: 'Beta', owned: false, watched: true },
      { symbol: 'CCC', name: 'Gamma', owned: true, watched: false },
    ],
    limit: 50,
    incomplete: false,
  });
  vi.spyOn(api, 'getResearchCompany').mockImplementation(async (s) => companies[s]);
  vi.spyOn(api, 'getResearchChart').mockResolvedValue({
    symbol: '',
    currency: 'USD',
    points: [],
    quoteRefreshAt: '2027-01-01T00:00:00Z',
  });
});

describe('WatchlistPage', () => {
  it('po rozwinięciu spółki podaje źródła danych', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /^Alfa/ }));
    expect(await screen.findByText('Skąd dane')).toBeTruthy();
    expect(screen.getByText('SEC, na 23.10.2026')).toBeTruthy();
  });

  it('na kaflu: strata zamiast P/E i rozrzut przy niepewnym P/E', async () => {
    renderPage();
    expect(await screen.findByText('strata')).toBeTruthy();
    expect(screen.getByTitle('Źródła podają od 42,8× do 96,5×').textContent).toContain('50,0×');
    expect(names()).toEqual(['Alfa', 'Beta', 'Gamma']);
  });

  it('pokazuje kafel, zanim odpowiedzą wszystkie źródła', async () => {
    vi.spyOn(api, 'getResearchCompany').mockImplementation(async (s) => ({
      ...companies[s],
      loading: s === 'AAA',
    }));
    renderPage();
    const tile = await screen.findByRole('button', { name: /^Alfa/ });
    expect(within(tile).getByRole('img', { name: 'Uzupełniamy dane' })).toBeTruthy();
    expect(screen.getAllByRole('img', { name: 'Uzupełniamy dane' })).toHaveLength(1);
  });

  it('na liście sortuje kliknięcie nagłówka, a spółki bez wartości są na końcu', async () => {
    renderPage();
    await screen.findByText('strata');
    fireEvent.click(screen.getByRole('button', { name: 'Lista' }));
    const header = () => screen.getByRole('columnheader', { name: 'Forward P/E' });
    fireEvent.click(within(header()).getByRole('button'));
    expect(names()).toEqual(['Gamma', 'Alfa', 'Beta']);
    fireEvent.click(within(header()).getByRole('button'));
    expect(header().getAttribute('aria-sort')).toBe('descending');
    expect(names()).toEqual(['Alfa', 'Gamma', 'Beta']);

    // Kafle nie mają nagłówków, więc zawsze stoją po nazwie.
    fireEvent.click(screen.getByRole('button', { name: 'Kafle' }));
    expect(names()).toEqual(['Alfa', 'Beta', 'Gamma']);
  });

  it('sortowanie zapisane po usuniętej kolumnie wraca do kolejności alfabetycznej', async () => {
    localStorage.setItem('watchlist-view', JSON.stringify('list'));
    localStorage.setItem('watchlist-list-sort', JSON.stringify({ by: 'day', dir: 'desc' }));
    renderPage();
    await screen.findByText('strata');
    expect(screen.queryByRole('columnheader', { name: 'Dziś' })).toBeNull();
    expect(names()).toEqual(['Alfa', 'Beta', 'Gamma']);
  });

  it('wiersz listy otwiera spółkę, a jego kosz tylko ją usuwa', async () => {
    localStorage.setItem('watchlist-view', JSON.stringify('list'));
    const remove = vi.spyOn(api, 'removeFromWatchlist').mockResolvedValue({ success: true });
    renderPage();
    await screen.findByText('strata');
    fireEvent.click(screen.getByRole('button', { name: /^Alfa/ }));
    expect(screen.getByText('EV/EBITDA')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Alfa/ }));
    expect(screen.queryByText('EV/EBITDA')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Usuń Alfa z watchlisty' }));
    await waitFor(() => expect(remove.mock.calls[0][0]).toBe('AAA'));
    expect(screen.queryByText('EV/EBITDA')).toBeNull();
  });

  it('filtruje i szuka po nazwie oraz symbolu', async () => {
    renderPage();
    await screen.findByText('strata');
    fireEvent.click(screen.getByRole('button', { name: 'Spoza portfela' }));
    expect(names()).toEqual(['Beta']);
    fireEvent.click(screen.getByRole('button', { name: 'Wszystkie' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ccc' } });
    expect(names()).toEqual(['Gamma']);
  });

  it('bez spółek spoza portfela nie pokazuje filtra', async () => {
    vi.spyOn(api, 'getWatchlist').mockResolvedValue({
      items: [{ symbol: 'AAA', name: 'Alfa', owned: true, watched: false }],
      limit: 50,
      incomplete: false,
    });
    renderPage();
    await screen.findByRole('button', { name: /^Alfa/ });
    expect(screen.queryByRole('group', { name: 'Które spółki' })).toBeNull();
  });

  it('po kliknięciu pokazuje wskaźniki; usunąć można też spółkę z portfela i to cofnąć', async () => {
    const remove = vi.spyOn(api, 'removeFromWatchlist').mockResolvedValue({ success: true });
    renderPage();
    await screen.findByText('strata');
    fireEvent.click(screen.getByRole('button', { name: /^Alfa/ }));
    const alfa = screen.getByRole('button', { name: /^Alfa/ }).closest('section')!;
    expect(within(alfa).getByText('EV/EBITDA')).toBeTruthy();
    expect(within(alfa).getByRole('link', { name: 'Wyceń spółkę' }).getAttribute('href')).toBe(
      '/app/research/valuation/AAA',
    );
    expect(within(alfa).getByText(/3,40\sbln/)).toBeTruthy();
    expect(within(alfa).queryByText('Short Float')).toBeNull();

    const restore = vi.spyOn(api, 'addToWatchlist').mockResolvedValue({ symbol: 'AAA' });
    fireEvent.click(within(alfa).getByRole('button', { name: 'Usuń z watchlisty' }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(remove.mock.calls[0][0]).toBe('AAA');
    const [message, options] = toast.mock.calls[0];
    expect(message).toBe('Usunięto z watchlisty: Alfa');
    expect(options.description).toMatch(/Pozycja w portfelu zostaje/);
    options.action.onClick();
    await waitFor(() => expect(restore.mock.calls[0][0]).toBe('AAA'));
  });

  it('błąd jednej spółki zostaje w jej kaflu', async () => {
    vi.spyOn(api, 'getResearchCompany').mockImplementation(async (s) => {
      if (s === 'BBB') throw new ApiError('Nie znaleźliśmy takiej spółki.', 404);
      return companies[s];
    });
    renderPage();
    expect(await screen.findByText('Nie znaleźliśmy takiej spółki.')).toBeTruthy();
    expect(names()).toEqual(['Alfa', 'Gamma']);
  });
});
