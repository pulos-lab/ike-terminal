import { describe, it, expect } from 'vitest';
import { parseBossaTransactions } from '../bossa-transactions.js';
import { parseBossaOperations } from '../bossa-operations.js';

/** Eksport bez kolumny „waluta" (zgłoszenie z konta IKZE, 2026-12). Dane zmyślone. */
const TX_HEADER = 'data;papier;isin;ilość;-;cena;wartość;prowizja;po prowizji';
const KGHM = '10.02.2025 12:00:00;KGHM;PLKGHM000017;5;K;150,40;752,00;3,90;755,90';
const CDR = '11.02.2025 12:00:00;CDPROJEKT;PLOPTTC00011;2;S;200,00;400,00;5,00;395,00';
const KERNEL = '12.02.2025 12:00:00;KERNEL;LU0327357389;10;K;20,00;200,00;5,00;205,00';
const HUUUGE = '12.02.2025 13:00:00;HUUUGE-C;US44853H1086;10;K;20,00;200,00;5,00;205,00';
const CROCS = '13.02.2025 16:00:00;Crocs;US2270461096;2;K;100,00;200,00;5,00;205,00';

const OPS_HEADER = 'data;tytuł operacji;szczegóły;kwota';
const DEPOSIT = '2025-01-02;Przelew wewnętrzny z rachunku kasowego;;4000,00';
const DIVIDEND = '2025-07-03;Wypłata dywidendy KGHM;;140,00';

const tx = (...lines: string[]) => parseBossaTransactions(lines.join('\n'), 'B');
const ops = (...lines: string[]) => parseBossaOperations(lines.join('\n'), 'B');

/** Ten sam plik z kolumną „waluta" — wzorzec poprawnego wyniku. */
const withPln = (lines: string[]) => lines.map((l, i) => `${l};${i === 0 ? 'waluta' : 'PLN'}`);

describe('Bossa — eksport bez kolumny „waluta"', () => {
  it('same polskie papiery: te same transakcje co z walutą PLN i ostrzeżenie', () => {
    const lines = [TX_HEADER, KGHM, CDR];
    const result = tx(...lines);
    expect(result.layout?.status).toBe('ok');
    expect(result.data).toHaveLength(2);
    expect(result.data).toEqual(tx(...withPln(lines)).data);
    expect(result.warnings).toEqual([
      'Bossa: plik nie ma kolumny „waluta" — dla 2 transakcji przyjęto PLN.',
    ]);
  });

  it('spółki z GPW z zagranicznym ISIN-em wchodzą jako PLN', () => {
    const lines = [TX_HEADER, KGHM, KERNEL, HUUUGE];
    const result = tx(...lines);
    expect(result.layout?.status).toBe('ok');
    expect(result.data).toHaveLength(3);
    expect(result.data).toEqual(tx(...withPln(lines)).data);
  });

  it('operacje złotowe: te same operacje co z walutą PLN i ostrzeżenie', () => {
    const market = '2025-07-04;Opłata za transakcję (XWAR);;-1,00';
    // Nazwa certyfikatu ma kształt ISIN-u, łącznie z poprawną cyfrą kontrolną.
    const certificate = '2025-07-05;Wypłata dywidendy INTLW2012104;;10,00';
    const lines = [OPS_HEADER, DEPOSIT, DIVIDEND, market, certificate];
    const result = ops(...lines);
    expect(result.layout?.status).toBe('ok');
    expect(result.data).toHaveLength(4);
    expect(result.data).toEqual(ops(...withPln(lines)).data);
    expect(result.warnings).toEqual([
      'Bossa: plik nie ma kolumny „waluta" — dla 4 operacji przyjęto PLN.',
    ]);
  });

  it('papier z zagranicznej giełdy obok polskiego: plik jest złotowy', () => {
    const lines = [TX_HEADER, CROCS, KGHM];
    const result = tx(...lines);
    expect(result.layout?.status).toBe('ok');
    expect(result.data).toEqual(tx(...withPln(lines)).data);
  });

  it('same papiery z zagranicznych giełd zatrzymują import (eksport w USD lub EUR)', () => {
    const invalid = CROCS.replace(';K;', ';?;');
    // Sam skrót nazwy (KERNEL) nie dowodzi, że pozostałe wiersze są w PLN.
    expect(tx(TX_HEADER, KERNEL, CROCS).layout?.status).toBe('critical');
    for (const row of [CROCS, invalid]) {
      const { layout } = tx(TX_HEADER, row);
      expect(layout).toMatchObject({ status: 'critical', missing: ['waluta'] });
      expect(layout?.problems.join()).toContain('zagraniczne papiery');
    }
  });

  it.each([
    '2025-07-10;Wymiana waluty PLN/USD 3.5713;;-5871,00',
    '2025-07-10;Wypłata dywidendy netto DIS 85% USD;;17,44',
    '2025-07-10;Opłata za transakcję (XNYS);;-0,12',
    '2025-07-10;Wypłata dywidendy APPLE;US0378331005;12,50',
  ])('operacja ze śladem obcej waluty zatrzymuje import: %s', (row) => {
    expect(ops(OPS_HEADER, DEPOSIT, row).layout).toMatchObject({
      status: 'critical',
      missing: ['waluta'],
    });
  });

  it('waluty w kolumnie bez nazwy albo pod nową nazwą zatrzymują import', () => {
    const rows = [`${KGHM};USD`, `${CDR};USD`];
    for (const header of [TX_HEADER, `${TX_HEADER};`, `${TX_HEADER};dewiza`]) {
      expect(tx(header, ...rows).layout).toMatchObject({
        status: 'critical',
        missing: ['waluta'],
      });
    }
  });

  it('pusta kolumna na końcu wierszy nie przeszkadza', () => {
    const result = tx(`${TX_HEADER};`, `${KGHM};`);
    expect(result.layout?.status).toBe('ok');
    expect(result.data).toHaveLength(1);
  });

  it('kolumna jest, ale komórka pusta: zostaje prośba o sprawdzenie', () => {
    const result = tx(`${TX_HEADER};waluta`, `${KGHM};`);
    expect(result.warnings).toEqual([
      'Bossa: 1 transakcji bez podanej waluty — przyjęto PLN. Sprawdź je w historii.',
    ]);
  });
});
