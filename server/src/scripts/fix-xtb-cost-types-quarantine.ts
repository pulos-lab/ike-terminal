/* eslint-disable no-console */
/**
 * One-shot: księguje wiersze XTB ze skrzynki „Do wyjaśnienia" odrzucone jako
 * nieznany typ, zanim parser nauczył się "Stamp duty" i "Custody fee".
 * Poprawka parsera działa tylko na nowe importy; plików nie przechowujemy,
 * więc operacje odtwarzamy z surowych wierszy kwarantanny.
 * Logika: `services/xtb-quarantine-reprocess.ts` (`reprocessXtbCostQuarantine`).
 *
 * Bezpieczeństwo:
 *   - Domyślnie DRY-RUN; --apply zapisuje, --only=ID ogranicza do portfela
 *   - Dedup jak przy imporcie — koszt dodany już ręcznie (ta sama data, kwota,
 *     waluta i ticker) się nie zdubluje
 *   - Idempotentny: wiersze po zapisie mają status 'resolved', drugi przebieg = 0
 *   - Rusza wyłącznie wiersze 'pending'/'reported'; zignorowane przez
 *     użytkownika zostają zignorowane
 *
 * Usage (lokalnie):
 *   npm run fix:xtb-cost-types-quarantine -w server              # dry-run
 *   npm run fix:xtb-cost-types-quarantine -w server -- --apply
 *
 * Production (tylko dist, DATA_DIR OBOWIĄZKOWY, proces jako właściciel data/):
 *   ssh root@tixterminal.app 'cd /opt/ike-terminal/app && sudo -u ike-terminal DATA_DIR=/opt/ike-terminal/data node server/dist/scripts/fix-xtb-cost-types-quarantine.js'
 *   # … --apply, potem: systemctl restart ike-terminal (memo historii jest in-memory)
 */

import { readdirSync } from 'node:fs';
import { basename } from 'node:path';
import { config } from '../config.js';
import { reprocessXtbCostQuarantine } from '../services/xtb-quarantine-reprocess.js';

const EXCLUDED = new Set(['auth.db', 'price_history.db', 'bug-reports.db', 'import_profiles.db']);

function listPortfolios(): string[] {
  return readdirSync(config.dataDir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.db') && !EXCLUDED.has(e.name))
    .map((e) => basename(e.name, '.db'))
    .sort();
}

function pad(s: string, n: number): string {
  return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length);
}

async function main() {
  const apply = process.argv.includes('--apply');
  const only = process.argv.find((a) => a.startsWith('--only='))?.slice('--only='.length);
  const portfolios = only ? [only] : listPortfolios();

  console.log(`Skanowanie ${portfolios.length} portfela/i w ${config.dataDir}`);
  console.log(`Tryb: ${apply ? 'APPLY (zapisuje zmiany)' : 'DRY-RUN (tylko podgląd)'}\n`);

  let totalRows = 0;
  let totalErrors = 0;
  let totalInserted = 0;
  let totalResolved = 0;
  for (const pid of portfolios) {
    let result;
    try {
      result = await reprocessXtbCostQuarantine(pid, { apply });
    } catch (err: any) {
      // Baza bez tabeli import_quarantine (stary portfel) albo uszkodzona.
      if (!/no such table/.test(err.message)) console.error(`  ${pid}: BŁĄD — ${err.message}`);
      continue;
    }
    if (result.items.length === 0) continue;
    totalRows += result.items.length;

    console.log(`── ${pid}: ${result.items.length} wiersz(y)`);
    for (const it of result.items) {
      const o = it.op;
      const line = o
        ? `${o.date.slice(0, 10)} ${pad(o.operationType, 9)} ${pad(String(o.amount), 10)} ${o.currency} ${pad(o.ticker ?? '—', 10)} ${o.description}`
        : `NIE DA SIĘ: ${it.error}`;
      console.log(`   #${pad(String(it.quarantineId), 6)} ${pad(it.status, 9)} ${line}`);
      if (!o) totalErrors++;
    }
    console.log(
      `   plik(i): ${[...new Set(result.items.map((i) => i.fileName ?? '?'))].join(', ')}`,
    );
    if (result.alreadyPresent > 0) {
      console.log(`   już w portfelu (dedup pominie): ${result.alreadyPresent}`);
    }
    if (apply) {
      totalInserted += result.inserted;
      totalResolved += result.resolved;
      console.log(`   ✔ wstawiono ${result.inserted}, rozwiązano w skrzynce ${result.resolved}`);
    }
    console.log('');
  }

  console.log('─'.repeat(80));
  console.log(`Wierszy: ${totalRows}, nie do przetworzenia: ${totalErrors}`);
  if (!apply) {
    console.log('DRY-RUN — nic nie zostało zapisane. Uruchom z --apply, żeby zaksięgować.');
    return;
  }
  console.log(`Wstawiono ${totalInserted} operacji, rozwiązano ${totalResolved} wierszy skrzynki.`);
  console.log('Zrestartuj serwer (systemctl restart ike-terminal) — memo historii jest in-memory.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
