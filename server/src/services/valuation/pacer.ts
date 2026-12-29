/**
 * Kolejka jednego serwisu: jedno żądanie naraz i stały odstęp między nimi. Lista
 * kilkudziesięciu spółek otwarta po przerwie nie może uderzyć w serwis serią.
 */
export function createPacer(gapMs: number) {
  let tail: Promise<unknown> = Promise.resolve();
  let lastEnd = 0;
  // Testy podstawiają sieć, więc nie mają na co czekać.
  const gap = process.env.VITEST ? 0 : gapMs;
  return <T>(request: () => Promise<T>): Promise<T> => {
    const run = tail.then(async () => {
      const wait = lastEnd + gap - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      try {
        return await request();
      } finally {
        lastEnd = Date.now();
      }
    });
    tail = run.catch(() => {});
    return run;
  };
}
