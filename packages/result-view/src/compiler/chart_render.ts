import {
  CHART_CHROME,
  CHART_DARK_COLORS,
  FONT_FAMILY,
  PIE_DONUT,
  PLOT_PADDING,
  focusPatch,
  haloId,
  themedColor,
  valueLabelPillWidth,
} from "../chart_config.ts";
import type { ChartModel, ColumnFormat, ViewChart } from "../components/ViewModels.ts";
import { VALUE_LABEL_CHIP } from "../design_tokens.ts";
import type { ViewScene } from "../scene.ts";
import { luminance, parseHex, readableInk } from "./color.ts";
import { formatSeriesValue, formatTick } from "./format.ts";

type MutableOption = Record<string, unknown>;

function asArray(value: unknown): MutableOption[] {
  if (Array.isArray(value)) return value as MutableOption[];
  if (value && typeof value === "object") return [value as MutableOption];
  return [];
}

export type Viewport = { width: number; height: number };

// 与 PlotSlab 的 DOM 边框共用同一矩形，两处必须一致
export function plotRect(
  chart: ViewChart,
  scene: ViewScene,
): { left: number; right: number; top: number; bottom: number } {
  const pad = PLOT_PADDING[scene];
  return { ...pad, left: pad.left + (chart.plot_gutter?.left ?? 0) };
}

