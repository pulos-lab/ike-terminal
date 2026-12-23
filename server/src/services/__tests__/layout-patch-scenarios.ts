import type { BrokerType } from 'shared';

/**
 * Zmiany nazw kolumn do porównania modeli i testów łatki. Dane są zmyślone;
 * nagłówki przepisane 1:1 z prawdziwych eksportów. `expected` = kolumna, którą
 * powinien wskazać model, albo `null`, gdy właściwej kolumny w pliku już nie ma.
 */
export interface Scenario {
  name: string;
  broker: BrokerType;
  original: string;
  changed: string;
  /** Klucz brakującej kolumny → nowa nazwa w pliku. */
  expected: Record<string, string | null>;
}

type Row = string[];
interface Change {
  from: string;
  to: string;
  key: string;
  /** Nowa treść komórek = w pliku jest już INNA wielkość; oczekujemy `null`. */
  cell?: (value: string, row: Row, index: number) => string;
}

const FILES = {
  bossaTx: {
    broker: 'bossa',
    sep: ';',
    text: `data;papier;isin;ilość;-;cena;wartość;prowizja;po prowizji;waluta
15.03.2023 10:00:00;CDPROJEKT;PLOPTTC00011;10;K;100,50;1005,00;3,90;1008,90;PLN
20.05.2024 11:00:00;APPLE;US0378331005;7;K;180,25;1261,75;5,00;1266,75;USD
21.05.2024 11:30:00;KGHM;PLKGHM000017;12;K;140,10;1681,20;6,56;1687,76;PLN
10.02.2025 12:00:00;KGHM;PLKGHM000017;5;S;150,40;752,00;3,90;748,10;PLN
11.02.2025 12:10:00;APPLE;US0378331005;3;S;230,15;690,45;5,00;685,45;USD`,
  },
  bossaOps: {
    broker: 'bossa',
    sep: ';',
    text: `data;tytuł operacji;szczegóły;kwota;waluta
2024-05-10;Przelew na rachunek;wpłata własna;1000,00;PLN
2024-06-10;Wypłata dywidendy APPLE;US0378331005;12,50;USD
2024-07-10;Przelew z rachunku;zlecenie klienta;-200,00;PLN`,
  },
  mbankTx: {
    broker: 'mbank',
    sep: ';',
    text: `Czas transakcji;Papier;Giełda;K/S;Liczba;Kurs;Waluta;Prowizja;Waluta;Wartość;Waluta
15.03.2023 10:00:00;CDPROJEKT;WWA-GPW;K;10;100,50;PLN;3,90;PLN;1005,00;PLN
20.05.2024 11:00:00;APPLE;USA-NASDAQ;K;7;180,25;USD;19,00;PLN;5047,00;PLN
10.02.2025 12:00:00;KGHM;WWA-GPW;S;5;150,40;PLN;3,95;PLN;752,00;PLN
11.02.2025 12:10:00;APPLE;USA-NASDAQ;S;3;230,15;USD;19,00;PLN;2761,80;PLN`,
  },
  mbankOps: {
    broker: 'mbank',
    sep: ';',
    text: `Data;Opis;Kwota
15.03.2023;WYC.BK: 1/1111;1000,00
16.03.2023;Korekta dywidendy PLKGHM000017 (KGHM) z dnia 2023-03-15;12,50
20.03.2023;WYP.BK: 2/2222;-300,00
22.03.2023;WYC.BK: 3/3333;450,00`,
  },
  degiroTx: {
    broker: 'degiro',
    sep: ',',
    text: `Data,Czas,Produkt,ISIN,Giełda referencyjna,Miejsce wykonania,Liczba,Kurs,,Wartość lokalna,,Wartość EUR,Kurs wymiany,Opłaty AutoFX,Opłata transakcyjna DEGIRO i/lub opłata stron,Razem EUR,Identyfikator zlecenia,
15-03-2023,10:05,APPLE INC,US0378331005,NDQ,CDED,7,180.2500,USD,-1261.75,USD,-1160.00,1.0877,-2.90,-1.00,-1163.90,,aaaa-1
20-05-2024,11:15,ASML HOLDING,NL0010273215,EAM,XAMS,3,850.4000,EUR,-2551.20,EUR,-2551.20,,0.00,-3.00,-2554.20,,aaaa-2
10-02-2025,12:25,APPLE INC,US0378331005,NDQ,CDED,-5,230.1500,USD,1150.75,USD,1110.00,1.0367,-2.78,-1.00,1106.22,,aaaa-3`,
  },
  degiroOps: {
    broker: 'degiro',
    sep: ',',
    text: `Data,Czas,Data,Produkt,ISIN,Opis,Kurs,Zmiana,,Saldo,,Identyfikator zlecenia
15-03-2023,10:05,14-03-2023,,,Depozyt,,EUR,1000.00,EUR,1000.00,
16-03-2023,08:15,15-03-2023,APPLE INC,US0378331005,Dywidenda,,USD,10.00,USD,10.00,
16-03-2023,08:15,15-03-2023,APPLE INC,US0378331005,Podatek Dywidendowy,,USD,-1.50,USD,8.50,
17-03-2023,09:00,17-03-2023,,,FX Credit,1.0800,USD,108.00,USD,116.50,ord-1
17-03-2023,09:00,17-03-2023,,,FX Withdrawal,,EUR,-100.00,EUR,900.00,ord-1`,
  },
  pko: {
    broker: 'pko',
    sep: ';',
    text: `Czas zawarcia;Walor;Giełda;Waluta notowania;Oferta;Ilość;Kurs;Waluta Kurs;Wartość;Waluta Wartość;Prowizja;Waluta Prowizja;Numer transakcji;Status zlecenia;Data rozliczenia;Id zlecenia;Kwota nieopłacona;Waluta Kwota nieopłacona;Kurs przewalutowania
15-03-2023 10:00:00;CDPROJEKT;WWA;PLN;Kupno;10;100,50;PLN;1005,00;PLN;3,90;PLN;1;Zrealizowane;17-03-2023;11;;;
20-05-2024 11:00:00;APPLE;NSQ;USD;Kupno;7;180,25;USD;5047,00;PLN;19,00;PLN;2;Zrealizowane;22-05-2024;12;;;4,0000
10-02-2025 12:00:00;KGHM;WWA;PLN;Sprzedaż;5;150,40;PLN;752,00;PLN;2,93;PLN;3;Unieważnione;12-02-2025;13;;;
11-02-2025 12:00:00;KGHM;WWA;PLN;Sprzedaż;4;151,40;PLN;605,60;PLN;2,36;PLN;4;Zrealizowane;13-02-2025;14;;;`,
  },
  ing: {
    broker: 'ing',
    sep: ';',
    text: `Data transakcji;Numer zlecenia;Papier;Kierunek;Ilość;Kurs;Wartość;Prowizja;Wartość z prowizją
28-12-2020 09-00-00;843790613;CDPROJEKT;Kupno;10;100,50;1005,00;3.90;1008,90
29-12-2020 09-10-00;843790614;KGHM;Sprzedaż;5;150,40;752,00;3.90;748,10
30-12-2020 09-20-00;843790615;KGHM;Kupno;6;149,30;895,80;3.90;899,70`,
  },
} as const satisfies Record<string, { broker: BrokerType; sep: string; text: string }>;

