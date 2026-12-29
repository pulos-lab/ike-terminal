import { useState } from 'react';
import { currentValue, isAllowedValue, type SheetKey, type SheetValues } from 'shared';
import type { ValuationSheet } from 'shared';
import { formatNumber } from '@/lib/formatters';
import { fieldFormat, formatOwn, isKnownField, parseDecimal } from '@/lib/valuation-format';
import { cn } from '@/lib/utils';

/**
 * Jedno pole arkusza. Wynik przelicza się przy każdym znaku, a zapis, którego nie
 * da się odczytać (np. sam minus), tylko oznacza pole — liczy się ostatnia dobra wartość.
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
  const { divisor, decimals } = fieldFormat(name, unit);
  const value = currentValue(sheet, values, name);
  const own = values[name] != null;
  const shown =
    value == null
      ? ''
      : own
        ? formatOwn(value / divisor, decimals)
        : formatNumber(value / divisor, decimals);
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

  return (
    <input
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
        'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
        'aria-invalid:border-loss aria-invalid:ring-loss/30',
        assumption ? 'border-warning/50 bg-warning/15' : 'border-border bg-background',
        own && 'font-semibold',
        className,
      )}
    />
  );
}
