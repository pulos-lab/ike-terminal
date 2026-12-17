import { describe, it, expect } from 'vitest';
import {
  DOT_AREA_RANGE,
  REF_DOT_RADIUS,
  X_TICK_GAP_PX,
  Y_TICK_GAP_PX,
  buildRiskReturnAxes,
  chartHeightFor,
  dotRadius,
  layoutLabels,
  type Box,
  type LabelSpec,
} from '../risk-return-layout';

/**
 * Portfel ze zgłoszenia (zrzut 2026-12-17) — wartości odczytane z geometrii
 * starego wykresu: ujemny klaster przy 45–80% zmienności, NVDA/VST niemal
 * w jednym miejscu, KLAR/RDDT jeden nad drugim, SPCX/FIG przy prawej krawędzi.
 */
const POSITIONS = [
  { t: 'XTB.WA', x: 44, y: 66, z: 4 },
  { t: 'TSM', x: 47, y: 20, z: 4 },
  { t: 'META', x: 43.5, y: 4.3, z: 9 },
  { t: 'SPGI', x: 32, y: -7.3, z: 8 },
  { t: 'NFLX', x: 35.7, y: -36.8, z: 6 },
  { t: 'BWXT', x: 46.8, y: -23.5, z: 6 },
  { t: 'NVDA', x: 53.5, y: -18.3, z: 5 },
  { t: 'VST', x: 53.8, y: -28, z: 14 },
  { t: 'CELH', x: 57.8, y: -18, z: 5 },
  { t: 'SPCX', x: 80.2, y: -14.2, z: 7 },
  { t: 'FIG', x: 78.9, y: -49, z: 3 },
  { t: 'KLAR', x: 69.6, y: -40, z: 3 },
  { t: 'RDDT', x: 69, y: -57, z: 5 },
];
const REFS = [
  { t: 'WIG', x: 17.2, y: 32 },
  { t: 'Portfel', x: 25.9, y: 16.5 },
  { t: 'S&P 500', x: 15.7, y: 3.7 },
];

const MAX_R = Math.sqrt(DOT_AREA_RANGE[1] / Math.PI) + 2;

/** Ta sama ścieżka co w komponencie: osie → piksele → podpisy. */
function render(
  positions: typeof POSITIONS,
  plotW: number,
  plotH: number,
): {
  axes: ReturnType<typeof buildRiskReturnAxes>;
  px: (x: number, y: number) => { cx: number; cy: number };
  specs: LabelSpec[];
  layout: ReturnType<typeof layoutLabels>;
} {
  const plot = { x: 44, y: 16, width: plotW, height: plotH };
  const axes = buildRiskReturnAxes([...positions, ...REFS], plotW, plotH, MAX_R);
  const { fx, fy, xDomain, yDomain } = axes;
  const px = (x: number, y: number) => ({
    cx: plot.x + ((fx.fwd(x) - xDomain[0]) / (xDomain[1] - xDomain[0])) * plotW,
    cy: plot.y + plotH - ((fy.fwd(y) - yDomain[0]) / (yDomain[1] - yDomain[0])) * plotH,
  });
  const zs = positions.map((p) => p.z);
  const specs: LabelSpec[] = [
    ...REFS.map((r) => ({
      id: `ref:${r.t}`,
      text: r.t,
      ...px(r.x, r.y),
      r: REF_DOT_RADIUS,
      fontSize: 10,
      fontWeight: 600,
      className: '',
      mustShow: true,
    })),
    ...[...positions]
      .sort((a, b) => b.z - a.z)
      .map((p) => ({
        id: p.t,
        text: p.t,
        ...px(p.x, p.y),
        r: dotRadius(p.z, Math.min(...zs), Math.max(...zs)),
        fontSize: 10,
        className: '',
      })),
  ];
  return { axes, px, specs, layout: layoutLabels(specs, specs, plot) };
}

function overlaps(a: Box, b: Box): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

function hitsDot(b: Box, d: { cx: number; cy: number; r: number }): boolean {
  const nx = Math.min(Math.max(d.cx, b.x1), b.x2);
  const ny = Math.min(Math.max(d.cy, b.y1), b.y2);
  return (nx - d.cx) ** 2 + (ny - d.cy) ** 2 < d.r * d.r;
}

function expectCleanLayout(r: ReturnType<typeof render>) {
  const { placed } = r.layout;
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      expect(
        overlaps(placed[i].box, placed[j].box),
        `${placed[i].text} × ${placed[j].text}`,
      ).toBe(false);
    }
    // Podpis pozycji nie leży na cudzej kropce (odniesienia: kosztem ostateczności)
    if (!placed[i].mustShow) {
      for (const d of r.specs) {
        if (d.id === placed[i].id) continue;
        expect(hitsDot(placed[i].box, d), `${placed[i].text} na kropce ${d.text}`).toBe(false);
      }
    }
  }
}

