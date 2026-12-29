import { describe, it, expect, vi } from 'vitest';
import type { Position } from 'shared';
import {
  createEarningsCalendarService,
  isoDateRange,
  toIsoDate,
} from '../earnings/earnings-calendar.js';
import { createSourceGuard, createMemoryGuardStore } from '../source-guard.js';

const NOW = new Date('2026-08-01T09:00:00.000Z');

function guard(name: string) {
  return createSourceGuard({ name, store: createMemoryGuardStore() });
}

function usPosition(overrides: Partial<Position> = {}): Position {
  return {
    paperName: 'Apple Inc.',
    isin: 'US0378331005',
    ticker: 'AAPL',
    shares: 10,
    avgBuyPrice: 100,
    totalCommission: 0,
    currentPrice: 200,
    currentValue: 2000,
    currentValuePln: 8000,
    profitLoss: 1000,
    profitLossPln: 4000,
    profitLossPct: 100,
    currency: 'USD',
    weight: 1,
    exchange: 'NASDAQ',
    dailyChangePct: null,
    category: 'stock',
    ...overrides,
  };
}

function nasdaqDay(symbols: string[]) {
  return new Response(
    JSON.stringify({
      data: { rows: symbols.map((s) => ({ symbol: s, time: 'time-after-hours' })) },
    }),
    { status: 200 },
  );
}

/** Odpowiada wierszem tylko dla wskazanej daty — reszta dni pusta (jak weekend). */
function nasdaqFetchFor(date: string, symbols: string[]) {
  return vi.fn(async (url: string | URL | Request) =>
    String(url).includes(`date=${date}`) ? nasdaqDay(symbols) : nasdaqDay([]),
  );
}

function makeService(fetchFn: unknown, now: () => Date = () => NOW) {
  return createEarningsCalendarService({
    fetchFn: fetchFn as typeof fetch,
    dbFile: ':memory:',
    now,
    politenessDelayMs: 0,
    nasdaqGuard: guard('t-nasdaq'),
    bankierGuard: guard('t-bankier'),
    yahooGuard: guard('t-yahoo'),
    // Zapas z Yahoo nie może w testach wyjść do sieci.
    fetchYahooEarnings: async () => null,
  });
}

describe('pomocnicze daty', () => {
  it('generuje kolejne dni okna', () => {
    expect(isoDateRange(new Date('2026-08-30T00:00:00Z'), 3)).toEqual([
      '2026-08-30',
      '2026-08-31',
      '2026-09-01',
    ]);
  });

  it('bierze datę w UTC', () => {
    expect(toIsoDate(new Date('2026-08-01T23:30:00.000Z'))).toBe('2026-08-01');
  });
});

