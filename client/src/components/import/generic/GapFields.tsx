import { useState } from 'react';
import { CheckCircle2, CircleHelp } from 'lucide-react';
import { countPl } from '@/lib/formatters';
import {
  sideAssignmentOf,
  sideColumnValues,
  type DraftScore,
  type ProfileDraft,
  type ScoredField,
} from '@/lib/generic-profile-builder';
import { CurrencyQuestion } from './CurrencyQuestion';
import { ColumnSelect, DateFormatHint, DateFormatSelect, Field, FIELD_GRID } from './mapping-fields';
import { SideMapping } from './SideMapping';

/**
 * Karta „uzupełnij brakujące pola" (gałąź NEAR kreatora). Pyta TYLKO o pola, których
 * heurystyka nie zmapowała pewnie (`score.gaps`), a rozpoznane wymienia w jednej linijce.
 * Edytuje ten sam `ProfileDraft` co pełny `MappingEditor`, więc „Pokaż podgląd" działa
 * tak samo.
 *
 * Zadane pytanie ZOSTAJE na ekranie po odpowiedzi: dawniej pole znikało w połowie
 * wpisywania i nie dało się poprawić wyboru. Montować z `key` per tabela.
 */

const ORDER: ScoredField[] = ['date', 'paperName', 'quantity', 'price', 'side', 'currency'];

const FIELDS: Record<ScoredField, { label: string; recognized: string; todo: string }> = {
  date: { label: 'Data transakcji', recognized: 'data', todo: 'wskaż datę' },
  paperName: { label: 'Nazwa papieru / ticker', recognized: 'papier', todo: 'wskaż papier' },
  quantity: { label: 'Ilość', recognized: 'ilość', todo: 'wskaż ilość' },
  price: { label: 'Cena', recognized: 'cena', todo: 'wskaż cenę' },
  side: {
    label: 'Kupno i sprzedaż',
    recognized: 'kupno i sprzedaż',
    todo: 'wskaż kupno i sprzedaż',
  },
  currency: { label: 'Waluta', recognized: 'waluta', todo: 'podaj walutę' },
};

const COLUMN_KEYS = {
  paperName: 'paperNameCol',
  quantity: 'quantityCol',
  price: 'priceCol',
} as const;

interface Props {
  draft: ProfileDraft;
  sampleRows: string[][];
  score: DraftScore;
  onChange: (next: ProfileDraft) => void;
}

const sideKey = ({ trade: t }: ProfileDraft) =>
  JSON.stringify([t.sideStrategy, t.sideCol, t.buyValues, t.sellValues]);

export function GapFields({ draft, sampleRows, score, onChange }: Props) {
  const [initial] = useState({ gaps: score.gaps, side: sideKey(draft) });
  const setTrade = (patch: Partial<ProfileDraft['trade']>) =>
    onChange({ ...draft, trade: { ...draft.trade, ...patch } });

  // Ocena zna tylko typowe nazwy (K/S, BUY/SELL), więc „Nabycie" przypisane ręcznie
  // zostawałoby luką na zawsze.
  const sideAssigned =
    sideKey(draft) !== initial.side &&
    draft.trade.sideStrategy === 'column' &&
    sideColumnValues(sampleRows, draft.trade.sideCol).some(
      (v) => sideAssignmentOf(draft.trade, v) !== 'skip',
    );
  const open = score.gaps.filter((f) => !(f === 'side' && sideAssigned));
  const asked = ORDER.filter((f) => initial.gaps.includes(f) || score.gaps.includes(f));
  const recognized = ORDER.filter((f) => !asked.includes(f)).map((f) => FIELDS[f].recognized);
  const columns = asked.filter((f) => f !== 'side' && f !== 'currency');

  return (
    <div className="space-y-4 rounded-md border border-border bg-muted/30 p-4">
      <div className="space-y-1">
        <p role="status" className="flex items-start gap-2 text-sm font-semibold">
          {open.length === 0 ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
          ) : (
            <CircleHelp className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
          )}
          {open.length === 0
            ? 'Wszystko gotowe, możesz pokazać podgląd'
            : `Prawie gotowe, ${
                open.length === 1
                  ? FIELDS[open[0]].todo
                  : `uzupełnij ${countPl(open.length, 'pole', 'pola', 'pól')}`
              }`}
        </p>
        {recognized.length > 0 && (
          <p className="pl-6 text-xs text-muted-foreground">Rozpoznane: {recognized.join(', ')}.</p>
        )}
      </div>

      {columns.length > 0 && (
        <div className={FIELD_GRID}>
          {columns.map((field) => {
            if (field === 'date') {
              return (
                <div key="date" className="contents">
                  <Field label={FIELDS.date.label}>
                    <ColumnSelect
                      headers={draft.headers}
                      sampleRows={sampleRows}
                      value={draft.trade.dateCol}
                      onValue={(v) => setTrade({ dateCol: v })}
                      allowNone={false}
                    />
                  </Field>
                  <Field label="Format daty">
                    <DateFormatSelect
                      value={draft.trade.dateFormat}
                      onValue={(v) => setTrade({ dateFormat: v })}
                    />
                    <DateFormatHint
                      sampleRows={sampleRows}
                      col={draft.trade.dateCol}
                      format={draft.trade.dateFormat}
                    />
                  </Field>
                </div>
              );
            }
            const key = COLUMN_KEYS[field as keyof typeof COLUMN_KEYS];
            return (
              <Field key={field} label={FIELDS[field].label}>
                <ColumnSelect
                  headers={draft.headers}
                  sampleRows={sampleRows}
                  value={draft.trade[key]}
                  onValue={(v) => setTrade({ [key]: v })}
                  allowNone={false}
                />
              </Field>
            );
          })}
        </div>
      )}

      {asked.includes('side') && (
        <div className="space-y-2.5">
          <p className="text-sm font-medium">Które wiersze to kupno, a które sprzedaż?</p>
          <SideMapping draft={draft} sampleRows={sampleRows} setTrade={setTrade} />
        </div>
      )}
      {asked.includes('currency') && (
        <CurrencyQuestion draft={draft} sampleRows={sampleRows} setTrade={setTrade} />
      )}
    </div>
  );
}
