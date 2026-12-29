import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { PerformanceStats } from '../PerformanceStats';

/**
 * Statystyki jednego portfela: cztery główne liczby + trzy grupy zamiast 14 kafli.
 * Pilnujemy kontraktu treści, którego nie widać w samych obliczeniach:
 * - porównanie z indeksem mówi WERDYKT (różnica w pp), a nie tylko wynik indeksu,
 * - procenty w polskim formacie (zmienność była „11.90%” z kropką),
 * - brak etykiet wersalikami (szablonowy „nadtytuł” nad każdą liczbą).
 */

/** 31 dni: portfel rośnie do +20%, indeks do +10%, z wahaniami (niezerowa zmienność). */
function series(portfolioEndPct: number, benchmarkEndPct: number) {
  return Array.from({ length: 31 }, (_, i) => {
    const t = i / 30;
    const wobble = i % 2 === 0 ? 0.6 : -0.6;
    const p = i === 0 || i === 30 ? portfolioEndPct * t : portfolioEndPct * t + wobble;
    const b = i === 0 || i === 30 ? benchmarkEndPct * t : benchmarkEndPct * t - wobble / 2;
    const date = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    return {
      date,
      portfolioValue: 10000 * (1 + p / 100),
      returnPct: p,
      twrPct: p,
      benchmarkValue: 10000 * (1 + b / 100),
      benchmarkReturnPct: b,
      benchmarkTwrPct: b,
      investedCumulative: 10000,
      cumulativeDepositsPln: 10000,
      cumulativeWithdrawalsPln: 0,
    };
  });
}

function renderStats(showBenchmark = true) {
  return render(
    <PerformanceStats
      data={series(20, 10)}
      benchmarkLabel="S&P 500"
      showBenchmark={showBenchmark}
      riskFreeRatePct={4.4}
    />,
  );
}

describe('statystyki jednego portfela', () => {
  it('z czterech głównych liczb kolor ma tylko stopa zwrotu', () => {
    renderStats();
    const valueOf = (label: string) =>
      screen.getByText(label).closest('div')!.querySelectorAll('p')[1].className;
    expect(valueOf('Stopa zwrotu')).toContain('text-gain');
    for (const label of ['Średnio rocznie', 'Największe obsunięcie'])
      expect(valueOf(label)).not.toMatch(/text-(gain|loss)/);
  });

  it('na wierzchu cztery główne liczby, reszta w trzech grupach', () => {
    renderStats();
    for (const label of [
      'Stopa zwrotu',
      'Średnio rocznie',
      'Największe obsunięcie',
      'Te same wpłaty w S&P 500',
    ]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    const groups = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(groups).toEqual([
      'Ryzyko',
      expect.stringContaining('Zwrot za podjęte ryzyko'),
      expect.stringContaining('Względem S&P 500'),
    ]);
  });

  it('porównanie z indeksem podaje werdykt w punktach procentowych', () => {
    renderStats();
    expect(screen.getByText('+20,00%')).toBeTruthy();
    expect(screen.getByText('+10,00%')).toBeTruthy();
    expect(screen.getByText('portfel lepiej o 10,00 pp')).toBeTruthy();
  });

  it('bez benchmarku nie udaje porównania', () => {
    renderStats(false);
    expect(screen.getByText('porównanie wyłączone')).toBeTruthy();
    const beta = screen.getByText('Beta').closest('div')!;
    expect(within(beta).getByText('—')).toBeTruthy();
  });

  it('zmienność w polskim formacie (przecinek dziesiętny)', () => {
    renderStats();
    const row = screen.getByText('Zmienność roczna').closest('div')!;
    expect(within(row).getByText(/^\d+,\d{2}%$/)).toBeTruthy();
  });

  it('żadnych etykiet wersalikami', () => {
    const { container } = renderStats();
    expect(container.querySelector('[class*="uppercase"]')).toBeNull();
  });
});
