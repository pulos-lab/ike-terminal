import { describe, it, expect } from 'vitest';
import {
  adoptProfileForDocument,
  assignSideValue,
  buildProfileFromDraft,
  currencyLikeColumn,
  detectDateFormat,
  draftFromProfile,
  scoreDraft,
  seedRulesDraft,
  sideAssignmentOf,
  sideColumnValues,
  suggestDraft,
  suggestRules,
  suggestSideValues,
  valueColumnMatchesSamples,
  type ProfileDraft,
} from '../generic-profile-builder';
import { validateImportProfile } from 'shared';

/**
 * Testy czystej logiki kreatora importu uniwersalnego:
 * heurystyczny prefill z nagłówków + budowa profilu z draftu.
 */

const HEADERS = ['Trade date', 'Security', 'ISIN code', 'Direction', 'Shares', 'Unit price', 'Ccy'];
const SAMPLE = [
  ['2025-03-15', 'CD PROJEKT', 'PLOPTTC00011', 'BUY', '10', '100.00', 'PLN'],
  ['2025-04-10', 'KGHM', 'PLKGHM000017', 'SELL', '5', '150.00', 'PLN'],
];

describe('suggestDraft — heurystyczny prefill', () => {
  it('rozpoznaje kolumny po nazwach (EN) i wartości strony z próbki', () => {
    const draft = suggestDraft(HEADERS, SAMPLE, { delimiter: '|', headerRowIndex: 0 });

    expect(draft.trade.dateCol).toBe(0);
    expect(draft.trade.paperNameCol).toBe(1);
    expect(draft.trade.isinCol).toBe(2);
    expect(draft.trade.quantityCol).toBe(4);
    expect(draft.trade.priceCol).toBe(5);
    expect(draft.trade.currencyCol).toBe(6);
    expect(draft.trade.sideStrategy).toBe('column');
    expect(draft.trade.sideCol).toBe(3);
    expect(draft.trade.buyValues).toBe('BUY');
    expect(draft.trade.sellValues).toBe('SELL');
    expect(draft.trade.dateFormat).toBe('YYYY-MM-DD');
  });

  it('Trading 212: kolumna „Action" → strona z kolumny + wartości Market buy/sell', () => {
    const headers = ['Action', 'Time', 'ISIN', 'Ticker', 'Name', 'No. of shares', 'Price / share'];
    const sample = [
      ['Market buy', '2023-12-18 14:30', 'US17275R1023', 'CSCO', 'Cisco', '0.3069000000', '49.96'],
      ['Market sell', '2023-12-26 14:30', 'US04634X2027', 'ASTR', 'Astra', '1.5', '1.26'],
      ['Dividend (Dividend)', '2023-12-27', 'US56035L1044', 'MAIN', 'Main', '0.5', '0.23'],
    ];
    const draft = suggestDraft(headers, sample, { delimiter: ',', headerRowIndex: 0 });

    expect(draft.trade.sideStrategy).toBe('column');
    expect(draft.trade.sideCol).toBe(0); // „Action", nie „No. of shares"
    expect(draft.trade.buyValues).toContain('Market buy');
    expect(draft.trade.sellValues).toContain('Market sell');
    // Strona rozpoznana → karta luki „side" się nie pokaże.
    expect(scoreDraft(draft, sample).fields.side).toBe('ok');
  });

  it('rozpoznaje polskie nagłówki (Bossa-podobne)', () => {
    const headers = ['data', 'papier', 'isin', 'ilość', 'cena', 'waluta'];
    const sample = [['25.02.2026 09:47:27', 'KGHM', 'PLKGHM000017', '10', '150,50', 'PLN']];
    const draft = suggestDraft(headers, sample, { delimiter: ';', headerRowIndex: 0 });

    expect(draft.trade.dateCol).toBe(0);
    expect(draft.trade.paperNameCol).toBe(1);
    expect(draft.trade.quantityCol).toBe(3);
    expect(draft.trade.priceCol).toBe(4);
    expect(draft.trade.dateFormat).toBe('DD.MM.YYYY');
  });
});

