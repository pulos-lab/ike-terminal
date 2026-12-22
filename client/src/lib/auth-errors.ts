/**
 * Polskie komunikaty błędów logowania, rejestracji i kodów z e-maila.
 *
 * better-auth zwraca `message` po angielsku („Invalid email or password”,
 * „Invalid OTP”, „User already exists.”), a strony auth wyświetlały go wprost.
 * Tłumaczymy po stabilnym `code`; nieznany kod dostaje polski komunikat
 * z kontekstu strony (`fallback`), nigdy surowy angielski tekst.
 */

/** Kształt błędu z klienta better-auth (better-fetch): `code` + status HTTP. */
export interface AuthErrorLike {
  code?: string;
  status?: number;
}

const TOO_MANY_REQUESTS = 'Za dużo prób. Odczekaj chwilę i spróbuj ponownie.';

const ACCOUNT_EXISTS = 'Konto z tym adresem e-mail już istnieje. Zaloguj się albo zresetuj hasło.';
const CODE_EXPIRED = 'Kod wygasł. Wyślij nowy.';
const CODE_ATTEMPTS = 'Za dużo nieudanych prób. Wyślij nowy kod.';

const AUTH_ERROR_PL: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: 'Nieprawidłowy e-mail lub hasło.',
  INVALID_EMAIL: 'Nieprawidłowy adres e-mail.',
  INVALID_PASSWORD: 'Nieprawidłowe hasło.',
  USER_ALREADY_EXISTS: ACCOUNT_EXISTS,
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: ACCOUNT_EXISTS,
  PASSWORD_TOO_SHORT: 'Hasło musi mieć co najmniej 8 znaków.',
  PASSWORD_TOO_LONG: 'Hasło jest za długie.',
  PASSWORD_COMPROMISED: 'To hasło pojawiło się w znanych wyciekach danych. Wybierz inne.',
  FAILED_TO_CREATE_USER: 'Nie udało się założyć konta. Spróbuj ponownie.',
  INVALID_OTP: 'Nieprawidłowy kod.',
  OTP_EXPIRED: CODE_EXPIRED,
  OTP_HAS_EXPIRED: CODE_EXPIRED,
  TOO_MANY_ATTEMPTS: CODE_ATTEMPTS,
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: CODE_ATTEMPTS,
};

export function authErrorMessage(err: AuthErrorLike | null | undefined, fallback: string): string {
  if (err?.status === 429) return TOO_MANY_REQUESTS;
  return (err?.code && AUTH_ERROR_PL[err.code]) || fallback;
}