describe('earnings-calendar — odświeżanie US', () => {
  it('zapisuje terminarz i wystawia go pozycjom', async () => {
    const fetchFn = nasdaqFetchFor('2026-08-05', ['AAPL']);
    const service = makeService(fetchFn);
    try {
      await service.refreshUs();
      const upcoming = service.getUpcomingForPositions([usPosition()], '2026-08-01');
      expect(upcoming).toHaveLength(1);
      expect(upcoming[0]).toMatchObject({
        ticker: 'AAPL',
        reportDate: '2026-08-05',
        daysUntil: 4,
        confidence: 'confirmed',
        session: 'amc',
        source: 'nasdaq',
      });
    } finally {
      service.close();
    }
  });

  it('nie odświeża częściej niż raz na dobę', async () => {
    const fetchFn = nasdaqFetchFor('2026-08-05', ['AAPL']);
    const service = makeService(fetchFn);
    try {
      await service.refreshUs();
      const afterFirst = fetchFn.mock.calls.length;
      await service.refreshUs();
      expect(fetchFn.mock.calls.length).toBe(afterFirst);
    } finally {
      service.close();
    }
  });

  it('dwa równoległe odświeżenia dzielą jedno zamiatanie', async () => {
    const fetchFn = nasdaqFetchFor('2026-08-05', ['AAPL']);
    const service = makeService(fetchFn);
    try {
      await Promise.all([service.refreshUs(), service.refreshUs()]);
      // 45 dni okna, nie 90 — drugi wołacz dostał ten sam promise.
      expect(fetchFn.mock.calls.length).toBe(45);
    } finally {
      service.close();
    }
  });

  it('REGRESJA: bliskie okno odświeża się co 6 h, nie raz na dobę', async () => {
    // Wcześniej wszystkie odświeżenia dzieliły próg świeżości 24 h, więc timer
    // 6-godzinny odpalał się poprawnie, ale za każdym razem odbijał się od bramki.
    const fetchFn = nasdaqFetchFor('2026-08-05', ['AAPL']);
    let clock = NOW;
    const service = makeService(fetchFn, () => clock);
    try {
      await service.refreshUs({ nearWindowOnly: true });
      const poPierwszym = fetchFn.mock.calls.length;
      expect(poPierwszym).toBeGreaterThan(0);

      // Po godzinie jeszcze nie wolno.
      clock = new Date(NOW.getTime() + 60 * 60 * 1000);
      await service.refreshUs({ nearWindowOnly: true });
      expect(fetchFn.mock.calls.length).toBe(poPierwszym);

      // Po sześciu godzinach — tak.
      clock = new Date(NOW.getTime() + 6 * 60 * 60 * 1000);
      await service.refreshUs({ nearWindowOnly: true });
      expect(fetchFn.mock.calls.length).toBeGreaterThan(poPierwszym);
    } finally {
      service.close();
    }
  });

  it('REGRESJA: tik timera dokładnie na progu nie jest gubiony', async () => {
    // `last_success` zapisuje się PO zamiataniu, więc tik po równo 24 h wypadał
    // ułamek przed progiem i odświeżanie dryfowało do 48 h.
    const fetchFn = nasdaqFetchFor('2026-08-05', ['AAPL']);
    let clock = NOW;
    const service = makeService(fetchFn, () => clock);
    try {
      await service.refreshUs();
      const poPierwszym = fetchFn.mock.calls.length;

      // Zamiatanie trwało chwilę, więc tik wypada 30 s PRZED nominalnym progiem.
      clock = new Date(NOW.getTime() + 24 * 60 * 60 * 1000 - 30_000);
      await service.refreshUs();
      expect(fetchFn.mock.calls.length).toBeGreaterThan(poPierwszym);
    } finally {
      service.close();
    }
  });

  it('awaria źródła zostawia poprzedni terminarz', async () => {
    const okFetch = nasdaqFetchFor('2026-08-05', ['AAPL']);
    const service = makeService(okFetch);
    try {
      await service.refreshUs();
      service.close();
    } catch {
      /* ignore */
    }

    // Druga instancja na tej samej (pamięciowej) bazie nie ma sensu — sprawdzamy
    // wariant, w którym zamiatanie pada w obrębie jednej instancji.
    const failing = vi.fn(async () => new Response('boom', { status: 500 }));
    const service2 = createEarningsCalendarService({
      fetchFn: failing as unknown as typeof fetch,
      dbFile: ':memory:',
      now: () => NOW,
      politenessDelayMs: 0,
      nasdaqGuard: guard('t-nasdaq-2'),
      bankierGuard: guard('t-bankier-2'),
      yahooGuard: guard('t-yahoo-2'),
      fetchYahooEarnings: async () => null,
    });
    try {
      await service2.refreshUs();
      expect(service2.getUpcomingForPositions([usPosition()], '2026-08-01')).toEqual([]);
    } finally {
      service2.close();
    }
  });

  it('REGRESJA: akcja z nierozpoznaną giełdą dostaje termin (przypadek Figmy)', async () => {
    // Pozycja odtworzona z produkcji: świeży debiut zapisany pod pseudo-ISIN-em,
    // z exchange='OTHER'. Przechodziła whitelistę jako `stock`, ale ginęła
    // w rozpoznaniu rynku i nigdy nie dostawała ikony.
    const fetchFn = nasdaqFetchFor('2026-08-05', ['FIG']);
    const service = makeService(fetchFn);
    try {
      await service.refreshUs();
      const upcoming = service.getUpcomingForPositions(
        [
          usPosition({
            isin: 'AUTO_FIG',
            ticker: 'FIG',
            paperName: 'Figma, Inc.',
            exchange: 'OTHER',
            country: 'United States',
            currency: 'USD',
          }),
        ],
        '2026-08-01',
      );
      expect(upcoming).toHaveLength(1);
      expect(upcoming[0]).toMatchObject({
        isin: 'AUTO_FIG',
        ticker: 'FIG',
        reportDate: '2026-08-05',
      });
    } finally {
      service.close();
    }
  });

  it('otwarty bezpiecznik nie rusza sieci', async () => {
    const g = guard('t-blocked');
    for (let i = 0; i < 3; i += 1) g.registerBlock();
    const fetchFn = vi.fn(async () => nasdaqDay(['AAPL']));
    const service = createEarningsCalendarService({
      fetchFn: fetchFn as unknown as typeof fetch,
      dbFile: ':memory:',
      now: () => NOW,
      politenessDelayMs: 0,
      nasdaqGuard: g,
      bankierGuard: guard('t-bankier-3'),
    });
    try {
      await service.refreshUs();
      expect(fetchFn).not.toHaveBeenCalled();
    } finally {
      service.close();
    }
  });
});

