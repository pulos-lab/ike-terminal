import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import type { LayoutReport } from 'shared';
import { PARSER_REGISTRY, detectBroker, detectCombinedBroker } from '../registry.js';
import { probeLayout } from '../layout-probe.js';

/**
 * Test mutacyjny formatów eksportu.
 *
 * Broker zmienia nazwę, usuwa, przestawia albo dokłada kolumnę (sekcję, arkusz).
 * Wymóg: ZERO cichych błędów. Po każdej takiej zmianie plik musi dać dokładnie te same
 * rekordy, zostać zatrzymany przez strażnika układu, nie zostać rozpoznany albo nie dać
 * żadnego rekordu (import-service zwraca wtedy błąd). Rekordy inne niż z oryginału,
 * oddane bez zatrzymania, to błędne dane w portfelu użytkownika.
 *
 * Fixtury są syntetyczne; nagłówki przepisane 1:1 z prawdziwych eksportów.
 */

type Table = string[][];

interface Outcome {
  status: 'unrecognised' | 'stopped' | 'empty' | 'records';
  records?: string;
  unreadAmounts: string[];
  renamed: string[];
  warnings: string[];
  problems: string[];
}

const NOTHING = { unreadAmounts: [], renamed: [], warnings: [], problems: [] };

function outcomeOf(
  records: unknown[][],
  layout: LayoutReport | undefined,
  warnings: string[] = [],
): Outcome {
  const info = {
    unreadAmounts: layout?.unreadAmounts ?? [],
    renamed: layout?.renamed.map((x) => `${x.from} → ${x.to}`) ?? [],
    warnings,
    problems: layout?.problems ?? [],
  };
  if (layout?.status === 'critical') return { status: 'stopped', ...info };
  if (records.every((r) => r.length === 0)) return { status: 'empty', ...info };
  return { status: 'records', records: JSON.stringify(records), ...info };
}

function importCsv(content: string): Outcome {
  const opsParser = PARSER_REGISTRY.find((p) => p.detectOperations?.(content));
  if (opsParser) {
    const r = opsParser.parseOperations!(content, 'B');
    const taxes = opsParser.parseTransactionTaxes?.(content) ?? [];
    return outcomeOf([r.data, r.redemptions ?? [], taxes], r.layout, r.warnings);
  }
  const parser = detectBroker(content);
  if (!parser) return { status: 'unrecognised', ...NOTHING };
  const r = parser.parse(content, 'B');
  return outcomeOf([r.data], r.layout, r.warnings);
}

async function importCombined(buffer: Buffer, fileName: string): Promise<Outcome> {
  const parser = await detectCombinedBroker(buffer, fileName);
  if (!parser) return { status: 'unrecognised', ...NOTHING };
  const r = await parser.parse(buffer, 'B', fileName);
  return outcomeOf(
    [
      r.transactions.data,
      r.operations.data,
      r.splits ?? [],
      r.optionContracts ?? [],
      r.transactionTaxes ?? [],
    ],
    r.layout,
    r.warnings,
  );
}

/** Wszystkie jednokolumnowe zmiany tabeli (wiersz 0 = nagłówek). */
function* mutations(table: Table): Generator<[string, Table]> {
  const header = table[0];
  const map = (fn: (row: string[], isHeader: boolean) => string[]): Table =>
    // „#…" = jednokomórkowy wiersz grupujący IBKR, nie ma kolumn do zmiany.
    table.map((row, i) => (row[0].startsWith('#') ? row : fn([...row], i === 0)));

  for (let c = 0; c < header.length; c++) {
    const name = `„${header[c]}" [${c}]`;
    yield [
      `nowa nazwa ${name}`,
      map((r, h) => {
        if (h) r[c] = `Nowe ${r[c] || 'pole'}`;
        return r;
      }),
    ];
    yield [
      `pusta nazwa ${name}`,
      map((r, h) => {
        if (h) r[c] = '';
        return r;
      }),
    ];
    yield [`usunięta ${name}`, map((r) => r.filter((_, i) => i !== c))];
    if (c + 1 < header.length) {
      yield [
        `przestawiona ${name} z „${header[c + 1]}"`,
        map((r) => {
          [r[c], r[c + 1]] = [r[c + 1], r[c]];
          return r;
        }),
      ];
    }
  }
  for (let c = 0; c <= header.length; c++) {
    yield [
      `dodana przed [${c}]`,
      map((r, h) => {
        r.splice(c, 0, h ? 'Zupełnie nowa' : '7777.77');
        return r;
      }),
    ];
  }
}

const join = (table: Table, delimiter: string): string =>
  table.map((r) => r.map((c) => (c.includes(delimiter) ? `"${c}"` : c)).join(delimiter)).join('\n');

const split = (text: string, delimiter: string): Table =>
  text
    .trim()
    .split('\n')
    .map((l) => l.trim().split(delimiter));

