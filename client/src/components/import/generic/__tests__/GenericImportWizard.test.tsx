import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GenericImportWizard } from '../GenericImportWizard';
import { api } from '@/lib/api-client';

/**
 * Test okablowania gałęzi kreatora („prowadź wynikiem"): po analyze heurystyka
 * decyduje, czy pominąć pytania (complete → podgląd), dopytać o luki (near) czy
 * poprowadzić AI (incomplete). API jest zamockowane — sprawdzamy decyzje UI, nie
 * sieć. Logikę `scoreDraft`/`suggestRules` pokrywają testy generic-profile-builder.
 */

vi.mock('@/lib/api-client', () => ({
  api: {
    genericAnalyze: vi.fn(),
    genericPreviewDocuments: vi.fn(),
    genericCommitDocuments: vi.fn(),
    genericGenerateProfile: vi.fn(),
  },
}));

const mockedApi = api as unknown as {
  genericAnalyze: ReturnType<typeof vi.fn>;
  genericPreviewDocuments: ReturnType<typeof vi.fn>;
  genericCommitDocuments: ReturnType<typeof vi.fn>;
  genericGenerateProfile: ReturnType<typeof vi.fn>;
};

/** Wynik analyze dla CSV (pola płaskie) z podanymi nagłówkami i próbką. */
function csvAnalysis(headers: string[], sampleRows: string[][]) {
  return {
    known: false,
    format: 'csv' as const,
    fingerprint: 'fp-test',
    delimiter: ';',
    headerRowIndex: 0,
    headers,
    sampleRows,
    profile: undefined,
    suggestions: undefined,
    aiService: 'claude' as 'claude' | 'eu' | null,
  };
}

function renderWizard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <GenericImportWizard
        files={[new File(['x'], 'broker.csv', { type: 'text/csv' })]}
        open
        onOpenChange={() => {}}
      />
    </QueryClientProvider>,
  );
}

