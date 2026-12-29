/** Po tylu żądaniach z rzędu bez odpowiedzi dajemy serwisowi spokój. */
const MAX_SILENT = 2;
const PAUSE_MS = 15 * 60_000;

/** Przekroczony czas albo zerwane połączenie, a nie odmowa czy nieczytelna odpowiedź. */
const isSilence = (err: unknown): boolean =>
  err instanceof Error &&
  (err.name === 'TimeoutError' ||
    (err instanceof TypeError && /^(fetch failed|terminated)$/.test(err.message)));

/**
 * Kolejka jednego serwisu: jedno żądanie naraz i stały odstęp między nimi. Lista
 * kilkudziesięciu spółek otwarta po przerwie nie może uderzyć w serwis serią.
 *
 * Serwis, który milczy, wstrzymuje kolejkę dla wszystkich spółek: inaczej każda
 * czekałaby osobno do limitu czasu (Nasdaq na produkcji: 19 spółek × 12 s).
 * Żądanie musi przepuścić błąd sieci na zewnątrz, bo po nim poznajemy milczenie.
 */
export function createPacer(
  gapMs: number,
  // Testy podstawiają sieć, więc nie mają na co czekać, a błąd z jednego nie może wstrzymać innych.
  { pauseMs = process.env.VITEST ? 0 : PAUSE_MS, now = () => Date.now() } = {},
) {
  let tail: Promise<unknown> = Promise.resolve();
  let lastEnd = 0;
  let silent = 0;
  let pausedUntil = 0;
  const gap = process.env.VITEST ? 0 : gapMs;
  return <T>(request: () => Promise<T>): Promise<T> => {
    const run = tail.then(async () => {
      if (now() < pausedUntil) throw new Error('przerwa, bo serwis nie odpowiadał');
      const wait = lastEnd + gap - now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      try {
        const result = await request();
        silent = 0;
        return result;
      } catch (err) {
        silent = isSilence(err) ? silent + 1 : 0;
        if (silent >= MAX_SILENT) pausedUntil = now() + pauseMs;
        throw err;
      } finally {
        lastEnd = now();
      }
    });
    tail = run.catch(() => {});
    return run;
  };
}
