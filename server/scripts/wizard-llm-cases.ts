/**
 * Zmyślone eksporty NIEZNANYCH brokerów z ręcznie zapisanym poprawnym wynikiem.
 *
 * trades: `data strona ilość papier cena waluta prowizja`
 * ops:    `data typ[/typ] kwota waluta` — każda operacja ma własny dzień; dywidenda
 *         z podatkiem u źródła to jedna pozycja z kwotą netto. Dzień spoza listy = błąd.
 */
export interface WizardCase {
  name: string;
  text: string;
  trades: string[];
  ops: string[];
}

export const WIZARD_CASES: WizardCase[] = [
  {
    name: 'Prosty: same transakcje, K/S, przecinek dziesiętny',
    text: `Data zawarcia;Walor;ISIN;K/S;Liczba;Kurs;Wartość;Prowizja;Waluta
03.02.2026;CDPROJEKT;PLOPTTC00011;K;10;210,50;2105,00;8,21;PLN
04.02.2026;KGHM;PLKGHM000017;K;12;140,10;1681,20;6,56;PLN
10.03.2026;KGHM;PLKGHM000017;S;5;150,40;752,00;3,90;PLN
11.03.2026;ALLEGRO;LU2237380790;K;100;31,15;3115,00;12,15;PLN
15.04.2026;CDPROJEKT;PLOPTTC00011;S;4;231,00;924,00;3,90;PLN`,
    trades: [
      '2026-02-03 K 10 PLOPTTC00011 210.5 PLN 8.21',
      '2026-02-04 K 12 PLKGHM000017 140.1 PLN 6.56',
      '2026-03-10 S 5 PLKGHM000017 150.4 PLN 3.9',
      '2026-03-11 K 100 LU2237380790 31.15 PLN 12.15',
      '2026-04-15 S 4 PLOPTTC00011 231 PLN 3.9',
    ],
    ops: [],
  },
  {
    name: 'Fintech: jeden plik, typy po angielsku, split',
    text: `Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate
2026-01-05T09:00:00Z,,CASH TOP-UP,,,1000.00,USD,1.05
2026-01-06T15:30:00Z,AAPL,BUY - MARKET,2,185.20,370.40,USD,1.05
2026-01-07T15:31:00Z,NVDA,BUY - LIMIT,1.5,130.00,195.00,USD,1.05
2026-02-10T10:00:00Z,AAPL,DIVIDEND,,,0.41,USD,1.06
2026-02-11T10:00:00Z,,CUSTODY FEE,,,-0.12,USD,1.06
2026-03-02T16:00:00Z,AAPL,SELL - MARKET,1,190.10,190.10,USD,1.07
2026-03-05T07:00:00Z,NVDA,STOCK SPLIT,13.5,,0,USD,1.07
2026-03-09T12:00:00Z,,CASH WITHDRAWAL,,,-150.00,USD,1.07`,
    trades: [
      '2026-01-06 K 2 AAPL 185.2 USD 0',
      '2026-01-07 K 1.5 NVDA 130 USD 0',
      '2026-03-02 S 1 AAPL 190.1 USD 0',
    ],
    ops: [
      '2026-01-05 deposit 1000 USD',
      '2026-02-10 dividend 0.41 USD',
      '2026-02-11 fee/trade_fee -0.12 USD',
      '2026-03-09 withdrawal -150 USD',
    ],
  },
  {
    name: 'Kwoty bez znaku: kierunek tylko w nazwie typu',
    text: `Datum;Typ;ISIN;Name;Stück;Kurs;Betrag;Gebühr;Währung
02.01.2026;Einzahlung;;;;;2.000,00;;EUR
05.01.2026;Kauf;IE00B4L5Y983;iShares Core MSCI World;12;98,50;1.182,00;1,00;EUR
12.02.2026;Dividende;DE0007164600;SAP;;;14,30;;EUR
16.02.2026;Zinsen;;;;;3,21;;EUR
02.03.2026;Verkauf;IE00B4L5Y983;iShares Core MSCI World;2;101,10;202,20;1,00;EUR
03.03.2026;Kauf;DE0007164600;SAP;4;205,00;820,00;1,00;EUR
20.03.2026;Auszahlung;;;;;300,00;;EUR`,
    trades: [
      '2026-01-05 K 12 IE00B4L5Y983 98.5 EUR 1',
      '2026-03-02 S 2 IE00B4L5Y983 101.1 EUR 1',
      '2026-03-03 K 4 DE0007164600 205 EUR 1',
    ],
    ops: [
      '2026-01-02 deposit 2000 EUR',
      '2026-02-12 dividend 14.3 EUR',
      '2026-02-16 other 3.21 EUR',
      '2026-03-20 withdrawal -300 EUR',
    ],
  },
  {
    name: 'Nagłówek po metadanych, ilość ze znakiem, miesiąc słownie',
    text: `Account statement
Client;Demo
Period;01-Jan-2026 - 31-Mar-2026

Trade Date;Symbol;Description;Quantity;Price;Net Amount;Commission;Currency
08-Jan-2026;MSFT;Microsoft Corp;5;420.10;-2101.50;1.00;USD
09-Jan-2026;KO;Coca-Cola Co;20;62.30;-1247.00;1.00;USD
12-Feb-2026;MSFT;Microsoft Corp;-2;431.00;861.00;1.00;USD
13-Mar-2026;KO;Coca-Cola Co;-20;64.10;1281.00;1.00;USD
16-Mar-2026;V;Visa Inc;3;310.00;-931.00;1.00;USD`,
    trades: [
      '2026-01-08 K 5 MSFT 420.1 USD 1',
      '2026-01-09 K 20 KO 62.3 USD 1',
      '2026-02-12 S 2 MSFT 431 USD 1',
      '2026-03-13 S 20 KO 64.1 USD 1',
      '2026-03-16 K 3 V 310 USD 1',
    ],
    ops: [],
  },
  {
    name: 'Amerykański: MM/DD/YYYY, opis czynności, saldo obok kwoty',
    text: `Run Date,Action,Symbol,Quantity,Price ($),Commission ($),Amount ($),Cash Balance ($)
01/14/2026,Electronic Funds Transfer Received,,,,,5000.00,5000.00
01/15/2026,YOU BOUGHT,AAPL,10,186.00,4.95,-1864.95,3135.05
01/28/2026,YOU BOUGHT,KO,15,61.50,4.95,-927.45,2207.60
02/17/2026,DIVIDEND RECEIVED,KO,,,,7.28,2214.88
02/27/2026,INTEREST EARNED,,,,,2.15,2217.03
03/13/2026,YOU SOLD,AAPL,4,192.25,4.95,764.05,2981.08
03/30/2026,Electronic Funds Transfer Paid,,,,,-500.00,2481.08`,
    trades: [
      '2026-01-15 K 10 AAPL 186 USD 4.95',
      '2026-01-28 K 15 KO 61.5 USD 4.95',
      '2026-03-13 S 4 AAPL 192.25 USD 4.95',
    ],
    ops: [
      '2026-01-14 deposit 5000 USD',
      '2026-02-17 dividend 7.28 USD',
      '2026-02-27 other 2.15 USD',
      '2026-03-30 withdrawal -500 USD',
    ],
  },
  {
    name: 'Historia rachunku: dywidenda i podatek w osobnych wierszach',
    text: `Data;Rodzaj operacji;ISIN;Opis;Kwota;Waluta;Saldo po operacji
2026-01-07;Wpłata środków;;Przelew przychodzący;3000,00;PLN;3000,00
2026-02-09;Dywidenda;PLKGHM000017;KGHM;150,00;PLN;3150,00
2026-02-09;Podatek od dywidendy;PLKGHM000017;KGHM;-28,50;PLN;3121,50
2026-02-20;Opłata za prowadzenie rachunku;;Luty 2026;-15,00;PLN;3106,50
2026-03-04;Dywidenda;PLPKO0000016;PKOBP;80,00;PLN;3186,50
2026-03-04;Podatek od dywidendy;PLPKO0000016;PKOBP;-15,20;PLN;3171,30
2026-03-18;Odsetki od wolnych środków;;Marzec 2026;4,40;PLN;3175,70
2026-03-25;Wypłata środków;;Przelew wychodzący;-1000,00;PLN;2175,70`,
    trades: [],
    ops: [
      '2026-01-07 deposit 3000 PLN',
      '2026-02-09 dividend 121.5 PLN',
      '2026-02-20 fee -15 PLN',
      '2026-03-04 dividend 64.8 PLN',
      '2026-03-18 other 4.4 PLN',
      '2026-03-25 withdrawal -1000 PLN',
    ],
  },
  {
    name: 'Dwie waluty: notowanie i rozliczenie, dwie daty, anulowane',
    text: `Data zlecenia;Data transakcji;Instrument;Kod ISIN;Operacja;Status;Sztuki;Cena;Waluta ceny;Kurs waluty;Prowizja PLN;Razem PLN
02-02-2026;03-02-2026;Apple;US0378331005;Kupno;Zrealizowane;3;185,00;USD;4,0000;19,00;2239,00
05-02-2026;06-02-2026;SAP;DE0007164600;Kupno;Zrealizowane;2;210,00;EUR;4,3000;19,00;1825,00
09-02-2026;09-02-2026;Apple;US0378331005;Kupno;Anulowane;5;170,00;USD;4,0000;0,00;0,00
02-03-2026;03-03-2026;Apple;US0378331005;Sprzedaż;Zrealizowane;1;195,00;USD;4,1000;19,00;780,50
10-03-2026;11-03-2026;SAP;DE0007164600;Sprzedaż;Zrealizowane;2;215,00;EUR;4,2500;19,00;1808,50`,
    trades: [
      '2026-02-03 K 3 US0378331005 185 USD *',
      '2026-02-06 K 2 DE0007164600 210 EUR *',
      '2026-03-03 S 1 US0378331005 195 USD *',
      '2026-03-11 S 2 DE0007164600 215 EUR *',
    ],
    ops: [],
  },
  {
    name: 'Trudny: szczegóły transakcji tylko w opisie',
    text: `Booking Date,Type,Details,Amount,Currency
2026-01-08,Transfer,Incoming transfer,2500.00,EUR
2026-01-09,Trade,Buy 10 ASML NL0010273215 @ 95.50 EUR,-955.00,EUR
2026-01-22,Trade,Buy 25 INGA NL0011821202 @ 15.20 EUR,-380.00,EUR
2026-02-12,Corporate Action,Cash dividend INGA NL0011821202,8.75,EUR
2026-02-25,Charge,Market data subscription,-2.00,EUR
2026-03-06,Trade,Sell 4 ASML NL0010273215 @ 101.00 EUR,404.00,EUR
2026-03-20,Transfer,Outgoing transfer,-600.00,EUR`,
    trades: [
      '2026-01-09 K 10 NL0010273215 95.5 EUR 0',
      '2026-01-22 K 25 NL0011821202 15.2 EUR 0',
      '2026-03-06 S 4 NL0010273215 101 EUR 0',
    ],
    ops: [
      '2026-01-08 deposit 2500 EUR',
      '2026-02-12 dividend 8.75 EUR',
      '2026-02-25 fee -2 EUR',
      '2026-03-20 withdrawal -600 EUR',
    ],
  },
];