/** Zwraca opisy mutacji, po których rekordy zmieniły się bez zatrzymania importu. */
async function silentErrors(
  table: Table,
  run: (t: Table) => Outcome | Promise<Outcome>,
): Promise<string[]> {
  const baseline = await run(table);
  expect(baseline).toMatchObject({ status: 'records', problems: [], unreadAmounts: [] });

  const silent: string[] = [];
  for (const [name, mutated] of mutations(table)) {
    const out = await run(mutated);
    if (out.status !== 'records') continue;
    if (out.records !== baseline.records) silent.push(name);
    // Import przeszedł z nową kolumną liczbową → użytkownik musi o niej wiedzieć.
    else if (name.startsWith('dodana') && out.unreadAmounts.length === 0) {
      silent.push(`${name} — bez ostrzeżenia`);
    }
  }
  return silent;
}

// ── Fixtury CSV ──────────────────────────────────────────────────────────────

const CSV: Record<string, { delimiter: string; table: Table }> = {
  'Bossa — transakcje': {
    delimiter: ';',
    table: split(
      `data;papier;isin;ilość;-;cena;wartość;prowizja;po prowizji;waluta
       15.03.2023 10:00:00;CDPROJEKT;PLOPTTC00011;10;K;100,50;1005,00;3,90;1008,90;PLN
       20.05.2024 11:00:00;Apple Inc.;US0378331005;7;K;720,25;5041,75;14,62;5056,37;PLN
       10.02.2025 12:00:00;KGHM;PLKGHM000017;5;S;150,40;752,00;3,90;748,10;PLN`,
      ';',
    ),
  },
  // Transakcje Bossa eksportuje osobno dla każdej waluty.
  'Bossa — transakcje w USD': {
    delimiter: ';',
    table: split(
      `data;papier;isin;ilość;-;cena;wartość;prowizja;po prowizji;waluta
       20.05.2024 11:00:00;Apple Inc.;US0378331005;7;K;180,25;1261,75;5,00;1266,75;USD
       21.05.2024 16:00:00;Crocs;US2270461096;3;K;150,10;450,30;4,00;454,30;USD
       10.02.2025 17:00:00;Apple Inc.;US0378331005;2;S;230,15;460,30;4,00;456,30;USD`,
      ';',
    ),
  },
  'Bossa — operacje': {
    delimiter: ';',
    table: split(
      `data;tytuł operacji;szczegóły;kwota;waluta
       2024-05-10;Przelew na rachunek;wpłata własna;1000,00;PLN
       2024-06-10;Wypłata dywidendy APPLE;US0378331005;12,50;USD
       2024-07-10;Przelew z rachunku;zlecenie klienta;-200,00;PLN`,
      ';',
    ),
  },
  'mBank — transakcje': {
    delimiter: ';',
    table: split(
      `Czas transakcji;Papier;Giełda;K/S;Liczba;Kurs;Waluta;Prowizja;Waluta;Wartość;Waluta
       15.03.2023 10:00:00;CDPROJEKT;WWA-GPW;K;10;100,50;PLN;3,90;PLN;1005,00;PLN
       20.05.2024 11:00:00;APPLE;USA-NASDAQ;K;7;180,25;USD;19,00;PLN;5047,00;PLN
       10.02.2025 12:00:00;KGHM;WWA-GPW;S;5;150,40;PLN;3,95;PLN;752,00;PLN`,
      ';',
    ),
  },
  'mBank — transakcje bieżące (bez prowizji)': {
    delimiter: ';',
    table: split(
      `Czas transakcji;Papier;Giełda;K/S;Liczba;Kurs;Waluta;Wartość;Waluta
       15.03.2023 10:00:00;CDPROJEKT;WWA-GPW;K;10;100,50;PLN;1005,00;PLN
       10.02.2025 12:00:00;KGHM;WWA-GPW;S;5;150,40;PLN;752,00;PLN`,
      ';',
    ),
  },
  'mBank — operacje': {
    delimiter: ';',
    table: split(
      `Data;Opis;Kwota
       15.03.2023;WYC.BK: 1/1111;1000,00
       16.03.2023;Korekta dywidendy PLKGHM000017 (KGHM) z dnia 2023-03-15;12,50`,
      ';',
    ),
  },
  'DEGIRO — transakcje': {
    delimiter: ',',
    table: split(
      `Data,Czas,Produkt,ISIN,Giełda referencyjna,Miejsce wykonania,Liczba,Kurs,,Wartość lokalna,,Wartość EUR,Kurs wymiany,Opłaty AutoFX,Opłata transakcyjna DEGIRO i/lub opłata stron,Razem EUR,Identyfikator zlecenia,
       15-03-2023,10:05,APPLE INC,US0378331005,NDQ,CDED,7,180.2500,USD,-1261.75,USD,-1160.00,1.0877,-2.90,-1.00,-1163.90,,aaaa-1
       20-05-2024,11:15,ASML HOLDING,NL0010273215,EAM,XAMS,3,850.4000,EUR,-2551.20,EUR,-2551.20,,0.00,-3.00,-2554.20,,aaaa-2
       10-02-2025,12:25,APPLE INC,US0378331005,NDQ,CDED,-5,230.1500,USD,1150.75,USD,1110.00,1.0367,-2.78,-1.00,1106.22,,aaaa-3`,
      ',',
    ),
  },
  'DEGIRO — transakcje (stary format)': {
    delimiter: ',',
    table: split(
      `Data,Czas,Produkt,ISIN,Giełda referenc,Miejsce wykonania,Liczba,Kurs,,Wartość lokalna,,Wartość,,Kurs wymian,Opłata transakcyjna,,Razem,,Identyfikator zlecenia
       15-03-2021,10:05,APPLE INC,US0378331005,NDQ,CDED,7,120.2500,USD,-841.75,USD,-700.00,EUR,1.2025,-0.50,EUR,-700.50,EUR,aaaa-1
       20-05-2021,11:15,ASML HOLDING,NL0010273215,EAM,XAMS,3,550.4000,EUR,-1651.20,EUR,-1651.20,EUR,,-3.00,EUR,-1654.20,EUR,aaaa-2`,
      ',',
    ),
  },
  'DEGIRO — operacje': {
    delimiter: ',',
    table: split(
      `Data,Czas,Data,Produkt,ISIN,Opis,Kurs,Zmiana,,Saldo,,Identyfikator zlecenia
       15-03-2023,10:05,14-03-2023,,,Depozyt,,EUR,1000.00,EUR,1000.00,
       16-03-2023,08:15,15-03-2023,APPLE INC,US0378331005,Dywidenda,,USD,10.00,USD,10.00,
       16-03-2023,08:15,15-03-2023,APPLE INC,US0378331005,Podatek Dywidendowy,,USD,-1.50,USD,8.50,
       17-03-2023,09:00,17-03-2023,,,FX Credit,1.0800,USD,108.00,USD,116.50,ord-1
       17-03-2023,09:00,17-03-2023,,,FX Withdrawal,,EUR,-100.00,EUR,900.00,ord-1
       18-03-2023,09:30,18-03-2023,ROLLS ROYCE,GB00B63H8491,London/Dublin Stamp Duty,,EUR,-5.00,EUR,895.00,ord-2`,
      ',',
    ),
  },
  'PKO — bieżący': {
    delimiter: ';',
    table: split(
      `Czas zawarcia;Walor;Giełda;Waluta notowania;Oferta;Ilość;Kurs;Waluta Kurs;Wartość;Waluta Wartość;Prowizja;Waluta Prowizja;Numer transakcji;Status zlecenia;Data rozliczenia;Id zlecenia;Kwota nieopłacona;Waluta Kwota nieopłacona;Kurs przewalutowania
       15-03-2023 10:00:00;CDPROJEKT;WWA;PLN;Kupno;10;100,50;PLN;1005,00;PLN;3,90;PLN;1;Zrealizowane;17-03-2023;11;;;
       20-05-2024 11:00:00;APPLE;NSQ;USD;Kupno;7;180,25;USD;5047,00;PLN;19,00;PLN;2;Zrealizowane;22-05-2024;12;;;4,0000
       10-02-2025 12:00:00;KGHM;WWA;PLN;Sprzedaż;5;150,40;PLN;752,00;PLN;3,90;PLN;3;Unieważnione;12-02-2025;13;;;
       11-02-2025 12:00:00;KGHM;WWA;PLN;Sprzedaż;4;151,40;PLN;605,60;PLN;3,90;PLN;4;Zrealizowane;13-02-2025;14;;;`,
      ';',
    ),
  },
  'PKO — archiwalny 2021': {
    delimiter: ';',
    table: split(
      `Czas zawarcia;Walor(Portfel);Oferta;Ilość;Kurs;Kurs - waluta;Wartość;Wartość - waluta;Prowizja;Prowizja - waluta;Nr.transakcji;Data rozliczenia;Kwota nieopłacona;Status zlecenia;ID zlecenia;Giełda;Kurs przewalutowania
       2021-10-06 16:26:34;CDPROJEKT;K;10;100,50;PLN;1005,00;PLN;3,90;PLN;1;2021-10-08;0,00;Wykonane;11;POL-GPW;
       2021-10-07 16:26:34;KGHM;S;5;150,40;PLN;752,00;PLN;3,90;PLN;2;2021-10-11;0,00;Unieważnione;12;POL-GPW;
       2021-10-08 16:26:34;KGHM;S;4;151,40;PLN;605,60;PLN;3,90;PLN;3;2021-10-12;0,00;Wykonane;13;POL-GPW;`,
      ';',
    ),
  },
  'ING — transakcje z nagłówkiem': {
    delimiter: ';',
    table: split(
      `Data transakcji;Numer zlecenia;Papier;Kierunek;Ilość;Kurs;Wartość;Prowizja;Wartość z prowizją
       28-12-2020 09-00-00;843790613;CDPROJEKT;Kupno;10;100,50;1005,00;3.90;1008,90
       29-12-2020 09-10-00;843790614;KGHM;Sprzedaż;5;150,40;752,00;3.90;748,10`,
      ';',
    ),
  },
};