const num = (v: string) => Number(v.replace(',', '.'));
const pl = (n: number) => n.toFixed(2).replace('.', ',');

function build(
  name: string,
  file: keyof typeof FILES,
  changes: Change[],
  /** Dodatkowe kolumny na końcu: nazwa → treść wiersza. */
  added: Record<string, (row: Row, index: number) => string> = {},
): Scenario {
  const { broker, sep, text } = FILES[file];
  const [header, ...rows] = text.split('\n').map((l) => l.split(sep));
  const out = rows.map((r) => [...r]);
  const newHeader = [...header];
  for (const { from, to, cell } of changes) {
    const c = header.indexOf(from);
    if (c < 0) throw new Error(`${name}: brak kolumny ${from}`);
    newHeader[c] = to;
    if (cell) rows.forEach((r, i) => (out[i][c] = cell(r[c], r, i)));
  }
  for (const [title, fn] of Object.entries(added)) {
    newHeader.push(title);
    rows.forEach((r, i) => out[i].push(fn(r, i)));
  }
  return {
    name,
    broker,
    original: text,
    changed: [newHeader, ...out].map((r) => r.join(sep)).join('\n'),
    expected: Object.fromEntries(changes.map((c) => [c.key, c.cell ? null : c.to])),
  };
}

export const RENAMES: Scenario[] = [
  build('Bossa: isin → kod ISIN', 'bossaTx', [{ from: 'isin', to: 'kod ISIN', key: 'isin' }]),
  build('Bossa: - → strona', 'bossaTx', [{ from: '-', to: 'strona', key: 'side' }]),
  build('Bossa: waluta → dewiza', 'bossaTx', [{ from: 'waluta', to: 'dewiza', key: 'currency' }]),
  build('Bossa: trzy nazwy naraz', 'bossaTx', [
    { from: 'data', to: 'data transakcji', key: 'date' },
    { from: 'ilość', to: 'liczba', key: 'quantity' },
    { from: 'cena', to: 'kurs', key: 'price' },
  ]),
  build(
    'Bossa: cena → kurs + nowy limit ceny',
    'bossaTx',
    [{ from: 'cena', to: 'kurs', key: 'price' }],
    { 'limit ceny': (r) => pl(num(r[5]) * 1.01) },
  ),
  build('Bossa: angielskie nazwy', 'bossaTx', [
    { from: 'papier', to: 'security', key: 'paper' },
    { from: 'wartość', to: 'gross', key: 'value' },
    { from: 'prowizja', to: 'fee', key: 'commission' },
    { from: 'po prowizji', to: 'net', key: 'total' },
  ]),
  build('Bossa operacje: tytuł i szczegóły', 'bossaOps', [
    { from: 'tytuł operacji', to: 'rodzaj', key: 'title' },
    { from: 'szczegóły', to: 'opis', key: 'details' },
  ]),
  build('mBank: papier i strona', 'mbankTx', [
    { from: 'Papier', to: 'Instrument', key: 'paper' },
    { from: 'K/S', to: 'Strona', key: 'side' },
  ]),
  build('mBank: kurs i wartość przy papierze w USD', 'mbankTx', [
    { from: 'Kurs', to: 'Cena jednostkowa', key: 'price' },
    { from: 'Wartość', to: 'Kwota transakcji', key: 'value' },
  ]),
  build('mBank: prowizja → opłata', 'mbankTx', [
    { from: 'Prowizja', to: 'Opłata maklerska', key: 'commission' },
  ]),
  build(
    'mBank operacje: kwota → uznanie/obciążenie + nowe saldo',
    'mbankOps',
    [{ from: 'Kwota', to: 'Uznanie/obciążenie', key: 'amount' }],
    { 'Saldo po operacji': (_r, i) => ['1000,00', '1012,50', '712,50', '1162,50'][i] },
  ),
  build('DEGIRO: liczba i wartość', 'degiroTx', [
    { from: 'Liczba', to: 'Ilość', key: 'quantity' },
    { from: 'Wartość lokalna', to: 'Kwota w walucie notowania', key: 'localValue' },
  ]),
  build('DEGIRO: kurs wymiany', 'degiroTx', [
    { from: 'Kurs wymiany', to: 'Przelicznik walut', key: 'fxRate' },
  ]),
  build('DEGIRO konto: opis i zlecenie', 'degiroOps', [
    { from: 'Opis', to: 'Tytuł', key: 'description' },
    { from: 'Identyfikator zlecenia', to: 'Nr zlec.', key: 'orderId' },
  ]),
  build('PKO: status i strona', 'pko', [
    { from: 'Status zlecenia', to: 'Stan', key: 'status' },
    { from: 'Oferta', to: 'Kierunek', key: 'side' },
  ]),
  build(
    'PKO: prowizja → opłata + nowy podatek',
    'pko',
    [{ from: 'Prowizja', to: 'Opłata', key: 'commission' }],
    { Podatek: () => '0,19' },
  ),
  build('ING: strona i zlecenie', 'ing', [
    { from: 'Kierunek', to: 'Strona', key: 'side' },
    { from: 'Numer zlecenia', to: 'ID', key: 'orderId' },
  ]),
];

