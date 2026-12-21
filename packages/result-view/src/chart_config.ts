import { CHART_CHROME, CHART_SERIES } from "./design_tokens.ts";
import type { ViewScene } from "./scene.ts";

// 键须为小写浅色值，供渲染端在暗色主题下查表替换。
export const CHART_DARK_COLORS: Record<string, string> = Object.fromEntries(
  [...CHART_SERIES, ...Object.values(CHART_CHROME)]
    .filter((pair) => pair.light !== pair.dark)
    .map((pair) => [pair.light.toLowerCase(), pair.dark]),
);

export function themedColor(color: string, dark: boolean): string {
  return dark ? (CHART_DARK_COLORS[color.toLowerCase()] ?? color) : color;
}

export const PLOT_PADDING: Record<
  ViewScene,
  { left: number; right: number; top: number; bottom: number }
> = {
  card: { left: 16, right: 16, top: 0, bottom: 30 },
  tile: { left: 0, right: 0, top: 0, bottom: 26 },
};

// 绘图区圆角边框由外层 DOM（PlotSlab）绘制，不由 ECharts grid 绘制（grid 不支持圆角）。
export const PLOT_FRAME: Record<ViewScene, boolean> = {
  card: true,
  tile: false,
};

export const PLOT_RADIUS = 10;

// 须返回静态类名供 Tailwind 扫描，且与 PLOT_PADDING 横向间距保持一致。
export function sceneInsetClass(scene: ViewScene): "px-0" | "px-4" {
  return PLOT_PADDING[scene].left === 0 ? "px-0" : "px-4";
}

export function legendRowClass(scene: ViewScene, withLatest = false): string {
  const touch = withLatest
    ? " pointer-coarse:grid pointer-coarse:grid-cols-2 pointer-coarse:items-stretch pointer-coarse:gap-x-4 pointer-coarse:gap-y-3"
    : "";
  return `flex shrink-0 flex-wrap items-center gap-x-1.5 pt-1 pb-3${touch} ${sceneInsetClass(scene)}`;
}

export function chartMarkerClass(variant: "row" | "lead" = "row"): string {
  const drop =
    variant === "lead"
      ? "translate-y-[7px] pointer-coarse:translate-y-[4.5px]"
      : "translate-y-[4.5px] pointer-coarse:translate-y-[3px]";
  return `${drop} size-2 shrink-0 self-start rounded-full pointer-coarse:size-3`;
}

export const RANK_ROW = { bar: 14, radius: 3 } as const;

export const BLURRED = CHART_CHROME.blurred.light;

export function focusedColor(color: string, active: boolean): string {
  return active ? color : BLURRED;
}
