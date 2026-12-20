/**
 * Kolory zysku/straty w HEX dla canvasów (lightweight-charts nie czyta CSS vars
 * ani `oklch()`). MUSZĄ odpowiadać tokenom `--gain` / `--loss` z `index.css` —
 * pilnuje tego `__tests__/pl-colors.test.ts` (przelicza oklch → sRGB).
 * Wcześniej każdy wykres miał własną kopię i kopie zdążyły się rozjechać.
 */
export const PL_HEX = {
  dark: { gain: '#66ac69', loss: '#e47d70' },
  light: { gain: '#2f7434', loss: '#b63b32' },
} as const;

export function plHex(isDark: boolean): { gain: string; loss: string } {
  return isDark ? PL_HEX.dark : PL_HEX.light;
}