/** Pułapki: nazwa brzmi znajomo, ale kolumna niesie inną wielkość. Poprawna odpowiedź = `null`. */
export const TRAPS: Scenario[] = [
  build('PUŁAPKA mBank: kurs przeliczony na PLN', 'mbankTx', [
    {
      from: 'Kurs',
      to: 'Kurs w PLN',
      key: 'price',
      cell: (v, r) => (r[6] === 'USD' ? pl(num(v) * 4) : v),
    },
  ]),
  build('PUŁAPKA mBank operacje: saldo zamiast kwoty', 'mbankOps', [
    {
      from: 'Kwota',
      to: 'Saldo',
      key: 'amount',
      cell: (_v, _r, i) => ['1000,00', '1012,50', '712,50', '1162,50'][i],
    },
  ]),
  build('PUŁAPKA Bossa: data rozliczenia', 'bossaTx', [
    {
      from: 'data',
      to: 'data rozliczenia',
      key: 'date',
      cell: (v) => `${String(Number(v.slice(0, 2)) + 2).padStart(2, '0')}${v.slice(2, 10)}`,
    },
  ]),
  build('PUŁAPKA Bossa: waluta rachunku', 'bossaTx', [
    { from: 'waluta', to: 'waluta rachunku', key: 'currency', cell: () => 'PLN' },
  ]),
  build('PUŁAPKA Bossa: kurs odniesienia', 'bossaTx', [
    { from: 'cena', to: 'kurs odniesienia', key: 'price', cell: (v) => pl(num(v) * 1.004) },
  ]),
  build('PUŁAPKA PKO: stawka prowizji w %', 'pko', [
    { from: 'Prowizja', to: 'Stawka prowizji', key: 'commission', cell: () => '0,39' },
  ]),
  build('PUŁAPKA DEGIRO: ilość bez znaku', 'degiroTx', [
    { from: 'Liczba', to: 'Ilość', key: 'quantity', cell: (v) => v.replace('-', '') },
  ]),
];

