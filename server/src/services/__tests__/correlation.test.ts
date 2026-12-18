import { describe, it, expect } from 'vitest';
import {
  MAX_CORRELATION_INSTRUMENTS,
  MIN_CORRELATION_OBSERVATIONS,
  buildCorrelationResponse,
  correlateWithIndex,
  parseCorrelationRequest,
  portfolioReturnSeries,
  clusterOrder,
  computeCorrelationMatrix,
  convertWithFx,
  correlationSince,
  pearsonOnCommon,
  toReturnSeries,
  weekKey,
  type PricePoint,
} from '../correlation.js';

/** Deterministyczny generator (mulberry32) — testy bez Math.random. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Dni robocze (pon–pt) od 2025-01-06. */
function businessDays(count: number): string[] {
  const out: string[] = [];
  const d = new Date('2025-01-06T00:00:00Z');
  while (out.length < count) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** Seria cen z podanych zwrotów dziennych. */
function pricesFrom(dates: string[], returns: number[], start = 100): PricePoint[] {
  let p = start;
  return dates.map((date, i) => {
    if (i > 0) p *= 1 + returns[i - 1];
    return { date, close: p };
  });
}

function noise(seed: number, n: number, scale = 0.01): number[] {
  const r = rng(seed);
  return Array.from({ length: n }, () => (r() - 0.5) * 2 * scale);
}

describe('weekKey / correlationSince', () => {
  it('klucz tygodnia = poniedziałek (także dla niedzieli)', () => {
    expect(weekKey('2025-01-06')).toBe('2025-01-06');
    expect(weekKey('2025-01-10')).toBe('2025-01-06');
    expect(weekKey('2025-01-12')).toBe('2025-01-06');
    expect(weekKey('2025-01-13')).toBe('2025-01-13');
  });

  it('okno od wstrzykniętego „dziś"', () => {
    expect(correlationSince('1y', '2026-12-17')).toBe('2025-12-17');
    expect(correlationSince('6m', '2026-12-17')).toBe('2026-06-17');
  });
});

describe('toReturnSeries', () => {
  const dates = businessDays(120);

  it('za krótka seria → too-short', () => {
    const r = toReturnSeries(pricesFrom(dates.slice(0, 30), noise(1, 30)), 'daily');
    expect(r).toEqual({ ok: false, reason: 'too-short' });
  });

  it('płaska seria (brak obrotu) → flat', () => {
    const rets = noise(2, 120).map((v, i) => (i % 4 === 0 ? v : 0));
    const r = toReturnSeries(pricesFrom(dates, rets), 'daily');
    expect(r).toEqual({ ok: false, reason: 'flat' });
  });

  it('odrzuca pojedynczy zwrot >50% (split w surowej serii), resztę zostawia', () => {
    const rets = noise(3, 120);
    const prices = pricesFrom(dates, rets).map((p, i) =>
      i >= 60 ? { ...p, close: p.close / 100 } : p,
    );
    const r = toReturnSeries(prices, 'daily');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.returns.size).toBe(118); // 119 zwrotów − 1 artefakt
    expect(Math.max(...[...r.returns.values()].map(Math.abs))).toBeLessThan(0.05);
  });

  it('tygodniowe: jeden zwrot na tydzień, z ostatniego zamknięcia tygodnia', () => {
    const r = toReturnSeries(pricesFrom(dates, noise(4, 120)), 'weekly');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.returns.size).toBe(23); // 24 tygodnie → 23 zwroty
    for (const k of r.returns.keys()) expect(new Date(`${k}T00:00:00Z`).getUTCDay()).toBe(1);
  });

  it('pomija ceny ≤ 0 i nie wymaga posortowanego wejścia', () => {
    const prices = pricesFrom(dates, noise(5, 120));
    const shuffled = [...prices].reverse();
    shuffled.push({ date: '2025-03-03', close: 0 });
    const a = toReturnSeries(prices, 'daily');
    const b = toReturnSeries(shuffled, 'daily');
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) expect([...b.returns.keys()]).toEqual([...a.returns.keys()]);
  });
});

