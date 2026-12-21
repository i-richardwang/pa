import { BLURRED, PLOT_PADDING, themedColor } from "../chart_config.ts";
import type { ChartModel, ChartSeries } from "../components/ViewModels.ts";
import { CHART_CHROME, FONT_FAMILY } from "../design_tokens.ts";
import type { ViewScene } from "../scene.ts";
import { parseHex } from "./color.ts";
import { formatMeasureValue } from "./format.ts";

type Option = Record<string, unknown>;

export type Viewport = { width: number; height: number };
export type RenderState = { dark: boolean; scene: ViewScene; viewport: Viewport };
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
const AXIS_CAPTION = 22;
const TICK_FONT = 11;
const TICK_CHAR = 6.5;
const TICK_PAD = 10;
const MIN_GUTTER = 24;
const LOCK = { width: 9, height: 11, lift: 9 } as const;
const LOCK_PATH =
  "path://M6 7V5a4 4 0 1 1 8 0v2h1a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h1zm2 0h4V5a2 2 0 1 0-4 0v2z";

const isReference = (s: ChartSeries) => s.pair !== undefined;
const hasBars = (model: ChartModel) => model.series.some((s) => s.mark === "bar");

function niceCeil(value: number): number {
  if (value <= 0) return 0;
  const unit = 10 ** Math.floor(Math.log10(value));
  const lead = value / unit;
  return (lead <= 1 ? 1 : lead <= 2 ? 2 : lead <= 5 ? 5 : 10) * unit;
}

/** Width the tick labels of one value axis need, from the widest label its range can produce. */
function axisGutter(model: ChartModel, axis: number): number {
  const on = model.series.filter((s) => s.axis === axis);
  const values = on.flatMap((s) => s.values).filter((v) => v !== null);
  const bounds = [Math.max(0, ...values), Math.min(0, ...values)];
  const widest = Math.max(
    ...bounds.map(
      (v) => [...formatMeasureValue(Math.sign(v) * niceCeil(Math.abs(v)), on[0] ?? {})].length,
    ),
  );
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

/** Index of the last settled category when every immature one comes after it, else `-1`. */
function settledEnd({ categories, censored }: ChartModel): number {
  if (!censored?.length) return -1;
  const last = categories.findLastIndex((label) => !censored.includes(label));
  const tail = categories.length - 1 - last;
  return last >= 0 && tail === censored.length ? last : -1;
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
  const marks: Option[] = (s.suppressed ?? []).flatMap((hidden, j) =>
    hidden
      ? [
          {
            name: "protected",
            coord: [j, 0],
            ...(floor !== undefined && { y: floor }),
            symbol: LOCK_PATH,
            symbolSize: [LOCK.width, LOCK.height],
            itemStyle: { color: paint.tone(AXIS_TEXT), borderWidth: 0 },
          },
        ]
      : [],
  );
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
  if (s.mark === "bar")
    return { itemStyle: { color: shown }, emphasis: { itemStyle: { color: shown } }, ...markPoint };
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
  return {
    type: "value",
    splitNumber:
      plot.height > 0 ? Math.min(10, Math.max(2, Math.round(plot.height / TICK_SPACING))) : 4,
    ...(offset ? { offset } : {}),
    name: axis.title,
    nameLocation: "end",
    nameGap: 8,
    nameTextStyle: {
      align: side,
      color: text,
      fontSize: TICK_FONT,
      width: 160,
      overflow: "truncate",
      padding: side === "left" ? [0, 0, 0, 6] : [0, 6, 0, 0],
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
  const settled = settledEnd(model);
  const censored = new Set(model.censored?.map((label) => model.categories.indexOf(label)));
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
          censored.has(j) && value !== null ? { value, itemStyle: { opacity: 0.45 } } : value,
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
      data: settled < 0 ? s.values : s.values.map((v, j) => (j > settled ? null : v)),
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
      data: s.values,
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
    if (settled >= 0)
      series.push({
        id: tailId(i),
        type: "line",
        data: s.values.map((v, j) => (j >= settled ? v : null)),
        z: seriesZ(i, false),
        yAxisIndex: s.axis,
        silent: true,
        smooth: LINE_SMOOTHING,
        showSymbol: true,
        symbol: "emptyCircle",
        symbolSize: POINT.size,
        emphasis: { disabled: true },
        ...tailStyle(s.color, paint),
      });
  });

  return {
    textStyle: { fontFamily: FONT_FAMILY },
    animation:
      !(typeof matchMedia === "function") ||
      !matchMedia("(prefers-reduced-motion: reduce)").matches,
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
      data: model.categories,
      axisLabel: {
        hideOverlap: true,
        color: paint.tone(AXIS_TEXT),
        fontWeight: 400,
        fontSize: 12,
        margin: 6,
        formatter: (label: string) => (model.censored?.includes(label) ? `${label} *` : label),
      },
      axisLine: { show: false },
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
  const settled = settledEnd(model);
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
      if (settled >= 0) patches.push({ id: tailId(i), z, ...tailStyle(color, paint) });
      return patches;
    }),
  };
}

/** A pinned readout holds the axis pointer still; nothing else of the chart changes. */
export function pinPatch(pinned: boolean): Option {
  return { tooltip: { triggerOn: pinned ? "none" : "mousemove|click" } };
}
