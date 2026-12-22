import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { LayoutChange } from 'shared';

// DATA_DIR przed importem modułów dotykających config/connection
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ike-test-layout-changes-'));
process.env.DATA_DIR = tmpDir;

const notifyLayoutChange = vi.fn().mockResolvedValue(undefined);
vi.mock('../admin-notifications.js', () => ({ notifyLayoutChange }));

const change = (over: Partial<LayoutChange> = {}): LayoutChange => ({
  broker: 'bossa',
  fileName: 'historia_12345678901234.csv',
  kind: 'critical',
  problems: ['brakuje kolumn: „waluta"'],
  missing: ['waluta'],
  extra: ['waluta notowania'],
  renamed: [],
  headers: ['data', 'papier', 'waluta notowania'],
  ...over,
});

describe('zgłoszenia zmian układu', () => {
  let service: typeof import('../layout-changes.js');
  let repo: typeof import('../../db/layout-reports-repo.js');
  let imports: typeof import('../../db/imports-db.js');

  beforeAll(async () => {
    service = await import('../layout-changes.js');
    repo = await import('../../db/layout-reports-repo.js');
    imports = await import('../../db/imports-db.js');
  });

  beforeEach(() => {
    imports.getImportsDb().exec('DELETE FROM layout_reports');
    notifyLayoutChange.mockClear();
  });

  afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  it('ta sama zmiana u wielu osób = jedno zgłoszenie i jeden mail', () => {
    service.recordLayoutChanges([change()], 'u1');
    // Inny wariant nagłówka i inna kolejność kolumn to nadal ta sama zmiana.
    service.recordLayoutChanges([change({ headers: ['data', 'waluta notowania'] })], 'u2');
    service.recordLayoutChanges([change()], 'u2');

    expect(repo.listLayoutReports()).toMatchObject([
      { broker: 'bossa', kind: 'critical', occurrenceCount: 3, reporterCount: 2, status: 'open' },
    ]);
    expect(notifyLayoutChange).toHaveBeenCalledTimes(1);
  });

  it('liczba wierszy w powodzie nie tworzy nowego zgłoszenia', () => {
    const loss = (n: number) =>
      change({
        kind: 'data_loss',
        missing: [],
        extra: [],
        problems: [`odpadło ${n} z 80 wierszy`],
      });
    service.recordLayoutChanges([loss(12)], 'u1');
    service.recordLayoutChanges([loss(37)], 'u1');
    expect(repo.listLayoutReports()).toHaveLength(1);
  });

  it('załatwiona, która wraca, otwiera się i wysyła mail; zignorowana milczy', () => {
    service.recordLayoutChanges([change()], 'u1');
    const { id } = repo.listLayoutReports()[0];

    expect(repo.setLayoutReportStatus(id, 'resolved', 'admin')).toBe(true);
    expect(repo.listLayoutReports('open')).toHaveLength(0);
    service.recordLayoutChanges([change()], 'u1');
    expect(repo.listLayoutReports('open')).toHaveLength(1);
    expect(notifyLayoutChange).toHaveBeenCalledTimes(2);

    repo.setLayoutReportStatus(id, 'ignored', 'admin');
    service.recordLayoutChanges([change()], 'u1');
    expect(repo.listLayoutReports('ignored')).toMatchObject([{ occurrenceCount: 3 }]);
    expect(notifyLayoutChange).toHaveBeenCalledTimes(2);
    expect(repo.setLayoutReportStatus(9999, 'open', 'admin')).toBe(false);
  });

  it('nie zapisuje nazwy pliku, numerów rachunków ani treści komórek', () => {
    service.recordLayoutChanges(
      [
        change({
          extra: ['PLN_87654321'],
          headers: ['data', 'jan.kowalski@example.com', 'PLN_87654321'],
          problems: [
            'nieznany format daty („Jan Kowalski 12.03.2024") w 9 z 9 wierszy',
            'brakuje arkusza „Closed Positions", a w pliku jest nieznany: „PLN_87654321".',
          ],
        }),
      ],
      'u1',
    );
    const stored = JSON.stringify(
      imports.getImportsDb().prepare('SELECT * FROM layout_reports').all(),
    );
    for (const secret of ['12345678901234', '87654321', 'kowalski', 'Kowalski', '12.03.2024']) {
      expect(stored).not.toContain(secret);
    }
    // Kształt zapisu daty zostaje — bez niego nie da się poprawić parsera.
    const { details } = repo.listLayoutReports()[0];
    expect(details[0]).toContain('99.99.9999');
    expect(details[1]).toContain('Closed Positions');
  });

  it('awaria zapisu nie wychodzi na zewnątrz (import ma przejść)', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = { ...change(), missing: null } as unknown as LayoutChange;
    expect(() => service.recordLayoutChanges([broken, change()], 'u1')).not.toThrow();
    expect(repo.listLayoutReports()).toHaveLength(1);
    error.mockRestore();
  });
});
