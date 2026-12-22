import { BLURRED, PLOT_PADDING, themedColor } from "../chart_config.ts";
import type { ChartModel, ChartSeries } from "../components/ViewModels.ts";
import { CHART_CHROME, FONT_FAMILY } from "../design_tokens.ts";
import type { ViewScene } from "../scene.ts";
import { parseHex } from "./color.ts";
import { formatMeasureValue } from "./format.ts";

type Option = Record<string, unknown>;

export type Viewport = { width: number; height: number };
export type RenderState = {
  dark: boolean;
  scene: ViewScene;
  viewport: Viewport;
  reducedMotion?: boolean;
  /** Category labels answer a click. */
  labelAction?: boolean;
};
type Rect = { left: number; right: number; top: number; bottom: number };

export const seriesId = (index: number) => `s:${index}`;
export const haloId = (index: number) => `halo:${index}`;
/** The immature end of a trend line, drawn apart from its settled part. */
export const tailId = (index: number) => `tail:${index}`;

const SURFACE = CHART_CHROME.surface.light;
const AXIS_TEXT = CHART_CHROME.axisText.light;

const FOCUSED_Z = 1000;
const CURRENT_Z = 100;
const seriesZ = (index: number, reference: boolean) => 2 * index + 2 + (reference ? 0 : CURRENT_Z);

// ECharts 默认平滑把控制点钳制在相邻两点的包围盒内，曲线不会越过数据极值；系数 1/3 时切线长度与单调三次插值一致。
const LINE_SMOOTHING = 1 / 3;
const POINT = { size: 6, stroke: 1.5 } as const;
// 衬底圆点比数据点大一圈，在线条交叠处留出与绘图面同色的描边环。
const POINT_HALO_SIZE = POINT.size + 3 * POINT.stroke;
const SYMBOL_SPACING = 12;
const TICK_SPACING = 80;
const MAX_TICKS = 10;
const AXIS_CAPTION = 22;
const CAPTION_WIDTH = 160;
const CAPTION_PAD = 6;
const TICK_FONT = 11;
const TICK_CHAR = 6.5;
const TICK_PAD = 10;
const MIN_GUTTER = 24;
// legible 容得下带未满期星号的完整日期（2026-01-01 *），时点从不截断；gap 须大于 ECharts 判定标签重叠时两侧各留的 3px。
const LABEL = { legible: 84, gap: 8, wide: 12, narrow: 7 } as const;
const LOCK = { width: 9, height: 11, lift: 9, gap: 2 } as const;
const LOCK_PATH =
  "path://M6 7V5a4 4 0 1 1 8 0v2h1a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h1zm2 0h4V5a2 2 0 1 0-4 0v2z";

const isReference = (s: ChartSeries) => s.pair !== undefined;
const hasBars = (model: ChartModel) => model.series.some((s) => s.mark === "bar");

// 取整规则与 ECharts 的刻度间隔一致：首位按 1、2、3、5、10 就近取值。
function niceStep(value: number): number {
  const unit = 10 ** Math.floor(Math.log10(value));
  const lead = value / unit;
  return (lead < 1.5 ? 1 : lead < 2.5 ? 2 : lead < 4 ? 3 : lead < 7 ? 5 : 10) * unit;
}

function axisRange(model: ChartModel, axis: number): { low: number; high: number } {
  const values = model.series
    .filter((s) => s.axis === axis)
    .flatMap((s) => s.values.filter((v) => v !== null));
  return { low: Math.min(0, ...values), high: Math.max(0, ...values) };
}

/**
 * Width the tick labels of one value axis need: the widest label over every tick count the axis can
 * take, so the plot keeps its place while its height changes.
 */
function axisGutter(model: ChartModel, axis: number): number {
  const { low, high } = axisRange(model, axis);
  const span = high - low || 1;
  const sample = model.series.find((s) => s.axis === axis) ?? {};
  // 双轴对齐刻度时，次轴可能多出一格。
  const spare = model.axes.length > 1 ? 1 : 0;
  let widest = 0;
  for (let count = 1; count <= MAX_TICKS; count++) {
    const step = niceStep(span / count);
    const last = Math.ceil((low + span) / step) + spare;
    for (let i = Math.floor(low / step); i <= last; i++)
      widest = Math.max(widest, [...formatMeasureValue(i * step, sample)].length);
  }
  return Math.max(MIN_GUTTER, Math.ceil(widest * TICK_CHAR) + TICK_PAD);
}

