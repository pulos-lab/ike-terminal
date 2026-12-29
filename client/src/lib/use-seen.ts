import { useEffect, useState, type RefObject } from 'react';

/** Czy element choć raz wszedł na ekran. Bez IntersectionObserver uznajemy, że tak. */
export function useSeen(ref: RefObject<Element | null>, threshold = 0.4): boolean {
  const [seen, setSeen] = useState(() => typeof IntersectionObserver !== 'function');

  useEffect(() => {
    if (seen || !ref.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
      },
      { threshold },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [ref, seen, threshold]);

  return seen;
}