describe('suggestSideValues — wartości kupna/sprzedaży z kolumny', () => {
  it('rozpoznaje prefiksowane wartości (Market buy/sell), ignoruje inne typy', () => {
    const sample = [['Market buy'], ['Market sell'], ['Dividend (Dividend)'], ['Deposit']];
    const sv = suggestSideValues(sample, 0)!;
    expect(sv.buyValues).toBe('Market buy');
    expect(sv.sellValues).toBe('Market sell');
  });

  it('zwraca null, gdy żadna wartość nie wygląda na kupno/sprzedaż', () => {
    expect(suggestSideValues([['Dividend'], ['Deposit']], 0)).toBeNull();
    expect(suggestSideValues([['x']], -1)).toBeNull();
  });
});

/**
 * Zgłoszenie użytkownika (Uniqa PPK): „Wartość rejestru po transakcji" to SALDO, a
 * „Typ transakcji" niesie nazwy operacji, których żaden token kupna/sprzedaży nie łapie.
 * 1.14728 × 209.19 = 240.00 (dopłata roczna) — saldo 19579.69 nie ma z tym związku.
 */
const FUND_HEADERS = [
  'Data zlecenia',
  'Nazwa produktu',
  'Typ transakcji',
  'Liczba JU',
  'Cena JU',
  'Wartość rejestru po transakcji',
];
const FUND_SAMPLE = [
  ['2025-03-27', 'PPK', 'dopłata roczna', '1.14728', '209.19', '19579.69'],
  ['2025-03-12', 'PPK', 'wpłata pracownika', '0.95125', '208.41', '19267.31'],
  ['2025-03-12', 'PPK', 'wpłata pracodawcy', '0.71344', '208.41', '19069.06'],
];

describe('plik funduszu z saldem i własnymi nazwami operacji', () => {
  const draft = suggestDraft(FUND_HEADERS, FUND_SAMPLE, { delimiter: ';', headerRowIndex: 0 });

  it('nie mapuje salda na „Wartość", choć nagłówek pasuje po nazwie', () => {
    expect(draft.trade.quantityCol).toBe(3);
    expect(draft.trade.priceCol).toBe(4);
    expect(draft.trade.valueCol).toBe(-1);
  });

  it('nie podstawia „K, BUY, Kupno", gdy w kolumnie strony ich nie ma', () => {
    expect(draft.trade.sideStrategy).toBe('column');
    expect(draft.trade.sideCol).toBe(2);
    expect(draft.trade.buyValues).toBe('');
    expect(draft.trade.sellValues).toBe('');
    const score = scoreDraft(draft, FUND_SAMPLE);
    expect(score.gaps).toEqual(['side', 'currency']);
    // „wpłata pracownika" z ilością i ceną to zakup jednostek, nie wpłata gotówki.
    expect(score.mixed).toBe(false);
    expect(score.verdict).toBe('near');
  });

  it('wartości kolumny do przypisania kliknięciem → profil z samymi kupnami', () => {
    const values = sideColumnValues(FUND_SAMPLE, draft.trade.sideCol);
    expect(values).toEqual(['dopłata roczna', 'wpłata pracownika', 'wpłata pracodawcy']);

    const trade = values.reduce((t, v) => ({ ...t, ...assignSideValue(t, v, 'buy') }), {
      ...draft.trade,
      currencyFallback: 'PLN',
    });
    const { ok, profile } = buildProfileFromDraft({ ...draft, trade });

    expect(ok).toBe(true);
    expect(validateImportProfile(profile).ok).toBe(true);
    const side = (profile as { trade: { side: Record<string, unknown>; value?: unknown } }).trade;
    expect(side.side).toMatchObject({ buyValues: values, sellValues: [] });
    expect(side.value).toBeUndefined();
  });

  it('bez żadnej wskazanej wartości → czytelny błąd zamiast pustego podglądu', () => {
    expect(buildProfileFromDraft(draft).errors).toContain(
      'Transakcje: wskaż, które wartości oznaczają kupno, a które sprzedaż',
    );
  });
});

