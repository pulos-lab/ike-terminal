import type { ReactNode } from 'react';
import {
  currentValue,
  valueScenarios,
  type ScenarioField,
  type SheetKey,
  type SheetValues,
  type Triple,
  type ValuationSheet,
} from 'shared';
import { formatNumber } from '@/lib/formatters';
import { cn } from '@/lib/utils';
import { sheetUnit, yearLabel } from '@/lib/valuation-format';
import { SheetField } from './SheetField';

export const SCENARIOS = ['Pesymistyczny', 'Bazowy', 'Optymistyczny'] as const;
export const INDEXES = [0, 1, 2] as const;
export type Index = (typeof INDEXES)[number];

export const tone = (value: number | null) =>
  value == null ? undefined : value >= 0 ? 'text-gain' : 'text-loss';

export interface SheetProps {
  sheet: ValuationSheet;
  values: SheetValues;
  onChange: (key: SheetKey, value: number | null) => void;
}

/** Wspólne dla wszystkich części arkusza: wyniki, zapis liczb i pola. */
export function sheetTools({ sheet, values, onChange }: SheetProps) {
  const { size, name } = sheetUnit(sheet);
  const big = size === 1e6 ? 0 : 1;
  const field = (key: SheetKey, label: string, className?: string) => (
    <SheetField
      sheet={sheet}
      values={values}
      unit={size}
      onChange={onChange}
      name={key}
      label={label}
      className={className}
    />
  );
  return {
    results: valueScenarios(sheet, values),
    at: (key: SheetKey) => currentValue(sheet, values, key),
    years: INDEXES.map((add) => yearLabel(sheet.firstYearEnd, add)) as Triple<string>,
    unit: `${name} ${sheet.currency}`,
    amount: (value: number | null, decimals = big) =>
      value == null ? '—' : formatNumber(value / size, decimals),
    field,
    scenarioField: (key: ScenarioField, i: Index, label: string) =>
      field(`${key}.${i}`, `${label}, ${SCENARIOS[i].toLowerCase()}`),
  };
}

/** Pod liczbą jest dymek ze szczegółami. */
export const UNDERLINE =
  'underline decoration-muted-foreground decoration-dotted underline-offset-4';

export const plain = (value: number | null) => (value == null ? '—' : formatNumber(value));
/** Sama liczba, bo znak procentu stoi już w nagłówku. */
export const percent = (value: number | null) =>
  value == null ? '—' : formatNumber(value * 100, 1);

export function Card({
  title,
  children,
  className,
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label={title}
      className={cn('rounded-xl border border-border bg-card pt-3.5', className)}
    >
      <h2 className="px-3 text-[15px] font-semibold md:px-[18px]">{title}</h2>
      {children}
    </section>
  );
}
