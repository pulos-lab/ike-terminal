import type { BrokerLayoutReport, BrokerType, LayoutChangeKind, LayoutReportStatus } from 'shared';
import { getImportsDb } from './imports-db.js';

// Zmiany układu eksportów znanych brokerów (import_profiles.db), zagregowane po TREŚCI
// zmiany, nie po całym nagłówku: ta sama nowa kolumna w dziesięciu wariantach pliku
// Trading 212 to jedno zgłoszenie. Dane przychodzą już bez treści wierszy (layout-changes).

interface DbRow {
  id: number;
  broker: string;
  kind: string;
  missing_json: string;
  extra_json: string;
  renamed_json: string;
  details_json: string;
  headers_json: string;
  reporter_ids_json: string;
  occurrence_count: number;
  status: string;
  first_reported_at: string;
  last_reported_at: string;
}

function toReport(r: DbRow): BrokerLayoutReport {
  return {
    id: r.id,
    broker: r.broker as BrokerType,
    kind: r.kind as LayoutChangeKind,
    missing: JSON.parse(r.missing_json),
    extra: JSON.parse(r.extra_json),
    renamed: JSON.parse(r.renamed_json),
    details: JSON.parse(r.details_json),
    headers: JSON.parse(r.headers_json),
    reporterCount: (JSON.parse(r.reporter_ids_json) as string[]).length,
    occurrenceCount: r.occurrence_count,
    status: r.status as LayoutReportStatus,
    firstReportedAt: r.first_reported_at,
    lastReportedAt: r.last_reported_at,
  };
}

export type LayoutReportInput = Pick<
  BrokerLayoutReport,
  'broker' | 'kind' | 'missing' | 'extra' | 'renamed' | 'details' | 'headers'
>;

/** Liczby w powodach (ile wierszy) różnią się między plikami, a zmiana jest ta sama. */
function changeKey(input: LayoutReportInput): string {
  return JSON.stringify([
    [...input.missing].sort(),
    [...input.extra].sort(),
    input.renamed.map((r) => `${r.from}>${r.to}`).sort(),
    input.details.map((d) => d.replace(/\d+/g, '#')).sort(),
  ]);
}

/**
 * `needsAttention` = zmiana nowa albo wracająca po oznaczeniu jako załatwiona (poprawka nie
 * objęła tego wariantu). Zignorowane zostają zignorowane, rośnie tylko licznik.
 */
export function upsertLayoutReport(
  input: LayoutReportInput,
  reporterId: string,
): { report: BrokerLayoutReport; needsAttention: boolean } {
  const db = getImportsDb();
  const key = changeKey(input);
  const read = () =>
    db
      .prepare('SELECT * FROM layout_reports WHERE broker = ? AND kind = ? AND change_key = ?')
      .get(input.broker, input.kind, key) as DbRow | undefined;

  return db.transaction(() => {
    const existing = read();
    if (!existing) {
      db.prepare(
        `INSERT INTO layout_reports
           (broker, kind, change_key, missing_json, extra_json, renamed_json, details_json,
            headers_json, reporter_ids_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.broker,
        input.kind,
        key,
        JSON.stringify(input.missing),
        JSON.stringify(input.extra),
        JSON.stringify(input.renamed),
        JSON.stringify(input.details),
        JSON.stringify(input.headers),
        JSON.stringify([reporterId]),
      );
      return { report: toReport(read()!), needsAttention: true };
    }

    const reporters = new Set(JSON.parse(existing.reporter_ids_json) as string[]).add(reporterId);
    const isBack = existing.status === 'resolved';
    db.prepare(
      `UPDATE layout_reports
       SET occurrence_count = occurrence_count + 1, reporter_ids_json = ?, status = ?,
           last_reported_at = datetime('now')
       WHERE id = ?`,
    ).run(JSON.stringify([...reporters]), isBack ? 'open' : existing.status, existing.id);
    return { report: toReport(read()!), needsAttention: isBack };
  })();
}

export function listLayoutReports(status?: LayoutReportStatus): BrokerLayoutReport[] {
  const rows = getImportsDb()
    .prepare(
      `SELECT * FROM layout_reports ${status ? 'WHERE status = ?' : ''}
       ORDER BY last_reported_at DESC, id DESC`,
    )
    .all(...(status ? [status] : [])) as DbRow[];
  return rows.map(toReport);
}

export function setLayoutReportStatus(
  id: number,
  status: LayoutReportStatus,
  reviewerId: string,
): boolean {
  return (
    getImportsDb()
      .prepare(
        `UPDATE layout_reports
         SET status = ?, reviewed_by_user_id = ?, reviewed_at = datetime('now')
         WHERE id = ?`,
      )
      .run(status, reviewerId, id).changes > 0
  );
}
