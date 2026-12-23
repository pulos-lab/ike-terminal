import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { QuarantineListResponse, QuarantineRow, TypeSuggestion } from 'shared';
import { ADD_CATEGORIES, signedCostAmount } from '@/components/corrections-and-costs/AddCostDialog';
import { api } from '@/lib/api-client';
import { QuarantineSection } from '../QuarantinePage';

vi.mock('@/lib/api-client', () => ({
  api: {
    getQuarantine: vi.fn(),
    getTypeSuggestionInput: vi.fn(),
    suggestOperationType: vi.fn(),
    createAdditionalCost: vi.fn(),
    resolveQuarantineRow: vi.fn(),
    getQuarantineReportPreview: vi.fn(),
  },
}));
// Potrzebuje kontekstu portfela, a w tych testach się nie otwiera.
vi.mock('@/components/transactions/AddTransactionDialog', () => ({
  AddTransactionDialog: () => null,
}));
const mocked = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

const row = (id: number, amount: number, aiSuggestion?: TypeSuggestion): QuarantineRow => ({
  id,
  importBatch: 'b',
  source: 'xtb',
  rowNum: id,
  reason: 'unknown_type',
  rawType: 'loyalty bonus',
  cells: ['Loyalty bonus'],
  hint: { date: '2026-11-03', amount, currency: 'PLN', description: 'Loyalty bonus' },
  aiSuggestion,
  status: 'pending',
  createdAt: '2026-12-01',
});
const list = (rows: QuarantineRow[], aiService: QuarantineListResponse['aiService'] = 'claude') =>
  mocked.getQuarantine.mockResolvedValue({
    rows,
    counts: { pending: rows.length, resolved: 0, ignored: 0, reported: 0 },
    aiService,
  });
const show = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<QuarantineSection />, { wrapper });
};
const BONUS: TypeSuggestion = { category: 'other', reason: 'Broker przyznał premię.' };

describe('podpowiedź AI w skrzynce', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocked.getTypeSuggestionInput.mockResolvedValue({ aiInput: '{"type":"loyalty bonus"}' });
    mocked.getQuarantineReportPreview.mockReturnValue(new Promise(() => {}));
  });

  it('pyta dopiero po zgodzie, z widoczną treścią i nazwą usługi', async () => {
    list([row(1, 25)]);
    mocked.suggestOperationType.mockResolvedValue(BONUS);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Zapytaj AI' }));
    const dialog = within(await screen.findByRole('dialog'));
    await dialog.findByText('{"type":"loyalty bonus"}');
    expect(dialog.getByText(/serwery poza UE/)).toBeTruthy();
    const ask = dialog.getByRole<HTMLButtonElement>('button', { name: 'Zapytaj AI' });
    expect(ask.disabled).toBe(true);
    fireEvent.click(dialog.getByRole('checkbox'));
    fireEvent.click(ask);
    await waitFor(() => expect(mocked.suggestOperationType).toHaveBeenCalledWith(1, 'claude'));
    await waitFor(() => expect(mocked.getQuarantine).toHaveBeenCalledTimes(2));
  });

  it('bez klucza AI nie ma przycisku', async () => {
    list([row(1, 25)], null);
    show();
    await screen.findByRole('button', { name: /Sklasyfikuj/ });
    expect(screen.queryByRole('button', { name: 'Zapytaj AI' })).toBeNull();
  });

  it('premia zostaje wpływem: znak z pliku, ta sama kategoria dla reszty typu', async () => {
    list([row(1, 25, BONUS), row(2, 40, BONUS)]);
    mocked.createAdditionalCost.mockResolvedValue({ id: 7 });
    mocked.resolveQuarantineRow.mockResolvedValue({ success: true });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Zaksięguj jako: Inne' }));
    expect(mocked.createAdditionalCost).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Dodaj' }));
    await waitFor(() =>
      expect(mocked.createAdditionalCost).toHaveBeenCalledWith(
        expect.objectContaining({ category: 'other', amount: 25 }),
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Zastosuj do 1 wiersz' }));
    await waitFor(() =>
      expect(mocked.createAdditionalCost).toHaveBeenLastCalledWith(
        expect.objectContaining({ category: 'other', amount: 40 }),
      ),
    );
  });

  it.each(['manual', 'capital_return'] as const)('%s: samo wyjaśnienie', async (category) => {
    list([row(1, 25, { category, reason: 'Nie wiadomo, co się stało.' })]);
    show();
    await screen.findByText(/Nie wiadomo, co się stało/);
    expect(screen.queryByRole('button', { name: /Zaksięguj jako/ })).toBeNull();
  });
});

describe('signedCostAmount', () => {
  const category = (value: string) => ADD_CATEGORIES.find((c) => c.value === value)!;
  it('wpisana ręcznie dostaje znak kategorii, z pliku zachowuje własny', () => {
    expect(signedCostAmount(25, category('other'), false)).toBe(-25);
    expect(signedCostAmount(25, category('other'), true)).toBe(25);
    expect(signedCostAmount(-5, category('fee'), true)).toBe(-5);
    expect(signedCostAmount(-5, category('interest'), false)).toBe(-5);
    expect(signedCostAmount(5, category('interest'), false)).toBe(5);
  });
});
