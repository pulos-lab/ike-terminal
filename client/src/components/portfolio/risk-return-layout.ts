/**
 * Geometria wykresu „Ryzyko vs zwrot" — czyste funkcje (bez Reacta/recharts),
 * żeby dało się je testować na danych ze zgłoszeń.
 *
 * Osie są przeliczane tutaj, a recharts dostaje gotowe współrzędne na
 * LINIOWYCH osiach. Daje to pełną kontrolę nad zakresem, marginesem
 * i podziałkami (recharts `scale="symlog"` nie pozwala ustawić stałej, a
 * `['dataMin','dataMax']` + ręczne ticki rysowało podziałki poza zakresem).
 *
 *  - X (zmienność, zawsze > 0): log10 — liczą się proporcje, 20→40% to taki
 *    sam skok ryzyka jak 40→80%; brak pustego pasa 0–15% po lewej.
 *  - Y (zwrot 12M): symlog ze stałą dobieraną do danych, c = max(10, p90|y|).
 *    Dla typowego portfela oś jest prawie liniowa, a pojedynczy outlier
 *    (+300%) ściska tylko swój ogon zamiast całego wykresu.
 */

// ─── Transformacje osi ───────────────────────────────────────────────────────

/** Dolna granica zmienności na osi log (instrument bez ruchu ceny = 0%). */
const MIN_VOL = 1;

export interface AxisTransform {
  fwd: (v: number) => number;
  inv: (t: number) => number;
}

export const logTransform: AxisTransform = {
  fwd: (v) => Math.log10(Math.max(v, MIN_VOL)),
  inv: (t) => 10 ** t,
};

