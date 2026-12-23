import { useEffect, useState } from 'react';
import { AlertCircle, AlertTriangle, Loader2, Sparkles } from 'lucide-react';
import type { BrokerType, LayoutMatchColumns, LayoutMatchPreview, LayoutMatchTask } from 'shared';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { AI_SERVICE_LABEL } from '@/lib/ai-service';
import { api } from '@/lib/api-client';
import {
  countPl,
  formatCurrency,
  formatDate,
  formatQuantity,
  PL_OPS,
  PL_TX,
} from '@/lib/formatters';

/**
 * Broker zmienił nazwy kolumn: użytkownik wskazuje nowe (sam albo z podpowiedzią AI),
 * ogląda odczytane wiersze i dopiero wtedy importuje.
 */
export function LayoutMatchPanel({
  file,
  broker,
  onConfirm,
  onBack,
}: {
  file: File;
  broker: BrokerType;
  onConfirm: (columns: LayoutMatchColumns) => void;
  onBack: () => void;
}) {
  const [task, setTask] = useState<LayoutMatchTask | null>(null);
  const [columns, setColumns] = useState<LayoutMatchColumns>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<LayoutMatchPreview | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState<'task' | 'ai' | 'preview' | null>('task');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isCurrent = true;
    api
      .layoutMatchTask(file, broker)
      .then((result) => {
        if (!isCurrent) return;
        if (result.error) return setError(result.error);
        setTask(result);
        setColumns(result.saved ?? {});
      })
      .catch((err: Error) => isCurrent && setError(err.message))
      .finally(() => isCurrent && setBusy(null));
    return () => {
      isCurrent = false;
    };
  }, [file, broker]);

  /** Każda zmiana kolumn unieważnia podgląd, bo zatwierdza się to, co widać. */
  const changeColumns = (next: LayoutMatchColumns) => {
    setColumns(next);
    setPreview(null);
  };

  const run = async (kind: 'ai' | 'preview', action: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const suggest = () =>
    run('ai', async () => {
      if (!task?.aiService) return;
      const result = await api.layoutMatchSuggest(file, broker, task.aiService);
      if (result.error) return setError(result.error);
      changeColumns(result.columns);
      setReasons(result.reasons);
    });

  const showPreview = () =>
    run('preview', async () => {
      const result = await api.layoutMatchPreview(file, broker, columns);
      if (result.error) return setError(result.error);
      setPreview(result);
    });

  const isComplete = !!task && task.fields.every((f) => columns[f.key] != null);

  return (
    <div className="min-w-0 space-y-4">
      <p className="text-sm">
        Wskaż, jak nazywają się teraz kolumny w pliku{' '}
        <span className="font-medium break-words">{file.name}</span>. Przed zapisem zobaczysz
        odczytane wiersze.
      </p>

      {busy === 'task' && <Loader2 className="h-4 w-4 animate-spin" aria-label="Wczytywanie" />}

      {task?.aiService && (
        <div className="space-y-2.5 rounded-md border border-border bg-muted/30 p-3 text-xs">
          <p className="flex items-center gap-2 text-sm font-medium">
            <Sparkles className="h-4 w-4 text-primary" /> Podpowiedź AI
          </p>
          <details>
            <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
              Zobacz dokładnie, co zostanie wysłane
            </summary>
            <pre className="mt-2 max-h-40 overflow-auto rounded bg-muted/50 p-2 font-mono text-[11px] leading-relaxed">
              {task.aiInput}
            </pre>
          </details>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <span>
              Zgadzam się na wysłanie nazw kolumn i do 8 zredagowanych wierszy do usługi AI (
              {AI_SERVICE_LABEL[task.aiService]}). Numery rachunków, nazwiska i e-maile są maskowane.
            </span>
          </label>
          <Button
            size="sm"
            variant="outline"
            disabled={!consent || busy !== null}
            onClick={suggest}
          >
            {busy === 'ai' && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            Zaproponuj dopasowanie
          </Button>
        </div>
      )}

      {task && (
        <div className="space-y-3">
          {task.fields.map(({ key, label }) => (
            <div key={key} className="space-y-1">
              <p className="text-sm">
                Dawniej <span className="font-medium">„{label}”</span>, teraz:
              </p>
              <Select
                value={columns[key] == null ? '' : String(columns[key])}
                onValueChange={(v) => changeColumns({ ...columns, [key]: Number(v) })}
                disabled={busy !== null}
              >
                <SelectTrigger className="w-full min-w-0" aria-label={`Nowa nazwa: ${label}`}>
                  <SelectValue placeholder="Wybierz kolumnę" />
                </SelectTrigger>
                <SelectContent>
                  {task.columns.map((c) => (
                    <SelectItem key={c.index} value={String(c.index)}>
                      {c.header || '(bez nazwy)'}
                      <span className="text-muted-foreground"> · np. {c.samples.join(', ')}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {reasons[key] && (
                <p className="text-xs text-muted-foreground">
                  AI{columns[key] == null ? ' nie znalazło tej kolumny' : ''}: {reasons[key]}
                </p>
              )}
            </div>
          ))}
          <p className="text-xs text-muted-foreground">
            Jeśli którejś kolumny nie ma w pliku, nie wybieraj podobnej. Wróć i poczekaj na obsługę
            nowego układu.
          </p>
        </div>
      )}

      {error && <Problem text={error} />}
      {preview?.problems.map((p) => (
        <Problem key={p} text={p} />
      ))}
      {preview && preview.problems.length === 0 && <PreviewRows preview={preview} />}

      <div className="flex flex-wrap gap-2">
        {preview && preview.problems.length === 0 ? (
          <Button disabled={busy !== null} onClick={() => onConfirm(columns)}>
            Dane się zgadzają, importuj
          </Button>
        ) : (
          <Button disabled={!isComplete || busy !== null} onClick={showPreview}>
            {busy === 'preview' && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            Pokaż podgląd
          </Button>
        )}
        <Button variant="outline" disabled={busy !== null} onClick={onBack}>
          Wróć
        </Button>
      </div>
    </div>
  );
}

function Problem({ text }: { text: string }) {
  return (
    <p className="flex items-start gap-2 text-sm text-destructive" role="alert">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
      {text.charAt(0).toUpperCase() + text.slice(1)}
    </p>
  );
}

function PreviewRows({ preview }: { preview: LayoutMatchPreview }) {
  const { transactions, operations, transactionCount, operationCount, existing } = preview;
  const counts = [
    transactionCount > 0 && countPl(transactionCount, ...PL_TX),
    operationCount > 0 && countPl(operationCount, ...PL_OPS),
  ].filter(Boolean);
  const shown = transactions.length + operations.length;
  return (
    <div className="space-y-2 text-sm">
      <p>
        <span className="font-medium">Odczytano {counts.join(' i ')}.</span>
        {shown < transactionCount + operationCount && ` Pierwsze ${shown}:`} Porównaj z historią u
        brokera.
      </p>
      <ul className="divide-y divide-border rounded-md border border-border">
        {transactions.map((t, i) => (
          <Row
            key={`t${i}`}
            title={`${t.side === 'K' ? 'Kupno' : 'Sprzedaż'} · ${t.paperName}`}
            details={[
              formatDate(t.date),
              `${formatQuantity(t.quantity)} × ${formatCurrency(t.price, t.currency)}`,
              `prowizja ${formatCurrency(t.commission, t.currency)}`,
            ].join(' · ')}
            amount={formatCurrency(t.total, t.currency)}
          />
        ))}
        {operations.map((o, i) => (
          <Row
            key={`o${i}`}
            title={o.description}
            details={formatDate(o.date)}
            amount={formatCurrency(o.amount, o.currency)}
          />
        ))}
      </ul>
      {preview.skippedCount > 0 && (
        <p className="text-muted-foreground">
          Poza importem lub do wyjaśnienia:{' '}
          {countPl(preview.skippedCount, 'wiersz', 'wiersze', 'wierszy')}.
        </p>
      )}
      {existing.matching > 0 && (
        <p className="text-muted-foreground">
          {countPl(existing.matching, 'wiersz', 'wiersze', 'wierszy')} z tego pliku masz już w
          portfelu z tymi samymi danymi. Nie zapiszemy ich drugi raz.
        </p>
      )}
      {preview.warnings.map((w) => (
        <p key={w} className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          {w}
        </p>
      ))}
    </div>
  );
}

function Row({ title, details, amount }: { title: string; details: string; amount: string }) {
  return (
    <li className="flex items-start justify-between gap-3 px-3 py-2">
      <span className="min-w-0">
        <span className="block truncate">{title}</span>
        <span className="block text-xs text-muted-foreground">{details}</span>
      </span>
      <span className="shrink-0 tabular-nums">{amount}</span>
    </li>
  );
}
