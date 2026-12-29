import { expect, it } from 'vitest';
import type { QuarterResult } from 'shared';
import {
  byQuarter,
  chartUnit,
  fiscalQuarters,
  isCalendarYear,
  linePoints,
  measuresToShow,
  niceTicks,
  tickDecimals,
  yearsOf,
} from '../quarter-charts';

const quarter = (end: string, over: Partial<QuarterResult> = {}): QuarterResult => ({
  end,
  revenue: 100,
  revenueGrowth: 0.1,
  operatingIncome: 10,
  ebitda: 15,
  netIncome: 8,
  ...over,
});
const fiscal = (yearEnd: string, ends: string[]) =>
  fiscalQuarters({ yearEnd, restated: false, items: ends.map((e) => quarter(e)) });
const names = (qs: ReturnType<typeof fiscal>) => qs.map((q) => `${q.number}/${q.year}`);

it('numeruje kwartały od końca roku obrotowego', () => {
  expect(names(fiscal('2025-12-31', ['2025-12-31', '2026-03-31', '2026-09-30']))).toEqual([
    '4/2025',
    '1/2026',
    '3/2026',
  ]);
  // NVIDIA: rok 2027 kończy się w styczniu 2027.
  expect(names(fiscal('2026-01-25', ['2026-01-25', '2026-04-26', '2026-10-25']))).toEqual([
    '4/2026',
    '1/2027',
    '3/2027',
  ]);
});

it('rok 52-tygodniowy, który kończy się 1–3 dnia miesiąca, zostaje w swoim kwartale', () => {
  const ends = ['2025-06-29', '2025-09-28', '2026-01-02', '2026-04-03', '2026-10-02'];
  expect(names(fiscal('2026-01-02', ends))).toEqual([
    '2/2025',
    '3/2025',
    '4/2025',
    '1/2026',
    '3/2026',
  ]);
  expect(isCalendarYear({ yearEnd: '2026-01-02', restated: false, items: [] })).toBe(true);
  expect(isCalendarYear({ yearEnd: '2026-01-25', restated: false, items: [] })).toBe(false);
});

it('zostawia 4 ostatnie lata i układa je w kwartały', () => {
  const ends = [2022, 2023, 2024, 2025, 2026].map((y) => `${y}-09-30`);
  const quarters = fiscal('2025-12-31', ends);
  expect(yearsOf(quarters)).toEqual([2023, 2024, 2025, 2026]);
  expect(byQuarter(quarters, 'revenue')).toEqual([
    { number: 1 },
    { number: 2 },
    { number: 3, 2023: 100, 2024: 100, 2025: 100, 2026: 100 },
    { number: 4 },
  ]);
});

it('linia biegnie od pierwszej do ostatniej znanej wartości i wymaga trzech punktów', () => {
  const growths = (values: (number | null)[]) =>
    linePoints(
      fiscalQuarters({
        yearEnd: '2025-12-31',
        restated: false,
        items: values.map((revenueGrowth, i) =>
          quarter(`202${4 + Math.floor(i / 4)}-${['03', '06', '09', '12'][i % 4]}-30`, {
            revenueGrowth,
          }),
        ),
      }),
      'revenueGrowth',
    ).map((q) => q.revenueGrowth);
  expect(growths([null, 0.1, null, 0.2, 0.3, null])).toEqual([0.1, null, 0.2, 0.3]);
  expect(growths([null, 0.1, 0.2])).toEqual([]);
});

it('marża operacyjna: strata daje ujemną, brak EBIT-u albo przychodów to brak marży', () => {
  const margin = (over: Partial<QuarterResult>) =>
    fiscalQuarters({
      yearEnd: '2025-12-31',
      restated: false,
      items: [quarter('2026-09-30', over)],
    })[0].operatingMargin;
  expect(margin({})).toBe(0.1);
  expect(margin({ operatingIncome: -25 })).toBe(-0.25);
  expect(margin({ operatingIncome: null })).toBeNull();
  expect(margin({ revenue: 0 })).toBeNull();
});

it('brak EBIT-u albo EBITDA zastępuje zysk netto', () => {
  const show = (over: Partial<QuarterResult>, isFinancial = false) =>
    measuresToShow(
      fiscalQuarters({
        yearEnd: '2025-12-31',
        restated: false,
        items: [quarter('2026-09-30', over)],
      }),
      isFinancial,
    );
  expect(show({})).toEqual(['revenue', 'operatingIncome', 'ebitda']);
  expect(show({ ebitda: null })).toEqual(['revenue', 'operatingIncome', 'netIncome']);
  expect(show({}, true)).toEqual(['revenue', 'netIncome']);
});

it('jednostkę dobiera do największej kwoty, także ujemnej', () => {
  expect(chartUnit([5e6, -2e10, null]).name).toBe('mld');
  expect(chartUnit([5e6, null]).name).toBe('mln');
  expect(chartUnit([-4e5]).name).toBe('tys.');
});

it('podziałki są równe, obejmują zero i nie wymagają zaokrąglania', () => {
  expect(niceTicks([590, 930])).toEqual([0, 200, 400, 600, 800, 1000]);
  expect(niceTicks([-12, 30])).toEqual([-20, -10, 0, 10, 20, 30]);
  expect(niceTicks([-3, -8, null])).toEqual([-8, -6, -4, -2, 0]);
  expect(niceTicks([null])).toEqual([0, 1]);
  expect(tickDecimals(niceTicks([11]))).toBe(1);
  expect(tickDecimals([0, 200])).toBe(0);
});
