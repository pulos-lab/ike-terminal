/** Raporty spółek z GPW: czytanie list i tabel z Money.pl i BiznesRadaru oraz liczenie z niej bieżących wartości. */
import { describe, expect, it, vi } from 'vitest';
import { createMemoryGuardStore, createSourceGuard } from '../../source-guard.js';
import {
  currentFromReports,
  needsYearReport,
  pickReports,
  reportEnd,
  type DatedReport,
  type Witness,
} from '../filed-reports.js';
import { parseReport, type FiledReport, type ReportLink } from '../sources/espi-report.js';
import { fetchMoneyReportList, parseCompanies, parseMoneyList } from '../sources/money-reports.js';
import { fetchBrReportList } from '../sources/br-reports.js';

const row = (date: string, title: string, id = 1) =>
  `<tr><td><div>${date}</div></td><td><a href="/gielda/spolki-gpw/plxxxxx00011.html">X</a></td>
   <td><a href="/gielda/komunikaty/${id}.html"><div>${title}</div></a></td><td>1,00</td></tr>`;
const moneyPage = (...rows: string[]) => `<table>${rows.join('')}</table>`;

const record = (date: string, title: string, id = 1) =>
  `<div class="record"><div class="record-header"><a href="/a/${id},x">${title}</a></div>
   <div class="record-footer"><span class="record-date">${date} 17:12:36</span></div></div>`;

const table = (rows: string[][]) =>
  `<table><tr><td>menu</td></tr></table><table><tr><td><table>${rows
    .map((r) => `<tr><td></td>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`)
    .join('')}</table></td></tr></table>`;
const HEADER = ['WYBRANE DANE FINANSOWE', 'w tys.', 'PLN', 'w tys.', 'EUR'];
const PERIOD = [
  '3 kwartał(y) narastająco / 2026 okres od 2026-01-01 do 2026-09-30',
  '3 kwartał(y) narastająco / 2025 okres od 2025-01-01 do 2025-09-30',
];
const filler = ['Aktywa razem', '1,00', '1,00'];