export function gridRect(
  chart: ViewChart,
  scene: ViewScene,
): { left: number; right: number; top: number; bottom: number } {
  const rect = plotRect(chart, scene);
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

const VALUE_LABEL_SPACING = 37.33;
const LINE_LABEL_BUDGET = 50;
const BAR_LABEL_GAP = 4;

const TICK_SPACING = 80;

function labelStep(kind: unknown, per: number, widest: number): number {
  if (kind === "line") {
    return per <= VALUE_LABEL_SPACING ? Math.max(1, Math.ceil(LINE_LABEL_BUDGET / per)) : 1;
  }
  return Math.max(1, Math.ceil((widest + BAR_LABEL_GAP) / per));
}

function valueLabelFormatter(
  format: ColumnFormat,
  decimals: number | undefined,
  step: number,
  count: number,
) {
  return (params: { value?: unknown; dataIndex?: number }) => {
    const index = params.dataIndex ?? 0;
    if (step > 1 && index !== count - 1 && index % step !== 0) return "";
    const value = Array.isArray(params.value) ? params.value.at(-1) : params.value;
    return typeof value === "number" ? formatSeriesValue(value, format, decimals) : "";
  };
}

// option.series 末尾可能含折线衬底系列，按 model.legend 索引处理数据系列，衬底按 id 同步数据点显隐
function applySeriesDensity(option: MutableOption, model: ChartModel, plotWidth: number): void {
  const series = asArray(option.series);
  const categoryOnX = asArray(option.xAxis)[0]?.type === "category";
  model.legend.forEach((item, i) => {
    const target = series[i];
    if (!target) return;
    const count = item.values.length;
    const per = count > 0 ? plotWidth / count : plotWidth;
    if (target.type === "line" && plotWidth > 0) {
      target.showSymbol = count <= plotWidth / SYMBOL_SPACING;
      const halo = series.find((candidate) => candidate.id === haloId(i));
      if (halo) halo.showSymbol = target.showSymbol;
    }
    const label = target.label as MutableOption | undefined;
    if (!label) return;
    const widest = item.values.reduce<number>(
      (max, value) =>
        value === null
          ? max
          : Math.max(
              max,
              valueLabelPillWidth(formatSeriesValue(value, item.format, item.decimals)),
            ),
      0,
    );
    const step = categoryOnX && plotWidth > 0 ? labelStep(target.type, per, widest) : 1;
    target.label = {
      ...label,
      formatter: valueLabelFormatter(item.format, item.decimals, step, count),
    };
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
  const inject = (
    axes: MutableOption[],
    formats: (ColumnFormat | null)[] | undefined,
    decimals: (number | null)[] | undefined,
  ) => {
    axes.forEach((axis, index) => {
      const format = formats?.[index];
      if (!format || axis.type !== "value") return;
      const digits = decimals?.[index] ?? undefined;
      axis.axisLabel = {
        ...((axis.axisLabel ?? {}) as MutableOption),
        formatter: (value: number) => formatTick(value, format, digits),
      };
    });
  };
  inject(asArray(option.xAxis), model.axes.x, model.axis_decimals?.x);
  inject(asArray(option.yAxis), model.axes.y, model.axis_decimals?.y);
}

function injectPieCenterTotal(option: MutableOption, model: ChartModel, dark: boolean): void {
  const { total } = model;
  if (!total || !model.legend.length) return;
  const valueColor = dark ? CHART_CHROME.valueText.dark : CHART_CHROME.valueText.light;
  const labelColor = dark ? CHART_CHROME.axisText.dark : CHART_CHROME.axisText.light;
  option.graphic = [
    {
      type: "text",
      left: "center",
      top: "middle",
      silent: true,
      z: 10,
      style: {
        text: `{v|${formatSeriesValue(total.value, total.format, total.decimals)}}\n{l|${PIE_DONUT.totalLabel}}`,
        rich: {
          v: {
            fontSize: PIE_DONUT.totalFontSize,
            fontWeight: PIE_DONUT.totalFontWeight,
            fill: valueColor,
            fontFamily: FONT_FAMILY,
            align: "center",
          },
          l: {
            fontSize: PIE_DONUT.labelFontSize,
            fill: labelColor,
            fontFamily: FONT_FAMILY,
            align: "center",
            padding: [4, 0, 0, 0],
          },
        },
      },
    },
  ];
}

function withAlpha(color: string, alpha: number): string | null {
  const rgb = parseHex(color);
  return rgb ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})` : null;
}

// 柱内标签直接压在系列色上，按系列色明暗取黑白字；柱外标签放在底片上，字色取系列色并收敛到可读对比度。
function injectValueLabelColors(option: MutableOption, model: ChartModel, dark: boolean): void {
  const theme = dark ? "dark" : "light";
  const fill = VALUE_LABEL_CHIP.fill[theme];
  const series = asArray(option.series);
  model.legend.forEach((item, i) => {
    const label = series[i]?.label as MutableOption | undefined;
    if (!label) return;
    const color = themedColor(item.color, dark);
    if (label.position === "inside") {
      const rgb = parseHex(color);
      label.color = rgb && luminance(rgb) < 0.4 ? "#ffffff" : "#000000";
      return;
    }
    label.color = readableInk(color, fill);
    label.backgroundColor = fill;
    label.borderColor = VALUE_LABEL_CHIP.edge[theme];
  });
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
  focused: number | null;
  pinned: number | null;
};

function applyFocus(option: MutableOption, chart: ViewChart, focused: number | null): void {
  const patch = focusPatch(chart, focused);
  if (patch.color) option.color = patch.color;
  if (patch.series) {
    const series = asArray(option.series);
    patch.series.forEach((item, i) => {
      if (series[i]) Object.assign(series[i], item);
    });
  }
}

// applyDarkColors 只递归替换字面量色值：applyFocus 须在其前执行，渐变对象与深色文案须在其后注入
export function renderOption(chart: ViewChart, state: RenderState): MutableOption {
  const option = structuredClone(chart.option) as MutableOption;
  const model = chart.model;
  applyFocus(option, chart, state.focused);
  if (option.grid)
    option.grid = { ...(option.grid as MutableOption), ...gridRect(chart, state.scene) };
  const plot = plotSize(chart, state.scene, state.viewport);
  applySeriesDensity(option, model, plot.width);
  applyTickDensity(option, plot);
  if (model.pointer === "axis") {
    option.tooltip = {
      ...((option.tooltip ?? {}) as MutableOption),
      triggerOn: state.pinned === null ? "mousemove|click" : "none",
    };
  }
  if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) {
    option.animation = false;
  }
  const themed = (state.dark ? applyDarkColors(option) : option) as MutableOption;
  injectAxisFormatters(themed, model);
  injectValueLabelColors(themed, model, state.dark);
  injectAreaGradient(themed);
  if (chart.form === "pie") injectPieCenterTotal(themed, model, state.dark);
  return themed;
}