describe('pearsonOnCommon', () => {
  const keys = businessDays(60);
  const mk = (vals: number[]) => new Map(keys.map((k, i) => [k, vals[i]]));

  it('+1 / −1 / ~0', () => {
    const x = noise(10, 60);
    expect(pearsonOnCommon(mk(x), mk(x.map((v) => 2 * v + 0.001)), 40).rho).toBeCloseTo(1, 10);
    expect(pearsonOnCommon(mk(x), mk(x.map((v) => -v)), 40).rho).toBeCloseTo(-1, 10);
    const y = noise(11, 60);
    expect(Math.abs(pearsonOnCommon(mk(x), mk(y), 40).rho!)).toBeLessThan(0.35);
  });

  it('liczy tylko na wspólnych kluczach; za mało wspólnych → null', () => {
    const x = noise(12, 60);
    const a = mk(x);
    const b = new Map([...mk(x)].slice(30)); // 30 wspólnych
    expect(pearsonOnCommon(a, b, 40)).toEqual({ rho: null, n: 30 });
    expect(pearsonOnCommon(a, b, 20).rho).toBeCloseTo(1, 10);
  });

  it('zerowa wariancja → null', () => {
    expect(pearsonOnCommon(mk(Array(60).fill(0.01)), mk(noise(13, 60)), 40).rho).toBeNull();
  });
});

describe('clusterOrder', () => {
  it('skleja silnie skorelowane pary obok siebie', () => {
    // 0↔2 i 1↔3 silnie razem, między grupami ~0
    const m = [
      [1, 0, 0.9, 0.1],
      [0, 1, 0.05, 0.85],
      [0.9, 0.05, 1, 0],
      [0.1, 0.85, 0, 1],
    ];
    const order = clusterOrder(m);
    const pos = (i: number) => order.indexOf(i);
    expect(Math.abs(pos(0) - pos(2))).toBe(1);
    expect(Math.abs(pos(1) - pos(3))).toBe(1);
    expect([...order].sort()).toEqual([0, 1, 2, 3]);
  });

  it('deterministyczne i znosi null', () => {
    const m = [
      [1, null, 0.5],
      [null, 1, null],
      [0.5, null, 1],
    ];
    expect(clusterOrder(m)).toEqual(clusterOrder(m));
    expect(clusterOrder(m)).toEqual([0, 2, 1]);
  });
});

describe('convertWithFx', () => {
  it('mnoży przez kurs z dnia lub ostatni znany ≤5 dni; dalej odrzuca', () => {
    const prices = [
      { date: '2025-01-06', close: 10 },
      { date: '2025-01-07', close: 10 },
      { date: '2025-01-20', close: 10 },
    ];
    const fx = [
      { date: '2025-01-03', close: 4 },
      { date: '2025-01-07', close: 5 },
    ];
    expect(convertWithFx(prices, fx)).toEqual([
      { date: '2025-01-06', close: 40 },
      { date: '2025-01-07', close: 50 },
    ]);
  });

  it('brak kursu przed pierwszym punktem → punkt odpada', () => {
    expect(
      convertWithFx([{ date: '2025-01-02', close: 1 }], [{ date: '2025-01-03', close: 4 }]),
    ).toEqual([]);
  });
});