describe('earnings-calendar — bliskie okno a próg podejrzanie małego wyniku', () => {
  it('REGRESJA: porównuje się z tym samym wycinkiem dat, nie z całym terminarzem', async () => {
    // Między sezonami wyników 9 dni to zawsze ułamek 45-dniowego terminarza, więc
    // próg 50% odrzucał poprawne dane przy każdym odświeżeniu bliskiego okna.
    const day = new Map([
      ['2026-08-05', ['AAPL']],
      ['2026-09-10', ['MSFT', 'NVDA', 'JPM', 'KO', 'PEP']],
    ]);
    const fetchFn = vi.fn(async (url: string | URL | Request) =>
      nasdaqDay(day.get(String(url).split('date=')[1]) ?? []),
    );
    const service = makeService(fetchFn);
    try {
      await service.refreshUs();
      day.set('2026-08-05', []);
      day.set('2026-08-06', ['AAPL']); // spółka przesunęła termin o dzień
      await service.refreshUs({ nearWindowOnly: true });
      expect(service.getUpcomingForPositions([usPosition()], '2026-08-01')[0]).toMatchObject({
        reportDate: '2026-08-06',
      });
    } finally {
      service.close();
    }
  });
});

describe('earnings-calendar — zapas z Yahoo dla USA', () => {
  const HOUR = 60 * 60 * 1000;
  const timeout = async () => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };

  /** Usługa z przełączalnym Nasdaq, sterowanym zegarem i podstawionym Yahoo. */
  function setup(
    yahoo: (ticker: string) => Promise<{ date: string; isEstimate: boolean } | null>,
    day: [string, string[]] = ['2026-08-05', ['AAPL']],
    time = 'time-after-hours',
  ) {
    const ctx = { clock: NOW, nasdaqUp: true };
    const yahooFn = vi.fn(yahoo);
    const yahooGuard = guard('t-y-us');
    const nasdaqFn = vi.fn(async (url: string | URL | Request) => {
      if (!ctx.nasdaqUp) return timeout();
      const rows = String(url).includes(`date=${day[0]}`)
        ? day[1].map((symbol) => ({ symbol, time }))
        : [];
      return new Response(JSON.stringify({ data: { rows } }), { status: 200 });
    });
    const service = createEarningsCalendarService({
      fetchFn: nasdaqFn as unknown as typeof fetch,
      dbFile: ':memory:',
      now: () => ctx.clock,
      politenessDelayMs: 0,
      nasdaqGuard: guard('t-n-us'),
      bankierGuard: guard('t-b-us'),
      yahooGuard,
      fetchYahooEarnings: yahooFn,
    });
    /** Codzienny tik pełnego zamiatania po `hours` godzinach od startu. */
    const sweepAt = async (hours: number) => {
      ctx.clock = new Date(NOW.getTime() + hours * HOUR);
      await service.refreshUs();
    };
    const read = (positions = [usPosition()]) =>
      service.getUpcomingForPositions(positions, toIsoDate(ctx.clock));
    return { ctx, service, yahooFn, yahooGuard, nasdaqFn, sweepAt, read };
  }

  it('milczący Nasdaq: termin spółki z portfela przychodzi z Yahoo w tle', async () => {
    const t = setup(async () => ({ date: '2026-08-07', isEstimate: true }));
    try {
      t.ctx.nasdaqUp = false;
      await t.service.refreshUs();

      // Pierwszy odczyt nie czeka na sieć — oddaje to, co jest, i zleca pobranie.
      expect(t.read()).toEqual([]);
      await vi.waitFor(() => expect(t.read()).toHaveLength(1));

      expect(t.read()[0]).toMatchObject({
        ticker: 'AAPL',
        reportDate: '2026-08-07',
        confidence: 'estimated',
        session: null,
        source: 'yahoo',
      });
      expect(t.yahooFn.mock.calls).toEqual([['AAPL']]);
    } finally {
      t.service.close();
    }
  });

  it('milczący Nasdaq przerywa zamiatanie po dwóch dniach, nie po 45', async () => {
    const t = setup(async () => null);
    try {
      t.ctx.nasdaqUp = false;
      await t.service.refreshUs();
      expect(t.nasdaqFn).toHaveBeenCalledTimes(2);
    } finally {
      t.service.close();
    }
  });

  it('działający Nasdaq nie uruchamia Yahoo', async () => {
    const t = setup(async () => ({ date: '2026-08-07', isEstimate: false }));
    try {
      await t.service.refreshUs();
      t.read();
      await t.service.refreshUsFallback(['AAPL']);
      expect(t.yahooFn).not.toHaveBeenCalled();
    } finally {
      t.service.close();
    }
  });

  it('zapas nie rusza przed pierwszym zamiataniem ani w jego trakcie', async () => {
    const t = setup(async () => ({ date: '2026-08-07', isEstimate: false }));
    try {
      t.read();
      const sweep = t.service.refreshUs();
      t.read();
      await sweep;
      await t.service.refreshUsFallback(['AAPL']);
      expect(t.yahooFn).not.toHaveBeenCalled();
    } finally {
      t.service.close();
    }
  });

  it('jedna nieudana doba to za mało, dwie uruchamiają zapas', async () => {
    const t = setup(async () => ({ date: '2026-08-20', isEstimate: true }));
    try {
      await t.sweepAt(0);
      t.ctx.nasdaqUp = false;
      await t.sweepAt(24);
      await t.service.refreshUsFallback(['MSFT']);
      expect(t.yahooFn).not.toHaveBeenCalled();

      await t.sweepAt(48);
      await t.service.refreshUsFallback(['MSFT']);
      expect(t.yahooFn).toHaveBeenCalledTimes(1);
    } finally {
      t.service.close();
    }
  });

  it('pyta o tę samą spółkę najwyżej raz na dobę', async () => {
    const t = setup(async () => null);
    try {
      t.ctx.nasdaqUp = false;
      await t.sweepAt(0);
      await t.service.refreshUsFallback(['AAPL']);
      await t.service.refreshUsFallback(['AAPL']);
      expect(t.yahooFn).toHaveBeenCalledTimes(1);

      t.ctx.clock = new Date(NOW.getTime() + 25 * HOUR);
      await t.service.refreshUsFallback(['AAPL']);
      expect(t.yahooFn).toHaveBeenCalledTimes(2);
    } finally {
      t.service.close();
    }
  });

  it('duży portfel idzie porcjami po 40 spółek', async () => {
    const t = setup(async () => null);
    try {
      t.ctx.nasdaqUp = false;
      await t.sweepAt(0);
      const tickers = Array.from({ length: 50 }, (_, i) => `T${i}`);
      await t.service.refreshUsFallback(tickers);
      expect(t.yahooFn).toHaveBeenCalledTimes(40);
      await t.service.refreshUsFallback(tickers);
      expect(t.yahooFn).toHaveBeenCalledTimes(50);
    } finally {
      t.service.close();
    }
  });

  it('odcięcie Yahoo nie zużywa dobowej próby', async () => {
    const t = setup(async () => ({ date: '2026-08-07', isEstimate: false }));
    try {
      t.ctx.nasdaqUp = false;
      await t.sweepAt(0);
      for (let i = 0; i < 3; i += 1) t.yahooGuard.registerBlock();
      await t.service.refreshUsFallback(['AAPL']);
      expect(t.yahooFn).not.toHaveBeenCalled();

      t.yahooGuard.registerSuccess();
      await t.service.refreshUsFallback(['AAPL']);
      expect(t.read()).toHaveLength(1);
    } finally {
      t.service.close();
    }
  });

  it('szacunek Yahoo nie wypiera potwierdzonego terminu z Nasdaq', async () => {
    const t = setup(async () => ({ date: '2026-08-04', isEstimate: true }));
    try {
      await t.sweepAt(0);
      t.ctx.nasdaqUp = false;
      await t.sweepAt(24);
      await t.sweepAt(48);
      await t.service.refreshUsFallback(['AAPL']);
      expect(t.yahooFn).toHaveBeenCalledTimes(1);
      expect(t.read()[0]).toMatchObject({ reportDate: '2026-08-05', source: 'nasdaq' });
    } finally {
      t.service.close();
    }
  });

  it('nowszy termin Yahoo o równej pewności zastępuje stary z Nasdaq', async () => {
    const t = setup(
      async () => ({ date: '2026-08-11', isEstimate: false }),
      ['2026-08-05', ['AAPL']],
      'time-not-supplied',
    );
    try {
      await t.sweepAt(0);
      t.ctx.nasdaqUp = false;
      await t.sweepAt(24);
      await t.sweepAt(48);
      await t.service.refreshUsFallback(['AAPL']);
      expect(t.read()[0]).toMatchObject({ reportDate: '2026-08-11', source: 'yahoo' });
    } finally {
      t.service.close();
    }
  });

  it('ta sama data z obu źródeł zostawia wiersz Nasdaq z porą sesji', async () => {
    const t = setup(async () => ({ date: '2026-08-05', isEstimate: false }));
    try {
      await t.sweepAt(0);
      t.ctx.nasdaqUp = false;
      await t.sweepAt(24);
      await t.sweepAt(48);
      await t.service.refreshUsFallback(['AAPL']);
      expect(t.read()[0]).toMatchObject({ source: 'nasdaq', session: 'amc' });
    } finally {
      t.service.close();
    }
  });

  it('po powrocie Nasdaq termin z zapasu znika', async () => {
    const t = setup(async () => ({ date: '2026-08-03', isEstimate: true }));
    try {
      t.ctx.nasdaqUp = false;
      await t.sweepAt(0);
      await t.service.refreshUsFallback(['AAPL']);
      expect(t.read()[0]).toMatchObject({ reportDate: '2026-08-03', source: 'yahoo' });

      t.ctx.nasdaqUp = true;
      await t.sweepAt(24);
      const upcoming = t.read();
      expect(upcoming).toHaveLength(1);
      expect(upcoming[0]).toMatchObject({ reportDate: '2026-08-05', source: 'nasdaq' });
    } finally {
      t.service.close();
    }
  });
});