describe('lista raportów', () => {
  const newGuard = () => createSourceGuard({ name: 'test', store: createMemoryGuardStore() });

  it('Money.pl: bierze same raporty okresowe, z rodzajem i datą', () => {
    const links = parseMoneyList(
      moneyPage(
        row('2026-11-24', 'XYZ QSr 3/2026: formularz &quot;rozszerzonego&quot; raportu', 7),
        row('2026-11-09', 'XYZ Wstępne wyniki finansowe za III kwartał 2026 roku'),
        row('2026-08-27', 'XYZ P /2026: formularz raportu półrocznego'),
        row('2026-03-19', 'XYZ RR /2025: formularz dla raportów rocznych'),
        row('2026-03-19', 'XYZ SRR /2025: formularz dla skonsolidowanych raportów rocznych'),
      ),
    );
    expect(links?.map((l) => [l.months, l.consolidated, l.published])).toEqual([
      [9, true, '2026-11-24'],
      [6, false, '2026-08-27'],
      [12, false, '2026-03-19'],
      [12, true, '2026-03-19'],
    ]);
    expect(links?.[0].url).toBe('https://www.money.pl/gielda/komunikaty/7.html');
  });

  it('Money.pl: ticker i adres spółki czyta z danych strony, a nie z nazwy', () => {
    const html = `[{"nazwaPelna":"Spółka A SA","urlRel":"/gielda/spolki-gpw/plaaaaa00011.html","kurs":1.5,"symbol":"AAA"},
      {"nazwaPelna":"Spółka B SA","urlRel":"/gielda/spolki-gpw/plbbbbb00022.html","czas":null,"symbol":"1BB"}]`;
    expect(parseCompanies(html)).toEqual({ AAA: 'plaaaaa00011', '1BB': 'plbbbbb00022' });
  });

  it('Money.pl: spółka bez raportów w tej postaci to brak danych, a nie awaria', async () => {
    const guard = newGuard();
    const list = (html: string) =>
      fetchMoneyReportList('plx', { guard, fetchFn: vi.fn(async () => new Response(html)) });
    expect(await list(moneyPage(row('2026-11-10', 'XYZ Raport kwartalny za III kwartał')))).toEqual(
      { status: 'missing' },
    );
    expect(await list('<html>nowy wygląd</html>')).toEqual({ status: 'failed' });
  });

  it('BiznesRadar: szuka po stronach do poprzedniego raportu i trzyma się adresu spółki', async () => {
    const pages: Record<string, string> = {
      '/wiadomosci/XYZ': record('2026-12-01', 'Artykuł o XYZ'),
      '/wiadomosci/X-Y-Z,2':
        record('2026-11-26', 'X SA (28/2026) Korekta Sprawozdania za III kwartał') +
        record('2026-11-24', 'X SA Raport okresowy kwartalny skonsolidowany 3/2026 QSr', 9),
      '/wiadomosci/X-Y-Z,3': record('2026-08-27', 'X SA Raport okresowy półroczny za PSr', 6),
    };
    const fetchFn = vi.fn(async (input: unknown) => {
      const path = new URL(String(input)).pathname;
      const response = new Response(pages[path] ?? '', { status: pages[path] ? 200 : 404 });
      // Serwis przekierowuje z tickera na adres spółki.
      Object.defineProperty(response, 'url', {
        value: `https://www.biznesradar.pl${path.replace('XYZ', 'X-Y-Z')}`,
      });
      return response;
    });
    const result = await fetchBrReportList('XYZ.WA', { guard: newGuard(), fetchFn });
    expect(result).toEqual({
      status: 'ok',
      data: [
        {
          url: 'https://www.biznesradar.pl/a/9,x',
          months: 9,
          consolidated: true,
          published: '2026-11-24',
        },
        {
          url: 'https://www.biznesradar.pl/a/6,x',
          months: 6,
          consolidated: true,
          published: '2026-08-27',
        },
      ],
    });
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });
});