describe('computeCorrelationMatrix', () => {
  const dates = businessDays(260);
  const market = noise(20, 260, 0.01);
  const bankA = market.map((m, i) => m + noise(21, 260, 0.002)[i]);
  const bankB = market.map((m, i) => m + noise(22, 260, 0.002)[i]);
  const gold = noise(23, 260, 0.01);

  it('macierz symetryczna, przekątna 1, para „banków" wysoko, złoto nisko', () => {
    const res = computeCorrelationMatrix(
      [
        { ticker: 'PKO.WA', prices: pricesFrom(dates, bankA) },
        { ticker: 'GC=F', prices: pricesFrom(dates, gold) },
        { ticker: 'PEO.WA', prices: pricesFrom(dates, bankB) },
      ],
      'daily',
    );
    expect(res.skipped).toEqual([]);
    expect(res.minObservations).toBe(MIN_CORRELATION_OBSERVATIONS.daily);
    const idx = (t: string) => res.tickers.indexOf(t);
    const rho = (a: string, b: string) => res.matrix[idx(a)][idx(b)]!;
    for (let i = 0; i < 3; i++) {
      expect(res.matrix[i][i]).toBe(1);
      for (let j = 0; j < 3; j++) expect(res.matrix[i][j]).toBe(res.matrix[j][i]);
    }
    expect(rho('PKO.WA', 'PEO.WA')).toBeGreaterThan(0.9);
    expect(Math.abs(rho('PKO.WA', 'GC=F'))).toBeLessThan(0.3);
    // Banki obok siebie w kolejności klastrów
    expect(Math.abs(idx('PKO.WA') - idx('PEO.WA'))).toBe(1);
    expect(res.observations[idx('PKO.WA')][idx('PEO.WA')]).toBe(259);
  });

  it('różne kalendarze: daty łączone per para, święta jednej giełdy nie zerują pary', () => {
    const plDates = dates.filter((_, i) => i % 20 !== 5); // „święta" GPW
    const usDates = dates.filter((_, i) => i % 25 !== 7); // „święta" NYSE
    const pick = (ds: string[]) => {
      const set = new Set(ds);
      return pricesFrom(dates, bankA).filter((p) => set.has(p.date));
    };
    const res = computeCorrelationMatrix(
      [
        { ticker: 'A', prices: pick(plDates) },
        { ticker: 'B', prices: pick(usDates) },
      ],
      'weekly',
    );
    expect(res.matrix[0][1]).toBeGreaterThan(0.99);
  });

  it('pominięte: za krótka historia i z góry odrzucone (brak FX)', () => {
    const res = computeCorrelationMatrix(
      [
        { ticker: 'OLD1', prices: pricesFrom(dates, bankA) },
        { ticker: 'OLD2', prices: pricesFrom(dates, bankB) },
        { ticker: 'IPO', prices: pricesFrom(dates.slice(-20), bankA.slice(-20)) },
        { ticker: 'USD1', prices: [], skipReason: 'no-fx' },
      ],
      'daily',
    );
    expect(res.tickers.sort()).toEqual(['OLD1', 'OLD2']);
    expect(res.skipped).toEqual([
      { ticker: 'IPO', reason: 'too-short' },
      { ticker: 'USD1', reason: 'no-fx' },
    ]);
  });
});

describe('parseCorrelationRequest', () => {
  it('domyślne: 1 rok, tygodniowe, waluta notowania; dedup i trim tickerów', () => {
    const r = parseCorrelationRequest({
      instruments: [
        { ticker: ' PKO.WA ', currency: 'PLN' },
        { ticker: 'PKO.WA', currency: 'PLN' },
        { ticker: '', currency: 'PLN' },
      ],
    });
    expect(r).toEqual({
      ok: true,
      value: {
        instruments: [{ ticker: 'PKO.WA', currency: 'PLN' }],
        period: '1y',
        frequency: 'weekly',
        currency: 'local',
      },
    });
  });

  it('400-ki: brak tablicy, zły instrument, nieznane opcje', () => {
    expect(parseCorrelationRequest({}).ok).toBe(false);
    expect(parseCorrelationRequest({ instruments: [{ ticker: 1 }] }).ok).toBe(false);
    expect(parseCorrelationRequest({ instruments: [], period: '5y' }).ok).toBe(false);
    expect(parseCorrelationRequest({ instruments: [], frequency: 'hourly' }).ok).toBe(false);
    expect(parseCorrelationRequest({ instruments: [], currency: 'usd' }).ok).toBe(false);
  });

  it('limit instrumentów', () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ ticker: `T${i}`, currency: 'PLN' }));
    const r = parseCorrelationRequest({ instruments: many });
    expect(r.ok && r.value.instruments.length).toBe(MAX_CORRELATION_INSTRUMENTS);
  });
});

