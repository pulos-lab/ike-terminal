/* eslint-disable no-console */
/**
 * Dane do wyceny spółek NA ŻYWO: pobiera komplet z Yahoo, SEC, Nasdaq
 * i BiznesRadaru i pokazuje wynik kontroli. Nie zapisuje odpowiedzi do bazy.
 *
 *   npm run check:valuation -w server
 *   npm run check:valuation -w server -- --ticker=NVDA,CDR.WA
 */
import {
  collectCompany,
  liveDeps,
  toSnapshot,
} from '../src/services/valuation/company-snapshot.js';
import { createSourceCache } from '../src/services/valuation/source-cache.js';

const arg = process.argv.find((a) => a.startsWith('--ticker='));
const symbols = arg ? arg.slice('--ticker='.length).split(',') : ['NFLX', 'TSM', 'XTB.WA'];
const cache = createSourceCache({ dbFile: ':memory:' });
const deps = liveDeps(cache);
const mln = (x: number | null | undefined) => (x == null ? '—' : (x / 1e6).toFixed(0));

let failures = 0;
for (const symbol of symbols) {
  const result = await collectCompany(symbol, deps, cache, Date.now());
  if (result.status !== 'ok') {
    failures++;
    console.log(`\n✗ ${symbol}: ${result.status}`);
    continue;
  }
  const s = toSnapshot(result.collected, new Date().toISOString().slice(0, 10), Date.now());
  const { data, facts, report } = s;
  console.log(`\n${report.status === 'blocked' ? '✗' : '✓'} ${symbol} ${s.name}: ${report.status}`);
  console.log(
    '  źródła',
    Object.entries(s.sources)
      .map((x) => x.join('='))
      .join(' '),
  );
  console.log(
    `  akcje ${mln(report.use.shares)} mln (${report.use.sharesFrom?.source} ${report.use.sharesFrom?.asOf}, rozwodnienie ${mln(report.use.sharesFrom?.dilution)}), przychody ${mln(report.use.lastRevenue)} mln ${data.reportingCurrency} (${data.annual.at(-1)?.end})`,
    `TTM ${mln(s.ttmRevenue?.value)} (${s.ttmRevenue ? `${s.ttmRevenue.source} do ${s.ttmRevenue.end}` : 'brak'})`,
  );
  console.log(
    `  gotówka ${mln(facts.cash?.value)} (${facts.cash?.source} ${facts.cash?.end}), dług ${mln(facts.debt?.value)} (${facts.debt?.end}), prognozy ${data.estimates.map((e) => e.end).join(' ')}, EPS Nasdaq ${facts.epsOutlook.length} lat`,
  );
  console.log(
    '  lata',
    data.annual
      .map(
        (y) =>
          `${y.end}: ${Object.entries(y.revenue)
            .map(([k, v]) => `${k} ${mln(v)}`)
            .join('/')}`,
      )
      .join(' | '),
  );
  for (const f of report.findings) console.log(`  ${f.level.padEnd(5)} ${f.id}: ${f.message}`);
}
process.exit(failures > 0 ? 1 : 0);
