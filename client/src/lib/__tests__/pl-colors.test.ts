import { describe, expect, it } from 'vitest';
import { PL_HEX } from '../pl-colors';
import {
  ACTIVE_SERIES_COLOR,
  CHART_AXIS_BORDER,
  CHART_GRID,
  CHART_LABEL_BG,
  CHART_TEXT,
} from '../chart-palette';
// `?raw` = treść pliku jako string (Vite) — tsc klienta nie zna typów Node'a.
import css from '../../index.css?raw';

// Strażnik: kopie HEX dla canvasów muszą odpowiadać tokenom z index.css.

function token(block: 'root' | 'dark', name: string): [number, number, number] {
  const start = block === 'root' ? css.indexOf(':root {') : css.indexOf('.dark {');
  const body = css.slice(start, css.indexOf('}', start));
  const m = new RegExp(`--${name}:\\s*oklch\\(([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)\\)`).exec(body);
  if (!m) throw new Error(`brak tokenu --${name} w ${block}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** OKLCH → sRGB 0–255 (wzory Björna Ottossona). */
function oklchToRgb([L, C, h]: [number, number, number]): number[] {
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return lin.map((x) => {
    const c = Math.min(1, Math.max(0, x));
    const v = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
    return Math.round(v * 255);
  });
}

function hexToRgb(hex: string): number[] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

describe('PL_HEX odpowiada tokenom --gain/--loss', () => {
  const cases = [
    ['light', 'root', 'gain'],
    ['light', 'root', 'loss'],
    ['dark', 'dark', 'gain'],
    ['dark', 'dark', 'loss'],
  ] as const;
  it.each(cases)('%s --%s', (mode, block, name) => {
    const expected = oklchToRgb(token(block, name === 'gain' ? 'gain' : 'loss'));
    const actual = hexToRgb(PL_HEX[mode][name]);
    actual.forEach((v, i) => expect(Math.abs(v - expected[i])).toBeLessThanOrEqual(2));
  });

  it('--success to ta sama zieleń co --gain (jedna zieleń w aplikacji)', () => {
    expect(token('root', 'success')[2]).toBe(token('root', 'gain')[2]);
    expect(token('dark', 'success')).toEqual(token('dark', 'gain'));
  });
});

// ── Jasny motyw: warstwy i czytelność ─────────────────────────────────────
// Przed przebudową tło i karta miały kontrast 1,06 (wszystko „zlewało się"
// w jedną biel), a bursztyn #d06300 miał 3,79 — poniżej WCAG AA dla tekstu.

function luminance(rgb: number[]): number {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: number[], b: number[]): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('jasny motyw: kontrasty tokenów', () => {
  const card = oklchToRgb(token('root', 'card'));

  it.each(['primary', 'muted-foreground', 'gain', 'loss'])(
    '--%s na karcie spełnia WCAG AA (≥ 4,5)',
    (name) => {
      expect(contrast(oklchToRgb(token('root', name)), card)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('biały tekst na bursztynowym przycisku spełnia WCAG AA', () => {
    const fg = oklchToRgb(token('root', 'primary-foreground'));
    expect(contrast(fg, oklchToRgb(token('root', 'primary')))).toBeGreaterThanOrEqual(4.5);
  });

  it('tło strony odcina się od karty (warstwy się nie zlewają)', () => {
    expect(contrast(oklchToRgb(token('root', 'background')), card)).toBeGreaterThanOrEqual(1.1);
  });
});

describe('kolory wykresów (lightweight-charts) odpowiadają tokenom jasnego motywu', () => {
  const close = (hex: string, name: string) => {
    const expected = oklchToRgb(token('root', name));
    hexToRgb(hex).forEach((v, i) => expect(Math.abs(v - expected[i])).toBeLessThanOrEqual(2));
  };
  it('siatka = --muted, oś = --border, seria portfela = --primary', () => {
    close(CHART_GRID.light, 'muted');
    close(CHART_AXIS_BORDER.light, 'border');
    close(ACTIVE_SERIES_COLOR.light, 'primary');
  });
});

describe('kolory wykresów odpowiadają tokenom ciemnego motywu', () => {
  // Ciemny motyw nie był pilnowany i przetrwały w nim zimne szarości Zinc
  // (#27272a, #a1a1aa) — chłodniejsze od ciepłej karty, na której leży wykres.
  const close = (hex: string, name: string) => {
    const expected = oklchToRgb(token('dark', name));
    hexToRgb(hex).forEach((v, i) => expect(Math.abs(v - expected[i])).toBeLessThanOrEqual(2));
  };
  it('siatka = --muted, oś i tło etykiet = --border, tekst osi = --muted-foreground', () => {
    close(CHART_GRID.dark, 'muted');
    close(CHART_AXIS_BORDER.dark, 'border');
    close(CHART_LABEL_BG.dark, 'border');
    close(CHART_TEXT.dark, 'muted-foreground');
  });
});