describe('buildCorrelationResponse', () => {
  const dates = businessDays(260);
  const usd = noise(30, 260, 0.01);
  const fxRets = noise(31, 260, 0.02); // celowo duża zmienność kursu
  const store: Record<string, PricePoint[]> = {
    AAPL: pricesFrom(dates, usd),
    MSFT: pricesFrom(
      dates,
      usd.map((v, i) => v + noise(32, 260, 0.001)[i]),
    ),
    'USDPLN=X': pricesFrom(dates, fxRets, 4),
  };
  const calls: Array<[string, string]> = [];
  const load = (t: string, since: string) => {
    calls.push([t, since]);
    return (store[t] ?? []).filter((p) => p.date >= since);
  };

  it('tryb local: okno od dziś, bez sięgania po kurs', () => {
    calls.length = 0;
    const res = buildCorrelationResponse(
      {
        instruments: [
          { ticker: 'AAPL', currency: 'USD' },
          { ticker: 'MSFT', currency: 'USD' },
        ],
        period: '3y',
        frequency: 'daily',
        currency: 'local',
      },
      load,
      '2026-01-30',
    );
    expect(res.since).toBe('2023-01-31');
    expect(calls.map((c) => c[0])).toEqual(['AAPL', 'MSFT']);
    expect(res.tickers).toHaveLength(2);
    expect(res.matrix[0][1]).toBeGreaterThan(0.95);
  });

  it('tryb pln: wspólny kurs USD podbija korelację z polską spółką, brak kursu → no-fx', () => {
    const plStock = fxRets.map((v, i) => v + noise(33, 260, 0.002)[i]); // „chodzi z dolarem"
    store['XYZ.WA'] = pricesFrom(dates, plStock);
    const req = {
      instruments: [
        { ticker: 'AAPL', currency: 'USD' },
        { ticker: 'XYZ.WA', currency: 'PLN' },
        { ticker: 'SAP.DE', currency: 'EUR' },
      ],
      period: '3y' as const,
      frequency: 'daily' as const,
    };
    const local = buildCorrelationResponse({ ...req, currency: 'local' }, load, '2026-01-30');
    const pln = buildCorrelationResponse({ ...req, currency: 'pln' }, load, '2026-01-30');
    const rho = (r: typeof local) =>
      r.matrix[r.tickers.indexOf('AAPL')][r.tickers.indexOf('XYZ.WA')]!;
    expect(rho(pln)).toBeGreaterThan(rho(local) + 0.3);
    expect(pln.skipped).toEqual([{ ticker: 'SAP.DE', reason: 'no-fx' }]);
    expect(local.skipped).toEqual([{ ticker: 'SAP.DE', reason: 'too-short' }]);
  });
});

describe('portfolioReturnSeries', () => {
  const mk = (entries: Array<[string, number]>) => new Map(entries);

  it('średnia ważona udziałami, renormalizowana do pozycji z notowaniem', () => {
    const series = [
      {
        ticker: 'A',
        returns: mk([
          ['w1', 0.1],
          ['w2', 0.2],
        ]),
      },
      {
        ticker: 'B',
        returns: mk([
          ['w1', -0.1],
          ['w2', 0.0],
        ]),
      },
      { ticker: 'C', returns: mk([['w1', 0.3]]) }, // w2 bez notowania
    ];
    const weights = new Map([
      ['A', 0.6],
      ['B', 0.3],
      ['C', 0.1],
    ]);
    const out = portfolioReturnSeries(series, weights);
    expect(out.get('w1')).toBeCloseTo(0.6 * 0.1 + 0.3 * -0.1 + 0.1 * 0.3, 12);
    // w2: pokrycie 90% ≥ 80% → renormalizacja po A i B
    expect(out.get('w2')).toBeCloseTo((0.6 * 0.2 + 0.3 * 0.0) / 0.9, 12);
  });

  it('okres z pokryciem < 80% wagi jest pomijany; brak udziałów → pusta seria', () => {
    const series = [
      { ticker: 'A', returns: mk([['w1', 0.1]]) },
      {
        ticker: 'B',
        returns: mk([
          ['w1', 0.1],
          ['w2', 0.1],
        ]),
      },
    ];
    const out = portfolioReturnSeries(
      series,
      new Map([
        ['A', 0.7],
        ['B', 0.3],
      ]),
    );
    expect([...out.keys()]).toEqual(['w1']);
    expect(portfolioReturnSeries(series, new Map()).size).toBe(0);
  });
});

describe('correlateWithIndex', () => {
  const keys = businessDays(80);
  const mk = (vals: number[]) => new Map(keys.map((k, i) => [k, vals[i]]));
  const market = noise(40, 80);

  it('pozycje malejąco po ρ, brak wspólnej historii na końcu; portfel z udziałów', () => {
    const series = [
      { ticker: 'IDIO', returns: mk(noise(41, 80)) },
      { ticker: 'BETA', returns: mk(market.map((m, i) => m + noise(42, 80, 0.002)[i])) },
      { ticker: 'NEW', returns: new Map([...mk(market)].slice(-10)) },
    ];
    const res = correlateWithIndex(
      series,
      new Map([
        ['IDIO', 0.5],
        ['BETA', 0.5],
        ['NEW', 0],
      ]),
      mk(market),
      'daily',
    );
    expect(res.positions.map((p) => p.ticker)).toEqual(['BETA', 'IDIO', 'NEW']);
    expect(res.positions[0].rho).toBeGreaterThan(0.95);
    expect(res.positions[2]).toEqual({ ticker: 'NEW', rho: null, observations: 10 });
    // pół rynku + pół szumu o tej samej zmienności → ρ ≈ 1/√2
    expect(res.portfolio!.rho).toBeGreaterThan(0.5);
    expect(res.portfolio!.rho).toBeLessThan(0.9);
  });
});

