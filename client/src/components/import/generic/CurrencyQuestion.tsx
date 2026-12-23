import { useId, useState, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  currencyColumnState,
  currencyLikeColumn,
  type ProfileDraft,
} from '@/lib/generic-profile-builder';
import { ColumnSelect } from './mapping-fields';

/**
 * Pytanie o walutę cen: jedna dla całego pliku ALBO kolumna z pliku. Nie podstawiamy
 * PLN — zakup w dolarach wszedłby wtedy po cichu jako złotowy.
 */

const QUICK_CURRENCIES = ['PLN', 'USD', 'EUR', 'GBP'];

interface Props {
  draft: ProfileDraft;
  sampleRows: string[][];
  setTrade: (patch: Partial<ProfileDraft['trade']>) => void;
}

export function CurrencyQuestion({ draft, sampleRows, setTrade }: Props) {
  const { currencyCol, currencyFallback } = draft.trade;
  const name = useId();
  const [mode, setMode] = useState<'single' | 'column' | null>(null);
  const byColumn = currencyCol >= 0 || mode === 'column';
  const suggested = currencyLikeColumn(draft.headers, sampleRows);
  const columnState = currencyColumnState(draft.trade, sampleRows);

  const single = (
    <Choice
      key="single"
      label="Jedna waluta w całym pliku"
      name={name}
      checked={!byColumn && (mode === 'single' || currencyFallback !== '')}
      onSelect={() => {
        setMode('single');
        // Waluta wpisana dla pustych komórek nie może po cichu objąć całego pliku.
        if (byColumn) setTrade({ currencyCol: -1, currencyFallback: '' });
      }}
    >
      {!byColumn && (
        <CurrencyPicker
          label="Waluta całego pliku"
          value={currencyFallback}
          onValue={(v) => setTrade({ currencyFallback: v })}
        />
      )}
    </Choice>
  );

  const column = (
    <Choice
      key="column"
      label={
        suggested >= 0 ? `Waluta z kolumny „${draft.headers[suggested]}”` : 'Waluta jest w kolumnie'
      }
      name={name}
      checked={byColumn}
      onSelect={() => {
        setMode('column');
        if (!byColumn) setTrade({ currencyCol: suggested, currencyFallback: '' });
      }}
    >
      {byColumn && (
        <div className="space-y-3">
          <div className="space-y-1 sm:max-w-xs">
            <ColumnSelect
              headers={draft.headers}
              sampleRows={sampleRows}
              value={currencyCol}
              onValue={(v) => setTrade({ currencyCol: v, currencyFallback: '' })}
              allowNone={false}
              ariaLabel="Kolumna z walutą"
            />
            {currencyCol >= 0 && currencyCol === suggested && (
              <p className="text-xs text-muted-foreground">
                Upewnij się, że to waluta ceny, a nie waluta rozliczenia.
              </p>
            )}
            {columnState === 'no-codes' && (
              <p className="flex items-start gap-1.5 text-xs text-warning">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />W tej kolumnie
                nie ma kodów walut. Wybierz inną.
              </p>
            )}
          </div>
          {columnState === 'blanks' && (
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">
                Część transakcji ma tu puste pole. W jakiej są walucie?
              </p>
              <CurrencyPicker
                label="Waluta pustych komórek"
                value={currencyFallback}
                onValue={(v) => setTrade({ currencyFallback: v })}
              />
            </div>
          )}
        </div>
      )}
    </Choice>
  );

  return (
    <fieldset className="min-w-0 space-y-2.5">
      <legend className="text-sm font-medium">W jakiej walucie są ceny?</legend>
      {/* Gdy plik ma kolumnę z kodami walut, to ona jest najpewniejszą odpowiedzią. */}
      {suggested >= 0 || currencyCol >= 0 ? [column, single] : [single, column]}
    </fieldset>
  );
}

function Choice({
  name,
  label,
  checked,
  onSelect,
  children,
}: {
  name: string;
  label: string;
  checked: boolean;
  onSelect: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="flex cursor-pointer items-start gap-2 py-0.5 text-sm">
        <input
          id={id}
          type="radio"
          name={name}
          className="mt-0.5 size-4 shrink-0 accent-primary dark:[color-scheme:dark]"
          checked={checked}
          onChange={onSelect}
        />
        <span className="min-w-0 break-words">{label}</span>
      </label>
      {children && <div className="pl-6">{children}</div>}
    </div>
  );
}

/** Najczęstsze waluty jednym kliknięciem, pozostałe z klawiatury. */
function CurrencyPicker({
  label,
  value,
  onValue,
}: {
  label: string;
  value: string;
  onValue: (v: string) => void;
}) {
  const code = value.trim().toUpperCase();
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1.5">
      {QUICK_CURRENCIES.map((c) => (
        <button
          key={c}
          type="button"
          aria-pressed={code === c}
          onClick={() => onValue(c)}
          className={cn(
            'h-8 min-w-12 rounded-md border px-2.5 text-xs font-medium transition-colors',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
            code === c
              ? 'border-primary bg-primary/10 text-foreground'
              : 'border-input text-muted-foreground hover:bg-muted/60 hover:text-foreground',
          )}
        >
          {c}
        </button>
      ))}
      <Input
        className="h-8 w-20 text-xs uppercase placeholder:normal-case"
        maxLength={3}
        placeholder="inna"
        aria-label={`${label}: inny kod`}
        value={QUICK_CURRENCIES.includes(code) ? '' : value}
        onChange={(e) => onValue(e.target.value)}
      />
    </div>
  );
}