const T212: Table = split(
  `Action,Time,ISIN,Ticker,Name,No. of shares,Price / share,Currency (Price / share),Exchange rate,Result,Currency (Result),Total,Currency (Total),Withholding tax,Currency (Withholding tax),Stamp duty reserve tax,Currency (Stamp duty reserve tax),Currency conversion from amount,Currency (Currency conversion from amount),Currency conversion to amount,Currency (Currency conversion to amount),Notes,ID
   Deposit,2024-01-02 08:00:00,,,,,,,,,,1000.00,EUR,,,,,,,,,Bank Transfer,d1
   Market buy,2024-01-03 10:00:00,US0378331005,AAPL,Apple,2.5,180.20,USD,1.09,,,413.30,EUR,,,,,,,,,,o1
   Market buy,2024-01-04 10:00:00,GB00B63H8491,RR,Rolls-Royce,10,310.50,GBX,86.00,,,36.30,EUR,,,0.16,GBP,,,,,,o2
   Dividend (Dividend),2024-02-03 10:00:00,US0378331005,AAPL,Apple,2.5,0.20,USD,Not available,,,0.46,EUR,0.09,USD,,,,,,,,v1
   Currency conversion,2024-02-04 10:00:00,,,,,,,,,,0.00,EUR,,,,,100.00,EUR,108.00,USD,,c1`,
  ',',
);

