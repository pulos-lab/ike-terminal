import type { BrokerType, LayoutFileRef, LayoutMatchRecord, LayoutMatchStatus } from 'shared';
import { getImportsDb } from './imports-db.js';

// Nowe nazwy kolumn u znanych brokerów, wskazane przez użytkowników (import_profiles.db).
// Same nazwy kolumn, bez danych z wierszy.

interface DbRow {
  id: number;
  broker: string;
  role: string;
  columns_json: string;
  reporter_ids_json: string;
  status: string;
  created_at: string;
}

const reporters = (r: DbRow): string[] => JSON.parse(r.reporter_ids_json);

function toRecord(r: DbRow): LayoutMatchRecord {
  return {
    id: r.id,
    broker: r.broker as BrokerType,
    role: r.role as LayoutFileRef['role'],
    columns: JSON.parse(r.columns_json),
    reporterCount: reporters(r).length,
    status: r.status as LayoutMatchStatus,
    createdAt: r.created_at,
  };
}

/** Ta sama zmiana u wielu osób = jeden wpis; decyzja admina zostaje. */
export function recordLayoutMatch(
  match: Pick<LayoutMatchRecord, 'broker' | 'role' | 'columns'>,
  userId: string,
): void {
  const db = getImportsDb();
  const columns = JSON.stringify(
    [...match.columns].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
  );
  db.transaction(() => {
    const existing = db
      .prepare('SELECT * FROM layout_matches WHERE broker = ? AND role = ? AND columns_json = ?')
      .get(match.broker, match.role, columns) as DbRow | undefined;
    if (existing) {
      const ids = new Set(reporters(existing)).add(userId);
      db.prepare('UPDATE layout_matches SET reporter_ids_json = ? WHERE id = ?').run(
        JSON.stringify([...ids]),
        existing.id,
      );
      return;
    }
    db.prepare(
      `INSERT INTO layout_matches (broker, role, columns_json, reporter_ids_json)
       VALUES (?, ?, ?, ?)`,
    ).run(match.broker, match.role, columns, JSON.stringify([userId]));
  })();
}

export function listLayoutMatches(): LayoutMatchRecord[] {
  const rows = getImportsDb()
    .prepare(
      `SELECT * FROM layout_matches
       ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, id DESC`,
    )
    .all() as DbRow[];
  return rows.map(toRecord);
}

/** Zatwierdzone dla wszystkich albo (z `userId`) wskazane przez tego użytkownika, od najnowszych. */
export function findLayoutMatches(
  broker: BrokerType,
  role: LayoutFileRef['role'],
  userId?: string,
): LayoutMatchRecord[] {
  const rows = getImportsDb()
    .prepare(
      `SELECT * FROM layout_matches WHERE broker = ? AND role = ? AND status != 'rejected'
       ORDER BY id DESC`,
    )
    .all(broker, role) as DbRow[];
  return rows
    .filter((r) => (userId ? reporters(r).includes(userId) : r.status === 'approved'))
    .map(toRecord);
}

export function setLayoutMatchStatus(
  id: number,
  status: LayoutMatchStatus,
  reviewerId: string,
): boolean {
  return (
    getImportsDb()
      .prepare(
        `UPDATE layout_matches
         SET status = ?, reviewed_by_user_id = ?, reviewed_at = datetime('now')
         WHERE id = ?`,
      )
      .run(status, reviewerId, id).changes > 0
  );
}
