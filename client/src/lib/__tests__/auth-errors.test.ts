import { describe, expect, it } from 'vitest';
import { authErrorMessage } from '../auth-errors';

describe('authErrorMessage', () => {
  it('tłumaczy znany kod better-auth na polski', () => {
    expect(authErrorMessage({ code: 'INVALID_EMAIL_OR_PASSWORD', status: 401 }, 'x')).toBe(
      'Nieprawidłowy e-mail lub hasło.',
    );
    expect(authErrorMessage({ code: 'INVALID_OTP', status: 400 }, 'x')).toBe('Nieprawidłowy kod.');
  });

  it('dla nieznanego kodu zwraca polski fallback, nie angielski message', () => {
    expect(authErrorMessage({ code: 'SOMETHING_NEW', status: 400 }, 'Błąd rejestracji.')).toBe(
      'Błąd rejestracji.',
    );
    expect(authErrorMessage(undefined, 'Spróbuj ponownie.')).toBe('Spróbuj ponownie.');
  });

  it('limit żądań (429) ma własny komunikat niezależnie od kodu', () => {
    expect(authErrorMessage({ code: 'INVALID_EMAIL_OR_PASSWORD', status: 429 }, 'x')).toBe(
      'Za dużo prób. Odczekaj chwilę i spróbuj ponownie.',
    );
  });
});