describe('sideColumnValues / assignSideValue', () => {
  it('unikalne wartości bez rozróżniania wielkości liter; bez maskowanych i z przecinkiem', () => {
    const rows = [['Kupno'], ['kupno'], ['***'], ['Zakup, rynek'], [''], ['Sprzedaż']];
    expect(sideColumnValues(rows, 0)).toEqual(['Kupno', 'Sprzedaż']);
    expect(sideColumnValues(rows, -1)).toEqual([]);
  });

  it('przypisanie przenosi wartość między listami, „pomiń" usuwa z obu', () => {
    const start = { buyValues: 'wpłata', sellValues: '' };
    expect(sideAssignmentOf(start, 'WPŁATA')).toBe('buy');

    const moved = assignSideValue(start, 'wpłata', 'sell');
    expect(moved).toEqual({ buyValues: '', sellValues: 'wpłata' });
    expect(assignSideValue(moved, 'wpłata', 'skip')).toEqual({ buyValues: '', sellValues: '' });
    expect(sideAssignmentOf(moved, 'umorzenie')).toBe('skip');
  });
});

describe('valueColumnMatchesSamples — czy „Wartość" to wartość transakcji', () => {
  it('zgodna z ilość×cena (także z separatorami PL) → true', () => {
    const rows = [
      ['10', '150,50', '1 505,00 PLN'],
      ['3', '99,99', '299,97'],
    ];
    expect(valueColumnMatchesSamples(rows, 0, 1, 2)).toBe(true);
  });

  it('saldo po transakcji → false', () => {
    expect(valueColumnMatchesSamples(FUND_SAMPLE, 3, 4, 5)).toBe(false);
  });

  it('obligacje (kurs w % nominału): stały iloraz wartość/(ilość×cena) → true', () => {
    const rows = [
      ['5', '99,50', '4975,00'],
      ['2', '101,20', '2024,00'],
    ];
    expect(valueColumnMatchesSamples(rows, 0, 1, 2)).toBe(true);
  });

  it('brak kolumny albo liczb w próbce → null (nie oceniamy)', () => {
    expect(valueColumnMatchesSamples(FUND_SAMPLE, 3, 4, -1)).toBeNull();
    expect(valueColumnMatchesSamples([['a', 'b', 'c']], 0, 1, 2)).toBeNull();
  });

  it('suggestDraft zostawia poprawną kolumnę wartości', () => {
    const draft = suggestDraft(
      ['Data', 'Papier', 'K/S', 'Ilość', 'Kurs', 'Wartość'],
      [
        ['2025-01-02', 'KGHM', 'K', '10', '150,50', '1505,00'],
        ['2025-01-03', 'PKN', 'S', '4', '60,00', '240,00'],
      ],
      { delimiter: ';', headerRowIndex: 0 },
    );
    expect(draft.trade.valueCol).toBe(5);
  });
});

describe('scoreDraft — skan pewności mapowania', () => {
  it('pełne transakcje z kolumną strony → complete, brak luk', () => {
    const draft = suggestDraft(HEADERS, SAMPLE, { delimiter: '|', headerRowIndex: 0 });
    const score = scoreDraft(draft, SAMPLE);
    expect(score.verdict).toBe('complete');
    expect(score.gaps).toEqual([]);
    expect(score.fields.side).toBe('ok');
  });

  it('brak kolumny strony + dodatnie ilości → near z luką „side"', () => {
    const headers = ['data', 'papier', 'ilość', 'cena', 'waluta'];
    const sample = [
      ['2025-01-10', 'KGHM', '10', '150,50', 'PLN'],
      ['2025-02-11', 'CD PROJEKT', '5', '120,00', 'PLN'],
    ];
    const draft = suggestDraft(headers, sample, { delimiter: ';', headerRowIndex: 0 });
    const score = scoreDraft(draft, sample);
    expect(score.verdict).toBe('near');
    expect(score.gaps).toContain('side');
    expect(score.fields.date).toBe('ok');
    expect(score.fields.quantity).toBe('ok');
  });

  it('plik operacji (kwota bez ilości/ceny) → incomplete + operationsLike', () => {
    const headers = ['data', 'tytuł operacji', 'kwota', 'waluta'];
    const sample = [
      ['2025-01-10', 'Dywidenda KGHM', '12,50', 'PLN'],
      ['2025-02-01', 'Wpłata środków', '1000,00', 'PLN'],
    ];
    const draft = suggestDraft(headers, sample, { delimiter: ';', headerRowIndex: 0 });
    const score = scoreDraft(draft, sample);
    expect(score.verdict).toBe('incomplete');
    expect(score.operationsLike).toBe(true);
  });

  it('brak kolumny daty → incomplete', () => {
    const headers = ['papier', 'ilość', 'cena'];
    const sample = [['KGHM', '10', '150']];
    const draft = suggestDraft(headers, sample, { delimiter: ';', headerRowIndex: 0 });
    expect(scoreDraft(draft, sample).verdict).toBe('incomplete');
    expect(scoreDraft(draft, sample).fields.date).toBe('missing');
  });
});