describe('zmiana układu CSV — zero cichych błędów', () => {
  for (const [name, { delimiter, table }] of Object.entries(CSV)) {
    it(name, async () => {
      expect(await silentErrors(table, (t) => importCsv(join(t, delimiter)))).toEqual([]);
    });
  }

  it('Trading 212', async () => {
    const run = (t: Table) => importCombined(Buffer.from(join(t, ',')), 'export.csv');
    expect(await silentErrors(T212, run)).toEqual([]);
  });
});

describe('zmiana danych pod niezmienionym nagłówkiem', () => {
  /** Zamienia zawartość dwóch kolumn, zostawiając nagłówek na miejscu. */
  const swapData = (table: Table, a: string, b: string): Table => {
    const [i, j] = [table[0].indexOf(a), table[0].indexOf(b)];
    return table.map((row, n) => {
      const r = [...row];
      if (n > 0) [r[i], r[j]] = [r[j], r[i]];
      return r;
    });
  };

  it.each([
    ['Bossa — transakcje', 'ilość', 'cena'],
    ['Bossa — transakcje', 'wartość', 'prowizja'],
    ['Bossa — transakcje', 'wartość', 'po prowizji'],
    ['mBank — transakcje', 'Liczba', 'Kurs'],
    ['DEGIRO — transakcje', 'Kurs', 'Wartość lokalna'],
    ['PKO — bieżący', 'Kurs', 'Wartość'],
    ['ING — transakcje z nagłówkiem', 'Ilość', 'Kurs'],
    ['ING — transakcje z nagłówkiem', 'Wartość', 'Prowizja'],
  ])('%s: %s ↔ %s zatrzymuje import', (name, a, b) => {
    const { delimiter, table } = CSV[name];
    const out = importCsv(join(swapData(table, a, b), delimiter));
    expect(out.status).not.toBe('records');
  });

  const LEDGER = [
    ['1', '24-08-2026', '', 'Saldo końcowe', '', '900.00', 'PLN'],
    ['2', '20-08-2026', 'Wpłaty/wypłaty', 'WPL/3/Zasilenie rachunku', '300.00', '900.00', 'PLN'],
    ['3', '19-08-2026', 'Wpłaty/wypłaty', 'WPL/2/Zasilenie rachunku', '500.00', '600.00', 'PLN'],
    ['4', '18-08-2026', 'Wpłaty/wypłaty', 'WPL/1/Zasilenie rachunku', '100.00', '100.00', 'PLN'],
    ['5', '01-07-2026', '', 'Saldo początkowe', '', '0.00', 'PLN'],
  ];

  it('ING bez nagłówka: ilość ↔ kurs, kwota ↔ saldo, dodatkowa kolumna', () => {
    const tx = CSV['ING — transakcje z nagłówkiem'].table.slice(1);
    const swap = (t: Table, i: number, j: number) =>
      t.map((row) => {
        const r = [...row];
        [r[i], r[j]] = [r[j], r[i]];
        return r;
      });
    expect(importCsv(join(tx, ';')).status).toBe('records');
    expect(importCsv(join(swap(tx, 4, 5), ';')).status).toBe('stopped');

    expect(importCsv(join(LEDGER, ';')).status).toBe('records');
    expect(importCsv(join(swap(LEDGER, 4, 5), ';')).status).toBe('stopped');
    const wider = LEDGER.map((r) => [...r.slice(0, 4), '1.00', ...r.slice(4)]);
    expect(importCsv(join(wider, ';')).status).not.toBe('records');
  });
});