describe('GenericImportWizard — gałęzie progresywnego mapowania', () => {
  beforeEach(() => {
    mockedApi.genericAnalyze.mockReset();
    mockedApi.genericPreviewDocuments.mockReset();
    mockedApi.genericCommitDocuments.mockReset();
    mockedApi.genericGenerateProfile.mockReset();
  });

  it('pełne transakcje (complete) → bez pytań prosto do podglądu', async () => {
    mockedApi.genericAnalyze.mockResolvedValue(
      csvAnalysis(
        ['Data', 'Papier', 'ISIN', 'K/S', 'Ilość', 'Cena', 'Waluta'],
        [
          ['2025-03-15', 'CD PROJEKT', 'PLOPTTC00011', 'K', '10', '100,00', 'PLN'],
          ['2025-04-10', 'KGHM', 'PLKGHM000017', 'S', '5', '150,00', 'PLN'],
        ],
      ),
    );
    mockedApi.genericPreviewDocuments.mockResolvedValue({
      ok: true,
      transactions: {
        total: 2,
        sample: [
          {
            date: '2025-03-15',
            paperName: 'CD PROJEKT',
            side: 'K',
            quantity: 10,
            price: 100,
            value: 1000,
            currency: 'PLN',
          },
          {
            date: '2025-04-10',
            paperName: 'KGHM',
            side: 'S',
            quantity: 5,
            price: 150,
            value: 750,
            currency: 'PLN',
          },
        ],
        skipped: [],
      },
      operations: { total: 0, sample: [], skipped: [] },
    });

    renderWizard();

    // Doszliśmy do podglądu (zakładka transakcji) bez żadnej interakcji…
    expect(await screen.findByText(/Transakcje \(2\)/)).toBeInTheDocument();
    expect(mockedApi.genericPreviewDocuments).toHaveBeenCalledTimes(1);
    // …i bez karty „uzupełnij brakujące pola".
    expect(screen.queryByText(/Prawie gotowe/)).not.toBeInTheDocument();
  });

  it('brak kolumny strony (near) → karta luk, AI schowane za linkiem', async () => {
    mockedApi.genericAnalyze.mockResolvedValue(
      csvAnalysis(
        ['Data', 'Papier', 'Ilość', 'Cena', 'Waluta'],
        [
          ['2025-03-15', 'CD PROJEKT', '10', '100,00', 'PLN'],
          ['2025-04-10', 'KGHM', '5', '150,00', 'PLN'],
        ],
      ),
    );

    renderWizard();

    expect(await screen.findByText(/Prawie gotowe/)).toBeInTheDocument();
    // Pyta tylko o stronę K/S; nie wyświetla pełnego formularza AI.
    expect(screen.getByText(/które wiersze to kupno/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Wygeneruj mapowanie \(AI\)/ })).toBeNull();
    expect(screen.getByText(/Złożony format\?/)).toBeInTheDocument();
    // Bez auto-rozwiązania nie wołamy podglądu, dopóki user nie kliknie.
    expect(mockedApi.genericPreviewDocuments).not.toHaveBeenCalled();
  });

  it('plik operacji (incomplete) → prowadzi AI, edytor reguł zasiany', async () => {
    mockedApi.genericAnalyze.mockResolvedValue(
      csvAnalysis(
        ['Data', 'Tytuł operacji', 'Kwota', 'Waluta'],
        [
          ['2025-01-10', 'Dywidenda KGHM', '12,50', 'PLN'],
          ['2025-02-01', 'Wpłata środków', '1000,00', 'PLN'],
        ],
      ),
    );

    renderWizard();

    expect(await screen.findByText(/Plik wygląda na operacje/)).toBeInTheDocument();
    // Boks AI prominentny + przełącznik pokazuje zasiane reguły.
    expect(screen.getByRole('button', { name: /Wygeneruj mapowanie \(AI\)/ })).toBeVisible();
    expect(screen.getByText(/Ustaw reguły ręcznie/)).toBeInTheDocument();
  });

  const OK_PREVIEW = {
    ok: true,
    transactions: { total: 2, sample: [], skipped: [] },
    operations: { total: 0, sample: [], skipped: [] },
  };

  it('brak kolumny waluty → pyta zamiast przyjąć PLN; wpisana waluta trafia do profilu', async () => {
    mockedApi.genericAnalyze.mockResolvedValue(
      csvAnalysis(
        ['Data', 'Papier', 'K/S', 'Ilość', 'Cena'],
        [
          ['2026-01-05', 'AAA', 'K', '2', '100,00'],
          ['2026-01-06', 'BBB', 'S', '1', '50,00'],
        ],
      ),
    );
    mockedApi.genericPreviewDocuments.mockResolvedValue(OK_PREVIEW);
    renderWizard();

    expect(await screen.findByText('W jakiej walucie są ceny?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pokaż podgląd' }));
    expect(await screen.findByText(/podaj walutę całego pliku/)).toBeInTheDocument();
    expect(mockedApi.genericPreviewDocuments).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Waluta całego pliku: inny kod'), {
      target: { value: 'chf' },
    });
    // Odpowiedź czyści błąd, a pytanie zostaje, żeby dało się ją zmienić.
    expect(screen.queryByText(/podaj walutę całego pliku/)).not.toBeInTheDocument();
    expect(screen.getByText(/Wszystko gotowe/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'USD' }));
    expect(screen.getByRole('button', { name: 'USD' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Pokaż podgląd' }));
    expect(await screen.findByText(/Transakcje \(2\)/)).toBeInTheDocument();
    const [, inputs] = mockedApi.genericPreviewDocuments.mock.calls[0];
    expect(inputs[0].profileJson.trade.currency).toEqual({ kind: 'const', value: 'USD' });
  });

  it('kolumna walut o nietypowej nazwie → propozycja jednym kliknięciem', async () => {
    mockedApi.genericAnalyze.mockResolvedValue(
      csvAnalysis(
        ['Data', 'Papier', 'K/S', 'Ilość', 'Cena', 'Settled in'],
        [
          ['2026-01-05', 'AAA', 'K', '2', '100,00', 'USD'],
          ['2026-01-06', 'BBB', 'S', '1', '50,00', 'EUR'],
        ],
      ),
    );
    renderWizard();
    fireEvent.click(await screen.findByRole('radio', { name: 'Waluta z kolumny „Settled in”' }));
    expect(screen.getByText(/Wszystko gotowe/)).toBeInTheDocument();
    expect(screen.getByText(/a nie waluta rozliczenia/)).toBeInTheDocument();
    // Zmiana zdania: kolumna znika, a kreator znów czeka na walutę.
    fireEvent.click(screen.getByRole('radio', { name: 'Jedna waluta w całym pliku' }));
    expect(screen.getByText(/Prawie gotowe, podaj walutę/)).toBeInTheDocument();
  });

  it('puste pola w kolumnie waluty → pyta o walutę tych wierszy', async () => {
    mockedApi.genericAnalyze.mockResolvedValue(
      csvAnalysis(
        ['Data', 'Papier', 'K/S', 'Ilość', 'Cena', 'Waluta'],
        [
          ['2026-01-05', 'AAA', 'K', '2', '100,00', 'USD'],
          ['2026-01-06', 'BBB', 'S', '1', '50,00', ''],
        ],
      ),
    );
    renderWizard();
    const blanks = await screen.findByRole('group', { name: 'Waluta pustych komórek' });
    fireEvent.click(within(blanks).getByRole('button', { name: 'EUR' }));
    expect(screen.getByText(/Wszystko gotowe/)).toBeInTheDocument();
  });

  it('ręcznie przypisane kupno i sprzedaż zamyka pytanie', async () => {
    mockedApi.genericAnalyze.mockResolvedValue(
      csvAnalysis(
        ['Data', 'Papier', 'Typ transakcji', 'Ilość', 'Cena', 'Waluta'],
        [
          ['2026-01-05', 'PPK', 'dopłata roczna', '2', '100,00', 'PLN'],
          ['2026-01-06', 'PPK', 'dopłata roczna', '1', '50,00', 'PLN'],
        ],
      ),
    );
    renderWizard();
    expect(await screen.findByText(/Prawie gotowe, wskaż kupno/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Kupno' }));
    expect(screen.getByText(/Wszystko gotowe/)).toBeInTheDocument();
    expect(screen.getByText(/Które wiersze to kupno/)).toBeInTheDocument();
  });

  const MIXED_FILE = csvAnalysis(
    ['Date', 'Symbol', 'Type', 'Shares', 'Price', 'Amount', 'Currency'],
    [
      ['2026-01-05', 'AAA', 'BUY', '10', '5.00', '-50.00', 'USD'],
      ['2026-01-06', 'AAA', 'SELL', '4', '6.00', '24.00', 'USD'],
      ['2026-01-07', 'AAA', 'DIVIDEND', '', '', '3.00', 'USD'],
    ],
  );

  it('transakcje i dywidendy w jednym pliku → proponuje AI zamiast cichego pominięcia', async () => {
    mockedApi.genericAnalyze.mockResolvedValue(MIXED_FILE);
    renderWizard();
    expect(
      await screen.findByText('Plik zawiera transakcje i operacje gotówkowe'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Wygeneruj mapowanie \(AI\)/ })).toBeVisible();
    expect(screen.getByText('Ustaw reguły ręcznie (2 gotowe)')).toBeInTheDocument();
    expect(mockedApi.genericPreviewDocuments).not.toHaveBeenCalled();
  });

  it('plik mieszany bez AI → zostają gotowe reguły do sprawdzenia', async () => {
    mockedApi.genericAnalyze.mockResolvedValue({ ...MIXED_FILE, aiService: null });
    renderWizard();
    expect(await screen.findByText(/Sprawdź reguły:/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Wygeneruj mapowanie \(AI\)/ })).toBeNull();
  });

  const CASH_FILE = csvAnalysis(
    ['Data', 'Tytuł operacji', 'Kwota', 'Waluta'],
    [['2025-01-10', 'Dywidenda KGHM', '12,50', 'PLN']],
  );

  it('zgoda mówi, dokąd trafią dane, i jedzie z żądaniem', async () => {
    mockedApi.genericAnalyze.mockResolvedValue(CASH_FILE);
    mockedApi.genericGenerateProfile.mockResolvedValue({ error: 'stop' });
    renderWizard();

    expect(await screen.findByText(/Anthropic, serwery poza UE/)).toBeInTheDocument();
    expect(screen.queryByText(/serwer w UE/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Wygeneruj mapowanie/ }));
    expect(mockedApi.genericGenerateProfile).toHaveBeenCalledWith(
      expect.any(File),
      'claude',
      undefined,
    );
    expect(await screen.findByText('stop')).toBeInTheDocument();
  });

  it('serwer w UE → zgoda bez wzmianki o Anthropic', async () => {
    mockedApi.genericAnalyze.mockResolvedValue({ ...CASH_FILE, aiService: 'eu' });
    renderWizard();
    expect(await screen.findByText(/serwer w UE/)).toBeInTheDocument();
    expect(screen.queryByText(/Anthropic/)).not.toBeInTheDocument();
  });

  it('AI wyłączone → nie proponujemy go, zostaje ręczne mapowanie', async () => {
    mockedApi.genericAnalyze.mockResolvedValue({ ...CASH_FILE, aiService: null });
    renderWizard();
    expect(await screen.findByText(/Ustaw reguły, które wiersze/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Wygeneruj mapowanie \(AI\)/ })).toBeNull();
  });

  it('„Wróć do mapowania" wczytuje rozpoznane mapowanie do edytora (reverse-map)', async () => {
    mockedApi.genericAnalyze.mockResolvedValue(
      csvAnalysis(
        ['Data', 'Papier', 'ISIN', 'K/S', 'Ilość', 'Cena', 'Waluta'],
        [
          ['2025-03-15', 'CD PROJEKT', 'PLOPTTC00011', 'K', '10', '100,00', 'PLN'],
          ['2025-04-10', 'KGHM', 'PLKGHM000017', 'S', '5', '150,00', 'PLN'],
        ],
      ),
    );
    mockedApi.genericPreviewDocuments.mockResolvedValue({
      ok: true,
      transactions: { total: 2, sample: [], skipped: [] },
      operations: { total: 0, sample: [], skipped: [] },
    });

    renderWizard();

    fireEvent.click(await screen.findByText('Wróć do mapowania'));

    // Edytor wczytał istniejące mapowanie (nie czysta heurystyka od zera).
    expect(await screen.findByText(/Edytujesz istniejące mapowanie/)).toBeInTheDocument();
    expect(screen.getByText('Nazwa brokera (etykieta)')).toBeInTheDocument();
    // Nie wygenerowaliśmy nowego profilu ani drugiego podglądu.
    expect(mockedApi.genericGenerateProfile).not.toHaveBeenCalled();
    expect(mockedApi.genericPreviewDocuments).toHaveBeenCalledTimes(1);
  });
});