/**
 * Room the plot gives up inside its frame: a column per value axis whose tick labels cannot sit
 * on the plot, and a line above for the axis captions.
 */
export function plotInset(model: ChartModel): { left: number; right: number; top: number } {
  const dual = model.axes.length > 1;
  return {
    left: hasBars(model) || dual ? axisGutter(model, 0) : 0,
    right: dual ? axisGutter(model, 1) : 0,
    top: AXIS_CAPTION,
  };
}

// 与 PlotSlab 的 DOM 边框共用同一矩形，两处必须一致
export function plotRect(scene: ViewScene): Rect {
  return PLOT_PADDING[scene];
}

export function gridRect(model: ChartModel, scene: ViewScene): Rect {
  const rect = plotRect(scene);
  const inset = plotInset(model);
  return {
    ...rect,
    top: rect.top + inset.top,
    right: rect.right + inset.right,
    left: rect.left + inset.left,
  };
}

export function plotSize(model: ChartModel, scene: ViewScene, viewport: Viewport): Viewport {
  const rect = gridRect(model, scene);
  return {
    width: Math.max(0, viewport.width - rect.left - rect.right),
    height: Math.max(0, viewport.height - rect.top - rect.bottom),
  };
}

function withAlpha(color: string, alpha: number): string | null {
  const rgb = parseHex(color);
  return rgb ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})` : null;
}

// 渐变在 70% 处收至透明，避免铺到底部遮挡网格线与零基线
function areaGradient(color: string): Option {
  const top = withAlpha(color, 0.05);
  const bottom = withAlpha(color, 0);
  if (!top || !bottom) return { color, opacity: 0.05 };
  return {
    color: {
      type: "linear",
      x: 0,
      y: 0,
      x2: 0,
      y2: 1,
      colorStops: [
        { offset: 0, color: top },
        { offset: 0.7, color: bottom },
      ],
    },
  };
}

const labelWidth = (label: string) =>
  [...label].reduce((sum, char) => sum + (char > "\u2e80" ? LABEL.wide : LABEL.narrow), 0);

/**
 * Which category labels are drawn, and how wide: every one when each stays legible in its own
 * column, else every n-th across n columns. Left to itself ECharts skips labels by their full
 * length, so cutting a long name short would not bring its neighbours back.
 */
function labelLayout(labels: readonly string[], width: number): Option {
  if (width <= 0 || labels.length === 0) return {};
  const column = width / labels.length;
  const needed = Math.min(LABEL.legible, Math.max(...labels.map(labelWidth))) + LABEL.gap;
  const every = Math.max(1, Math.ceil(needed / column));
  return {
    interval: every - 1,
    width: Math.floor(every * column) - LABEL.gap,
    overflow: "truncate",
  };
}

/** Where the immature end of a trend starts; none unless the immature clocks are its last ones. */
function tailStart({ categories, censored }: ChartModel): number | undefined {
  if (!censored?.length) return undefined;
  const start = categories.length - censored.length;
  const trailing = categories.slice(start).every(({ label }) => censored.includes(label));
  return trailing ? start : undefined;
}

/** The part of a series drawn as settled. A reference lies in the past and is settled throughout. */
function settledValues(s: ChartSeries, tail: number | undefined): (number | null)[] {
  return tail === undefined || isReference(s)
    ? s.values
    : s.values.map((value, j) => (j < tail ? value : null));
}

/** A comparison bar is an outlined tint, so it never reads as one more current bar. */
export function referenceFill(color: string): string {
  return withAlpha(color, 0.2) ?? "transparent";
}

type Paint = { state: RenderState; grid: Rect; tone: (color: string) => string };

/**
 * Everything of one series that its display color decides. The first paint and every focus change
 * derive it alike, so a focus change is a patch of these fields and never a rebuild.
 */
function seriesStyle(model: ChartModel, index: number, color: string, paint: Paint): Option {
  const s = model.series[index]!;
  const shown = paint.tone(color);
  const surface = paint.tone(SURFACE);
  const { viewport } = paint.state;
  const floor = viewport.height > 0 ? viewport.height - paint.grid.bottom - LOCK.lift : undefined;
  const marks: Option[] = (s.suppressed ?? []).flatMap((hidden, j) => {
    if (!hidden) return [];
    // 同一位置有多条系列受保护时，锁标自下而上逐个叠放。
    const below = model.series.slice(0, index).filter((other) => other.suppressed?.[j]).length;
    return [
      {
        name: "protected",
        coord: [j, 0],
        ...(floor !== undefined && { y: floor - below * (LOCK.height + LOCK.gap) }),
        symbol: LOCK_PATH,
        symbolSize: [LOCK.width, LOCK.height],
        itemStyle: { color: paint.tone(AXIS_TEXT), borderWidth: 0 },
      },
    ];
  });
  const latest = model.latest?.index;
  if (s.mark === "line" && !isReference(s) && latest !== undefined && s.values[latest] != null)
    marks.push({
      name: "latest",
      coord: [latest, s.values[latest]],
      symbol: "circle",
      symbolSize: 8,
      itemStyle: { color: shown, borderColor: surface, borderWidth: 1 },
    });
  const markPoint = marks.length
    ? {
        markPoint: {
          silent: true,
          label: { show: false },
          emphasis: { label: { show: false } },
          data: marks,
        },
      }
    : {};
  if (s.mark === "bar") {
    const itemStyle = isReference(s)
      ? { color: referenceFill(shown), borderColor: shown, borderWidth: 1 }
      : { color: shown };
    return { itemStyle, emphasis: { itemStyle }, ...markPoint };
  }
  if (s.mark === "point")
    return {
      lineStyle: { width: 0, color: shown },
      itemStyle: { color: shown, borderColor: surface, borderWidth: POINT.stroke },
      emphasis: { scale: 1.3, itemStyle: { color: shown, borderColor: surface } },
      ...markPoint,
    };
  const solo = model.series.filter((item) => !isReference(item)).length === 1;
  return {
    lineStyle: { width: 1.5, color: shown, ...(isReference(s) && { type: "dashed" }) },
    itemStyle: { color: surface, borderColor: shown, borderWidth: POINT.stroke },
    ...(solo && !isReference(s) && { areaStyle: areaGradient(shown) }),
    emphasis: {
      scale: 1.35,
      // 显式指定线色，防止 ECharts 悬停时自动提亮颜色
      lineStyle: { color: shown },
      itemStyle: { color: shown, borderColor: surface, borderWidth: POINT.stroke },
    },
    ...markPoint,
  };
}

function tailStyle(color: string, paint: Paint): Option {
  const shown = paint.tone(color);
  return {
    lineStyle: { width: 1.5, color: shown, type: [4, 4], opacity: 0.55 },
    itemStyle: { color: paint.tone(SURFACE), borderColor: shown, borderWidth: 1, opacity: 0.7 },
  };
}

function paintOf(model: ChartModel, state: RenderState): Paint {
  return {
    state,
    grid: gridRect(model, state.scene),
    tone: (color) => themedColor(color, state.dark),
  };
}

/** Series in drawing order: a reference comes before the series it mirrors, so it sits left of it. */
function drawingOrder(model: ChartModel): number[] {
  return model.series.flatMap((s, i) =>
    isReference(s) ? [] : [...model.series.flatMap((r, j) => (r.pair === i ? [j] : [])), i],
  );
}

function valueAxis(model: ChartModel, index: number, paint: Paint, plot: Viewport): Option {
  const axis = model.axes[index]!;
  const inset = plotInset(model);
  const side = index === 0 ? "left" : "right";
  const offset = index === 0 ? inset.left : inset.right;
  const sample = model.series.find((s) => s.axis === index) ?? {};
  const text = paint.tone(axis.color ?? AXIS_TEXT);
  const dual = model.axes.length > 1;
  return {
    type: "value",
    ...(dual && { alignTicks: true }),
    splitNumber:
      plot.height > 0
        ? Math.min(MAX_TICKS, Math.max(2, Math.round(plot.height / TICK_SPACING)))
        : 4,
    ...(offset ? { offset } : {}),
    name: axis.title,
    nameLocation: "end",
    nameGap: 8,
    nameTextStyle: {
      align: side,
      color: text,
      fontSize: TICK_FONT,
      width:
        plot.width > 0 ? Math.floor(plot.width / (dual ? 2 : 1)) - 2 * CAPTION_PAD : CAPTION_WIDTH,
      overflow: "truncate",
      padding: side === "left" ? [0, 0, 0, CAPTION_PAD] : [0, CAPTION_PAD, 0, 0],
    },
    axisLabel: {
      hideOverlap: true,
      color: text,
      fontWeight: 400,
      fontSize: TICK_FONT,
      margin: 6,
      inside: true,
      align: side,
      verticalAlign: "bottom",
      verticalAlignMaxLabel: "top",
      padding: [4, 0, 4, 0],
      formatter: (value: number) => formatMeasureValue(value, sample),
    },
    axisLine: { show: false },
    axisTick: { show: false },
    splitLine:
      index === 0
        ? {
            show: true,
            showMinLine: false,
            showMaxLine: false,
            lineStyle: { color: paint.tone(CHART_CHROME.gridLine.light), type: [3, 3], width: 1 },
          }
        : { show: false },
  };
}

/** The complete ECharts option of a cartesian chart model at one size and theme. */
export function chartOption(model: ChartModel, state: RenderState): Option {
  const paint = paintOf(model, state);
  const plot = plotSize(model, state.scene, state.viewport);
  const bars = hasBars(model);
  const tail = tailStart(model);
  const immature = model.categories.map(({ label }) => model.censored?.includes(label));
  const crossed = model.axes.findIndex((_, i) => {
    const { low, high } = axisRange(model, i);
    return low < 0 && high > 0;
  });
  const shownLabel = (label: string) => (model.censored?.includes(label) ? `${label} *` : label);
  const dense = (count: number) => plot.width <= 0 || count <= plot.width / SYMBOL_SPACING;

  const series: Option[] = drawingOrder(model).map((i) => {
    const s = model.series[i]!;
    const base = {
      id: seriesId(i),
      name: s.name,
      z: seriesZ(i, isReference(s)),
      yAxisIndex: s.axis,
      ...seriesStyle(model, i, s.color, paint),
    };
    if (s.mark === "bar")
      return {
        ...base,
        type: "bar",
        data: s.values.map((value, j) =>
          immature[j] && !isReference(s) && value !== null
            ? { value, itemStyle: { opacity: 0.45 } }
            : value,
        ),
        barGap: "12%",
        barMaxWidth: 42,
        barCategoryGap: "40%",
      };
    if (s.mark === "point")
      return {
        ...base,
        type: "line",
        data: s.values,
        showSymbol: true,
        symbol: "diamond",
        symbolSize: 10,
      };
    return {
      ...base,
      type: "line",
      data: settledValues(s, tail),
      smooth: LINE_SMOOTHING,
      showSymbol: dense(s.values.length),
      symbol: "circle",
      symbolSize: isReference(s) ? 3 : POINT.size,
    };
  });
  // 衬底与未满期尾段追加在数据系列之后，各自按 id 寻址，不占用模型系列的位置。
  model.series.forEach((s, i) => {
    if (s.mark !== "line" || isReference(s)) return;
    series.push({
      id: haloId(i),
      type: "line",
      data: settledValues(s, tail),
      z: seriesZ(i, false) - 1,
      yAxisIndex: s.axis,
      silent: true,
      smooth: LINE_SMOOTHING,
      showSymbol: dense(s.values.length),
      symbol: "circle",
      symbolSize: POINT_HALO_SIZE,
      lineStyle: { width: 4, color: paint.tone(SURFACE) },
      itemStyle: { color: paint.tone(SURFACE) },
      emphasis: { disabled: true },
    });
    if (tail !== undefined)
      series.push({
        id: tailId(i),
        type: "line",
        // 从最后一个已满期的点接起，虚线与实线首尾相连；那个点由实线画。
        data: s.values.map((v, j) =>
          j >= tail ? v : j === tail - 1 && v !== null ? { value: v, symbol: "none" } : null,
        ),
        z: seriesZ(i, false),
        yAxisIndex: s.axis,
        silent: true,
        smooth: LINE_SMOOTHING,
        showSymbol: true,
        symbol: "circle",
        symbolSize: POINT.size,
        emphasis: { disabled: true },
        ...tailStyle(s.color, paint),
      });
  });

  return {
    textStyle: { fontFamily: FONT_FAMILY },
    animation: !state.reducedMotion,
    animationDuration: 0,
    animationDurationUpdate: 1,
    stateAnimation: { duration: 0 },
    // containLabel 须为 false，确保绘图区边距与 DOM 边框精确对齐。
    grid: { containLabel: false, ...paint.grid },
    // 启用 tooltip 但关闭 showContent，仅用于驱动 axisPointer 并通过 updateAxisPointer 向自定义读数浮层报出索引。
    tooltip: {
      show: true,
      showContent: false,
      trigger: "axis",
      triggerOn: "mousemove|click",
      axisPointer: bars
        ? { type: "shadow", shadowStyle: { color: paint.tone(CHART_CHROME.pointerBand.light) } }
        : {
            type: "line",
            lineStyle: {
              color: paint.tone(CHART_CHROME.pointerLine.light),
              type: [3, 3],
              width: 1,
            },
          },
    },
    xAxis: {
      type: "category",
      data: model.categories.map(({ label }) => label),
      ...(state.labelAction && { triggerEvent: true }),
      axisLabel: {
        hideOverlap: true,
        color: paint.tone(AXIS_TEXT),
        fontWeight: 400,
        fontSize: 12,
        margin: 6,
        ...labelLayout(
          model.categories.map(({ label }) => shownLabel(label)),
          plot.width,
        ),
        formatter: shownLabel,
      },
      axisLine:
        crossed >= 0
          ? {
              show: true,
              onZero: true,
              onZeroAxisIndex: crossed,
              lineStyle: { color: paint.tone(CHART_CHROME.zeroLine.light), width: 1 },
            }
          : { show: false },
      axisTick: { show: false },
      splitLine: bars
        ? { show: false }
        : {
            show: true,
            showMinLine: false,
            showMaxLine: false,
            lineStyle: { color: paint.tone(CHART_CHROME.gridEdge.light), type: [3, 3], width: 0.5 },
          },
    },
    yAxis: model.axes.map((_, i) => valueAxis(model, i, paint, plot)),
    series,
  };
}

/** Whether series `index` stays lit while `focused` is: itself, its reference or its current. */
export function inFocus(model: ChartModel, index: number, focused: number | null): boolean {
  if (focused === null || focused === index) return true;
  return model.series[index]?.pair === focused || model.series[focused]?.pair === index;
}

/** Style and layer changes that light `focused` and its paired reference; no data is resent. */
export function focusPatch(
  model: ChartModel,
  focused: number | null,
  state: RenderState,
): { series: Option[] } {
  const paint = paintOf(model, state);
  const tail = tailStart(model);
  return {
    series: model.series.flatMap((s, i) => {
      const active = inFocus(model, i, focused);
      const color = active ? s.color : BLURRED;
      const z = focused !== null && active ? FOCUSED_Z + i : seriesZ(i, isReference(s));
      const patches: Option[] = [{ id: seriesId(i), z, ...seriesStyle(model, i, color, paint) }];
      if (s.mark !== "line" || isReference(s)) return patches;
      const opacity = active ? 1 : 0;
      patches.push({
        id: haloId(i),
        z: z - 1,
        lineStyle: { width: 4, color: paint.tone(SURFACE), opacity },
        itemStyle: { color: paint.tone(SURFACE), opacity },
      });
      if (tail !== undefined) patches.push({ id: tailId(i), z, ...tailStyle(color, paint) });
      return patches;
    }),
  };
}

/** A pinned readout holds the axis pointer still; nothing else of the chart changes. */
export function pinPatch(pinned: boolean): Option {
  return { tooltip: { triggerOn: pinned ? "none" : "mousemove|click" } };
}
