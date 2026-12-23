import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { LayoutChange, LayoutFileRef } from 'shared';
import { ImportDialog } from '../ImportDialog';
import { api } from '@/lib/api-client';

vi.mock('@/lib/api-client', async (original) => {
  const { api: real } = await original<typeof import('@/lib/api-client')>();
  return {
    api: {
      ...real,
      bulkImport: vi.fn(),
      layoutMatchTask: vi.fn(),
      layoutMatchPreview: vi.fn(),
      getGenericBatches: vi.fn().mockResolvedValue({ batches: [] }),
    },
  };
});
const mocked = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

const change = (fileName: string, matchable: LayoutFileRef): LayoutChange => ({
  broker: 'bossa',
  fileName,
  kind: 'critical',
  missing: ['waluta'],
  extra: ['dewiza'],
  renamed: [],
  problems: [],
  headers: [],
  matchable,
});

it('dwa zmienione pliki: import rusza dopiero po dopasowaniu obu', async () => {
  mocked.bulkImport
    .mockResolvedValueOnce({
      success: false,
      layoutChanges: [
        change('hisPW.csv', { role: 'transactions', index: 0 }),
        change('operacje.csv', { role: 'operations', index: 0 }),
      ],
    })
    .mockResolvedValue({ success: true, transactionsImported: 3, operationsImported: 1 });
  mocked.layoutMatchTask.mockResolvedValue({
    fields: [{ key: 'currency', label: 'waluta' }],
    columns: [{ index: 9, header: 'dewiza', samples: ['PLN'] }],
    saved: { currency: 9 },
    aiService: null,
    aiInput: null,
  });
  mocked.layoutMatchPreview.mockResolvedValue({
    problems: [],
    warnings: [],
    transactions: [],
    operations: [],
    transactionCount: 3,
    operationCount: 0,
    skippedCount: 0,
    existing: { inPeriod: 0, matching: 0 },
  });

  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ImportDialog open onOpenChange={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByText('Bossa'));
  await waitFor(() => expect(document.querySelectorAll('input[type=file]')).toHaveLength(2));
  document.querySelectorAll('input[type=file]').forEach((input, i) => {
    const file = new File(['x'], i === 0 ? 'hisPW.csv' : 'operacje.csv');
    fireEvent.change(input, { target: { files: [file] } });
  });
  fireEvent.click(screen.getByText('Importuj'));

  const matchNext = async () => {
    fireEvent.click((await screen.findAllByText('Dopasuj kolumny'))[0]);
    await waitFor(() =>
      expect((screen.getByText('Pokaż podgląd') as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByText('Pokaż podgląd'));
    fireEvent.click(await screen.findByText('Dane się zgadzają, importuj'));
  };
  await matchNext();
  expect(await screen.findByText('Kolumny wskazane')).toBeTruthy();
  expect(mocked.bulkImport).toHaveBeenCalledTimes(1);

  await matchNext();
  await waitFor(() => expect(mocked.bulkImport).toHaveBeenCalledTimes(2));
  expect(mocked.bulkImport.mock.calls[1][3]).toEqual([
    { role: 'transactions', index: 0, columns: { currency: 9 } },
    { role: 'operations', index: 0, columns: { currency: 9 } },
  ]);
});