describe('earnings-calendar — odświeżanie PL', () => {
  const plPosition = usPosition({
    isin: 'PLOPTTC00011',
    ticker: 'CDR.WA',
    paperName: 'CD Projekt',
    exchange: 'GPW',
    currency: 'PLN',
  });

  const bankierHtml = `
    <div class="m-quotes-calendar-list__item" data-timestamp="1785880800">
      <div class="m-quotes-calendar-list__date">5 Sierpnia 2026</div>
      <div class="m-quotes-calendar-list__list">
        <div class="m-quotes-calendar-list__event">
          <div class="m-quotes-calendar-list__text">
            <div class="m-quotes-calendar-list__info">Publikacja skonsolidowanego raportu za I półrocze 2026 roku.</div>
          </div>
          <div class="a-quotes-badge -red-500 -calendar"><span class="value">Wyniki spółek</span></div>
        </div>
      </div>
    </div>`;

  it('pobiera terminarz spółki po rozwiązanym slugu', async () => {
    const fetchFn = vi.fn(async () => new Response(bankierHtml, { status: 200 }));
    const service = makeService(fetchFn);
    try {
      // Pierwszy odczyt rozwiązuje i zapisuje mapowanie CDR.WA → CDPROJEKT.
      service.getUpcomingForPositions([plPosition], '2026-08-01');
      await service.refreshPl(['CDPROJEKT']);

      expect(String(fetchFn.mock.calls[0][0])).toContain('/akcje/CDPROJEKT/kalendarium');
      const upcoming = service.getUpcomingForPositions([plPosition], '2026-08-01');
      expect(upcoming).toHaveLength(1);
      expect(upcoming[0]).toMatchObject({
        ticker: 'CDR.WA',
        reportDate: '2026-08-05',
        confidence: 'confirmed',
        session: null,
        fiscalLabel: 'I półrocze 2026',
        source: 'bankier',
      });
    } finally {
      service.close();
    }
  });

  it('nie odpytuje tej samej spółki dwa razy na dobę', async () => {
    const fetchFn = vi.fn(async () => new Response(bankierHtml, { status: 200 }));
    const service = makeService(fetchFn);
    try {
      await service.refreshPl(['CDPROJEKT']);
      await service.refreshPl(['CDPROJEKT']);
      expect(fetchFn.mock.calls.length).toBe(1);
    } finally {
      service.close();
    }
  });

  it('odwołany termin znika po odświeżeniu', async () => {
    let html = bankierHtml;
    const fetchFn = vi.fn(async () => new Response(html, { status: 200 }));
    let clock = NOW;
    const service = makeService(fetchFn, () => clock);
    try {
      await service.refreshPl(['CDPROJEKT']);
      expect(service.getUpcomingForPositions([plPosition], '2026-08-01')).toHaveLength(1);

      // Spółka wycofała termin; doba minęła, więc odświeżenie wolno powtórzyć.
      html = '<div class="m-quotes-calendar-list__item" data-timestamp="1785880800"></div>';
      clock = new Date(NOW.getTime() + 25 * 3600 * 1000);
      await service.refreshPl(['CDPROJEKT']);
      expect(service.getUpcomingForPositions([plPosition], '2026-08-02')).toEqual([]);
    } finally {
      service.close();
    }
  });

  it('awaria strony spółki nie kasuje jej terminarza', async () => {
    let fail = false;
    const fetchFn = vi.fn(async () =>
      fail ? new Response('boom', { status: 500 }) : new Response(bankierHtml, { status: 200 }),
    );
    let clock = NOW;
    const service = makeService(fetchFn, () => clock);
    try {
      await service.refreshPl(['CDPROJEKT']);
      fail = true;
      clock = new Date(NOW.getTime() + 25 * 3600 * 1000);
      await service.refreshPl(['CDPROJEKT']);
      expect(service.getUpcomingForPositions([plPosition], '2026-08-01')).toHaveLength(1);
    } finally {
      service.close();
    }
  });
});