describe('buildCorrelationResponse — indeks', () => {
  const dates = businessDays(260);
  const mkt = noise(50, 260, 0.01);
  const fx = noise(51, 260, 0.02);
  const store: Record<string, PricePoint[]> = {
    'PKO.WA': pricesFrom(
      dates,
      mkt.map((m, i) => m + noise(52, 260, 0.003)[i]),
    ),
    'CDR.WA': pricesFrom(dates, noise(53, 260, 0.01)),
    'USDPLN=X': pricesFrom(dates, fx, 4),
  };
  const load = (t: string, since: string) => (store[t] ?? []).filter((p) => p.date >= since);
  const req = {
    instruments: [
      { ticker: 'PKO.WA', currency: 'PLN', weight: 70 },
      { ticker: 'CDR.WA', currency: 'PLN', weight: 30 },
    ],
    period: '3y' as const,
    frequency: 'daily' as const,
    currency: 'local' as const,
    index: 'wig' as const,
  };

  it('bez `index` w żądaniu odpowiedź nie ma sekcji indeksu', () => {
    const { index: _omit, ...noIndex } = req;
    expect(buildCorrelationResponse(noIndex, load, '2026-01-30')).not.toHaveProperty('index');
  });

  it('korelacje pozycji i portfela z indeksem', () => {
    const res = buildCorrelationResponse(req, load, '2026-01-30', {
      key: 'wig',
      label: 'WIG',
      currency: 'PLN',
      prices: pricesFrom(dates, mkt),
    });
    expect(res.index!.label).toBe('WIG');
    expect(res.index!.positions[0].ticker).toBe('PKO.WA');
    expect(res.index!.positions[0].rho).toBeGreaterThan(0.9);
    expect(Math.abs(res.index!.positions[1].rho!)).toBeLessThan(0.3);
    expect(res.index!.portfolio!.rho).toBeGreaterThan(0.7);
  });

  it('tryb PLN przelicza indeks w USD kursem — wspólny dolar podnosi korelację', () => {
    const usdStock = pricesFrom(
      dates,
      fx.map((v, i) => v + noise(54, 260, 0.002)[i]),
    );
    store['FXSTOCK.WA'] = usdStock;
    const sp = pricesFrom(dates, noise(55, 260, 0.01)); // indeks niezależny od kursu
    const base = {
      ...req,
      instruments: [
        { ticker: 'FXSTOCK.WA', currency: 'PLN', weight: 1 },
        { ticker: 'CDR.WA', currency: 'PLN', weight: 1 },
      ],
      index: 'sp500' as const,
    };
    const idx = { key: 'sp500' as const, label: 'S&P 500', currency: 'USD', prices: sp };
    const local = buildCorrelationResponse({ ...base, currency: 'local' }, load, '2026-01-30', idx);
    const pln = buildCorrelationResponse({ ...base, currency: 'pln' }, load, '2026-01-30', idx);
    const rho = (r: typeof local) =>
      r.index!.positions.find((p) => p.ticker === 'FXSTOCK.WA')!.rho!;
    expect(rho(pln)).toBeGreaterThan(rho(local) + 0.3);
  });

  it('indeks bez historii → index: null (macierz liczy się dalej)', () => {
    const res = buildCorrelationResponse(req, load, '2026-01-30', {
      key: 'wig',
      label: 'WIG',
      currency: 'PLN',
      prices: [],
    });
    expect(res.index).toBeNull();
    expect(res.tickers).toHaveLength(2);
  });

  it('walidacja: nieznany indeks → 400, udział ≤0/nieliczbowy pomijany', () => {
    expect(parseCorrelationRequest({ instruments: [], index: 'dax' }).ok).toBe(false);
    const r = parseCorrelationRequest({
      instruments: [
        { ticker: 'A', currency: 'PLN', weight: 10 },
        { ticker: 'B', currency: 'PLN', weight: -1 },
        { ticker: 'C', currency: 'PLN', weight: 'x' },
      ],
      index: 'wig',
    });
    expect(r.ok && r.value.instruments).toEqual([
      { ticker: 'A', currency: 'PLN', weight: 10 },
      { ticker: 'B', currency: 'PLN' },
      { ticker: 'C', currency: 'PLN' },
    ]);
    expect(r.ok && r.value.index).toBe('wig');
  });
});