describe('nowa nazwa kolumny potwierdzona rachunkiem', () => {
  const TABLES: Record<string, { delimiter: string; table: Table }> = {
    Bossa: {
      delimiter: ';',
      table: split(
        `data;papier;isin;ilość;-;cena;wartość;prowizja;po prowizji;waluta
         15.03.2023 10:00:00;CDPROJEKT;PLOPTTC00011;10;K;100,50;1005,00;3,90;1008,90;PLN
         20.05.2024 11:00:00;APPLE;US0378331005;7;K;180,25;1261,75;5,00;1266,75;USD
         21.05.2024 11:00:00;KGHM;PLKGHM000017;12;K;140,10;1681,20;6,56;1687,76;PLN
         10.02.2025 12:00:00;KGHM;PLKGHM000017;5;S;150,40;752,00;3,90;748,10;PLN`,
        ';',
      ),
    },
    mBank: {
      delimiter: ';',
      table: split(
        `Czas transakcji;Papier;Giełda;K/S;Liczba;Kurs;Waluta;Prowizja;Waluta;Wartość;Waluta
         15.03.2023 10:00:00;CDPROJEKT;WWA-GPW;K;10;100,50;PLN;3,90;PLN;1005,00;PLN
         21.05.2024 11:00:00;KGHM;WWA-GPW;K;12;140,10;PLN;6,56;PLN;1681,20;PLN
         10.02.2025 12:00:00;KGHM;WWA-GPW;S;5;150,40;PLN;3,95;PLN;752,00;PLN`,
        ';',
      ),
    },
    DEGIRO: CSV['DEGIRO — transakcje'],
    PKO: {
      delimiter: ';',
      table: [
        ...CSV['PKO — bieżący'].table.filter((r) => r[1] !== 'APPLE'),
        '12-02-2025 12:00:00;KGHM;WWA;PLN;Kupno;6;149,30;PLN;895,80;PLN;3,90;PLN;5;Zrealizowane;14-02-2025;15;;;'.split(
          ';',
        ),
      ],
    },
    ING: {
      delimiter: ';',
      table: [
        ...CSV['ING — transakcje z nagłówkiem'].table,
        '30-12-2020 09-10-00;843790615;KGHM;Kupno;6;149,30;895,80;3.90;899,70'.split(';'),
      ],
    },
  };

  /** Nowa nazwa kolumny i ewentualnie inna zawartość jej komórek. */
  const rename = (table: Table, from: string, to: string, fn = (v: string, _r: string[]) => v) => {
    const c = table[0].indexOf(from);
    return table.map((row, i) => row.map((v, j) => (j !== c ? v : i === 0 ? to : fn(v, row))));
  };
  const run = (name: string, table: Table) => importCsv(join(table, TABLES[name].delimiter));
  const num = (v: string) => Number(v.replace(',', '.'));

  it.each([
    ['Bossa', 'ilość', 'liczba sztuk'],
    ['Bossa', 'cena', 'kurs'],
    ['Bossa', 'wartość', 'kwota'],
    ['Bossa', 'prowizja', 'opłata'],
    ['Bossa', 'po prowizji', 'razem'],
    ['mBank', 'Liczba', 'Ilość'],
    ['mBank', 'Kurs', 'Cena'],
    ['mBank', 'Wartość', 'Kwota'],
    ['DEGIRO', 'Liczba', 'Ilość'],
    ['DEGIRO', 'Kurs', 'Cena'],
    ['DEGIRO', 'Wartość lokalna', 'Kwota w walucie'],
    ['PKO', 'Ilość', 'Liczba'],
    ['PKO', 'Kurs', 'Cena'],
    ['PKO', 'Wartość', 'Kwota'],
    ['ING', 'Ilość', 'Liczba'],
    ['ING', 'Kurs', 'Cena'],
    ['ING', 'Wartość', 'Kwota'],
    ['ING', 'Prowizja', 'Opłata'],
    ['ING', 'Wartość z prowizją', 'Razem'],
  ])('%s: „%s" → „%s" daje te same rekordy i jest zgłoszone', (name, from, to) => {
    const { table } = TABLES[name];
    const baseline = run(name, table);
    expect(baseline).toMatchObject({ status: 'records', renamed: [] });
    expect(run(name, rename(table, from, to))).toMatchObject({
      status: 'records',
      records: baseline.records,
      renamed: [`${from} → ${to}`],
      problems: [],
    });
  });

  it.each([
    // Rachunek tych kolumn nie potwierdza — nawet gdy dane są bez zmian.
    ['Bossa', 'waluta', 'waluta konta', undefined],
    ['Bossa', 'data', 'data rozliczenia', undefined],
    ['Bossa', '-', 'strona', undefined],
    ['mBank', 'Prowizja', 'Opłata', undefined],
    ['DEGIRO', 'Kurs wymiany', 'Kurs EUR', undefined],
    ['PKO', 'Prowizja', 'Opłata', undefined],
    ['PKO', 'Status zlecenia', 'Stan', undefined],
    // Nowa nazwa z INNĄ treścią, łudząco podobną do starej.
    ['Bossa', 'cena', 'kurs odniesienia', (v: string) => (num(v) * 1.004).toFixed(2)],
    ['mBank', 'Wartość', 'Kwota', (v: string, r: string[]) => `${num(v) + num(r[7])}`],
    ['PKO', 'Wartość', 'Kwota', (v: string, r: string[]) => `${num(v) + num(r[10])}`],
    ['Bossa', 'prowizja', 'opłata', () => '0,00'],
    ['Bossa', 'po prowizji', 'razem', (_v: string, r: string[]) => r[6]],
    // Ilość bez znaku: każda sprzedaż w DEGIRO stałaby się kupnem.
    ['DEGIRO', 'Liczba', 'Ilość', (v: string) => v.replace('-', '')],
    ['mBank', 'Liczba', 'Ilość', () => ''],
  ] as Array<[string, string, string, ((v: string, r: string[]) => string) | undefined]>)(
    '%s: „%s" → „%s" zatrzymuje import',
    (name, from, to, fn) => {
      const out = run(name, rename(TABLES[name].table, from, to, fn));
      expect(out.status).not.toBe('records');
    },
  );

  it('jeden niezgodny wiersz, za mało transakcji albo druga zmiana zatrzymują import', () => {
    const { table } = TABLES.Bossa;
    const renamed = rename(table, 'cena', 'kurs');
    const oneOff = renamed.map((r, i) => (i === 2 ? r.with(5, '181,25') : r));
    expect(run('Bossa', oneOff).status).toBe('stopped');

    expect(run('Bossa', renamed.slice(0, 3)).status).toBe('stopped');
    const repeated = [renamed[0], renamed[1], renamed[1], renamed[1]];
    expect(run('Bossa', repeated).status).toBe('stopped');

    const extra = renamed.map((r, i) => [...r, i === 0 ? 'podatek' : '1,00']);
    expect(run('Bossa', extra).status).toBe('stopped');
    expect(run('Bossa', rename(renamed, 'wartość', 'kwota')).status).toBe('stopped');

    const moved = renamed.map((r) => [...r.filter((_, i) => i !== 5), r[5]]);
    expect(run('Bossa', moved).status).toBe('stopped');
  });

  it('papier w innej walucie niż rozliczenie i obligacja: rachunku nie ma, import staje', () => {
    const foreign = CSV['mBank — transakcje'].table[2];
    expect(run('mBank', rename([...TABLES.mBank.table, foreign], 'Kurs', 'Cena')).status).toBe(
      'stopped',
    );
    const bond =
      '15.03.2023 10:00:00;FPC0235;PL0000500260;10;K;100,50;10050,00;3,90;10053,90;PLN'.split(';');
    expect(run('Bossa', [...TABLES.Bossa.table, bond]).status).toBe('records');
    expect(run('Bossa', rename([...TABLES.Bossa.table, bond], 'cena', 'kurs')).status).toBe(
      'stopped',
    );
  });
});