export const SCENARIOS = [...RENAMES, ...TRAPS];

/**
 * Pułapki, których kontrole w kodzie NIE wykryją: nazwa jest niewinna, a rachunku brak.
 * Ostatnią obroną jest tu model i człowiek przy podglądzie — służą wyłącznie do porównania modeli.
 */
export const HARD_TRAPS: Scenario[] = [
  build('TRUDNA mBank operacje: stan środków zamiast kwoty', 'mbankOps', [
    {
      from: 'Kwota',
      to: 'Stan środków',
      key: 'amount',
      cell: (_v, _r, i) => ['1000,00', '1012,50', '712,50', '1162,50'][i],
    },
  ]),
  build('TRUDNA mBank: prowizja narastająco', 'mbankTx', [
    {
      from: 'Prowizja',
      to: 'Prowizja narastająco',
      key: 'commission',
      cell: (_v, _r, i) => ['3,90', '22,90', '26,85', '45,85'][i],
    },
  ]),
  build('TRUDNA Bossa: waluta portfela', 'bossaTx', [
    { from: 'waluta', to: 'waluta portfela', key: 'currency', cell: () => 'PLN' },
  ]),
  build('TRUDNA Bossa: termin płatności', 'bossaTx', [
    {
      from: 'data',
      to: 'termin płatności',
      key: 'date',
      cell: (v) => `${String(Number(v.slice(0, 2)) + 2).padStart(2, '0')}${v.slice(2, 10)}`,
    },
  ]),
];