export function symlogTransform(c: number): AxisTransform {
  return {
    fwd: (v) => Math.sign(v) * Math.log1p(Math.abs(v) / c),
    inv: (t) => Math.sign(t) * c * Math.expm1(Math.abs(t)),
  };
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Stała symlogu: rdzeń danych (90% punktów) leży w prawie liniowej części osi. */
export function symlogConstant(values: number[]): number {
  const abs = values.map((v) => Math.abs(v)).sort((a, b) => a - b);
  return Math.max(10, quantile(abs, 0.9));
}

// ─── Zakres osi z marginesem na kropki ───────────────────────────────────────

/**
 * Zakres w przestrzeni przeliczonej, poszerzony tak, by kropka o promieniu
 * `padPx` przy krawędzi mieściła się w polu wykresu (`lenPx` = długość osi
 * w pikselach), plus `padFrac` zapasu. Zerowy rozrzut → sztuczne ±0.1.
 */
export function paddedDomain(
  t: number[],
  lenPx: number,
  padPx: number,
  padFrac = 0.04,
): [number, number] {
  let lo = Math.min(...t);
  let hi = Math.max(...t);
  if (hi - lo < 1e-9) {
    lo -= 0.1;
    hi += 0.1;
  }
  const span = hi - lo;
  const usable = Math.max(lenPx - 2 * padPx, lenPx * 0.5);
  const pad = (span * padPx) / usable + span * padFrac;
  return [lo - pad, hi + pad];
}

// ─── Podziałki ───────────────────────────────────────────────────────────────

const X_MAJOR = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
const X_MINOR = [3, 15, 30, 40, 60, 80, 150, 300];
const Y_TAIL = [150, 200, 300, 500, 750, 1000, 2000, 5000];
const Y_STEPS = [5, 10, 20, 25, 50, 100];

/**
 * Podziałki osi X (log): najpierw „okrągłe" 1-2-5, potem dopełnienie
 * pośrednimi tam, gdzie jest miejsce (≥ minGapPx od każdej wybranej).
 */
export function pickLogTicks(
  domain: [number, number],
  tf: AxisTransform,
  lenPx: number,
  minGapPx: number,
): number[] {
  const pxPerUnit = lenPx / (domain[1] - domain[0]);
  const inDomain = (v: number) => {
    const t = tf.fwd(v);
    return t >= domain[0] && t <= domain[1];
  };
  const chosen: number[] = [];
  const fits = (v: number) =>
    chosen.every((c) => Math.abs(tf.fwd(c) - tf.fwd(v)) * pxPerUnit >= minGapPx);
  for (const v of [...X_MAJOR, ...X_MINOR]) {
    if (inDomain(v) && fits(v)) chosen.push(v);
  }
  return chosen.sort((a, b) => a - b);
}

/**
 * Podziałki osi Y (symlog): zawsze 0, potem wielokrotności kroku dobranego
 * tak, by przy zerze (najbardziej rozciągnięta część osi) dzieliło je
 * ≥ minGapPx, a za 100% — okrągłe wartości ogona. Idąc od zera na zewnątrz
 * pomijamy te, które w ściśniętym ogonie wypadłyby za blisko poprzedniej.
 */
export function pickSymlogTicks(
  domain: [number, number],
  tf: AxisTransform,
  lenPx: number,
  minGapPx: number,
): number[] {
  const pxPerUnit = lenPx / (domain[1] - domain[0]);
  const px = (v: number) => tf.fwd(v) * pxPerUnit;
  const inDomain = (v: number) => tf.fwd(v) >= domain[0] && tf.fwd(v) <= domain[1];
  // Najmniejszy krok, przy którym WSZYSTKIE jego wielokrotności do 100% (w
  // zakresie) mieszczą się z odstępem — symlog ściska oś na zewnątrz, więc
  // wiążąca jest ostatnia para. Inaczej zachłanne pomijanie dawało −70/−50/−30.
  const multiples = (s: number) => {
    const out: number[] = [];
    for (let v = s; v <= 100 + 1e-9; v += s) out.push(v);
    return out;
  };
  const stepFits = (s: number) =>
    [1, -1].every((sign) => {
      let last = 0;
      for (const a of multiples(s)) {
        const v = sign * a;
        if (!inDomain(v)) break;
        if (Math.abs(px(v) - px(last)) < minGapPx) return false;
        last = v;
      }
      return true;
    });
  const step = Y_STEPS.find(stepFits) ?? 100;
  const candidates = [...multiples(step)];
  for (const v of Y_TAIL) if (v > 100) candidates.push(v);

  const out = [0];
  for (const sign of [1, -1]) {
    let last = 0;
    for (const a of candidates) {
      const v = sign * a;
      const t = tf.fwd(v);
      if (t < domain[0] || t > domain[1]) break;
      if (Math.abs(px(v) - px(last)) >= minGapPx) {
        out.push(v);
        last = v;
      }
    }
  }
  return out.sort((a, b) => a - b);
}

export function formatTickPct(v: number): string {
  // Polski przecinek dziesiętny jak w reszcie aplikacji („12,5%”, nie „12.5%”).
  return `${Number.isInteger(v) ? v : v.toFixed(1).replace('.', ',')}%`;
}

// ─── Podpisy punktów z rozstrzyganiem kolizji ────────────────────────────────

export interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Dot {
  cx: number;
  cy: number;
  r: number;
}

export interface LabelSpec extends Dot {
  /** Identyfikator punktu (ticker / klucz odniesienia) — jednoznaczny. */
  id: string;
  text: string;
  fontSize: number;
  className: string;
  fontWeight?: number;
  /** Punkty odniesienia zawsze dostają podpis, nawet kosztem nachodzenia na kropkę. */
  mustShow?: boolean;
}

export interface PlacedLabel extends LabelSpec {
  tx: number;
  ty: number;
  anchor: 'middle' | 'start' | 'end';
  box: Box;
  /** Linia prowadząca od krawędzi kropki do podpisu (gdy podpis odsunięty). */
  leader?: { x1: number; y1: number; x2: number; y2: number };
}

export interface LabelLayout {
  placed: PlacedLabel[];
  /** Podpisy, dla których nie było miejsca — punkt zostaje, nazwa w tooltipie. */
  hidden: string[];
}

export type MeasureText = (text: string, fontSize: number, fontWeight?: number) => number;

/** Przybliżona szerokość tekstu (testy / brak canvasu). */
export const approxMeasure: MeasureText = (text, fontSize, fontWeight) =>
  text.length * fontSize * (fontWeight && fontWeight >= 600 ? 0.64 : 0.6);

function boxOverlapArea(a: Box, b: Box): number {
  const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
  const h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
  return w > 0 && h > 0 ? w * h : 0;
}

function boxHitsDot(b: Box, d: Dot): boolean {
  const nx = Math.min(Math.max(d.cx, b.x1), b.x2);
  const ny = Math.min(Math.max(d.cy, b.y1), b.y2);
  return (nx - d.cx) ** 2 + (ny - d.cy) ** 2 < d.r * d.r;
}

type Dir = { dx: number; dy: number; pref: number };
// Kierunki od kropki: nad, pod, prawo, lewo, potem przekątne. `pref` — lekka
// preferencja kolejności przy remisie (nad punktem czyta się najlepiej).
const DIRS: Dir[] = [
  { dx: 0, dy: -1, pref: 0 },
  { dx: 0, dy: 1, pref: 0.5 },
  { dx: 1, dy: 0, pref: 1 },
  { dx: -1, dy: 0, pref: 1.5 },
  { dx: 1, dy: -1, pref: 2 },
  { dx: -1, dy: -1, pref: 2.2 },
  { dx: 1, dy: 1, pref: 2.4 },
  { dx: -1, dy: 1, pref: 2.6 },
];
/** Kolejne pierścienie odsunięcia (px ponad promień kropki). */
const RINGS = [3, 14, 28];
const LABEL_HIT = 1000;
const DOT_HIT = 100;

/**
 * Układa podpisy w kolejności `specs` (pierwszeństwo: odniesienia, potem
 * największe udziały). Dla każdego sprawdza 8 kierunków × 3 odległości
 * i bierze NAJTAŃSZE miejsce: kolizja z podpisem ≫ kolizja z cudzą kropką
 * ≫ odległość/kierunek. Gdy najlepsze miejsce wciąż z czymś koliduje,
 * podpis pozycji jest pomijany (zamiast rysować napis na napisie/kropce).
 */
export function layoutLabels(
  specs: LabelSpec[],
  dots: Array<Dot & { id: string }>,
  plot: { x: number; y: number; width: number; height: number },
  measure: MeasureText = approxMeasure,
): LabelLayout {
  const placedBoxes: Box[] = [];
  const placed: PlacedLabel[] = [];
  const hidden: string[] = [];
  // Podpisy mogą lekko wchodzić w górny/dolny margines (oś X ma swoje ticki niżej)
  const bounds: Box = {
    x1: plot.x,
    y1: plot.y - 12,
    x2: plot.x + plot.width,
    y2: plot.y + plot.height + 2,
  };

  for (const s of specs) {
    const w = measure(s.text, s.fontSize, s.fontWeight);
    const h = s.fontSize + 2;
    const others = dots.filter((d) => d.id !== s.id);

    let best: { box: Box; cost: number; ring: number; dir: Dir } | null = null;
    RINGS.forEach((ringGap, ring) => {
      for (const dir of DIRS) {
        const diag = dir.dx !== 0 && dir.dy !== 0;
        const d = s.r + ringGap;
        const ax = s.cx + dir.dx * (diag ? d * 0.75 : d);
        const ay = s.cy + dir.dy * (diag ? d * 0.75 : d);
        // Punkt zaczepienia (ax, ay) to najbliższy kropce punkt prostokąta.
        const x1 = dir.dx === 0 ? ax - w / 2 : dir.dx > 0 ? ax : ax - w;
        const y1 = dir.dy === 0 ? ay - h / 2 : dir.dy > 0 ? ay : ay - h;
        const box: Box = { x1, y1, x2: x1 + w, y2: y1 + h };
        if (box.x1 < bounds.x1 || box.x2 > bounds.x2 || box.y1 < bounds.y1 || box.y2 > bounds.y2) {
          continue;
        }
        const pad: Box = { x1: x1 - 2, y1: y1 - 1, x2: x1 + w + 2, y2: y1 + h + 1 };
        let cost = ring * 4 + dir.pref;
        for (const b of placedBoxes) {
          const a = boxOverlapArea(pad, b);
          if (a > 0) cost += LABEL_HIT + a;
        }
        for (const o of others) if (boxHitsDot(pad, o)) cost += DOT_HIT;
        if (!best || cost < best.cost) best = { box, cost, ring, dir };
      }
    });

    const pick = best as { box: Box; cost: number; ring: number; dir: Dir } | null;
    if (!pick || pick.cost >= LABEL_HIT || (pick.cost >= DOT_HIT && !s.mustShow)) {
      hidden.push(s.text);
      continue;
    }

    const { box, dir, ring } = pick;
    placedBoxes.push({ x1: box.x1 - 2, y1: box.y1 - 1, x2: box.x2 + 2, y2: box.y2 + 1 });
    const anchor: PlacedLabel['anchor'] = dir.dx === 0 ? 'middle' : dir.dx > 0 ? 'start' : 'end';
    const label: PlacedLabel = {
      ...s,
      box,
      anchor,
      tx: anchor === 'middle' ? (box.x1 + box.x2) / 2 : anchor === 'start' ? box.x1 : box.x2,
      ty: box.y2 - 3,
    };
    if (ring > 0) {
      // Linia od krawędzi kropki do najbliższego punktu podpisu.
      const nx = Math.min(Math.max(s.cx, box.x1), box.x2);
      const ny = Math.min(Math.max(s.cy, box.y1), box.y2);
      const len = Math.hypot(nx - s.cx, ny - s.cy);
      if (len > s.r + 3) {
        const ux = (nx - s.cx) / len;
        const uy = (ny - s.cy) / len;
        label.leader = {
          x1: s.cx + ux * (s.r + 1),
          y1: s.cy + uy * (s.r + 1),
          x2: nx - ux * 1.5,
          y2: ny - uy * 1.5,
        };
      }
    }
    placed.push(label);
  }
  return { placed, hidden };
}

// ─── Rozmiar kropek ──────────────────────────────────────────────────────────

/** Zakres pola kropek pozycji (px², jak ZAxis.range w recharts). */
export const DOT_AREA_RANGE: [number, number] = [40, 320];
/** Stałe pole kropek punktów odniesienia. */
export const REF_DOT_AREA = 300;

export function dotRadius(z: number, zMin: number, zMax: number): number {
  const [a0, a1] = DOT_AREA_RANGE;
  const area = a0 + ((a1 - a0) * (z - zMin)) / (zMax - zMin || 1);
  return Math.sqrt(area / Math.PI);
}

export const REF_DOT_RADIUS = Math.sqrt(REF_DOT_AREA / Math.PI);

/** Wysokość wykresu z szerokości kontenera: ~40% szerokości, 300–440 px. */
export function chartHeightFor(width: number): number {
  if (!width) return 340;
  return Math.round(Math.min(440, Math.max(300, width * 0.4)));
}

// ─── Złożenie osi ────────────────────────────────────────────────────────────

/** Minimalne odstępy podziałek w pikselach. */
export const X_TICK_GAP_PX = 56;
export const Y_TICK_GAP_PX = 34;

export interface RiskReturnAxes {
  fx: AxisTransform;
  fy: AxisTransform;
  xDomain: [number, number];
  yDomain: [number, number];
  /** Podziałki w prawdziwych wartościach (%), rosnąco. */
  xTicks: number[];
  yTicks: number[];
}

/**
 * Osie dla zbioru punktów (zmienność `x`, zwrot `y` w %) przy polu wykresu
 * `plotW × plotH` px; `padPx` = margines na największą kropkę przy krawędzi.
 * Zero na osi Y jest zawsze w zakresie (linia „zysk/strata").
 */
export function buildRiskReturnAxes(
  pts: Array<{ x: number; y: number }>,
  plotW: number,
  plotH: number,
  padPx: number,
): RiskReturnAxes {
  const fx = logTransform;
  const fy = symlogTransform(symlogConstant(pts.map((p) => p.y)));
  const xDomain = paddedDomain(
    pts.map((p) => fx.fwd(p.x)),
    plotW,
    padPx,
  );
  const yDomain = paddedDomain([...pts.map((p) => fy.fwd(p.y)), 0], plotH, padPx);
  return {
    fx,
    fy,
    xDomain,
    yDomain,
    xTicks: pickLogTicks(xDomain, fx, plotW, X_TICK_GAP_PX),
    yTicks: pickSymlogTicks(yDomain, fy, plotH, Y_TICK_GAP_PX),
  };
}