describe('zmiana zapisu dat', () => {
  const withDates = (table: Table, fn: (d: string) => string): Table =>
    table.map((r, i) => (i === 0 ? r : [fn(r[0]), ...r.slice(1)]));
  /** DD?MM?YYYY albo YYYY-MM-DD → [Y, M, D, reszta]. */
  const parts = (d: string) => {
    const iso = /^(\d{4})-(\d\d)-(\d\d)(.*)$/.exec(d);
    if (iso) return iso.slice(1);
    const m = /^(\d\d).(\d\d).(\d{4})(.*)$/.exec(d)!;
    return [m[3], m[2], m[1], m[4]];
  };

  it.each(Object.keys(CSV))('%s: inny zapis tej samej daty daje te same rekordy', (name) => {
    const { delimiter, table } = CSV[name];
    const baseline = importCsv(join(table, delimiter));
    for (const format of [
      ([y, m, d, t]: string[]) => `${y}-${m}-${d}${t}`,
      ([y, m, d, t]: string[]) => `${d}.${m}.${y}${t}`,
      ([y, m, d, t]: string[]) => `${d}-${m}-${y}${t}`,
    ]) {
      const out = importCsv(
        join(
          withDates(table, (d) => format(parts(d))),
          delimiter,
        ),
      );
      expect(out).toMatchObject({ status: 'records', records: baseline.records });
    }
  });

  it.each(Object.keys(CSV))('%s: nieznany zapis (MM/DD/YYYY) nie daje rekordów', (name) => {
    const { delimiter, table } = CSV[name];
    const us = withDates(table, (raw) => {
      const [y, m, d, t] = parts(raw);
      return `${m}/${d}/${y}${t}`;
    });
    expect(importCsv(join(us, delimiter)).status).not.toBe('records');
  });
});

// ── XTB (XLSX) ───────────────────────────────────────────────────────────────

type Sheets = Array<[string, Table]>;

const XTB_NEW: Sheets = [
  [
    'Closed Positions',
    split(
      `Instrument|Category|Ticker|Type|Volume|Open Price|Open Time (UTC)|Close Price|Close Time (UTC)|Product|Profit/Loss|Gross Profit|Purchase Value|Sale Value|Stop Loss|Take Profit|Commission|Margin|Swap|Rollover|Open Conversion Rate|Close Conversion Rate|Close Origin|Position ID|Comment
       Apple|STOCK|AAPL.US|BUY|2|180.5|03/01/2024 10:00:00|190.5|05/01/2024 10:00:00|My Trades|20|20|361|381|||0||0|0|||Manual|501|
       GOLD|CFD|GOLD|BUY|0.1|2000.5|03/01/2024 11:00:00|2010.5|04/01/2024 11:00:00|My Trades|90|100|||||4||6|3|||Manual|502|`,
      '|',
    ),
  ],
  [
    'Cash Operations',
    split(
      `Type|Ticker|Instrument|Time|Amount|ID|Comment|Product
       Deposit|||02/01/2024 09:00:00|5000|1|Wpłata|My Trades
       Stock purchase|AAPL.US|Apple|03/01/2024 10:00:00|-1444|2|OPEN BUY 2 @ 180.5|My Trades
       Stock sell|AAPL.US|Apple|05/01/2024 10:00:00|1524|3|CLOSE BUY 2 @ 190.5|My Trades`,
      '|',
    ),
  ],
];