describe('scoreDraft — waluta nie jest zgadywana', () => {
  const META = { delimiter: ';', headerRowIndex: 0 };
  const TRADES = ['Data', 'Papier', 'K/S', 'Ilość', 'Cena'];
  const rows = (...extra: string[][]) => [
    ['2026-01-05', 'AAA', 'K', '2', '100,00', ...(extra[0] ?? [])],
    ['2026-01-06', 'BBB', 'S', '1', '50,00', ...(extra[1] ?? [])],
  ];

  it('brak kolumny waluty → pytanie, a bez odpowiedzi profil nie powstaje', () => {
    const draft = suggestDraft(TRADES, rows(), META);
    const score = scoreDraft(draft, rows());
    expect(score.verdict).toBe('near');
    expect(score.gaps).toEqual(['currency']);
    expect(buildProfileFromDraft(draft).errors?.join()).toMatch(/walut/);

    draft.trade.currencyFallback = 'usd';
    expect(scoreDraft(draft, rows()).gaps).toEqual([]);
    const built = buildProfileFromDraft(draft);
    expect(built.ok).toBe(true);
    expect((built.profile as { trade: { currency: unknown } }).trade.currency).toEqual({
      kind: 'const',
      value: 'USD',
    });
  });

  it('niedokończony kod waluty nie jest odpowiedzią', () => {
    const draft = suggestDraft(TRADES, rows(), META);
    draft.trade.currencyFallback = 'US';
    expect(scoreDraft(draft, rows()).gaps).toEqual(['currency']);
    expect(buildProfileFromDraft(draft).ok).toBe(false);
  });

  it('nietypowa nazwa kolumny → podpowiedź, nie cichy wybór', () => {
    const headers = [...TRADES, 'Settled in'];
    const sample = rows(['USD'], ['EUR']);
    const draft = suggestDraft(headers, sample, META);
    expect(draft.trade.currencyCol).toBe(-1);
    expect(scoreDraft(draft, sample).gaps).toEqual(['currency']);
    expect(currencyLikeColumn(headers, sample)).toBe(5);

    draft.trade.currencyCol = 5;
    expect(scoreDraft(draft, sample).verdict).toBe('complete');
  });

  it('trzyliterowe tickery nie wyglądają na walutę, a dwie kolumny walut = brak podpowiedzi', () => {
    expect(currencyLikeColumn(['Symbol'], [['CDR'], ['KGH']])).toBe(-1);
    expect(currencyLikeColumn(['A', 'B'], [['USD', 'PLN']])).toBe(-1);
  });

  it('pusta waluta w wierszu transakcji → pytanie o walutę pustych komórek', () => {
    const headers = [...TRADES, 'Waluta'];
    const sample = rows(['USD'], ['']);
    const draft = suggestDraft(headers, sample, META);
    expect(scoreDraft(draft, sample).fields.currency).toBe('uncertain');
    draft.trade.currencyFallback = 'USD';
    expect(scoreDraft(draft, sample).fields.currency).toBe('ok');
  });
});

