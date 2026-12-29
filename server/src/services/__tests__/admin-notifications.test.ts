import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BrokerLayoutReport } from 'shared';
import type { ImportProfileRow } from '../../db/import-profiles-repo.js';

// Mock transportu — zachowujemy prawdziwy escapeHtml (test anty-wstrzyknięcia),
// podmieniamy tylko sendEmail na spy. Mock auth.js, żeby nie ładować realnej
// inicjalizacji better-auth / auth.db przy imporcie.
vi.mock('../email.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../email.js')>();
  return { ...actual, sendEmail: vi.fn().mockResolvedValue(undefined) };
});
vi.mock('../../auth.js', () => ({ getAuthDb: vi.fn() }));

import {
  notifyLayoutChange,
  notifyNewImportProfile,
  notifyNewBugReport,
  notifyPriceReview,
  notifySourceGuardAlert,
} from '../admin-notifications.js';
import { sendEmail } from '../email.js';
import { getAuthDb } from '../../auth.js';

const ADMIN = { id: 'admin-1', email: 'admin@example.com' };

function mockAuthDb(
  admin: { id: string; email: string } | undefined,
  usersById: Record<string, { email: string }> = {},
): void {
  vi.mocked(getAuthDb).mockReturnValue({
    prepare: (sql: string) => ({
      get: (...args: unknown[]) => {
        if (sql.includes('ORDER BY createdAt')) return admin;
        if (sql.includes('WHERE id')) return usersById[args[0] as string];
        return undefined;
      },
    }),
  } as unknown as ReturnType<typeof getAuthDb>);
}

function profileRow(over: Partial<ImportProfileRow> = {}): ImportProfileRow {
  return {
    id: 'p1',
    fingerprint: 'abcdef1234567890',
    version: 1,
    status: 'pending',
    specVersion: 1,
    profile: {} as ImportProfileRow['profile'],
    brokerLabel: 'Test Broker',
    headerNames: [],
    delimiter: ';',
    sampleRows: null,
    generatedBy: 'llm',
    createdByUserId: 'user-2',
    createdAt: '2026-06-25T10:00:00',
    usageCount: 0,
    ...over,
  };
}

beforeEach(() => {
  vi.mocked(sendEmail).mockClear();
  delete process.env.ADMIN_NOTIFICATIONS;
  mockAuthDb(ADMIN, { 'user-2': { email: 'user2@example.com' } });
});

