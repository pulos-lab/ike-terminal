import type { ProfileLint } from 'shared';
import { AlertTriangle, Info } from 'lucide-react';

/**
 * Panel lintów podglądu — uwidacznia „ciche" błędy profilu (waluta rozliczenia
 * przyjęta zamiast mapowanej, brak godziny, ticker z regexa, wysoki odsetek
 * pominięć), których nie widać w samych liczbach. Doradczy: NIE blokuje commitu.
 * Wspólny dla kreatora (PreviewTable) i panelu kuracji admina (dry-run).
 *
 * Komunikat = „co się dzieje. Co z tego wynika." — pierwsze zdanie jest wyróżnione,
 * żeby listę dało się przejrzeć bez czytania całości.
 */
export function LintsPanel({ lints, className }: { lints?: ProfileLint[]; className?: string }) {
  if (!lints || lints.length === 0) return null;
  const warnings = lints.filter((l) => l.severity === 'warning');
  const sorted = [...warnings, ...lints.filter((l) => l.severity !== 'warning')];

  return (
    <div
      className={`rounded-md border p-3 ${
        warnings.length > 0 ? 'border-warning/30 bg-warning/5' : 'border-border bg-muted/30'
      } ${className ?? ''}`}
    >
      <p className="text-sm font-semibold">
        {warnings.length > 0 ? `Do sprawdzenia (${warnings.length})` : 'Warto wiedzieć'}
      </p>
      <ul className="mt-2 space-y-2">
        {sorted.map((l, i) => {
          const [lead, rest] = splitLead(l.message);
          const Icon = l.severity === 'warning' ? AlertTriangle : Info;
          return (
            <li key={`${l.code}-${l.sheet ?? ''}-${i}`} className="flex gap-2 text-xs">
              <Icon
                aria-hidden
                className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                  l.severity === 'warning' ? 'text-warning' : 'text-muted-foreground'
                }`}
              />
              <p className="min-w-0 max-w-[75ch] text-muted-foreground">
                <span className="font-medium text-foreground">
                  {l.sheet && `[${l.sheet}] `}
                  {lead}
                </span>
                {rest && ` ${rest}`}
              </p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Pierwsze zdanie i reszta; skróty („np. akcje") nie kończą zdania, bo dalej jest mała litera. */
function splitLead(message: string): [string, string] {
  const m = /^(.+?\.)\s+(?=\p{Lu})(.+)$/su.exec(message);
  return m ? [m[1], m[2]] : [message, ''];
}
