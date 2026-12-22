import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { LayoutChange } from 'shared';
import { LayoutChangeNotice } from '../LayoutChangeNotice';

const change = (over: Partial<LayoutChange> = {}): LayoutChange => ({
  broker: 'bossa',
  fileName: 'hisPW.csv',
  kind: 'critical',
  problems: ['brakuje kolumn: „waluta". Nowe kolumny w pliku: „waluta notowania".'],
  missing: ['waluta'],
  extra: ['waluta notowania'],
  renamed: [],
  headers: [],
  ...over,
});

const show = (changes: LayoutChange[]) => {
  const onRetry = vi.fn();
  const onClose = vi.fn();
  render(
    <LayoutChangeNotice broker="Bossa" changes={changes} onRetry={onRetry} onClose={onClose} />,
  );
  return { onRetry, onClose };
};

describe('LayoutChangeNotice', () => {
  it('pokazuje, czego brakuje i co doszło, bez powtarzania tego zdaniem', () => {
    const { onRetry, onClose } = show([change()]);
    expect(screen.getByText('Plik ma inny układ niż dotychczas')).toBeTruthy();
    expect(screen.getByText('waluta')).toBeTruthy();
    expect(screen.getByText('waluta notowania')).toBeTruthy();
    expect(screen.queryByText(/brakuje kolumn/i)).toBeNull();

    fireEvent.click(screen.getByText('Wybierz inny plik'));
    fireEvent.click(screen.getByText('Zamknij'));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('powód, którego nie oddają listy kolumn, zostaje zdaniem', () => {
    show([change({ missing: [], extra: [], problems: ['nieznany format daty („1 marca") w 4 z 4'] })]);
    expect(screen.getByText(/^Nieznany format daty/)).toBeTruthy();
  });

  it('plik niepodobny do formatu brokera: nie twierdzimy, że broker coś zmienił', () => {
    show([change({ kind: 'unrecognized', problems: [], missing: [], extra: [] })]);
    expect(screen.getByText('Nie rozpoznajemy tego pliku')).toBeTruthy();
    expect(screen.getByText(/Nie ma w nim kolumn/)).toBeTruthy();
  });
});