describe('plik mieszany: transakcje i operacje gotówkowe w jednej tabeli', () => {
  const META = { delimiter: ';', headerRowIndex: 0 };
  const HEAD = ['Date', 'Symbol', 'Type', 'Shares', 'Price', 'Amount', 'Currency'];
  const TRADE_ROWS = [
    ['2026-01-05', 'AAA', 'BUY', '10', '5.00', '-50.00', 'USD'],
    ['2026-01-06', 'AAA', 'SELL', '4', '6.00', '24.00', 'USD'],
  ];

  it.each([
    ['typ nazywa operację', ['2026-01-07', 'AAA', 'DIVIDEND', '', '', '3.00', 'USD']],
    [
      'dywidenda z liczbą akcji i stawką',
      ['2026-01-07', 'AAA', 'Dividend', '6', '0.5', '3', 'USD'],
    ],
    ['nieznany typ bez ilości i ceny', ['2026-01-07', '', 'JRNL', '', '0', '500.00', 'USD']],
  ])('%s → incomplete + mixed', (_name, row) => {
    const sample = [...TRADE_ROWS, row];
    const score = scoreDraft(suggestDraft(HEAD, sample, META), sample);
    expect(score.mixed).toBe(true);
    expect(score.verdict).toBe('incomplete');
  });

  it.each([
    ['stopka sum bez daty', ['Razem', '', '', '', '', '-26.00', '']],
    [
      'nazwa papieru ze słowem kluczowym',
      ['2026-01-07', 'Dividend ETF', 'BUY', '1', '2', '-2', 'USD'],
    ],
    ['zlecenie bez ceny', ['2026-01-07', 'AAA', 'BUY', '3', '', '0', 'USD']],
  ])('%s → to nadal same transakcje', (_name, row) => {
    const sample = [...TRADE_ROWS, row];
    expect(scoreDraft(suggestDraft(HEAD, sample, META), sample).mixed).toBe(false);
  });

  it('edytor startuje z regułami dla obu rodzajów wierszy i daje poprawny profil', () => {
    const sample = [
      ...TRADE_ROWS,
      ['2026-01-07', 'AAA', 'DIVIDEND', '', '', '3.00', 'USD'],
      ['2026-01-08', '', 'DEPOSIT', '', '', '500.00', 'USD'],
    ];
    const draft = suggestDraft(HEAD, sample, META);
    const seeded = seedRulesDraft(draft, scoreDraft(draft, sample), sample);
    expect(seeded.mode).toBe('rules');
    expect(seeded.classify.map((r) => [r.colIndex, r.values, r.emit])).toEqual([
      [2, 'DIVIDEND', 'dividend'],
      [2, 'DEPOSIT', 'deposit'],
      [2, 'BUY, SELL', 'trade'],
    ]);
    expect(seeded.cash.tickerCol).toBe(1);
    expect(buildProfileFromDraft(seeded).ok).toBe(true);
  });

  it('plik samych transakcji zostaje w trybie transakcji', () => {
    const draft = suggestDraft(HEAD, TRADE_ROWS, META);
    expect(seedRulesDraft(draft, scoreDraft(draft, TRADE_ROWS), TRADE_ROWS)).toBe(draft);
  });
});

describe('suggestRules — sugestia reguł z opisu', () => {
  it('mapuje słowa-klucze opisu na typy (podatek > dywidenda)', () => {
    const headers = ['data', 'tytuł operacji', 'kwota', 'waluta'];
    const sample = [
      ['2025-01-10', 'Dywidenda KGHM', '12,50', 'PLN'],
      ['2025-02-01', 'Podatek od dywidendy', '-2,38', 'PLN'],
      ['2025-03-01', 'Wpłata środków', '1000,00', 'PLN'],
      ['2025-04-01', 'Wypłata środków', '-500,00', 'PLN'],
    ];
    const { descriptionCol, rules } = suggestRules(headers, sample);
    expect(descriptionCol).toBe(1);
    const emits = rules.map((r) => r.emit);
    expect(emits).toContain('withholding_tax');
    expect(emits).toContain('dividend');
    expect(emits).toContain('deposit');
    expect(emits).toContain('withdrawal');
    // Reguły zasiane z opisu budują poprawny profil reguł.
    const draft = suggestDraft(headers, sample, { delimiter: ';', headerRowIndex: 0 });
    draft.mode = 'rules';
    draft.classify = rules;
    draft.cash.descriptionCol = descriptionCol;
    expect(buildProfileFromDraft(draft).ok).toBe(true);
  });

  it('brak kolumny opisu → brak reguł', () => {
    const { rules } = suggestRules(['data', 'ilość', 'cena'], [['2025-01-01', '10', '100']]);
    expect(rules).toEqual([]);
  });
});