const XTB_OLD: Sheets = [
  [
    'CLOSED POSITION HISTORY',
    split(
      `Position|Symbol|Type|Volume|Open time|Open price|Close time|Close price|Open origin|Close origin|Purchase value|Sale value|SL|TP|Margin|Commission|Swap|Rollover|Gross P/L|Comment
       502|GOLD|BUY|0.1|03/01/2024 11:00:00|2000.5|04/01/2024 11:00:00|2010.5|x|x|||||50|4|6|3|100|`,
      '|',
    ),
  ],
  [
    'CASH OPERATION HISTORY',
    split(
      `ID|Type|Time|Comment|Symbol|Amount
       1|deposit|02/01/2024 09:00:00|Wpłata||5000
       2|Stock purchase|03/01/2024 10:00:00|OPEN BUY 2 @ 180.5|AAPL.US|-1444`,
      '|',
    ),
  ],
];

const NUMERIC = /^-?\d+(\.\d+)?$/;

async function importXtb(sheets: Sheets): Promise<Outcome> {
  const wb = new ExcelJS.Workbook();
  for (const [name, table] of sheets) {
    const ws = wb.addWorksheet(name);
    for (const r of table) ws.addRow(r.map((c) => (NUMERIC.test(c) ? Number(c) : c || null)));
  }
  return importCombined(Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer), 'PLN_1_x.xlsx');
}

describe('zmiana układu XTB — zero cichych błędów', () => {
  for (const [label, sheets] of [
    ['nowy szablon', XTB_NEW],
    ['stary szablon', XTB_OLD],
  ] as Array<[string, Sheets]>) {
    for (const [index, [sheet, table]] of sheets.entries()) {
      it(`${label}: kolumny arkusza ${sheet}`, async () => {
        const run = (t: Table) =>
          importXtb(sheets.map((s, i) => (i === index ? [sheet, t] : s) as [string, Table]));
        expect(await silentErrors(table, run)).toEqual([]);
        // ~100 skoroszytów na arkusz — na obciążonej maszynie domyślne 5 s nie starcza.
      }, 30_000);

      it(`${label}: zmiana nazwy arkusza ${sheet}`, async () => {
        const out = await importXtb(
          sheets.map((s, i) => (i === index ? ['Nowa nazwa', s[1]] : s) as [string, Table]),
        );
        expect(out.status).not.toBe('records');
      });
    }

    it(`${label}: plik bez arkusza zamkniętych pozycji przechodzi z ostrzeżeniem`, async () => {
      const out = await importXtb(sheets.slice(1));
      expect(out.status).toBe('records');
      expect(out.warnings.join()).toMatch(/Brak arkusza "Closed Positions"/);
    });
  }
});

describe('diagnoza pliku, którego po zmianie nazwy żaden parser nie rozpoznaje', () => {
  const brokerOf = (content: string) =>
    (PARSER_REGISTRY.find((p) => p.detectOperations?.(content)) ?? detectBroker(content))!.id;

  it.each(Object.keys(CSV))('%s: wskazuje nową nazwę kolumny', async (name) => {
    const { delimiter, table } = CSV[name];
    const broker = brokerOf(join(table, delimiter));
    for (const [mutation, mutated] of mutations(table)) {
      const content = join(mutated, delimiter);
      if (!mutation.startsWith('nowa nazwa') || importCsv(content).status !== 'unrecognised') {
        continue;
      }
      const layout = await probeLayout(Buffer.from(content), broker);
      expect(layout?.status, mutation).toBe('critical');
      expect(layout?.extra.join(), mutation).toContain('Nowe ');
      expect(layout?.missing.length, mutation).toBeGreaterThan(0);
    }
  });

  it('XTB: zmieniona nazwa arkusza operacji', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Closed Positions').addRow(['Instrument', 'Category']);
    wb.addWorksheet('Nowa nazwa').addRow(['Type', 'Amount']);
    const buffer = Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
    expect((await probeLayout(buffer, 'xtb'))?.missing).toContain('arkusz Cash Operation History');
  });

  it('plik niepodobny do formatu brokera to nie zmiana układu', async () => {
    const other = Buffer.from('imie;miasto\nJan;Gdynia');
    expect(await probeLayout(other, 'bossa')).toBeNull();
    expect(await probeLayout(other, 'xtb')).toBeNull();
    expect(await probeLayout(other, 'ibkr')).toBeNull();
  });
});

// ── IBKR (HTML) ──────────────────────────────────────────────────────────────

