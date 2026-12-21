import { CHART_DARK_COLORS, PLOT_PADDING, focusPatch, haloId } from "../chart_config.ts";
import type { ChartModel, ViewChart } from "../components/ViewModels.ts";

import type { ViewScene } from "../scene.ts";
import { parseHex } from "./color.ts";
import { formatMeasureValue } from "./format.ts";

type MutableOption = Record<string, unknown>;

function asArray(value: unknown): MutableOption[] {
  if (Array.isArray(value)) return value as MutableOption[];
  if (value && typeof value === "object") return [value as MutableOption];
  return [];
}

export type Viewport = { width: number; height: number };

// 与 PlotSlab 的 DOM 边框共用同一矩形，两处必须一致
export function plotRect(scene: ViewScene): {
  left: number;
  right: number;
  top: number;
  bottom: number;
} {
  return PLOT_PADDING[scene];
}

export function gridRect(
  chart: ViewChart,
  scene: ViewScene,
): { left: number; right: number; top: number; bottom: number } {
  const rect = plotRect(scene);
  const inset = chart.plot_inset ?? {};
  return {
    ...rect,
    top: rect.top + (inset.top ?? 0),
    right: rect.right + (inset.right ?? 0),
    left: rect.left + (inset.left ?? 0),
  };
}

export function plotSize(chart: ViewChart, scene: ViewScene, viewport: Viewport): Viewport {
  const rect = gridRect(chart, scene);
  return {
    width: Math.max(0, viewport.width - rect.left - rect.right),
    height: Math.max(0, viewport.height - rect.top - rect.bottom),
  };
}

const SYMBOL_SPACING = 12;

const TICK_SPACING = 80;
// option.series 末尾可能含折线衬底系列，按 model.legend 索引处理数据系列，衬底按 id 同步数据点显隐
function applySeriesDensity(option: MutableOption, model: ChartModel, plotWidth: number): void {
  const series = asArray(option.series);

  model.legend.forEach((item, i) => {
    const target = series[i];
    if (!target) return;
    const count = item.values.length;

    if (target.type === "line" && plotWidth > 0) {
      target.showSymbol = count <= plotWidth / SYMBOL_SPACING;
      const halo = series.find((candidate) => candidate.id === haloId(i));
      if (halo) halo.showSymbol = target.showSymbol;
    }
  });
}

function applyTickDensity(option: MutableOption, plot: Viewport): void {
  const ticks = (axes: MutableOption[], extent: number) => {
    for (const axis of axes) {
      if (axis.type !== "value" || extent <= 0) continue;
      axis.splitNumber = Math.min(10, Math.max(2, Math.round(extent / TICK_SPACING)));
    }
  };
  ticks(asArray(option.xAxis), plot.width);
  ticks(asArray(option.yAxis), plot.height);
}

function injectAxisFormatters(option: MutableOption, model: ChartModel): void {
  asArray(option.yAxis).forEach((axis, i) => {
    const item = model.legend.find((s) => s.axis === i);
    if (item)
      axis.axisLabel = {
        ...(axis.axisLabel as object),
        formatter: (value: number) => formatMeasureValue(value, item),
      };
  });
  const x = asArray(option.xAxis)[0];
  if (x && model.censored?.length)
    x.axisLabel = {
      ...(x.axisLabel as object),
      formatter: (label: string) => (model.censored?.includes(label) ? `${label} *` : label),
    };
}
function withAlpha(color: string, alpha: number): string | null {
  const rgb = parseHex(color);
  return rgb ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})` : null;
}

// 渐变在 70% 处收至透明，避免铺到底部遮挡网格线与零基线
function injectAreaGradient(option: MutableOption): void {
  for (const series of asArray(option.series)) {
    const area = series.areaStyle as MutableOption | undefined;
    if (!area || typeof area.color !== "string") continue;
    const top = withAlpha(area.color, 0.05);
    const bottom = withAlpha(area.color, 0);
    if (!top || !bottom) {
      area.opacity = 0.05;
      continue;
    }
    area.color = {
      type: "linear",
      x: 0,
      y: 0,
      x2: 0,
      y2: 1,
      colorStops: [
        { offset: 0, color: top },
        { offset: 0.7, color: bottom },
      ],
    };
  }
}

function applyDarkColors(value: unknown): unknown {
  if (typeof value === "string") return CHART_DARK_COLORS[value.toLowerCase()] ?? value;
  if (Array.isArray(value)) return value.map(applyDarkColors);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as MutableOption).map(([k, v]) => [k, applyDarkColors(v)]),
    );
  }
  return value;
}

export type RenderState = {
  dark: boolean;
  scene: ViewScene;
  viewport: Viewport;
  pinned: number | null;
};

// 先替换深色色值，再生成坐标轴格式函数与渐变对象。
export function renderOption(chart: ViewChart, state: RenderState): MutableOption {
  const option = structuredClone(chart.option) as MutableOption;
  const model = chart.model;
  if (option.grid)
    option.grid = { ...(option.grid as MutableOption), ...gridRect(chart, state.scene) };
  const plot = plotSize(chart, state.scene, state.viewport);
  applySeriesDensity(option, model, plot.width);
  applyTickDensity(option, plot);
  option.tooltip = {
    ...((option.tooltip ?? {}) as MutableOption),
    triggerOn: state.pinned === null ? "mousemove|click" : "none",
  };
  if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) {
    option.animation = false;
  }
  const themed = (state.dark ? applyDarkColors(option) : option) as MutableOption;
  injectAxisFormatters(themed, model);

  injectAreaGradient(themed);

  return themed;
}

export function renderFocusPatch(chart: ViewChart, focused: number | null, dark: boolean) {
  const patch = focusPatch(chart, focused);
  const themed = (dark ? applyDarkColors(patch) : patch) as MutableOption;
  injectAreaGradient(themed);
  return themed;
}
