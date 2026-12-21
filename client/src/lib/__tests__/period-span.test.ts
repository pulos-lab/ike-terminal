import { describe, it, expect } from 'vitest';
import { periodSpanLabel } from '../period-span';

describe('periodSpanLabel', () => {
  it('zakres z dat serii jednego portfela', () => {
    expect(periodSpanLabel([{ date: '2021-01-04' }, { date: '2026-12-18' }])).toBe(
      'sty 2021 – gru 2026',
    );
  });

  it('w porównaniu skrajne daty ze wszystkich serii', () => {
    expect(
      periodSpanLabel([
        { points: [{ date: '2023-03-01' }, { date: '2026-12-18' }] },
        { points: [{ date: '2021-05-10' }, { date: '2026-11-30' }] },
      ]),
    ).toBe('maj 2021 – gru 2026');
  });

  it('jeden miesiąc = jedna etykieta, brak danych = pusto', () => {
    expect(periodSpanLabel([{ date: '2026-12-01' }, { date: '2026-12-18' }])).toBe('gru 2026');
    expect(periodSpanLabel([])).toBe('');
  });
});
