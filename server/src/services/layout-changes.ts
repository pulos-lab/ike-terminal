import type { BrokerType, LayoutChange, LayoutReport, SkippedRow } from 'shared';
import { upsertLayoutReport, type LayoutReportInput } from '../db/layout-reports-repo.js';
import { findDataLoss } from '../parsers/layout-guard.js';
import { probeLayout } from '../parsers/layout-probe.js';
import { notifyLayoutChange } from './admin-notifications.js';
import { redactCell } from './sample-redactor.js';

/** Różnice między plikiem a znanym formatem brokera: opis dla użytkownika i zgłoszenie dla admina. */

const describe = (
  broker: BrokerType,
  fileName: string,
  kind: LayoutChange['kind'],
  layout?: LayoutReport,
  problems = layout?.problems ?? [],
): LayoutChange => ({
  broker,
  fileName,
  kind,
  problems,
  missing: layout?.missing ?? [],
  extra: layout?.extra ?? [],
  renamed: layout?.renamed ?? [],
  headers: layout?.headers ?? [],
});

export function layoutChangeOf(
  broker: BrokerType,
  fileName: string,
  layout: LayoutReport | undefined,
  parsed: Array<{ data: unknown[]; skipped: SkippedRow[] }>,
): LayoutChange | null {
  if (layout?.status === 'critical') return describe(broker, fileName, 'critical', layout);
  // Zmieniony układ jest przyczyną utraty wierszy, więc utratę zgłaszamy dopiero bez niego.
  const losses = parsed.map(findDataLoss).filter((l) => l !== null);
  if (losses.length > 0) {
    const problems = losses.map((l) => l.problem);
    return describe(broker, fileName, 'data_loss', layout, problems);
  }
  return layout?.status === 'extra' ? describe(broker, fileName, 'extra', layout) : null;
}

export async function unrecognizedChange(
  broker: BrokerType,
  fileName: string,
  buffer: Buffer,
): Promise<LayoutChange> {
  const layout = await probeLayout(buffer, broker);
  return describe(broker, fileName, layout ? 'critical' : 'unrecognized', layout ?? undefined);
}

// ── Zgłoszenie dla admina ────────────────────────────────────────────────────

const MAX_LABELS = 80;

/** Nazwa kolumny bywa treścią z pliku (arkusz nazwany numerem rachunku), stąd maska. */
export const cleanLabel = (label: string): string =>
  redactCell(label)
    .replace(/\d{5,}/g, '***')
    .slice(0, 80);

const cleanLabels = (labels: string[]): string[] => [
  ...new Set(labels.slice(0, MAX_LABELS).map(cleanLabel)),
];

const QUOTED = /„([^"]*)"/g;

/**
 * Powody bez danych z wierszy. Cytują nazwy kolumn i arkuszy (maskowane jak na listach),
 * a komunikat o dacie cytuje KOMÓRKĘ: po przestawieniu kolumn mogłaby to być dowolna treść,
 * więc zostaje sam kształt zapisu („12.03.2024" → „99.99.9999").
 */
const cleanProblem = (problem: string): string => {
  const quotesCell = problem.includes('format daty (');
  return problem.replace(QUOTED, (_, text: string) => {
    const shape = text.replace(/\p{L}/gu, 'a').replace(/\d/g, '9').slice(0, 30);
    return `„${quotesCell ? shape : cleanLabel(text)}"`;
  });
};

export function toLayoutReport(change: LayoutChange): LayoutReportInput {
  return {
    broker: change.broker,
    kind: change.kind,
    missing: cleanLabels(change.missing),
    extra: cleanLabels(change.extra),
    renamed: change.renamed.map((r) => ({ from: r.from, to: cleanLabel(r.to) })),
    details: change.problems.map(cleanProblem),
    headers: cleanLabels(change.headers),
  };
}

/** Zapisuje zgłoszenia i powiadamia admina. Nigdy nie rzuca — nie może zepsuć importu. */
export function recordLayoutChanges(changes: LayoutChange[], userId: string): void {
  for (const change of changes) {
    try {
      const { report, needsAttention } = upsertLayoutReport(toLayoutReport(change), userId);
      if (needsAttention) void notifyLayoutChange(report, userId);
    } catch (err) {
      console.error('[layout-changes] nie udało się zapisać zgłoszenia:', err);
    }
  }
}
