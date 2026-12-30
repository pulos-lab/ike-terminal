import { useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { currentValue, isAllowedValue, type SheetKey, type SheetValues } from 'shared';
import type { ValuationSheet } from 'shared';
import {
  fieldFormat,
  fieldText,
  isKnownField,
  parseDecimal,
  withoutOwn,
} from '@/lib/valuation-format';
import { cn } from '@/lib/utils';

/**
 * Jedno pole arkusza. Wynik przelicza się przy każdym znaku, a zapis, którego nie
 * da się odczytać (np. sam minus), tylko oznacza pole — liczy się ostatnia dobra wartość.
 * Zmienione pole ma ramkę i strzałkę, która przywraca propozycję albo dane.
 */
export function SheetField({
  sheet,
  values,
  name,
  label,
  unit,
  onChange,
  className,
}: {
  sheet: ValuationSheet;
  values: SheetValues;
  name: SheetKey;
  label: string;
  unit: number;
  onChange: (key: SheetKey, value: number | null) => void;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { divisor } = fieldFormat(name, unit);
  // Puste założenie to też zmiana.
  const changed = values[name] !== undefined;
  const original = withoutOwn(values, name);
  const shown = fieldText(sheet, values, name, unit);
  // Gotówki spółki finansowej nie znamy, więc zero jest założeniem, nie daną.
  const assumption = !isKnownField(name) || (name === 'netCash' && sheet.hints.isFinancial);

  const change = (text: string) => {
    setDraft(text);
    if (text.trim() === '') {
      setInvalid(false);
      onChange(name, null);
      return;
    }
    const number = parseDecimal(text);
    const next = number == null ? null : number * divisor;
    const ok = next != null && isAllowedValue(name, next);
    setInvalid(!ok);
    if (ok) onChange(name, next);
  };

  const resetText = `Przywróć ${assumption ? 'propozycję' : 'dane'}: ${
    fieldText(sheet, original, name, unit) || 'puste pole'
  }`;

  return (
    <span className={cn('relative block w-full', className)}>
      <input
        ref={input}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        enterKeyHint="next"
        data-sheet-field
        aria-label={label}
        aria-invalid={invalid || undefined}
        title={invalid ? 'Tej wartości nie da się użyć' : undefined}
        value={draft ?? shown}
        onFocus={(e) => {
          setDraft(shown);
          e.currentTarget.select();
        }}
        onChange={(e) => change(e.target.value)}
        onBlur={() => {
          setDraft(null);
          setInvalid(false);
        }}
        className={cn(
          'h-[38px] w-full rounded-md border px-1.5 text-right text-base tabular-nums outline-none transition-colors hover:border-muted-foreground md:h-[30px] md:px-2 md:text-sm',
          assumption ? 'border-warning/50 bg-warning/15' : 'border-border bg-background',
          changed && 'border-primary pl-6 ring-1 ring-primary md:pl-7',
          'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
          'aria-invalid:border-loss aria-invalid:ring-loss/30',
        )}
      />
      {changed && (
        <button
          type="button"
          aria-label={`${label}: ${resetText}`}
          title={resetText}
          onClick={(e) => {
            onChange(name, currentValue(sheet, original, name));
            // Z klawiatury fokus nie może zginąć razem z przyciskiem; na telefonie nie otwieramy klawiatury.
            if (e.detail === 0) input.current?.focus();
            // Fokus wstawił jeszcze starą wartość.
            setDraft(null);
          }}
          className="absolute inset-y-0 left-0 flex w-6 items-center justify-center rounded-md text-primary outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:w-7"
        >
          <RotateCcw className="size-3.5" aria-hidden />
        </button>
      )}
    </span>
  );
}
