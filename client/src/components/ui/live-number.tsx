import { useState } from 'react';
import { useTweenedNumber } from '@/lib/use-tweened-number';

/** Liczba z kursów na żywo: po odświeżeniu płynnie dochodzi do nowej wartości. */
export function LiveNumber({
  value,
  format,
}: {
  value: number;
  format: (value: number) => string;
}) {
  return <>{format(useTweenedNumber(value))}</>;
}

/**
 * Krótkie rozświetlenie komórki, której wartość właśnie się zmieniła (nie przy pierwszym
 * pokazaniu). Rodzic musi mieć `relative`.
 */
export function ChangeFlash({ value }: { value: number | null | undefined }) {
  const [seen, setSeen] = useState({ value, changes: 0 });
  if (!Object.is(seen.value, value)) setSeen({ value, changes: seen.changes + 1 });
  // `key` montuje element od nowa, więc animacja rusza przy każdej kolejnej zmianie.
  return seen.changes > 0 ? (
    <span key={seen.changes} data-test-id="change-flash" className="change-flash" aria-hidden />
  ) : null;
}
