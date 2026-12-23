import type { LayoutChange, LayoutFileRef } from 'shared';
import { AlertTriangle, Check, FileWarning } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * Import zatrzymany, bo plik różni się od znanego formatu brokera. Zastępuje formularz:
 * ponowne wgranie tego samego pliku nic nie da, więc pokazujemy, co się zmieniło i co dalej.
 */
export function LayoutChangeNotice({
  broker,
  changes,
  matched = [],
  onMatch,
  onRetry,
  onClose,
}: {
  broker: string;
  changes: LayoutChange[];
  /** Pliki, w których użytkownik wskazał już kolumny. */
  matched?: LayoutFileRef[];
  onMatch?: (change: LayoutChange) => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  const isMatched = ({ matchable: m }: LayoutChange) =>
    !!m && matched.some((r) => r.role === m.role && r.index === m.index);
  const canMatch = changes.some((c) => c.matchable);
  const isUnknownFile = changes.every((c) => c.kind === 'unrecognized');
  return (
    // min-w-0: okno jest siatką, więc długa nazwa pliku rozpychałaby je poza ekran telefonu.
    <div className="min-w-0 space-y-4" role="alert">
      <div className="flex items-start gap-2.5 rounded-md border border-warning/30 bg-warning/5 p-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
        <div className="space-y-1 text-sm">
          <p className="font-medium text-warning">
            {isUnknownFile ? 'Nie rozpoznajemy tego pliku' : 'Plik ma inny układ niż dotychczas'}
          </p>
          <p>
            Zatrzymaliśmy import, żeby nie zapisać błędnych kwot.
          </p>
        </div>
      </div>

      <ul className="space-y-3">
        {changes.map((change, i) => (
          <li key={i} className="space-y-2 rounded-md border border-border p-3 text-sm">
            <p className="flex items-center gap-2 font-medium">
              <FileWarning className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="truncate" title={change.fileName}>
                {change.fileName}
              </span>
            </p>
            <ChangeDetails change={change} broker={broker} />
            {isMatched(change) ? (
              <p className="flex items-center gap-1.5 text-success">
                <Check className="h-4 w-4" /> Kolumny wskazane
              </p>
            ) : (
              change.matchable &&
              onMatch && (
                <Button size="sm" onClick={() => onMatch(change)}>
                  Dopasuj kolumny
                </Button>
              )
            )}
          </li>
        ))}
      </ul>

      <div className="space-y-1.5 text-sm">
        <p className="font-medium">Co możesz zrobić</p>
        <ol className="list-decimal space-y-1.5 pl-5 text-foreground/90 marker:text-muted-foreground">
          <li>Sprawdź, czy to właściwy plik: eksport z {broker}, a nie np. inny raport.</li>
          <li>
            Jeśli plik był otwierany w Excelu, pobierz go jeszcze raz i wgraj bez otwierania. Zapis
            w Excelu potrafi zmienić układ.
          </li>
          <li>
            Jeśli to świeży plik, broker zmienił format. Dostaliśmy już automatyczne zgłoszenie
            {isUnknownFile ? '' : ' z nazwami kolumn'}, bez danych z Twojego pliku.{' '}
            {canMatch
              ? 'Nie musisz czekać: wskaż nowe nazwy przyciskiem „Dopasuj kolumny" i sprawdź podgląd przed zapisem.'
              : 'Wgraj go ponownie, gdy dodamy obsługę nowego układu.'}
          </li>
        </ol>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button variant={canMatch ? 'outline' : 'default'} onClick={onRetry}>Wybierz inny plik</Button>
        <Button variant="outline" onClick={onClose}>
          Zamknij
        </Button>
      </div>
    </div>
  );
}

function ChangeDetails({ change, broker }: { change: LayoutChange; broker: string }) {
  if (change.kind === 'unrecognized') {
    return (
      <p className="text-muted-foreground">Nie ma w nim kolumn, które zna import z {broker}.</p>
    );
  }
  // Powód „brakuje kolumn: …" powtarza listy poniżej; pozostałych nie da się tak pokazać.
  const reasons = change.problems.filter(
    (p) => change.missing.length === 0 || !/brakuje (kolumn|sekcji|arkusza)\b/.test(p),
  );
  return (
    <>
      <Names label="Brakuje" names={change.missing} />
      <Names label="Nowe w pliku" names={change.extra} />
      {reasons.map((reason) => (
        <p key={reason}>{reason.charAt(0).toUpperCase() + reason.slice(1)}</p>
      ))}
    </>
  );
}

function Names({ label, names }: { label: string; names: string[] }) {
  if (names.length === 0) return null;
  return (
    <div className="flex flex-wrap items-baseline gap-1.5">
      <span className="text-muted-foreground">{label}:</span>
      {names.map((name) => (
        <span
          key={name}
          className="max-w-full truncate rounded border border-border bg-muted/50 px-1.5 py-0.5 text-xs"
        >
          {name}
        </span>
      ))}
    </div>
  );
}
