import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { FxResultInfo } from '../FxResultInfo';

describe('FxResultInfo', () => {
  it('bez zakresu nie renderuje niczego', () => {
    const { container } = render(<FxResultInfo kind={null} />);
    expect(container.innerHTML).toBe('');
  });

  it('dotknięcie ikony pokazuje, że wynik jest bez wpływu walut', () => {
    render(<FxResultInfo kind="excluded" />);
    fireEvent.click(screen.getByRole('button', { name: 'Wynik bez wpływu walut — wyjaśnienie' }));
    expect(screen.getByText('Tylko zmiana ceny.')).toBeTruthy();
  });

  it('zakupy zapisane w złotówkach dostają odwrotny opis', () => {
    render(<FxResultInfo kind="included" />);
    fireEvent.click(screen.getByRole('button', { name: 'Wynik z wpływem walut — wyjaśnienie' }));
    expect(screen.getByText('Zmiana ceny i kursu waluty.')).toBeTruthy();
  });
});
