import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Rejestracja kończy się wpisaniem kodu z maila. Bez sesji po tym kroku nowy
 * użytkownik wracał jako gość: na landing albo — gdy przyszedł z demo — do
 * portfela demo z przyciskiem „Załóż darmowe konto".
 */
describe('weryfikacja e-maila kodem', () => {
  let dir: string;
  let mod: typeof import('../auth.js');

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-verify-'));
    vi.stubEnv('DATA_DIR', dir);
    vi.stubEnv('RESEND_API_KEY', '');
    vi.resetModules();
    mod = await import('../auth.js');
  });

  afterAll(() => {
    mod?.closeAuthDb();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('od razu loguje', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const email = 'nowy@example.test';
    await mod.auth.api.signUpEmail({ body: { email, password: 'haslo-testowe', name: '' } });
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringContaining('[DEV] OTP')));
    const otp = log.mock.calls
      .flat()
      .join('\n')
      .match(/: (\d{6})/)?.[1];
    log.mockRestore();

    const { headers } = await mod.auth.api.verifyEmailOTP({
      body: { email, otp: otp! },
      returnHeaders: true,
    });

    const cookie = headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    const session = await mod.auth.api.getSession({ headers: new Headers({ cookie }) });
    expect(session?.user).toMatchObject({ email, emailVerified: true });
  });
});