describe('osie ryzyko–zwrot', () => {
  it.each([
    ['desktop', 1840, 390],
    ['telefon', 300, 250],
  ])('podziałki w zakresie, z zerem i z odstępem (%s)', (_, w, h) => {
    const { axes } = render(POSITIONS, w, h);
    const { fx, fy, xDomain, yDomain, xTicks, yTicks } = axes;
    expect(yTicks).toContain(0);
    expect(xTicks.length).toBeGreaterThanOrEqual(3);
    for (const t of xTicks) {
      expect(fx.fwd(t)).toBeGreaterThanOrEqual(xDomain[0]);
      expect(fx.fwd(t)).toBeLessThanOrEqual(xDomain[1]);
    }
    for (const t of yTicks) {
      expect(fy.fwd(t)).toBeGreaterThanOrEqual(yDomain[0]);
      expect(fy.fwd(t)).toBeLessThanOrEqual(yDomain[1]);
    }
    const gap = (ticks: number[], f: (v: number) => number, d: [number, number], len: number) =>
      Math.min(...ticks.slice(1).map((t, i) => ((f(t) - f(ticks[i])) / (d[1] - d[0])) * len));
    expect(gap(xTicks, fx.fwd, xDomain, w)).toBeGreaterThanOrEqual(X_TICK_GAP_PX);
    expect(gap(yTicks, fy.fwd, yDomain, h)).toBeGreaterThanOrEqual(Y_TICK_GAP_PX);
  });

  it.each([
    ['desktop', 1840, 390],
    ['telefon', 300, 250],
  ])('podziałki Y w rdzeniu idą równym, okrągłym krokiem (%s)', (_, w, h) => {
    const { yTicks } = render(POSITIONS, w, h).axes;
    const core = yTicks.filter((t) => Math.abs(t) <= 100);
    const step = Math.min(...core.filter((t) => t > 0));
    expect([5, 10, 20, 25, 50, 100]).toContain(step);
    for (const t of core) expect(Math.abs(t % step)).toBe(0);
  });

  it('desktop: podziałki jak na ludzkim wykresie', () => {
    const { xTicks, yTicks } = render(POSITIONS, 1840, 390).axes;
    expect(xTicks).toEqual([15, 20, 30, 40, 50, 60, 80]);
    expect(yTicks).toEqual([-60, -40, -20, 0, 20, 40, 60, 80]);
  });

  it('oś X nie zaczyna się od zera — brak pustego pasa po lewej', () => {
    const { axes } = render(POSITIONS, 1840, 390);
    // najniższa zmienność to 15,7% (S&P 500) → zakres zaczyna się blisko niej
    expect(axes.fx.inv(axes.xDomain[0])).toBeGreaterThan(12);
    expect(axes.fx.inv(axes.xDomain[1])).toBeLessThan(100);
  });

  it('typowe zwroty dostają oś prawie liniową (ujemny klaster nie jest ściśnięty)', () => {
    const { px } = render(POSITIONS, 1840, 390);
    const y0 = px(50, 0).cy;
    const y20 = px(50, -20).cy;
    const y60 = px(50, -60).cy;
    // na liniowej osi 0→−20 to 1/3 odcinka 0→−60; stary symlog(c=1) dawał 69%
    expect((y20 - y0) / (y60 - y0)).toBeLessThan(0.45);
  });

  it('outlier +300% nie zgniata reszty punktów', () => {
    const plotH = 390;
    const withOutlier = [...POSITIONS, { t: 'MOON', x: 150, y: 300, z: 2 }];
    const { px } = render(withOutlier, 1840, plotH);
    const ys = POSITIONS.map((p) => px(p.x, p.y).cy);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(plotH * 0.4);
  });

  it('wysokość wykresu rośnie z szerokością w granicach 300–440 px', () => {
    expect(chartHeightFor(0)).toBe(340);
    expect(chartHeightFor(500)).toBe(300);
    expect(chartHeightFor(900)).toBe(360);
    expect(chartHeightFor(1900)).toBe(440);
  });
});

describe('podpisy ryzyko–zwrot', () => {
  it('portfel ze zgłoszenia: podpisy nie nachodzą na siebie ani na kropki', () => {
    const r = render(POSITIONS, 1840, 390);
    expectCleanLayout(r);
    // na szerokim ekranie miejsca starcza dla wszystkich
    expect(r.layout.hidden).toEqual([]);
    expect(r.layout.placed.map((l) => l.text)).toEqual(
      expect.arrayContaining(['NVDA', 'VST', 'KLAR', 'RDDT', 'Portfel', 'WIG', 'S&P 500']),
    );
  });

  it('telefon: brak nakładania, a odniesienia mają podpis zawsze', () => {
    const r = render(POSITIONS, 300, 250);
    expectCleanLayout(r);
    const shown = r.layout.placed.map((l) => l.text);
    expect(shown).toEqual(expect.arrayContaining(['Portfel', 'WIG', 'S&P 500']));
    expect(shown.length + r.layout.hidden.length).toBe(POSITIONS.length + REFS.length);
  });

  it('gdy miejsca brak, podpis jest pomijany zamiast nakładany', () => {
    const plot = { x: 0, y: 0, width: 120, height: 60 };
    const specs: LabelSpec[] = Array.from({ length: 12 }, (_, i) => ({
      id: `T${i}`,
      text: `TICK${i}`,
      cx: 60,
      cy: 30,
      r: 5,
      fontSize: 10,
      className: '',
    }));
    const { placed, hidden } = layoutLabels(specs, specs, plot);
    expect(hidden.length).toBeGreaterThan(0);
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        expect(overlaps(placed[i].box, placed[j].box)).toBe(false);
      }
    }
  });

  it('podpis odsunięty od kropki dostaje linię prowadzącą', () => {
    const r = render(POSITIONS, 1840, 390);
    for (const l of r.layout.placed) {
      if (!l.leader) continue;
      const d = Math.hypot(l.leader.x1 - l.cx, l.leader.y1 - l.cy);
      expect(d).toBeCloseTo(l.r + 1, 5);
    }
  });
});
