import { useEffect, useState } from 'react';

const DURATION_MS = 500;

/** Ustawienie systemowe „ogranicz ruch” — wtedy liczby zmieniają się od razu. */
function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Wartość, która po zmianie dochodzi do nowej w pół sekundy zamiast przeskakiwać —
 * widać, że kursy właśnie się odświeżyły i w którą stronę poszły.
 *
 * Pierwsza wartość pokazuje się od razu (nic nie „nabija się” od zera). Zmiana portfela
 * też nie animuje: `resetQueries` czyści dane, więc komponent montuje się od nowa.
 */
export function useTweenedNumber(value: number): number {
  const [tween, setTween] = useState({ from: value, to: value, shown: value });

  if (!Object.is(tween.to, value)) {
    const jump = !Number.isFinite(tween.shown) || !Number.isFinite(value) || prefersReducedMotion();
    const from = jump ? value : tween.shown;
    setTween({ from, to: value, shown: from });
  }

  const { from, to } = tween;
  useEffect(() => {
    if (Object.is(from, to)) return;
    let frame = 0;
    let start: number | null = null;
    const step = (now: number) => {
      start ??= now;
      const t = Math.min(1, (now - start) / DURATION_MS);
      const shown = t === 1 ? to : from + (to - from) * (1 - (1 - t) ** 3);
      setTween((prev) => (Object.is(prev.to, to) ? { ...prev, shown } : prev));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [from, to]);

  return tween.shown;
}
