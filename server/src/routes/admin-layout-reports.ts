/**
 * Zmiany formatów u znanych brokerów — /api/admin/layout-reports (requireAuth +
 * requireAdmin w index.ts). Zgłoszenia powstają same przy imporcie (layout-changes).
 */
import { Router } from 'express';
import type { LayoutMatchStatus, LayoutReportStatus } from 'shared';
import { listLayoutMatches, setLayoutMatchStatus } from '../db/layout-matches-repo.js';
import { listLayoutReports, setLayoutReportStatus } from '../db/layout-reports-repo.js';

const router = Router();

const STATUSES: readonly unknown[] = ['open', 'resolved', 'ignored'];
const isStatus = (value: unknown): value is LayoutReportStatus => STATUSES.includes(value);

/** GET /?status=open — lista zgłoszeń, najświeższe na górze. */
router.get('/', (req, res) => {
  const { status } = req.query;
  if (status !== undefined && !isStatus(status)) {
    return res.status(400).json({ error: 'Nieznany status' });
  }
  res.json({ reports: listLayoutReports(status) });
});

const MATCH_STATUSES: readonly unknown[] = ['pending', 'approved', 'rejected'];

/** GET /matches — nowe nazwy kolumn wskazane przez użytkowników. */
router.get('/matches', (_req, res) => {
  res.json({ matches: listLayoutMatches() });
});

/** POST /matches/:id/status — `approved` działa od razu u wszystkich użytkowników. */
router.post('/matches/:id/status', (req, res) => {
  const id = Number(req.params.id);
  const status: unknown = req.body?.status;
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Nieprawidłowe id' });
  if (!MATCH_STATUSES.includes(status)) return res.status(400).json({ error: 'Nieznany status' });
  if (!setLayoutMatchStatus(id, status as LayoutMatchStatus, req.userId!)) {
    return res.status(404).json({ error: 'Dopasowanie nie istnieje' });
  }
  res.json({ success: true });
});

/** POST /:id/status — `resolved` wraca do otwartych, gdy zmiana pojawi się ponownie. */
router.post('/:id/status', (req, res) => {
  const id = Number(req.params.id);
  const status: unknown = req.body?.status;
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Nieprawidłowe id' });
  if (!isStatus(status)) return res.status(400).json({ error: 'Nieznany status' });
  if (!setLayoutReportStatus(id, status, req.userId!)) {
    return res.status(404).json({ error: 'Zgłoszenie nie istnieje' });
  }
  res.json({ success: true });
});

export default router;
