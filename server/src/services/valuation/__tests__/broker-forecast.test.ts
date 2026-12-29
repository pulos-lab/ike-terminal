/** Raporty GPW: lista, tabela odczytana po położeniu i kontrola z naszymi danymi. Liczby zmyślone. */
import { describe, expect, it, vi } from 'vitest';
import { createMemoryGuardStore, createSourceGuard } from '../../source-guard.js';
import { pickForecast, shortBroker, type KnownYear } from '../broker-forecast.js';
import {
  fetchAnalystReports,
  findForecastTables,
  parseAnalystReports,
  type ForecastTable,
} from '../sources/gpw-reports.js';
import type { PdfLine } from '../sources/pdf-lines.js';

/** Komórki co 40 punktów, etykieta od lewego brzegu. */
const line = (label: string, cells: string[], from = 200): PdfLine => [
  { text: label, x: 40, right: 40 + label.length * 4 },
  ...cells.map((text, i) => ({
    text,
    x: from + i * 40 - text.length * 2,
    right: from + i * 40 + text.length * 2,
  })),
];
const known = (over: Partial<KnownYear> = {}): KnownYear[] => [
  { end: '2024-12-31', revenue: [90e6], netIncome: 8e6 },
  { end: '2025-12-31', revenue: [100.2e6], netIncome: 10.04e6, ...over },
];
const table = (
  revenue: (number | null)[],
  netIncome: (number | null)[],
  first = 2025,
): ForecastTable => ({
  columns: revenue.map((_, i) => ({ year: first + i, forecast: i > 0 })),
  rows: [
    { kind: 'revenue', values: revenue, step: 0.1 },
    { kind: 'netIncome', values: netIncome, step: 0.1 },
  ],
});

describe('lista raportów', () => {
  const row = (date: string, ticker: string, file: string, broker: string) =>
    `<tr><td>${date}</td><td>${ticker}</td><td>Spółka</td><td><a href="${file}">PDF</a></td><td>RA</td><td>${broker}</td></tr>`;

  it('zostawia najnowszy raport spółki, bez dat zerowych i obcych adresów', () => {
    const html =
      row('2026-03-01', 'AAA', '/pub/pwpa/a1.pdf', 'Dom A') +
      row('2026-11-30', 'AAA', '/pub/pwpa/a2.pdf', 'Dom B') +
      row('0000-00-00', 'BBB', '/pub/pwpa/b.pdf', 'Dom A') +
      row('2026-11-30', 'CCC', 'https://example.test/c.pdf', 'Dom A');
    expect(parseAnalystReports(html)).toEqual({
      AAA: { date: '2026-11-30', broker: 'Dom B', url: 'https://www.gpw.pl/pub/pwpa/a2.pdf' },
    });
  });

  it('pusta strona to awaria, a nie brak raportów', async () => {
    const guard = createSourceGuard({ name: 'test', store: createMemoryGuardStore() });
    const fetchFn = vi.fn(async () => new Response('<p>przerwa</p>'));
    expect(await fetchAnalystReports({ fetchFn, guard })).toEqual({ status: 'failed' });
  });
});

describe('tabela prognoz', () => {
  it('czyta różne zapisy liczb i lat', () => {
    const [t] = findForecastTables([
      [
        line('mln zł', ['2024', '2025', '2026P', '2027e', '2028p']),
        line('Przychody ze sprzedaży', ['1 090,5', '1,100', '1 210,0', '1 300', '1 400']),
        line('Przychody r/r', ['1', '2', '3', '4', '5']),
        line('Zysk netto', ['–12,5', '(3,0)', '10', 'n.d.', '20,5']),
      ],
    ]);
    expect(t.columns.map((c) => c.forecast)).toEqual([false, false, true, true, true]);
    expect(t.rows).toEqual([
      { kind: 'revenue', values: [1090.5, 1100, 1210, 1300, 1400], step: 0.1 },
      { kind: 'netIncome', values: [-12.5, -3, 10, null, 20.5], step: 0.1 },
    ]);
  });

  it('rok obrotowy 2026/27 kończy się w 2027', () => {
    const [t] = findForecastTables([
      [line('', ['2025/26', '2026/27P', '2027/28P']), line('Sprzedaż', ['100', '110', '120'])],
    ]);
    expect(t.columns.map((c) => c.year)).toEqual([2026, 2027, 2028]);
  });

  it('nie miesza dwóch tabel stojących obok siebie', () => {
    const [t] = findForecastTables([
      [
        [
          ...line('', ['2025', '2026P', '2027P']),
          ...line('', ['2025', '2026P', '2027P'], 500).slice(1),
        ],
        [
          ...line('Przychody', ['100', '110', '120']),
          { text: 'P/E', x: 400, right: 412 },
          ...line('', ['9,1', '8,2', '7,3'], 500).slice(1),
        ],
      ],
    ]);
    expect(t.rows).toEqual([{ kind: 'revenue', values: [100, 110, 120], step: 1 }]);
  });

  it('pomija tabelę bez zakończonego roku, bo nie ma jej z czym porównać', () => {
    expect(
      findForecastTables([
        [line('', ['2026P', '2027P', '2028P']), line('Przychody', ['110', '120', '130'])],
      ]),
    ).toEqual([]);
  });
});