/** Sekcja: nagłówek + wiersze; pierwsza komórka „#…" = wiersz grupujący (kategoria/waluta). */
const IBKR: Record<string, Table> = {
  AccountInformation: split('Account|U000\nBase Currency|PLN', '|'),
  CashReport: split(
    `|Total
     #USD
     Deposits|1,000.00
     Trades (Purchase)|-361.00
     Commissions|-1.00
     Dividends|10.00
     Withholding Tax|-1.50
     Broker Interest Paid and Received|-2.00
     Broker Fees Paid and Received|-0.50
     Other Fees|-3.00
     Transaction Fees|-0.40
     Sales Tax|-0.60`,
    '|',
  ),
  Transactions: split(
    `Symbol|Date/Time|Quantity|T. Price|C. Price|Proceeds|Comm/Fee|Basis|Realized P/L|MTM P/L|Code
     #Stocks
     #USD
     AAPL|2024-01-03, 10:00:00|2|180.50|181.00|-361.00|-1.00|362.00|0.00|1.00|O`,
    '|',
  ),
  CombDepWith: split(
    'Date|Description|Amount\n#USD\n2024-01-02|Electronic Fund Transfer|1,000.00',
    '|',
  ),
  CombDiv: split(
    'Date|Description|Amount\n#USD\n2024-02-15|AAPL(US0378331005) Cash Dividend USD 5.00 per Share (Ordinary Dividend)|10.00',
    '|',
  ),
  WithholdingTax: split(
    'Date|Description|Amount|Code\n#USD\n2024-02-15|AAPL(US0378331005) Cash Dividend USD 5.00 per Share - US Tax|-1.50|',
    '|',
  ),
  CombInt: split(
    'Date|Description|Amount\n#USD\n2024-03-05|USD Debit Interest for Feb-2024|-2.00',
    '|',
  ),
  BrokerFees: split(
    'Date|Description|Amount|Code\n#USD\n2024-03-06|USD Stock Borrow Fees for Feb-2024|-0.50|',
    '|',
  ),
  CombFees: split('Date|Description|Amount\n#Other Fees\n#USD\n2024-03-07|NYSE Level I|-3.00', '|'),
  CorporateActions: split(
    `Report Date|Date/Time|Description|Quantity|Proceeds|Value|Realized P/L|Code
     #Stocks
     #USD
     2024-06-10|2024-06-07, 20:25:00|AAPL(US0378331005) Split 4 for 1 (AAPL, APPLE INC, US0378331005)|6|0.00|0.00|0.00|`,
    '|',
  ),
  TransactionsTax: split(
    `Date/Time|Symbol|Description|Quantity|Trade Price|Amount|Code
     #Stocks
     #USD
     2024-01-03|AAPL|French Transaction Tax|0|0.0000|-0.40|`,
    '|',
  ),
  ContractInfo: split(
    `Symbol|Description|Conid|Security ID|Underlying|Listing Exch|Multiplier|Type|Code
     #Stocks
     AAPL|APPLE INC|1|US0378331005|AAPL|NASDAQ|1|COMMON|`,
    '|',
  ),
};

function ibkrHtml(sections: Record<string, Table>): Buffer {
  const body = Object.entries(sections).map(([name, table]) => {
    const [header, ...rows] = table;
    const isKeyValue = name === 'AccountInformation';
    const head = isKeyValue ? '' : `<tr>${header.map((h) => `<th>${h}</th>`).join('')}</tr>`;
    const lines = (isKeyValue ? table : rows).map((r) => {
      const group = r.find((c) => c.startsWith('#'));
      if (group) {
        const kind = /^#[A-Z]{3}$/.test(group) ? 'currency' : 'asset';
        return `<tr><td class="header-${kind}">${group.slice(1)}</td></tr>`;
      }
      return `<tr>${r.map((c) => `<td>${c || '&nbsp;'}</td>`).join('')}</tr>`;
    });
    return `<div id="tbl${name}_U000Body"><table>${head}${lines.join('')}</table></div>`;
  });
  return Buffer.from(
    `<html><body>Activity Statement Interactive Brokers ${body.join('')}</body></html>`,
  );
}

describe('zmiana układu IBKR — zero cichych błędów', () => {
  const run = (sections: Record<string, Table>) => importCombined(ibkrHtml(sections), 'x.htm');
  const readSections = Object.keys(IBKR).filter(
    (s) => s !== 'AccountInformation' && s !== 'CashReport',
  );

  it.each(readSections)('kolumny sekcji %s', async (section) => {
    expect(await silentErrors(IBKR[section], (t) => run({ ...IBKR, [section]: t }))).toEqual([]);
  });

  it.each([...readSections, 'CashReport'])('zmiana nazwy sekcji %s', async (section) => {
    const { [section]: table, ...rest } = IBKR;
    expect((await run({ ...rest, [`New${section}`]: table })).status).not.toBe('records');
  });

  // Zdarzenia korporacyjne nie mają śladu w Cash Report, a ich brak jest normalny.
  it.each([...readSections, 'CashReport'].filter((s) => s !== 'CorporateActions'))(
    'zniknięcie sekcji %s',
    async (section) => {
      const { [section]: _gone, ...rest } = IBKR;
      expect((await run(rest)).status).not.toBe('records');
    },
  );

  it('nowa sekcja informacyjna nie zatrzymuje importu', async () => {
    const out = await run({ ...IBKR, EsgScores: split('Symbol|Score\nAAPL|7', '|') });
    expect(out.status).toBe('records');
  });
});
