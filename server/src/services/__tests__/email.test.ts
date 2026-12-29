import { describe, expect, it, vi } from 'vitest';

const send = vi.fn();
vi.mock('resend', () => ({
  Resend: class {
    emails = { send };
  },
}));
vi.mock('../../config.js', () => ({
  config: { resendApiKey: 'test', emailFrom: 'a@example.com' },
}));

const { sendEmail } = await import('../email.js');
const mail = { to: 'b@example.com', subject: 'S', html: '<p/>' };

describe('sendEmail', () => {
  it('odmowa Resend (zwrócona w `error`, nie rzucona) jest błędem', async () => {
    send.mockResolvedValueOnce({ data: null, error: { message: 'domain not verified' } });
    await expect(sendEmail(mail)).rejects.toThrow('domain not verified');
  });

  it('udana wysyłka', async () => {
    send.mockResolvedValueOnce({ data: { id: '1' }, error: null });
    await expect(sendEmail(mail)).resolves.toBeUndefined();
  });
});