describe('tabela raportu', () => {
  it('czyta kwoty w złotych i zysk akcjonariuszy, a nie dane jednostkowe', () => {
    const r = parseReport(
      table([
        HEADER,
        PERIOD,
        ['WYBRANE SKONSOLIDOWANE DANE FINANSOWE'],
        ['I. Przychody ze sprzedaży', '232 380,00', '195 571,00', '54 294,00', '46 163,00'],
        ['Zysk z działalności operacyjnej powiększony o amortyzację (EBITDA)', '42 050', '23 989'],
        ['Zysk ( strata ) z działalności operacyjnej', '32 047,00', '13 617,00'],
        ['Zysk netto', '21 475,00', '7 839,00'],
        ['Całkowite dochody netto przypadające na akcjonariuszy jednostki dominującej', '1', '1'],
        [
          'Zysk netto przypadający na akcjonariuszy jednostki dominującej',
          '21 340,00',
          '-7 726,00',
        ],
        ['Zysk netto na jedną akcję przypadający akcjonariuszom (w PLN)', '18,38', '6,65'],
        [
          'Kapitał własny przypadający na akcjonariuszy jednostki dominującej',
          '148 088',
          '143 617',
        ],
        ['Kapitał własny razem', '148 666,00', '144 543,00'],
        ['WYBRANE JEDNOSTKOWE DANE FINANSOWE'],
        ['Przychody ze sprzedaży', '155 231,00', '129 224,00'],
      ]),
    );
    expect(r).toMatchObject({
      end: '2026-09-30',
      unit: 1e3,
      revenue: { now: 232380, before: 195571 },
      operatingIncome: { now: 32047, before: 13617 },
      netIncome: { now: 21340, before: -7726 },
      eps: { now: 18.38, before: 6.65 },
      equity: 148088,
      equityWithMinority: null,
    });
  });

  it('pomija puste kolumny BiznesRadaru, ale brak poprzedniego roku zostaje brakiem', () => {
    const spaced = (before: string) =>
      parseReport(
        table([
          ['WYBRANE DANE FINANSOWE', 'w tys.', '', 'PLN', '', 'EUR'],
          ['', PERIOD[0], '', PERIOD[1], '', 'okres w euro'],
          ['Przychody ze sprzedaży', '643 483,00', '', before, '', '150 000,00'],
          ['Zysk netto', '357 660,00', '', '374 222,00', '', '80 000,00'],
          ...Array(3).fill(['Aktywa razem', '1,00', '', '1,00', '', '1,00']),
        ]),
      );
    expect(spaced('657 946,00')).toMatchObject({
      end: '2026-09-30',
      revenue: { now: 643483, before: 657946 },
      netIncome: { now: 357660, before: 374222 },
    });
    expect(spaced('')).toMatchObject({ revenue: null, netIncome: { now: 357660 } });
  });

  it('nie zgaduje, ile kapitału należy do akcjonariuszy', () => {
    const r = parseReport(
      table([
        HEADER,
        ['w mln.', 'PLN', 'w mln.', 'EUR'],
        PERIOD,
        ['I. Wynik odsetkowy', '18 499,00', '18 197,00'],
        ['Zysk netto przypadający akcjonariuszom jednostki dominującej', '8 223', '7 967'],
        ['VI. Kapitał własny', '57 138,00', '58 503,00'],
        filler,
      ]),
    );
    expect(r).toMatchObject({ revenue: null, equity: null, equityWithMinority: 57138 });
  });

  it('spółka bez działalności zaniechanej nazywa „kontynuowaną” cały zysk', () => {
    const rows = [
      HEADER,
      PERIOD,
      ['I. Działaln. kontyn. przychody ze sprzedaży', '470 431,00', '500 015,00'],
      ['IV. Zysk netto z działalności kontynuowanej', '71 098,00', '47 204,00'],
      filler,
      filler,
    ];
    expect(parseReport(table(rows))).toMatchObject({
      revenue: { now: 470431 },
      netIncome: { now: 71098 },
    });
    rows[4] = ['Zysk netto z działalności zaniechanej', '-', '580'];
    expect(parseReport(table(rows))).toMatchObject({
      netIncome: null,
      discontinued: { now: 0, before: 580 },
    });
  });

  it('raport bez tabeli daje null', () => {
    expect(parseReport('<table><tr><td>Wybrane dane finansowe.pdf</td></tr></table>')).toBeNull();
  });
});

describe('wybór raportów', () => {
  const link = (months: number, published: string, consolidated = true): ReportLink => ({
    url: `${months}-${published}`,
    months,
    consolidated,
    published,
  });

  it('okres wynika z roku obrotowego i daty publikacji', () => {
    expect(reportEnd(link(9, '2026-12-10'), '2026-01-31')).toBe('2026-10-31');
    expect(reportEnd(link(6, '2026-08-27'), '2025-12-31')).toBe('2026-06-30');
    expect(reportEnd(link(9, '2025-11-10'), '2025-12-31')).toBe('2025-09-30');
    expect(reportEnd(link(12, '2026-03-19'), '2025-12-31')).toBe('2025-12-31');
    // Luty ma w następnym roku inną liczbę dni.
    expect(reportEnd(link(12, '2028-05-10'), '2027-02-28')).toBe('2028-02-29');
  });

  it('bierze najnowszy raport, poprzedni z tego roku i ostatni roczny', () => {
    const links = [
      link(9, '2026-11-26'),
      link(9, '2026-11-24'),
      link(6, '2026-08-27'),
      link(12, '2026-03-19', false),
      link(12, '2026-03-18'),
      link(9, '2025-11-10'),
    ];
    const picked = pickReports(links, '2025-12-31');
    expect(picked?.newest.link.url).toBe('9-2026-11-26');
    expect(picked?.previous).toMatchObject({ end: '2026-06-30' });
    expect(picked?.year?.link.url).toBe('12-2026-03-18');
    expect(pickReports([], '2025-12-31')).toBeNull();
  });
});