describe('notifyNewImportProfile', () => {
  it('wysyła do admina, gdy profil utworzył inny user (AI)', async () => {
    await notifyNewImportProfile(profileRow());
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const arg = vi.mocked(sendEmail).mock.calls[0][0];
    expect(arg.to).toBe(ADMIN.email);
    expect(arg.subject).toContain('Test Broker');
    expect(arg.html).toContain('user2@example.com');
    expect(arg.html).toContain('/app/admin/import-profiles');
  });

  it('pomija, gdy profil utworzył sam admin (skip-own)', async () => {
    await notifyNewImportProfile(profileRow({ createdByUserId: ADMIN.id }));
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('pomija edycje admina (generatedBy=admin)', async () => {
    await notifyNewImportProfile(profileRow({ generatedBy: 'admin', createdByUserId: 'user-2' }));
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('pomija, gdy wyłączone (ADMIN_NOTIFICATIONS=off)', async () => {
    process.env.ADMIN_NOTIFICATIONS = 'off';
    await notifyNewImportProfile(profileRow());
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('no-op, gdy brak admina w bazie', async () => {
    mockAuthDb(undefined);
    await notifyNewImportProfile(profileRow());
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('ręczne mapowanie + fallback fingerprint, gdy brak brokerLabel', async () => {
    await notifyNewImportProfile(profileRow({ generatedBy: 'manual', brokerLabel: null }));
    const arg = vi.mocked(sendEmail).mock.calls[0][0];
    expect(arg.subject).toContain('abcdef12');
    expect(arg.html).toContain('ręczne mapowanie');
  });

  it('nie rzuca, gdy sendEmail zawiedzie', async () => {
    vi.mocked(sendEmail).mockRejectedValueOnce(new Error('boom'));
    await expect(notifyNewImportProfile(profileRow())).resolves.toBeUndefined();
  });
});

describe('notifyLayoutChange', () => {
  const report = (over: Partial<BrokerLayoutReport> = {}): BrokerLayoutReport => ({
    id: 1,
    broker: 'bossa',
    kind: 'critical',
    missing: ['waluta'],
    extra: ['<b>waluta</b> notowania'],
    renamed: [],
    details: [],
    headers: [],
    reporterCount: 1,
    occurrenceCount: 1,
    status: 'open',
    firstReportedAt: '2026-12-01 10:00:00',
    lastReportedAt: '2026-12-01 10:00:00',
    ...over,
  });

  it('podaje brokera i kolumny, escapuje nazwy z pliku, linkuje listę', async () => {
    await notifyLayoutChange(report(), 'user-2');
    const arg = vi.mocked(sendEmail).mock.calls[0][0];
    expect(arg.to).toBe(ADMIN.email);
    expect(arg.subject).toBe('Zmiana formatu pliku: Bossa');
    expect(arg.html).toContain('waluta');
    expect(arg.html).not.toContain('<b>waluta</b> notowania');
    expect(arg.html).toContain('/app/admin/layout-reports');
  });

  it('temat odróżnia zatrzymany import od nowej kolumny', async () => {
    await notifyLayoutChange(report({ kind: 'extra', missing: [] }), 'user-2');
    expect(vi.mocked(sendEmail).mock.calls[0][0].subject).toBe('Nowe kolumny w eksporcie: Bossa');
  });

  it('pomija import samego admina i wyłączone powiadomienia', async () => {
    await notifyLayoutChange(report(), ADMIN.id);
    process.env.ADMIN_NOTIFICATIONS = 'off';
    await notifyLayoutChange(report(), 'user-2');
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe('notifyNewBugReport', () => {
  const base = {
    category: 'import',
    description: 'coś nie działa',
    reporterEmail: 'user2@example.com',
    reporterUserId: 'user-2',
  };

  it('wysyła do admina o zgłoszeniu innego usera', async () => {
    await notifyNewBugReport(base);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const arg = vi.mocked(sendEmail).mock.calls[0][0];
    expect(arg.to).toBe(ADMIN.email);
    expect(arg.subject).toContain('import');
    expect(arg.html).toContain('coś nie działa');
    expect(arg.html).toContain('/app/admin/bugs');
  });

  it('pomija własne zgłoszenie admina (skip-own)', async () => {
    await notifyNewBugReport({ ...base, reporterUserId: ADMIN.id });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("escape'uje opis (anty-wstrzyknięcie HTML)", async () => {
    await notifyNewBugReport({ ...base, description: '<script>alert(1)</script>' });
    const arg = vi.mocked(sendEmail).mock.calls[0][0];
    expect(arg.html).not.toContain('<script>');
    expect(arg.html).toContain('&lt;script&gt;');
  });
});

describe('notifySourceGuardAlert', () => {
  it('blokada: wysyła do admina z blockedUntil i instrukcją diagnozy', async () => {
    await notifySourceGuardAlert({
      source: 'biznesradar',
      kind: 'blocked',
      blockedUntil: '2026-07-27T11:00:00.000Z',
      consecutiveBlocks: 3,
      lastSuccessAt: '2026-07-27T09:00:00.000Z',
    });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const arg = vi.mocked(sendEmail).mock.calls[0][0];
    expect(arg.to).toBe(ADMIN.email);
    expect(arg.subject).toBe('Źródło danych biznesradar: wykryto blokadę anti-bot');
    expect(arg.html).toContain('2026-07-27T11:00:00.000Z');
    expect(arg.html).toContain('check:biznesradar');
    expect(arg.html).toContain('/api/health');
  });

  it('markup: temat i klucze pustych parse’ów w treści', async () => {
    await notifySourceGuardAlert({
      source: 'biznesradar',
      kind: 'markup-change',
      missKeys: ['live:AAA', 'catalog'],
      lastSuccessAt: null,
    });
    const arg = vi.mocked(sendEmail).mock.calls[0][0];
    expect(arg.subject).toBe('Źródło danych biznesradar: podejrzenie zmiany markupu');
    expect(arg.html).toContain('live:AAA, catalog');
    expect(arg.html).toContain('brak danych'); // lastSuccessAt null
  });

  it('pomija, gdy wyłączone (ADMIN_NOTIFICATIONS=off)', async () => {
    process.env.ADMIN_NOTIFICATIONS = 'off';
    await notifySourceGuardAlert({ source: 'biznesradar', kind: 'blocked' });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('no-op, gdy brak admina w bazie', async () => {
    mockAuthDb(undefined);
    await notifySourceGuardAlert({ source: 'biznesradar', kind: 'blocked' });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('nie rzuca, gdy sendEmail zawiedzie', async () => {
    vi.mocked(sendEmail).mockRejectedValueOnce(new Error('boom'));
    await expect(
      notifySourceGuardAlert({ source: 'biznesradar', kind: 'blocked' }),
    ).resolves.toBeUndefined();
  });
});

describe('notifyPriceReview', () => {
  const day = (date: string) => ({ date, ours: 73.68, biznesradar: 67.02 });

  it('lista spółek z kursami; długa seria skrócona do ostatnich dni', async () => {
    await notifyPriceReview({
      completed: true,
      checked: 118,
      issues: [
        {
          ticker: 'AAA.WA',
          days: ['2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22'].map(day),
        },
        { ticker: 'BBB.WA', days: [{ date: '2026-12-22', ours: null, biznesradar: 5 }] },
      ],
      unchecked: ['CCC.WA'],
    });
    const { to, subject, html } = vi.mocked(sendEmail).mock.calls[0][0];
    expect(to).toBe(ADMIN.email);
    expect(subject).toBe('Kursy GPW do sprawdzenia: 2');
    expect(html).toContain('dni: 4');
    expect(html).toContain('2026-12-22: u nas 73,68, BiznesRadar 67,02');
    expect(html).not.toContain('2026-12-17');
    expect(html).toContain('u nas brak');
    expect(html).toContain('CCC.WA');
  });

  it('nieudany przegląd ma osobny temat', async () => {
    await notifyPriceReview({ completed: false, checked: 0, issues: [], unchecked: ['AAA.WA'] });
    const { subject, html } = vi.mocked(sendEmail).mock.calls[0][0];
    expect(subject).toBe('Przegląd kursów GPW się nie udaje');
    expect(html).toContain('nie udało się dokończyć');
  });

  it('błąd wysyłki nie wychodzi na zewnątrz', async () => {
    vi.mocked(sendEmail).mockRejectedValueOnce(new Error('Resend'));
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    await expect(
      notifyPriceReview({ completed: false, checked: 0, issues: [], unchecked: [] }),
    ).resolves.toBeUndefined();
  });
});
