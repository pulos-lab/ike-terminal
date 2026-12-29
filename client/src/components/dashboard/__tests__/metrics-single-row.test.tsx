import { beforeEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { FxImpact, LeverageInfo } from 'shared';
import { MetricsBar } from '../MetricsBar';

/**
 * Pasek metryk ma być JEDNYM wierszem: trzy liczby i ewentualne ostrzeżenie
 * o dźwigni, reszta pod „Więcej”. jsdom nie liczy układu, więc pilnujemy
 * kontraktu klas (brak zawijania) i tego, co gdzie stoi.
 */
const BASE = {
  currentValue: 223156.69,
  totalInvested: 132099,
  totalReturn: 91057.69,
  totalReturnPct: 68.93,
  xirr: 17.33,
  baseCurrency: 'PLN',
  fxImpact: null as FxImpact | null,
  leverage: null as LeverageInfo | null,
};
const metrics = { ...BASE };
const fxImpact: FxImpact = {
  fxImpactPln: 1829,
  fxImpactPct: 0.82,
  fxImpactPctOfForeign: 1.4,
  foreignExposurePln: 130000,
  foreignExposurePctOfPortfolio: 58,
  totalPortfolioValuePln: 223156.69,
  fxRealizedPln: 0,
  breakdown: [],
};

vi.mock('@/lib/use-metrics-query', () => ({
  useMetricsQuery: () => ({ data: metrics }),
}));
vi.mock('@/lib/use-positions-query', () => ({
  usePositionsQuery: () => ({ data: undefined }),
}));

function renderBar() {
  return render(
    <MemoryRouter initialEntries={['/app/portfolio']}>
      <MetricsBar />
    </MemoryRouter>,
  );
}

describe('pasek metryk w jednym wierszu', () => {
  beforeEach(() => Object.assign(metrics, BASE));

  it('nie zawija się na żadnej szerokości', () => {
    renderBar();
    const bar = screen.getByText('Wartość').parentElement!.parentElement!;
    const classes = bar.className.split(/\s+/);
    expect(classes).toContain('flex-nowrap');
    expect(classes).toContain('overflow-x-auto');
    expect(classes.some((c) => c.endsWith('flex-wrap'))).toBe(false);
  });

  it('w pasku są trzy liczby, a reszta dopiero pod „Więcej”', () => {
    metrics.fxImpact = fxImpact;
    renderBar();
    for (const label of ['Wpłaty netto', 'XIRR rocznie', 'Wpływ walut', 'Dźwignia'])
      expect(screen.queryByText(label)).toBeNull();
    expect(screen.getByText(/^223\s157\szł$/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Więcej wskaźników' }));
    expect(screen.getByText(/^223\s156,69\szł$/)).toBeTruthy();
    expect(screen.getByText(/^132\s099,00\szł$/)).toBeTruthy();
    expect(screen.getByText('+17,33%')).toBeTruthy();
    expect(screen.getByText('+0,82%')).toBeTruthy();
    expect(screen.getByText('Skąd wpływ walut')).toBeTruthy();
  });

  it('ostrzeżenie o dźwigni stoi w pasku, nie pod „Więcej”', () => {
    metrics.leverage = {
      ratio: 1.48,
      grossExposurePln: 24700,
      shortExposurePln: 0,
      equityPln: 16700,
      marginDebtPln: 8500,
    };
    renderBar();
    expect(screen.getByText('1,48×')).toBeTruthy();
  });

  it('kolor niesie procent, a bez podstawy do procentu — kwota', () => {
    const { unmount } = renderBar();
    expect(screen.getByText('+68,93%').className).toContain('text-gain');
    expect(screen.getByText(/^\+91\s058\szł$/).className).not.toContain('text-gain');
    unmount();
    metrics.totalInvested = 0;
    renderBar();
    expect(screen.getByText(/^\+91\s058\szł$/).className).toContain('text-gain');
  });

  it('kwota wpłat jest w objaśnieniu przy Zysku', () => {
    renderBar();
    fireEvent.click(screen.getByRole('button', { name: 'Zysk od początku — z czego wynika' }));
    expect(screen.getByText('Wpłaty netto')).toBeTruthy();
    expect(screen.getByText(/^132\s099,00\szł$/)).toBeTruthy();
  });
});