describe('pickForecast', () => {
  const good = table([100.2, 110, 120, 130], [10, 11, 12, 13]);

  it('bierze lata po ostatnim zakończonym', () => {
    expect(pickForecast([good], known())).toEqual([
      { end: '2026-12-31', revenue: 110e6, netIncome: 11e6 },
      { end: '2027-12-31', revenue: 120e6, netIncome: 12e6 },
      { end: '2028-12-31', revenue: 130e6, netIncome: 13e6 },
    ]);
  });

  it('jednostkę rozpoznaje po zgodności, a nie po podpisie', () => {
    const thousands = table([100200, 110000, 120000], [10000, 11000, 12000]);
    expect(pickForecast([thousands], known())?.[0].revenue).toBe(110e6);
  });

  it('odrzuca tabelę, której zakończony rok się nie zgadza', () => {
    expect(pickForecast([table([104, 110, 120], [10, 11, 12])], known())).toBeNull();
    expect(pickForecast([table([100.2, 110, 120], [14, 11, 12])], known())).toBeNull();
    // Zysk ze złym znakiem to też inna liczba.
    expect(pickForecast([table([100.2, 110, 120], [-10, 11, 12])], known())).toBeNull();
    // Szuka dalej, gdy pierwsza tabela jest o czym innym.
    expect(pickForecast([table([55, 60, 65], [1, 2, 3]), good], known())).toHaveLength(3);
  });

  it('przy marży bliskiej zera drobna różnica zysku nie przeszkadza', () => {
    const thin = known({ netIncome: 0.3e6 });
    expect(pickForecast([table([100.2, 110, 120], [0.38, 1, 2])], thin)).toHaveLength(2);
    expect(pickForecast([table([100.2, 110, 120], [0.6, 1, 2])], thin)).toBeNull();
  });

  it('zbyt mocno zaokrąglony wynik niczego nie potwierdza', () => {
    const tiny = [{ end: '2025-12-31', revenue: [0.14e6], netIncome: 0.12e6 }];
    expect(pickForecast([table([0.1, 5, 9], [0.1, 1, 2])], tiny)).toBeNull();
  });

  it('raport sprzed ostatnich wyników: pomija rok, który już znamy', () => {
    const old = table([90, 101, 120], [8, 9, 12], 2024);
    expect(pickForecast([old], known())?.map((y) => y.end)).toEqual(['2026-12-31']);
  });

  it('rok obrotowy podpisany rokiem rozpoczęcia trafia na właściwy koniec', () => {
    const years = [{ end: '2026-06-30', revenue: [100e6], netIncome: 10e6 }];
    const [first] = pickForecast([table([100, 110, 120], [10, 11, 12])], years)!;
    expect(first.end).toBe('2027-06-30');
  });

  it('luka w prognozie kończy odczyt, zamiast przesuwać lata', () => {
    const gap = table([100.2, 110, null, 130], [10, 11, 12, 13]);
    expect(pickForecast([gap], known())).toHaveLength(1);
  });
});

it('skraca nazwę domu', () => {
  expect(shortBroker('Dom Maklerski Banku Ochrony Środowiska S.A.')).toBe('DM BOŚ');
  expect(shortBroker('Trigon Dom Maklerski S.A.')).toBe('Trigon DM');
});
