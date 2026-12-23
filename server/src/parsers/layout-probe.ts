import Papa from 'papaparse';
import type { BrokerType, LayoutReport } from 'shared';
import { decodeCSVBuffer } from './encoding.js';
import { markCritical, matchesName, resolveTable, type TableSpec } from './layout-guard.js';
import { normalizeForDetect } from './utils.js';
import { BOSSA_TX_SPEC } from './bossa-transactions.js';
import { BOSSA_OPS_SPEC } from './bossa-operations.js';
import { MBANK_TX_SPEC } from './mbank-transactions.js';
import { MBANK_OPS_SPEC } from './mbank-operations.js';
import { DEGIRO_TX_SPEC } from './degiro-transactions.js';
import { DEGIRO_OPS_SPEC } from './degiro-operations.js';
import { PKO_TX_SPEC } from './pko-transactions.js';
import { ING_TX_SPEC } from './ing-transactions.js';
import { T212_SPEC } from './trading212/t212-columns.js';
import { inspectXtbLayout } from './xtb-layout.js';
import { loadWorkbook } from './xlsx-to-csv.js';

/**
 * Diagnoza pliku, którego nie rozpoznał żaden parser, choć użytkownik wskazał brokera.
 *
 * Rozpoznawanie opiera się na kilku nazwach kolumn, więc zmiana jednej z nich dawała
 * dotąd „plik nie wygląda na eksport" — bez informacji, co się zmieniło. Tu szukamy
 * nagłówka po POZOSTAŁYCH znanych nazwach i porównujemy go ze specyfikacją brokera.
 */

/** Kolejność w liście: transakcje, operacje. */
export const SPECS: Partial<Record<BrokerType, TableSpec<string>[]>> = {
  bossa: [BOSSA_TX_SPEC, BOSSA_OPS_SPEC],
  mbank: [MBANK_TX_SPEC, MBANK_OPS_SPEC],
  degiro: [DEGIRO_TX_SPEC, DEGIRO_OPS_SPEC],
  pko: [PKO_TX_SPEC],
  ing: [ING_TX_SPEC],
  trading212: [T212_SPEC],
};

const HEADER_SCAN_ROWS = 25;

/** Udział kolumn krytycznych, od którego wiersz jest na pewno nagłówkiem, a nie danymi. */
const MIN_KNOWN_SHARE = 0.5;

/** Jaka część krytycznych, nazwanych kolumn specyfikacji stoi w wierszu. */
function knownShare(row: string[], spec: TableSpec<string>): number {
  const cells = row.map((c) => normalizeForDetect(c ?? ''));
  const named = Object.values(spec.columns).filter((c) => c.role === 'critical' && !c.follows);
  return named.filter((c) => cells.some((h) => h && matchesName(h, c.names))).length / named.length;
}

export interface LocatedTable {
  role: 'transactions' | 'operations';
  spec: TableSpec<string>;
  delimiter: string;
  /** Wiersz 0 = nagłówek. */
  rows: string[][];
}

/** Szuka w treści CSV nagłówka brokera po znanych nazwach, także gdy część się zmieniła. */
export function locateTable(content: string, broker: BrokerType): LocatedTable | null {
  const specs = SPECS[broker] ?? [];
  let best: (LocatedTable & { share: number }) | null = null;
  for (const delimiter of [';', ',', '\t']) {
    const { data } = Papa.parse<string[]>(content.trim(), { delimiter, skipEmptyLines: true });
    for (const spec of specs) {
      data.slice(0, HEADER_SCAN_ROWS).forEach((row, i) => {
        const share = knownShare(row, spec);
        if (share >= MIN_KNOWN_SHARE && share > (best?.share ?? 0)) {
          const role = specs.indexOf(spec) === 0 ? 'transactions' : 'operations';
          best = { share, role, spec, delimiter, rows: data.slice(i) };
        }
      });
    }
  }
  return best;
}

/**
 * Czy plik rozpoznany jako `detected` jest raczej ZMIENIONYM plikiem brokera, którego wybrał
 * użytkownik. Bossa z kolumnami „rodzaj;opis" zamiast „tytuł operacji;szczegóły" wygląda jak
 * historia mBanku, a czytana jego parserem gubi operacje. Plik o dokładnie znanym układzie
 * zostaje przy swoim brokerze, bo pomyłka kafelka jest częstsza niż taka zmiana.
 */
export function isLikelyFrom(
  requested: BrokerType,
  detected: BrokerType,
  content: string,
): boolean {
  if (requested === detected || !locateTable(content, requested)) return false;
  const own = locateTable(content, detected);
  return !!own && resolveTable(own.spec, own.rows[0], own.rows.slice(1)).layout.status !== 'ok';
}

function probeCsv(content: string, broker: BrokerType): LayoutReport | null {
  const located = locateTable(content, broker);
  if (!located) return null;
  const { spec, rows } = located;
  const { layout } = resolveTable(spec, rows[0], rows.slice(1));
  if (layout.status !== 'critical') {
    markCritical(
      layout,
      'kolumny są znane, ale nagłówek stoi w innym miejscu albo zmienił się separator.',
    );
  }
  return layout;
}

async function probeXtb(buffer: Buffer): Promise<LayoutReport | null> {
  const wb = await loadWorkbook(buffer).catch(() => null);
  if (!wb) return null;
  const names = wb.worksheets.map((ws) => ws.name);
  const has = (part: string) => names.some((n) => n.toUpperCase().includes(part));
  // Bez żadnego znanego arkusza to po prostu inny plik.
  if (!has('CASH OPERATION') && !has('CLOSED') && !has('OPEN POSITION')) return null;

  const layout = inspectXtbLayout(wb);
  if (!has('CASH OPERATION')) {
    layout.missing.push('arkusz Cash Operation History');
    markCritical(layout, 'brakuje arkusza „Cash Operation History".');
  } else if (layout.status !== 'critical') {
    markCritical(layout, 'w arkuszu operacji gotówkowych nie ma znanego nagłówka.');
  }
  return layout;
}

/** `null` = plik nie przypomina żadnego formatu tego brokera (np. wgrano nie ten plik). */
export async function probeLayout(
  buffer: Buffer,
  broker: BrokerType,
): Promise<LayoutReport | null> {
  if (broker === 'xtb') return probeXtb(buffer);
  return probeCsv(decodeCSVBuffer(buffer), broker);
}
