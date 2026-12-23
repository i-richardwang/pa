import { CHART_CHROME, CHART_SERIES } from "./design_tokens.ts";

// 键须为小写浅色值，供渲染端在暗色主题下查表替换。
export const CHART_DARK_COLORS: Record<string, string> = Object.fromEntries(
  [...CHART_SERIES, ...Object.values(CHART_CHROME)]
    .filter((pair) => pair.light !== pair.dark)
    .map((pair) => [pair.light.toLowerCase(), pair.dark]),
);

export function themedColor(color: string, dark: boolean): string {
  return dark ? (CHART_DARK_COLORS[color.toLowerCase()] ?? color) : color;
}

export const BLURRED = CHART_CHROME.blurred.light;

export function focusedColor(color: string, active: boolean): string {
  return active ? color : BLURRED;
}