describe('detectDateFormat', () => {
  it('rozstrzyga DD/MM vs MM/DD po zawartości', () => {
    expect(detectDateFormat(['25/03/2025'])).toBe('DD/MM/YYYY');
    expect(detectDateFormat(['03/25/2025'])).toBe('MM/DD/YYYY');
    expect(detectDateFormat(['05/03/2025'])).toBe('DD/MM/YYYY'); // niejednoznaczne → DD/MM
  });
});

describe('buildProfileFromDraft', () => {
  const baseDraft = (): ProfileDraft =>
    suggestDraft(HEADERS, SAMPLE, { delimiter: '|', headerRowIndex: 0 });

  it('tryb all-trades → poprawny profil przechodzący walidację schematu', () => {
    const draft = baseDraft();
    draft.brokerLabel = 'Testowy';
    const result = buildProfileFromDraft(draft);

    expect(result.ok).toBe(true);
    const validation = validateImportProfile(result.profile);
    expect(validation.ok).toBe(true);
    if (validation.ok) {
      expect(validation.profile.brokerLabel).toBe('Testowy');
      expect(validation.profile.classify[0].emit).toBe('trade');
      expect(validation.profile.needsNameResolution).toBe(false); // ISIN jest
    }
  });

  it('brak kolumny ISIN → needsNameResolution=true', () => {
    const draft = baseDraft();
    draft.trade.isinCol = -1;
    const result = buildProfileFromDraft(draft);

    expect(result.ok).toBe(true);
    expect((result.profile as { needsNameResolution?: boolean }).needsNameResolution).toBe(true);
  });

  it('preludium metadanych (headerRowIndex>0) → headerRow scan z sygnaturą', () => {
    const draft = baseDraft();
    draft.headerRowIndex = 12;
    const result = buildProfileFromDraft(draft);

    expect(result.ok).toBe(true);
    const file = (result.profile as { file: { headerRow: { strategy: string } } }).file;
    expect(file.headerRow.strategy).toBe('scan');
  });

  it('tryb rules: reguły + wspólne mapowanie cash powielone per klasa', () => {
    const headers = ['data', 'tytuł operacji', 'kwota', 'waluta'];
    const draft = suggestDraft(headers, [['2025-01-10', 'Przelew', '100,00', 'PLN']], {
      delimiter: ';',
      headerRowIndex: 0,
    });
    draft.mode = 'rules';
    draft.defaultClass = 'other';
    draft.classify = [
      { id: 'r1', colIndex: 1, op: 'contains', values: 'Przelew', emit: 'deposit' },
      { id: 'r2', colIndex: 1, op: 'contains', values: 'dywidendy', emit: 'dividend' },
    ];
    const result = buildProfileFromDraft(draft);

    expect(result.ok).toBe(true);
    const profile = result.profile as Record<string, unknown>;
    expect(profile.deposit).toBeDefined();
    expect(profile.dividend).toBeDefined();
    expect(profile.other).toBeDefined(); // defaultClass=other wymaga mapowania
    expect(validateImportProfile(profile).ok).toBe(true);
  });

  it('czytelne błędy PL przy brakach (kolumna daty, wartości reguły)', () => {
    const draft = baseDraft();
    draft.trade.dateCol = -1;
    const result = buildProfileFromDraft(draft);

    expect(result.ok).toBe(false);
    expect(result.errors!.some((e) => e.includes('kolumnę daty'))).toBe(true);

    const rulesDraft = baseDraft();
    rulesDraft.mode = 'rules';
    rulesDraft.classify = [{ id: 'r1', colIndex: 1, op: 'contains', values: '', emit: 'deposit' }];
    const rulesResult = buildProfileFromDraft(rulesDraft);
    expect(rulesResult.ok).toBe(false);
    expect(rulesResult.errors!.some((e) => e.includes('wartości'))).toBe(true);
  });
});