describe('bieżące wartości z raportów', () => {
  const pair = (now: number, before: number) => ({ now, before });
  const report = (end: string, months: number, over: Partial<FiledReport>): DatedReport => ({
    end,
    months,
    unit: 1e3,
    revenue: null,
    operatingIncome: null,
    netIncome: null,
    discontinued: null,
    eps: null,
    averageShares: null,
    equity: null,
    equityWithMinority: null,
    ...over,
  });
  const ENDS = [
    '2025-03-31',
    '2025-06-30',
    '2025-09-30',
    '2025-12-31',
    '2026-03-31',
    '2026-06-30',
    '2026-09-30',
  ];
  const quarters = (values: number[]) =>
    values.map((value, i) => ({ end: ENDS.slice(-values.length)[i], value }));
  const witness = (over: Partial<Witness> = {}): Witness => ({
    annual: [
      { end: '2024-12-31', revenue: 900e3, operatingIncome: null, netIncome: 90e3 },
      { end: '2025-12-31', revenue: 1000e3, operatingIncome: null, netIncome: 100e3 },
    ],
    revenue: quarters([200e3, 250e3, 250e3, 300e3, 220e3, 280e3, 300e3]),
    operatingIncome: [],
    netIncome: quarters([20e3, 25e3, 25e3, 30e3, 22e3, 28e3, 30e3]),
    equity: null,
    ...over,
  });
  const nine = (over: Partial<FiledReport> = {}) =>
    report('2026-09-30', 9, { revenue: pair(800, 700), netIncome: pair(80, 70), ...over });
  const half = (over: Partial<FiledReport> = {}) =>
    report('2026-06-30', 6, { revenue: pair(500, 450), netIncome: pair(50, 45), ...over });
  const current = (over: Partial<Parameters<typeof currentFromReports>[0]> = {}) =>
    currentFromReports({
      newest: nine(),
      previous: half(),
      year: null,
      witness: witness(),
      ...over,
    });

  it('kwartał to różnica raportów, a 4 kwartały sięgają do raportu rocznego', () => {
    const r = current({ newest: nine({ averageShares: pair(11, 10), equity: 400 }) })!;
    expect(r).toMatchObject({
      source: 'ESPI',
      revenue: 1100e3,
      netIncome: 110e3,
      equity: 400e3,
    });
    expect(r.quarter.revenue).toEqual({ value: 300e3, yearAgo: 250e3 });
    // Akcji przybyło o 10%, więc zysk na akcję rośnie wolniej niż zysk.
    expect(r.quarter.eps!.yearAgo).toBeCloseTo(27.5e3, 6);
  });

  it('jednostkę z nagłówka poprawia według drugiego źródła', () => {
    // LPP podpisuje „w tys.” kwoty w milionach.
    const millions = (r: DatedReport): DatedReport => ({
      ...r,
      revenue: pair(r.revenue!.now / 1e3, r.revenue!.before / 1e3),
      netIncome: null,
      equity: 0.4,
    });
    const r = current({ newest: millions(nine()), previous: millions(half()) })!;
    expect(r.revenue).toBeCloseTo(1100e3, 6);
    expect(r.equity).toBeCloseTo(400e3, 6);
    expect(r.quarter.revenue!.value).toBeCloseTo(300e3, 6);
  });

  it('bez potwierdzenia żadnej kwoty odrzuca raport, a niepewnej nie używa', () => {
    expect(current({ witness: witness({ revenue: [], netIncome: [] }) })).toBeNull();
    const other = current({ newest: nine({ netIncome: pair(60, 50) }) })!;
    expect(other.revenue).toBe(1100e3);
    expect(other.netIncome).toBeNull();
    expect(other.quarter.eps).toBeNull();
  });

  it('po korekcie półrocza bierze kwotę z raportu, a nie sumę z serwisu', () => {
    // Rainbow: serwis policzył III kwartał od zysku sprzed korekty.
    const late = witness({ netIncome: quarters([20e3, 25e3, 25e3, 30e3, 22e3, 34e3, 30e3]) });
    expect(current({ witness: late })!.netIncome).toBe(110e3);
  });

  describe('spółka sprzedała część firmy pod koniec roku (CD Projekt i GOG)', () => {
    const cdr: Witness = {
      annual: [
        { end: '2024-12-31', revenue: 985_028e3, operatingIncome: null, netIncome: 469_876e3 },
        { end: '2025-12-31', revenue: 866_989e3, operatingIncome: null, netIncome: 594_708e3 },
      ],
      revenue: [
        ...['2024-03-31', '2024-06-30', '2024-09-30', '2024-12-31'].map((end) => ({
          end,
          value: 246_257e3,
        })),
        ...quarters([226e6, 217e6, 349.3e6, 74.7e6, 191.107e6, 244.202e6, 208.174e6]),
      ],
      operatingIncome: [],
      netIncome: [],
      equity: null,
    };
    const q3 = report('2026-09-30', 9, {
      revenue: pair(643_483, 657_946),
      discontinued: pair(0, 1_714),
    });
    const h1 = report('2026-06-30', 6, { revenue: pair(435_309, 355_021) });
    const year = report('2025-12-31', 12, {
      revenue: pair(866_989, 798_372),
      discontinued: pair(73_839, 1_262),
    });

    it('odejmuje od roku kwartały już bez sprzedanej części', () => {
      expect(needsYearReport(q3, cdr)).toBe(true);
      const r = currentFromReports({ newest: q3, previous: h1, year, witness: cdr })!;
      expect(r.revenue).toBe((866_989 + 643_483 - 657_946) * 1e3);
      expect(r.discontinued).toBe((73_839 - 1_714) * 1e3);
      expect(r.quarter.revenue!.value / r.quarter.revenue!.yearAgo - 1).toBeCloseTo(-0.313, 3);
    });

    it('gdy raport roczny jest sprzed zmiany, odejmuje kwartały w tej samej, starej wersji', () => {
      const before = report('2025-12-31', 12, { revenue: pair(866_989, 985_028) });
      const r = currentFromReports({ newest: q3, previous: h1, year: before, witness: cdr })!;
      expect(r.revenue).toBeCloseTo(866_989e3 + 643_483e3 - (226e6 + 217e6 + 349.3e6), 0);
    });

    it('bez raportu rocznego nie podaje sumy, a kwartał tylko z raportów w tej samej wersji', () => {
      const r = currentFromReports({ newest: q3, previous: h1, year: null, witness: cdr })!;
      expect(r.revenue).toBeNull();
      const old = report('2026-06-30', 6, { revenue: pair(435_309, 443_000) });
      const mixed = currentFromReports({ newest: q3, previous: old, year: null, witness: cdr })!;
      expect(mixed.quarter.revenue).toBeNull();
    });
  });

  it('bank: gdy świadek ma tylko 5 kwartałów, sprawdza sumę i kwartał sprzed roku', () => {
    const bank = (last: number) =>
      witness({ revenue: [], netIncome: quarters([25e3, 30e3, 22e3, 28e3, last]) });
    const only = (r: DatedReport): DatedReport => ({ ...r, revenue: null });
    const run = (w: Witness) =>
      currentFromReports({ newest: only(nine()), previous: only(half()), year: null, witness: w })!;
    const r = run({ ...bank(30e3), equity: null });
    expect(r.netIncome).toBe(110e3);
    expect(r.quarter.revenue).toBeNull();
  });

  it('kapitał razem z udziałami mniejszości bierze tylko, gdy potwierdza go Yahoo', () => {
    const newest = nine({ equityWithMinority: 400 });
    const at = (value: number) =>
      current({ newest, witness: witness({ equity: { end: '2026-09-30', value } }) })!.equity;
    expect(at(401e3)).toBe(400e3);
    expect(at(300e3)).toBeNull();
  });
});
