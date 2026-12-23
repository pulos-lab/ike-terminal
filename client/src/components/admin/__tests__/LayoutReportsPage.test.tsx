import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { BrokerLayoutReport } from 'shared';
import { LayoutReportsPage } from '../LayoutReportsPage';
import { api } from '@/lib/api-client';

vi.mock('@/lib/api-client', () => ({
  api: {
    adminListLayoutReports: vi.fn(),
    adminSetLayoutReportStatus: vi.fn(),
    adminListLayoutMatches: vi.fn(),
    adminSetLayoutMatchStatus: vi.fn(),
  },
}));
const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

const REPORT: BrokerLayoutReport = {
  id: 7,
  broker: 'bossa',
  kind: 'critical',
  missing: ['waluta'],
  extra: ['waluta notowania'],
  renamed: [],
  details: [],
  headers: ['data', 'papier'],
  reporterCount: 2,
  occurrenceCount: 3,
  status: 'open',
  firstReportedAt: '2026-12-01 10:00:00',
  lastReportedAt: '2026-12-02 10:00:00',
};

const show = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <LayoutReportsPage />
    </QueryClientProvider>,
  );

describe('LayoutReportsPage', () => {
  beforeEach(() => {
    mockedApi.adminListLayoutReports.mockResolvedValue({ reports: [REPORT] });
    mockedApi.adminSetLayoutReportStatus.mockResolvedValue({ success: true });
    mockedApi.adminListLayoutMatches.mockResolvedValue({ matches: [] });
    mockedApi.adminSetLayoutMatchStatus.mockResolvedValue({ success: true });
  });

  it('pokazuje zmianę i oznacza ją jako załatwioną', async () => {
    show();
    expect(await screen.findByText('waluta notowania')).toBeTruthy();
    expect(screen.getByText('Import zatrzymany')).toBeTruthy();
    expect(screen.getByText(/2 użytkowników/)).toBeTruthy();
    expect(mockedApi.adminListLayoutReports).toHaveBeenCalledWith('open');

    fireEvent.click(screen.getByText('Pokaż nagłówek pliku'));
    expect(screen.getByText('data · papier')).toBeTruthy();

    fireEvent.click(screen.getByText('Załatwione'));
    await waitFor(() =>
      expect(mockedApi.adminSetLayoutReportStatus).toHaveBeenCalledWith(7, 'resolved'),
    );
  });

  it('zatwierdza dopasowanie kolumn dla wszystkich', async () => {
    mockedApi.adminListLayoutMatches.mockResolvedValue({
      matches: [
        {
          id: 3,
          broker: 'bossa',
          role: 'transactions',
          columns: [{ key: 'currency', label: 'waluta', header: 'dewiza' }],
          reporterCount: 1,
          status: 'pending',
          createdAt: '2026-12-23 10:00:00',
        },
      ],
    });
    show();
    expect(await screen.findByText(/dewiza/)).toBeTruthy();
    fireEvent.click(screen.getByText('Zatwierdź dla wszystkich'));
    await waitFor(() =>
      expect(mockedApi.adminSetLayoutMatchStatus).toHaveBeenCalledWith(3, 'approved'),
    );
  });

  it('pusta lista', async () => {
    mockedApi.adminListLayoutReports.mockResolvedValue({ reports: [] });
    show();
    expect(await screen.findByText(/Brak zgłoszeń/)).toBeTruthy();
  });
});