describe('draftFromProfile — reverse-map (edycja istniejącego mapowania)', () => {
  const META = { headers: HEADERS, delimiter: '|', headerRowIndex: 0 };

  it('round-trip all-trades: profil → draft → identyczny profil', () => {
    const d = suggestDraft(HEADERS, SAMPLE, { delimiter: '|', headerRowIndex: 0 });
    d.brokerLabel = 'Testowy';
    const built = buildProfileFromDraft(d);
    expect(built.ok).toBe(true);

    const rev = draftFromProfile(built.profile, META);
    expect(rev.ok).toBe(true);
    expect(rev.lossy).toEqual([]);

    const rebuilt = buildProfileFromDraft(rev.draft!);
    expect(rebuilt.ok).toBe(true);
    expect(rebuilt.profile).toEqual(built.profile); // bez utraty informacji
  });

  it('round-trip rules: profil operacji → draft → identyczny profil', () => {
    const headers = ['data', 'tytuł operacji', 'kwota', 'waluta'];
    const d = suggestDraft(headers, [['2025-01-10', 'Przelew', '100,00', 'PLN']], {
      delimiter: ';',
      headerRowIndex: 0,
    });
    d.mode = 'rules';
    d.defaultClass = 'other';
    d.classify = [
      { id: 'r1', colIndex: 1, op: 'contains', values: 'Przelew', emit: 'deposit' },
      { id: 'r2', colIndex: 1, op: 'contains', values: 'dywidendy', emit: 'dividend' },
    ];
    const built = buildProfileFromDraft(d);
    expect(built.ok).toBe(true);

    const rev = draftFromProfile(built.profile, { headers, delimiter: ';', headerRowIndex: 0 });
    expect(rev.ok).toBe(true);
    expect(rev.lossy).toEqual([]);
    expect(buildProfileFromDraft(rev.draft!).profile).toEqual(built.profile);
  });

  it('waluta const → currencyCol -1 + fallback, bez utraty', () => {
    const d = suggestDraft(HEADERS, SAMPLE, { delimiter: '|', headerRowIndex: 0 });
    d.trade.currencyCol = -1;
    d.trade.currencyFallback = 'USD';
    const built = buildProfileFromDraft(d);

    const rev = draftFromProfile(built.profile, META);
    expect(rev.ok).toBe(true);
    expect(rev.lossy).toEqual([]);
    expect(rev.draft!.trade.currencyCol).toBe(-1);
    expect(rev.draft!.trade.currencyFallback).toBe('USD');
  });

  it('kilka formatów daty → lossy (nie blokuje, ostrzega)', () => {
    const built = buildProfileFromDraft(
      suggestDraft(HEADERS, SAMPLE, { delimiter: '|', headerRowIndex: 0 }),
    );
    const prof = structuredClone(built.profile) as { trade: { date: { formats: string[] } } };
    prof.trade.date.formats = ['YYYY-MM-DD', 'DD.MM.YYYY'];

    const rev = draftFromProfile(prof, META);
    expect(rev.ok).toBe(true);
    expect(rev.lossy).toContain('kilka formatów daty (transakcje)');
  });

  it('reguła z operatorem regex → ok:false (zbyt złożone)', () => {
    const prof = {
      specVersion: 1,
      brokerLabel: 'X',
      file: { delimiter: ';', headerRow: { strategy: 'first' } },
      classify: [{ id: 'r1', when: [{ col: 1, op: 'regex', pattern: 'DYW.*' }], emit: 'dividend' }],
      defaultClass: 'skip',
      dividend: {
        date: { source: { kind: 'column', col: 0 }, formats: ['YYYY-MM-DD'] },
        amount: { kind: 'column', col: 2 },
        currency: { kind: 'const', value: 'PLN' },
      },
    };
    const rev = draftFromProfile(prof, {
      headers: ['data', 'opis', 'kwota'],
      delimiter: ';',
      headerRowIndex: 0,
    });
    expect(rev.ok).toBe(false);
    expect(rev.reason).toMatch(/operatora/);
  });

  it('kluczowe pole transakcji jako wyrażenie (regexExtract) → ok:false', () => {
    const prof = structuredClone(
      buildProfileFromDraft(suggestDraft(HEADERS, SAMPLE, { delimiter: '|', headerRowIndex: 0 }))
        .profile,
    ) as { trade: Record<string, unknown> };
    prof.trade.paperName = {
      kind: 'regexExtract',
      source: { kind: 'column', col: 1 },
      pattern: '(\\w+)',
    };

    const rev = draftFromProfile(prof, META);
    expect(rev.ok).toBe(false);
  });

  it('referencje kolumn po NAZWIE (profile AI) → rozwiązane na indeksy', () => {
    const headers = ['Action', 'Time', 'Name', 'No. of shares', 'Price', 'Currency'];
    const aiProfile = (qtyName: string) => ({
      specVersion: 1,
      brokerLabel: 'AI',
      file: { delimiter: ',', headerRow: { strategy: 'first' } },
      classify: [
        {
          id: 'buy',
          when: [{ col: { name: 'Action' }, op: 'equals', values: ['Market buy'] }],
          emit: 'trade',
        },
      ],
      defaultClass: 'skip',
      trade: {
        date: { source: { kind: 'column', col: { name: 'Time' } }, formats: ['YYYY-MM-DD'] },
        paperName: { kind: 'column', col: { name: 'Name' } },
        quantity: { kind: 'column', col: { name: qtyName } },
        price: { kind: 'column', col: { name: 'Price' } },
        currency: { kind: 'column', col: { name: 'Currency' } },
        side: {
          strategy: 'column',
          col: { name: 'Action' },
          buyValues: ['Market buy'],
          sellValues: ['Market sell'],
        },
      },
    });
    const rev = draftFromProfile(aiProfile('No. of shares'), {
      headers,
      delimiter: ',',
      headerRowIndex: 0,
    });
    expect(rev.ok).toBe(true);
    expect(rev.draft!.trade.quantityCol).toBe(3); // «No. of shares»
    expect(rev.draft!.trade.sideCol).toBe(0); // «Action»
    expect(rev.draft!.classify[0].colIndex).toBe(0); // reguła na «Action»

    // Nazwa spoza nagłówków → nierozwiązana → ok:false (jak każda kolumna nie do odwzorowania).
    const bad = draftFromProfile(aiProfile('Brak takiej'), {
      headers,
      delimiter: ',',
      headerRowIndex: 0,
    });
    expect(bad.ok).toBe(false);
  });
});

