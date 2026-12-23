import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Loader2, Sparkles } from 'lucide-react';
import type { AiService, QuarantineRow, SuggestedOperationType } from 'shared';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { AI_SERVICE_LABEL } from '@/lib/ai-service';
import { api } from '@/lib/api-client';

/** Rodzaj wpisu wybierany w skrzynce — mapuje na istniejący dialog dodawania. */
export type ClassifyKind = 'trade' | 'dividend' | 'deposit' | 'cost' | 'fx';

/** Wybór typu; `costCategory` to `value` z ADD_CATEGORIES (tylko dla `cost`). */
export interface Classification {
  kind: ClassifyKind;
  costCategory?: string;
}

const SUGGESTIONS: Record<
  SuggestedOperationType,
  { label: string; classification?: Classification }
> = {
  trade: { label: 'Kupno / sprzedaż papieru', classification: { kind: 'trade' } },
  dividend: { label: 'Dywidenda', classification: { kind: 'dividend' } },
  deposit: { label: 'Wpłata', classification: { kind: 'deposit' } },
  withdrawal: { label: 'Wypłata', classification: { kind: 'deposit' } },
  fx: { label: 'Wymiana walut', classification: { kind: 'fx' } },
  fee: { label: 'Opłata', classification: { kind: 'cost', costCategory: 'fee' } },
  trade_fee: {
    label: 'Podatek transakcyjny / swap',
    classification: { kind: 'cost', costCategory: 'trade_fee' },
  },
  commission_refund: {
    label: 'Zwrot prowizji',
    classification: { kind: 'cost', costCategory: 'commission_refund' },
  },
  interest: { label: 'Odsetki', classification: { kind: 'cost', costCategory: 'interest' } },
  other: { label: 'Inne', classification: { kind: 'cost', costCategory: 'other' } },
  // Skrzynka nie ma wpisu tego rodzaju; typ dodaje administrator po zgłoszeniu.
  capital_return: { label: 'Zwrot kapitału' },
  manual: { label: 'Nie wiadomo' },
};

/** Czy przy wierszu stoi przycisk „Zaksięguj jako…" (wtedy to on jest główny). */
export function hasBookableSuggestion(row: QuarantineRow): boolean {
  return (
    row.status === 'pending' &&
    !!row.aiSuggestion &&
    !!SUGGESTIONS[row.aiSuggestion.category].classification
  );
}

/** Gotowa podpowiedź; zapis następuje dopiero w dialogu dodawania. */
export function TypeSuggestionNote({
  row,
  onAccept,
}: {
  row: QuarantineRow;
  onAccept: (classification: Classification) => void;
}) {
  if (!row.aiSuggestion || row.status !== 'pending') return null;
  const { category, reason } = row.aiSuggestion;
  const { label, classification } = SUGGESTIONS[category];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-border bg-muted/30 p-3 text-sm">
      <div className="min-w-0 flex-1 basis-60">
        <p className="flex items-center gap-2 font-medium">
          <Sparkles className="h-4 w-4 shrink-0 text-primary" />
          {category === 'manual' ? 'AI nie wie, co to za operacja' : `Podpowiedź AI: ${label}`}
        </p>
        <p className="mt-0.5 break-words text-xs text-muted-foreground">
          {reason}
          {!classification && ' Wybierz typ ręcznie albo zgłoś wiersz.'}
        </p>
      </div>
      {classification && (
        <Button size="sm" className="text-xs" onClick={() => onAccept(classification)}>
          Zaksięguj jako: {label}
        </Button>
      )}
    </div>
  );
}

/** Zgoda na wysłanie jednego wiersza do AI — z dosłownym podglądem treści. */
export function TypeSuggestionDialog({
  row,
  aiService,
  onClose,
  onDone,
}: {
  row: QuarantineRow;
  aiService: AiService;
  onClose: () => void;
  onDone: () => void;
}) {
  const [consent, setConsent] = useState(false);
  const input = useQuery({
    queryKey: ['quarantine-ai-input', row.id],
    queryFn: () => api.getTypeSuggestionInput(row.id),
  });
  const suggest = useMutation({
    mutationFn: () => api.suggestOperationType(row.id, aiService),
    onSuccess: () => {
      onDone();
      onClose();
    },
  });
  const error = input.error ?? suggest.error;

  return (
    <Dialog open onOpenChange={(o) => !o && !suggest.isPending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Zapytać AI, co to za operacja?</DialogTitle>
          <DialogDescription>
            AI podpowie typ, a Ty zdecydujesz, czy go zaksięgować. Podpowiedź obejmie wszystkie
            wiersze tego typu.
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-3 text-sm">
          <div>
            <p className="text-xs text-muted-foreground">Zostanie wysłane dokładnie to:</p>
            <pre className="mt-1 max-h-40 overflow-auto rounded bg-muted/50 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words">
              {input.data?.aiInput ?? '…'}
            </pre>
          </div>
          <label className="flex items-start gap-2 text-xs">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <span>
              Zgadzam się na wysłanie tej treści do usługi AI ({AI_SERVICE_LABEL[aiService]}).
            </span>
          </label>
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error.message}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={suggest.isPending}>
            Anuluj
          </Button>
          <Button
            onClick={() => suggest.mutate()}
            disabled={!consent || !input.data || suggest.isPending}
          >
            {suggest.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Zapytaj AI
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
