import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { LayoutMatchPreview, LayoutMatchTask } from 'shared';
import { LayoutMatchPanel } from '../LayoutMatchPanel';
import { api } from '@/lib/api-client';

vi.mock('@/lib/api-client', () => ({
  api: { layoutMatchTask: vi.fn(), layoutMatchSuggest: vi.fn(), layoutMatchPreview: vi.fn() },
}));
const mocked = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

const TASK: LayoutMatchTask = {
  fields: [{ key: 'currency', label: 'waluta' }],
  columns: [{ index: 9, header: 'dewiza', samples: ['PLN'] }],
  saved: null,
  aiService: 'claude',
  aiInput: 'Broker: Bossa',
};
const PREVIEW: LayoutMatchPreview = {
  problems: [],
  warnings: [],
  transactions: [
    {
      date: '2024-05-20T11:00:00',
      paperName: 'APPLE',
      side: 'K',
      quantity: 7,
      price: 180.25,
      currency: 'USD',
      commission: 5,
      total: 1266.75,
    },
  ],
  operations: [],
  transactionCount: 1,
  operationCount: 0,
  skippedCount: 0,
  existing: { inPeriod: 0, matching: 0 },
};
const file = new File(['x'], 'hisPW.csv');

const show = () => {
  const onConfirm = vi.fn();
  render(<LayoutMatchPanel file={file} broker="bossa" onConfirm={onConfirm} onBack={vi.fn()} />);
  return onConfirm;
};

describe('LayoutMatchPanel', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocked.layoutMatchTask.mockResolvedValue(TASK);
    mocked.layoutMatchPreview.mockResolvedValue(PREVIEW);
  });

  it('AI dopiero po zgodzie, import dopiero po podglądzie', async () => {
    mocked.layoutMatchSuggest.mockResolvedValue({
      columns: { currency: 9 },
      reasons: { currency: 'kody walut' },
    });
    const onConfirm = show();
    const suggest = (await screen.findByText('Zaproponuj dopasowanie')) as HTMLButtonElement;
    expect(suggest.disabled).toBe(true);
    expect(screen.getByText(/serwery poza UE/)).toBeTruthy();
    expect((screen.getByText('Pokaż podgląd') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(suggest);
    expect(await screen.findByText(/kody walut/)).toBeTruthy();
    expect(mocked.layoutMatchSuggest).toHaveBeenCalledWith(file, 'bossa', 'claude');

    fireEvent.click(screen.getByText('Pokaż podgląd'));
    fireEvent.click(await screen.findByText('Dane się zgadzają, importuj'));
    expect(screen.getByText(/APPLE/)).toBeTruthy();
    expect(onConfirm).toHaveBeenCalledWith({ currency: 9 });
  });

  it('bez AI: zapisane dopasowanie jest wstawione, a problem blokuje import', async () => {
    mocked.layoutMatchTask.mockResolvedValue({
      ...TASK,
      saved: { currency: 9 },
      aiService: null,
      aiInput: null,
    });
    mocked.layoutMatchPreview.mockResolvedValue({ ...PREVIEW, problems: ['kwoty się nie zgadzają'] });
    show();
    fireEvent.click(await screen.findByText('Pokaż podgląd'));
    expect(await screen.findByText('Kwoty się nie zgadzają')).toBeTruthy();
    expect(screen.queryByText('Podpowiedź AI')).toBeNull();
    expect(screen.queryByText('Dane się zgadzają, importuj')).toBeNull();
  });

  it('błąd serwera widać w panelu', async () => {
    mocked.layoutMatchTask.mockResolvedValue({ error: 'Tej zmiany nie da się naprawić' });
    show();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/nie da się/));
  });
});
