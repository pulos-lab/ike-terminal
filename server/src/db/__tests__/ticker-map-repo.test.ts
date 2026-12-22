import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { TickerMapEntry } from 'shared';

// DATA_DIR przed importem modułów dotykających config/connection
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ike-test-ticker-map-'));
process.env.DATA_DIR = tmpDir;

const PID = 'test-ticker-map';

function realEntry(overrides: Partial<TickerMapEntry> = {}): TickerMapEntry {
  return {
    isin: 'US0378331005',
    ticker: 'AAPL',
    name: 'Apple Inc.',
    exchange: 'OTHER',
    currency: 'USD',
    priceSource: 'yahoo',
    ...overrides,
  };
}

/** Kształt stuba, jaki import zapisuje dla nierozwiązanego debiutu: ticker === name,
 *  bez kropki giełdowej. */
function stubEntry(overrides: Partial<TickerMapEntry> = {}): TickerMapEntry {
  return {
    isin: 'PLNEWCO00011',
    ticker: 'NOWASPOLKA',
    name: 'NOWASPOLKA',
    exchange: 'GPW',
    currency: 'PLN',
    priceSource: 'stooq',
    ...overrides,
  };
}

describe('ticker-map-repo — provisional stub / anchor', () => {
  let repo: typeof import('../ticker-map-repo.js');
  let connection: typeof import('../connection.js');

  beforeAll(async () => {
    repo = await import('../ticker-map-repo.js');
    connection = await import('../connection.js');
  });

  afterAll(() => {
    connection.closeDb(PID);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    // Czyścimy tabelę między testami
    for (const e of repo.getAllTickers(PID)) repo.deleteTickerMapEntry(e.isin, PID);
  });

  describe('isProvisionalStub', () => {
    it('rozpoznaje stub debiutu (ticker === name, bez kropki)', () => {
      expect(repo.isProvisionalStub(stubEntry())).toBe(true);
    });

    it('NIE traktuje jako stub prawdziwego zagranicznego tickera (name != ticker)', () => {
      expect(repo.isProvisionalStub(realEntry())).toBe(false);
    });

    it('symbol z sufiksem giełdy TEŻ jest stubem, gdy nikt go nie potwierdził', () => {
      // Zmiana z 2026-08-23: nazwa równa tickerowi znaczy „niepotwierdzony",
      // niezależnie od kropki. Wcześniej taki wpis nie był stubem i zamarzał pod
      // kotwicą — tak `SMSN.L` (cena 4× niższa od instrumentu z XTB, nazwa
      // „SMSN.L", bo wyszukiwarka Yahoo tego symbolu nie znała) został w bazie
      // na stałe. Ponowne rozpoznanie takich wpisów jest tanie i idzie przez
      // te same guardy.
      expect(repo.isProvisionalStub({ ticker: 'CDR.WA', name: 'CDR.WA' })).toBe(true);
      expect(repo.isProvisionalStub({ ticker: 'SMSN.L', name: 'SMSN.L' })).toBe(true);
    });

    it('NIE traktuje jako stub wpisu z prawdziwą nazwą przy symbolu z sufiksem', () => {
      expect(repo.isProvisionalStub({ ticker: 'SMSN.IL', name: 'Samsung Electronics' })).toBe(
        false,
      );
    });

    it('bezpieczny dla null/undefined/pustego name', () => {
      expect(repo.isProvisionalStub(null)).toBe(false);
      expect(repo.isProvisionalStub(undefined)).toBe(false);
      expect(repo.isProvisionalStub({ ticker: 'X', name: '' })).toBe(false);
    });
  });

  describe('anchor (upsertTickerMapEntry, force=false)', () => {
    it('kotwiczy prawdziwy wpis — drugi upsert go NIE nadpisuje', () => {
      repo.upsertTickerMapEntry(realEntry(), PID);
      repo.upsertTickerMapEntry(realEntry({ ticker: 'WRONG', name: 'Wrong Co' }), PID);
      expect(repo.getTickerByIsin(realEntry().isin, PID)?.ticker).toBe('AAPL');
    });

    it('NIE kotwiczy stuba — prawdziwa rezolucja nadpisuje debiutowy placeholder', () => {
      // 1. Import zapisuje stub dla nierozwiązanego debiutu
      repo.upsertTickerMapEntry(stubEntry(), PID);
      expect(repo.getTickerByIsin(stubEntry().isin, PID)?.ticker).toBe('NOWASPOLKA');

      // 2. Później źródło listuje spółkę → resolver nadpisuje stub prawdziwym tickerem
      repo.upsertTickerMapEntry(
        stubEntry({ ticker: 'NSP.WA', name: 'Nowa Spółka SA', priceSource: 'yahoo' }),
        PID,
      );
      const after = repo.getTickerByIsin(stubEntry().isin, PID);
      expect(after?.ticker).toBe('NSP.WA');
      expect(after?.name).toBe('Nowa Spółka SA');
    });

    it('po zagojeniu stuba nowy wpis jest już zakotwiczony (nie flipuje)', () => {
      repo.upsertTickerMapEntry(stubEntry(), PID);
      repo.upsertTickerMapEntry(stubEntry({ ticker: 'NSP.WA', name: 'Nowa Spółka SA' }), PID);
      // kolejny auto-resolve nie może już podmienić realnego tickera
      repo.upsertTickerMapEntry(stubEntry({ ticker: 'OTHER.WA', name: 'Inna' }), PID);
      expect(repo.getTickerByIsin(stubEntry().isin, PID)?.ticker).toBe('NSP.WA');
    });
  });

  describe('findIsinByName', () => {
    const add = (isin: string, ticker: string, name: string) =>
      repo.upsertTickerMapEntry(
        { isin, ticker, name, exchange: 'GPW', currency: 'PLN', priceSource: 'yahoo' },
        PID,
      );
    const find = (paper: string) => repo.findIsinByName(paper, PID)?.isin ?? null;

    it.each([
      ['prawo poboru jako stub', 'XYZ-PP', 'XYZ-PP'],
      ['prawo poboru rozpoznane na ticker akcji', 'XYZ.WA', 'Xyz'],
      ['PDA w nazwie wpisu', 'XYZA.WA', 'XYZ-PDA'],
    ])('akcje nie trafiają we wpis prawa: %s', (_opis, ticker, name) => {
      add(name === 'XYZ-PDA' ? 'PLXYZ0000022' : 'XYZ-PP', ticker, name);
      expect(find('XYZ')).toBeNull();
    });

    it('prawo trafia we własny wpis, nie w akcje', () => {
      add('XYZ', 'XYZ.WA', 'XYZ-PP Holding');
      add('XYZ-PP', 'XYZ.WA', 'Xyz');
      expect(find('XYZ-PP')).toBe('XYZ-PP');
    });

    // Skróty i nazwy z publicznej listy spółek GPW — każde trafienie dawał dawny LIKE.
    it.each([
      ['KGHM', 'KGH.WA', 'KGHM Polska Miedz S.A.'],
      ['HANDLOWY', 'BHW.WA', 'Bank Handlowy w Warszawie S.A.'],
      ['ORLEN', 'PKN.WA', 'Polski Koncern Naftowy ORLEN S.A.'],
      ['ALLEGRO', 'ALE.WA', 'Allegro.eu SA'],
      ['STALPROFI', 'STF.WA', 'Stalprofil S.A.'], // skrót ucięty do 9 znaków
      ['PEPCO', 'PCO.WA', 'Pepco Group N.V.'], // inna forma prawna niż na liście GPW
      ['VANGUARD FTSE ALL-WORLD', 'VWCE.DE', 'Vanguard FTSE All-World UCITS ETF'], // fundusz bez „ETF” w pliku
      ['ORACLE CORP', 'ORCL', 'Oracle Corporation'], // forma prawna ucięta w pliku
      ['CDR', 'CDR.WA', 'CD PROJEKT S.A.'], // po kodzie tickera
    ])('%s trafia w %s (%s)', (paper, ticker, name) => {
      add('REAL-ISIN', ticker, name);
      expect(find(paper)).toBe('REAL-ISIN');
    });

    it.each([
      ['COMP', 'CPR.WA', 'Comperia.pl S.A.'],
      ['ENTER', 'FOR.WA', 'Forever Entertainment S.A.'],
      ['CAPITAL', 'MCI.WA', 'MCI Capital ASI S.A.'],
      ['ENERGY', 'CLC.WA', 'Columbus Energy S.A.'],
      ['MSCI', '5MVL.DE', 'iShares Edge MSCI EM Value Factor UCITS ETF USD (Acc)'],
      ['GOLD', '4GLD.DE', 'Xetra-Gold ETC'],
      ['MENNICA', 'MNS.WA', 'Mennica Skarbowa S.A.'],
    ])('%s NIE trafia w cudzą spółkę %s (%s)', (paper, ticker, name) => {
      add('REAL-ISIN', ticker, name);
      expect(find(paper)).toBeNull();
    });

    it('wpis bez nazwy (kolumna dopuszcza NULL) nie wywraca wyszukiwania', () => {
      add('REAL-ISIN', 'QQQ.WA', null as unknown as string);
      expect(find('XYZ')).toBeNull();
      expect(find('QQQ')).toBe('REAL-ISIN');
    });

    it('kilka różnych papierów pasujących do skrótu = brak rozpoznania', () => {
      add('ISIN-A', 'AAA.WA', 'Nowaspolka Polska');
      add('ISIN-B', 'BBB.WA', 'Nowaspolka Czechy');
      expect(find('NOWASPOLKA')).toBeNull();
    });
  });
});