describe('adoptProfileForDocument — P1 adopcja podobnego profilu', () => {
  const sourceProfile = (): unknown => {
    const draft = suggestDraft(HEADERS, SAMPLE, { delimiter: '|', headerRowIndex: 0 });
    draft.brokerLabel = 'Źródłowy';
    const built = buildProfileFromDraft(draft);
    if (!built.ok) throw new Error('fixture profilu niepoprawny');
    return built.profile;
  };

  it('nadpisuje delimiter pliku docelowego i zachowuje resztę mapowania', () => {
    const adopted = adoptProfileForDocument(sourceProfile(), { delimiter: ';' }) as {
      file: { delimiter: string; sheet?: string };
      brokerLabel: string;
    };
    expect(adopted.file.delimiter).toBe(';');
    expect(adopted.brokerLabel).toBe('Źródłowy');
    expect('sheet' in adopted.file).toBe(false); // CSV → bez arkusza
    expect(validateImportProfile(adopted).ok).toBe(true);
  });

  it('dla XLSX ustawia nazwę arkusza (marker fingerprintu)', () => {
    const adopted = adoptProfileForDocument(sourceProfile(), {
      delimiter: ';',
      sheet: 'CASH OPERATION HISTORY',
    }) as { file: { sheet?: string } };
    expect(adopted.file.sheet).toBe('CASH OPERATION HISTORY');
  });

  it('zwraca głęboki klon — nie mutuje źródła', () => {
    const src = sourceProfile() as { file: { delimiter: string } };
    const adopted = adoptProfileForDocument(src, { delimiter: ',' }) as {
      file: { delimiter: string };
    };
    expect(adopted.file.delimiter).toBe(',');
    expect(src.file.delimiter).toBe('|'); // źródło nietknięte
  });
});
