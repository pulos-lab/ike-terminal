import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { alignSaved, type SheetValues, type ValuationResponse } from 'shared';
import { api } from '@/lib/api-client';
import { isDemoMode } from '@/lib/demo';
import { errorToast } from '@/lib/error-toast';
import { QUERY_KEYS } from '@/lib/query-keys';

const SAVE_DELAY_MS = 700;

export type SaveState = 'idle' | 'saving' | 'saved' | 'failed' | 'demo';

/** Założenia użytkownika: od razu na ekranie, a na serwer chwilę po ostatniej zmianie. */
export function useSheetValues(data: ValuationResponse, firstYearEnd: string) {
  const { symbol } = data;
  const queryClient = useQueryClient();
  const [initial] = useState(() =>
    data.saved ? alignSaved(data.saved, firstYearEnd) : { values: {}, shifted: 0 },
  );
  const [values, setValues] = useState<SheetValues>(initial.values);
  const unsaved = useRef<SheetValues | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [demo] = useState(isDemoMode);

  const { mutate, status } = useMutation({
    mutationFn: (next: SheetValues) => api.saveValuation(symbol, { firstYearEnd, values: next }),
    // Kolejno, nie równolegle: spóźniony starszy zapis nadpisałby nowszy.
    scope: { id: `valuation-${symbol}` },
    onError: (err) => errorToast('Nie udało się zapisać założeń', err),
  });

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const next = unsaved.current;
    if (!next) return;
    unsaved.current = null;
    // Odświeżenie kursu w toku niesie jeszcze poprzedni zapis.
    void queryClient.cancelQueries({ queryKey: QUERY_KEYS.valuation(symbol) });
    // Powrót na ekran ma pokazać to, co wpisano, także zanim serwer odpowie.
    queryClient.setQueryData<ValuationResponse>(
      QUERY_KEYS.valuation(symbol),
      (old) => old && { ...old, saved: { firstYearEnd, values: next } },
    );
    mutate(next);
  }, [firstYearEnd, mutate, queryClient, symbol]);

  // Wyjście z ekranu przed upływem opóźnienia nie może zgubić zmiany.
  useEffect(() => flush, [flush]);

  const update = useCallback(
    (next: SheetValues) => {
      setValues(next);
      if (demo) return;
      unsaved.current = next;
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, SAVE_DELAY_MS);
    },
    [demo, flush],
  );

  const state: SaveState = demo
    ? 'demo'
    : status === 'pending'
      ? 'saving'
      : status === 'error'
        ? 'failed'
        : status === 'success'
          ? 'saved'
          : 'idle';
  return { values, update, state, retry: () => mutate(values), shifted: initial.shifted };
}