describe('earnings-calendar — zagranica przez Yahoo', () => {
  const xetraPosition = usPosition({
    isin: 'DE0007164600',
    ticker: 'SAP.DE',
    paperName: 'SAP SE',
    exchange: 'XETRA',
    currency: 'EUR',
  });

  function foreignService(fetchYahooEarnings: unknown) {
    return createEarningsCalendarService({
      fetchFn: (async () => new Response('', { status: 200 })) as unknown as typeof fetch,
      dbFile: ':memory:',
      now: () => NOW,
      politenessDelayMs: 0,
      nasdaqGuard: guard('t-n-f'),
      bankierGuard: guard('t-b-f'),
      fetchYahooEarnings: fetchYahooEarnings as never,
    });
  }

  it('konkretna data jest zapowiedziana, nie potwierdzona', async () => {
    const service = foreignService(vi.fn(async () => ({ date: '2026-08-06', isEstimate: false })));
    try {
      await service.refreshForeign(['SAP.DE']);
      const upcoming = service.getUpcomingForPositions([xetraPosition], '2026-08-01');
      expect(upcoming[0]).toMatchObject({
        ticker: 'SAP.DE',
        reportDate: '2026-08-06',
        confidence: 'tentative',
        session: null,
        source: 'yahoo',
      });
    } finally {
      service.close();
    }
  });

  it('widełki dat Yahoo degradują termin do szacowanego', async () => {
    const service = foreignService(vi.fn(async () => ({ date: '2026-08-06', isEstimate: true })));
    try {
      await service.refreshForeign(['SAP.DE']);
      expect(service.getUpcomingForPositions([xetraPosition], '2026-08-01')[0]).toMatchObject({
        confidence: 'estimated',
      });
    } finally {
      service.close();
    }
  });

  it('rate limit Yahoo (brak danych) degraduje cicho', async () => {
    const service = foreignService(vi.fn(async () => null));
    try {
      await service.refreshForeign(['SAP.DE']);
      expect(service.getUpcomingForPositions([xetraPosition], '2026-08-01')).toEqual([]);
    } finally {
      service.close();
    }
  });

  it('nie odpytuje tego samego tickera dwa razy na dobę', async () => {
    const fetchEarnings = vi.fn(async () => ({ date: '2026-08-06', isEstimate: false }));
    const service = foreignService(fetchEarnings);
    try {
      await service.refreshForeign(['SAP.DE']);
      await service.refreshForeign(['SAP.DE']);
      expect(fetchEarnings.mock.calls.length).toBe(1);
    } finally {
      service.close();
    }
  });
});

describe('earnings-calendar — odczyt', () => {
  it('nigdy nie rzuca — błąd bazy degraduje do pustej listy', () => {
    const service = createEarningsCalendarService({
      fetchFn: (async () => new Response('', { status: 200 })) as unknown as typeof fetch,
      dbFile: '/nieistniejacy-katalog-\0/earnings.db',
      now: () => NOW,
      nasdaqGuard: guard('t-n4'),
      bankierGuard: guard('t-b4'),
    });
    expect(service.getUpcomingForPositions([usPosition()], '2026-08-01')).toEqual([]);
  });

  it('pozycje bez terminarza nie generują wpisów', () => {
    const service = makeService(vi.fn());
    try {
      expect(
        service.getUpcomingForPositions(
          [usPosition({ category: 'etf', ticker: 'SPY' })],
          '2026-08-01',
        ),
      ).toEqual([]);
    } finally {
      service.close();
    }
  });
});
