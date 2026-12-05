import { CHART_CHROME, CHART_SERIES, FONT_FAMILY } from "./design_tokens.ts";
import { DIVERGING_PALETTES, shadingStops } from "./compiler/table_shading.ts";
import { formatSeriesValue, toNumber } from "./compiler/format.ts";
import type { ViewScene } from "./scene.ts";
import type {
  ChartLegendItem,
  ChartModel,
  ChartRow,
  ChartSourceRow,
  ColumnFormat,
  SeriesDef,
  SeriesDisplay,
  ViewChart,
} from "./components/ViewModels.ts";

export { CHART_CHROME, DIVERGING_PALETTES, FONT_FAMILY, shadingStops };
export type { ViewScene };

// MCP tool result _meta 键名须带命名空间前缀。
export const PRESENTATION_META_KEY = "ai.pa/presentation";

export const MOTION = {
  animation: true,
  animationDuration: 0,
  animationDurationUpdate: 1,
  stateAnimation: { duration: 0 },
} as const;

export const SERIES_COLORS: readonly string[] = CHART_SERIES.map((pair) => pair.light);

const GRID_LINE = CHART_CHROME.gridLine.light;
const GRID_EDGE = CHART_CHROME.gridEdge.light;
const AXIS_TEXT = CHART_CHROME.axisText.light;
const LABEL_CHIP = CHART_CHROME.labelChip.light;
const CHART_SURFACE = CHART_CHROME.surface.light;
const POINTER_BAND = CHART_CHROME.pointerBand.light;
const POINTER_LINE = CHART_CHROME.pointerLine.light;
const BLURRED = CHART_CHROME.blurred.light;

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
  page: { left: 0, right: 0, top: 0, bottom: 30 },
};

// 绘图区圆角边框由外层 DOM（PlotSlab）绘制，不由 ECharts grid 绘制（grid 不支持圆角）。
export const PLOT_FRAME: Record<ViewScene, boolean> = {
  card: true,
  tile: false,
  page: true,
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
  return `flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 pt-3 pb-2${touch} ${sceneInsetClass(scene)}`;
}

export function chartMarkerClass(variant: "row" | "lead" = "row"): string {
  const drop =
    variant === "lead"
      ? "translate-y-[7px] pointer-coarse:translate-y-[4.5px]"
      : "translate-y-[4.5px] pointer-coarse:translate-y-[3px]";
  return `${drop} size-2 shrink-0 self-start rounded-full pointer-coarse:size-3`;
}

export const CHART_HEIGHT = { cartesian: 300, pie: 320 } as const;

export const RANK_ROW = {
  height: 44,
  bar: 26,
  radius: 3,
  labelColumn: 160,
  valueColumn: 72,
  shareColumn: 56,
} as const;

export const PIE_DONUT = {
  radius: ["48%", "80%"] as const,
  center: ["50%", "50%"] as const,
  borderWidth: 2,
  totalFontSize: 22,
  totalFontWeight: 600,
  labelFontSize: 14,
  totalLabel: "总计",
} as const;

export const LABEL_COLUMN = { max: 160, gap: 8 } as const;

export function labelColumnWidth(labels: string[]): number {
  const width = (text: string) =>
    [...text].reduce((sum, ch) => sum + (/[⺀-￯]/.test(ch) ? 12 : 6.6), 0);
  const widest = labels.reduce((max, label) => Math.max(max, width(label)), 0);
  return Math.ceil(Math.min(widest, LABEL_COLUMN.max));
}

export function barChartHeight(categories: number, seriesCount: number): number {
  const rowHeight = seriesCount > 1 ? seriesCount * 20 + 16 : 32;
  return categories * rowHeight + (seriesCount > 1 ? 72 : 40);
}

export function seriesColorAt(index: number): string {
  return SERIES_COLORS[index % SERIES_COLORS.length];
}

export const axisLabelStyle = {
  color: AXIS_TEXT,
  fontWeight: 400,
  fontSize: 12,
  margin: 6,
} as const;

export function insideValueLabel(side: "left" | "right" = "left") {
  return {
    ...axisLabelStyle,
    fontSize: 11,
    inside: true,
    align: side,
    verticalAlign: "bottom",
    verticalAlignMaxLabel: "top",
    padding: [4, 0, 4, 0],
  } as const;
}

export const axisLineStyle = { show: false } as const;
export const axisTickStyle = { show: false } as const;

export const gridSplit = {
  show: true,
  showMinLine: false,
  showMaxLine: false,
  lineStyle: { color: GRID_LINE, type: [3, 3], width: 1 },
} as const;

export const gridSplitEdge = {
  show: true,
  showMinLine: false,
  showMaxLine: false,
  lineStyle: { color: GRID_EDGE, type: [3, 3], width: 0.5 },
} as const;

export const noSplit = { show: false } as const;

export const VALUE_SPLIT = 4;

// 值标签顶部留白（px）：间距 6 + 标签高 18 + 描边与顶点缓冲 6。
export const VALUE_LABEL_HEADROOM = 30;
export const VALUE_LABEL_GAP = 6;

// 估算值标签宽度（px），供渲染层密度控制与横向条形图右侧留白共用。
export function valueLabelPillWidth(text: string): number {
  const width = [...text].reduce((sum, ch) => {
    if (/\d/.test(ch)) return sum + 8;
    if (ch === ",") return sum + 4;
    if (ch === ".") return sum + 4;
    if (ch === "%") return sum + 10;
    if (ch === "-") return sum + 6;
    if (/[⺀-￯]/.test(ch)) return sum + 14;
    return sum + 8;
  }, 0);
  return Math.max(width + 10, 20);
}

export const SERIES_Z = { focused: 1000 } as const;
export const seriesZ = (index: number) => 2 * index + 2;
export const haloZ = (index: number) => 2 * index + 1;

// 不使用 ECharts 内置 focus/blur 状态，图例与系列统一通过此函数计算失焦色。
export function focusedColor(color: string, index: number, focused: number | null): string {
  return focused === null || focused === index ? color : BLURRED;
}

const STYLE_KEYS = ["lineStyle", "itemStyle", "areaStyle", "emphasis", "markPoint"] as const;

function recolor<T>(node: T, from: string, to: string): T {
  if (typeof node === "string") return (node === from ? to : node) as T;
  if (Array.isArray(node)) return node.map((v) => recolor(v, from, to)) as T;
  if (node && typeof node === "object") {
    return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, recolor(v, from, to)])) as T;
  }
  return node;
}

function valueLabelShown(
  label: { show?: boolean },
  index: number,
  focused: number | null,
): boolean {
  return focused === null ? label.show === true : focused === index;
}

// 焦点切换仅下发样式与层级补丁（不传 data），依赖系列样式中以字面量写入 item.color 供精确替换。
export function focusPatch(
  chart: ViewChart,
  focused: number | null,
): { series?: Record<string, unknown>[]; color?: string[] } {
  const items = chart.model.legend;
  if (chart.model.pointer === "item") {
    return {
      color: items.map((item, i) => focusedColor(item.color, i, focused)),
    };
  }
  const series = (Array.isArray(chart.option.series) ? chart.option.series : []) as Record<
    string,
    unknown
  >[];
  return {
    series: items.map((item, i) => {
      const shown = focusedColor(item.color, i, focused);
      const source = series[i] ?? {};
      const styles = Object.fromEntries(
        STYLE_KEYS.filter((key) => key in source).map((key) => [
          key,
          recolor(source[key], item.color, shown),
        ]),
      );
      const label = source.label as { show?: boolean } | undefined;
      return {
        ...styles,
        z: i === focused ? SERIES_Z.focused : seriesZ(i),
        ...(label ? { label: { show: valueLabelShown(label, i, focused) } } : {}),
      };
    }),
  };
}

// 折线描边底衬须追加在真实系列之后，保持 option.series 前段与 model.legend 索引一一对应。
export function lineHalo(values: (number | null)[], index: number) {
  return {
    type: "line",
    data: values,
    z: haloZ(index),
    silent: true,
    showSymbol: false,
    lineStyle: { width: 4, color: CHART_SURFACE },
    emphasis: { disabled: true },
  };
}

// markPoint 须显式设置 itemStyle.color：焦点补丁只更新样式段，不重写系列级 color。
export function latestMarkPoint(
  values: (number | null)[],
  latest: number | undefined,
  color: string,
) {
  const value = latest === undefined ? null : values[latest];
  if (value === null || value === undefined) return {};
  return {
    markPoint: {
      silent: true,
      symbol: "circle",
      symbolSize: 8,
      label: { show: false },
      emphasis: { label: { show: false } },
      itemStyle: { color, borderColor: CHART_SURFACE, borderWidth: 1 },
      data: [{ coord: [latest, value] }],
    },
  };
}

// 渲染端会按容器实际宽度动态切换 showSymbol（为 false 时 ECharts 仅在悬停处显示数据点）。
export function lineSeriesPreferences(color: string, multi: boolean) {
  return {
    color,
    showSymbol: true,
    symbol: "circle",
    symbolSize: 6,
    lineStyle: { width: 1.5, color },
    itemStyle: { color: CHART_SURFACE, borderColor: color, borderWidth: 1.5 },
    ...(multi ? {} : { areaStyle: { color } }),
    emphasis: {
      scale: 1.35,
      // 显式指定线色，防止 ECharts 悬停时自动提亮颜色
      lineStyle: { color },
      itemStyle: { color, borderColor: CHART_SURFACE, borderWidth: 1 },
    },
  };
}

export function barSeriesPreferences(color: string) {
  return {
    color,
    itemStyle: { color },
    barGap: 0,
    barCategoryGap: "40%",
    emphasis: { itemStyle: { color } },
  };
}

// 启用 tooltip 但关闭 showContent，仅用于驱动 axisPointer 并通过 updateAxisPointer 向自定义读数浮层报出索引。
export function pointerOption(hasBar: boolean) {
  return {
    show: true,
    showContent: false,
    trigger: "axis",
    axisPointer: hasBar
      ? { type: "shadow", shadowStyle: { color: POINTER_BAND } }
      : {
          type: "line",
          lineStyle: { color: POINTER_LINE, type: "dashed", width: 1 },
        },
  };
}

// 所有真实系列均须输出完整 label 样式，焦点切换时仅通过 label.show 控制显隐。
export function valueLabel(show: boolean, color: string, position: "inside" | "top" | "right") {
  return {
    show,
    position,
    distance: VALUE_LABEL_GAP,
    color,
    fontSize: 14,
    lineHeight: 14,
    padding: [2, 5],
    backgroundColor: LABEL_CHIP,
    borderColor: CHART_SURFACE,
    borderWidth: 1,
    borderRadius: 4,
  };
}

export function valueAxisOption(side: "left" | "right", first: boolean) {
  return {
    type: "value",
    splitNumber: VALUE_SPLIT,
    axisLabel: insideValueLabel(side),
    axisLine: axisLineStyle,
    axisTick: axisTickStyle,
    splitLine: first ? gridSplit : noSplit,
  };
}

export const OPTION_BASE = {
  textStyle: { fontFamily: FONT_FAMILY },
  ...MOTION,
} as const;

// containLabel 须为 false，确保绘图区边距由渲染端按 PLOT_PADDING 与 plot_gutter/plot_inset 精确对齐 DOM 边框。
export const GRID = { containLabel: false } as const;

type Mark = "line" | "bar";

type ResolvedSeries = SeriesDef & {
  mark: Mark;
  color: string;
  values: (number | null)[];
  comparisonValues?: (number | null)[];
};

function cellNumber(value: string | number | null | undefined): number | null {
  return value === undefined ? null : toNumber(value);
}

function defaultMarkOf(series: SeriesDef[], single: Mark) {
  const dual = series.some((s) => s.axis === 1);
  return (s: SeriesDef): Mark => (dual ? (s.axis === 1 ? "line" : "bar") : single);
}

function resolveSeries(
  series: SeriesDef[],
  rows: ChartRow[],
  display: Record<string, SeriesDisplay> | undefined,
  defaultMark: (s: SeriesDef) => Mark,
): ResolvedSeries[] {
  return series.map((s, i) => {
    const intent = (s.column && display?.[s.column]) || {};
    const comparisonKey = s.comparison?.key;
    return {
      ...s,
      mark: intent.type ?? defaultMark(s),
      color: intent.color ?? seriesColorAt(i),
      values: rows.map((row) => cellNumber(row[s.key])),
      ...(comparisonKey
        ? { comparisonValues: rows.map((row) => cellNumber(row[comparisonKey])) }
        : {}),
    };
  });
}

function valueAxes(series: ResolvedSeries[]) {
  const count = Math.max(1, ...series.map((s) => s.axis + 1));
  const axes = Array.from({ length: count }, (_, axis) => {
    const on = series.filter((s) => s.axis === axis);
    const declared = on.flatMap((s) => (s.decimals === undefined ? [] : [s.decimals]));
    return {
      format: on[0]?.format ?? null,
      decimals: declared.length ? Math.max(...declared) : null,
    };
  });
  return {
    formats: axes.map((a) => a.format),
    decimals: axes.map((a) => a.decimals),
  };
}

function axisDecimals(key: "x" | "y", values: (number | null)[]) {
  return values.some((v) => v !== null) ? { axis_decimals: { [key]: values } } : {};
}

function legendOf(series: ResolvedSeries[]): ChartLegendItem[] {
  return series.map((s) => ({
    name: s.name,
    color: s.color,
    format: s.format,
    ...(s.decimals === undefined ? {} : { decimals: s.decimals }),
    values: s.values,
    axis: s.axis,
    ...(s.comparison && s.comparisonValues
      ? {
          comparison: {
            values: s.comparisonValues,
            format: s.comparison.format,
            ...(s.comparison.decimals === undefined ? {} : { decimals: s.comparison.decimals }),
          },
        }
      : {}),
  }));
}

function recordPoints(rows: ChartRow[], sourceRows: ChartSourceRow[], series: SeriesDef[]) {
  return {
    points: series.map((item) =>
      rows.map((_, rowIndex) => {
        const source = sourceRows[rowIndex];
        const value = source?.series?.[item.key] ?? source?.row;
        return typeof value === "number" && item.column
          ? { row: value, column: item.column }
          : null;
      }),
    ),
  };
}

function valueLabelSpan(series: ResolvedSeries[]): number {
  let widest = 0;
  for (const s of series) {
    for (const value of s.values) {
      if (value === null) continue;
      widest = Math.max(
        widest,
        valueLabelPillWidth(formatSeriesValue(value, s.format, s.decimals)),
      );
    }
  }
  return widest === 0 ? 0 : widest + VALUE_LABEL_GAP + 2;
}

type SeriesContext = {
  multi: boolean;
  orientation: "vertical" | "horizontal";
  latest?: number;
  stacked?: boolean;
  valueLabels?: "main" | "all";
};

function seriesOption(s: ResolvedSeries, index: number, ctx: SeriesContext) {
  const label =
    ctx.valueLabels === undefined
      ? {}
      : {
          label: valueLabel(
            ctx.valueLabels === "all" || index === 0,
            s.color,
            ctx.stacked ? "inside" : ctx.orientation === "horizontal" ? "right" : "top",
          ),
        };
  return {
    name: s.name,
    type: s.mark,
    data: s.values,
    z: seriesZ(index),
    ...(ctx.orientation === "vertical" ? { yAxisIndex: s.axis } : {}),
    ...(s.mark === "bar"
      ? {
          ...barSeriesPreferences(s.color),
          ...(ctx.stacked ? { stack: "total" } : {}),
        }
      : {
          ...lineSeriesPreferences(s.color, ctx.multi),
          ...latestMarkPoint(s.values, ctx.latest, s.color),
        }),
    ...label,
  };
}

function seriesWithHalo(series: ResolvedSeries[], ctx: SeriesContext) {
  return [
    ...series.map((s, i) => seriesOption(s, i, ctx)),
    ...series.flatMap((s, i) => (s.mark === "line" ? [lineHalo(s.values, i)] : [])),
  ];
}

function valueLabelInset(series: ResolvedSeries[], ctx: SeriesContext) {
  if (ctx.valueLabels === undefined || ctx.stacked) return {};
  return ctx.orientation === "horizontal"
    ? { plot_inset: { right: valueLabelSpan(series) } }
    : { plot_inset: { top: VALUE_LABEL_HEADROOM } };
}

function lastIndexWhere(length: number, test: (index: number) => boolean): number {
  for (let i = length - 1; i >= 0; i--) if (test(i)) return i;
  return -1;
}

export type CartesianChartInput<Form extends "line" | "bar" = "line" | "bar"> = {
  form: Form;
  categories: string[];
  rows: ChartRow[];
  sourceRows?: ChartSourceRow[];
  series: SeriesDef[];
  display?: Record<string, SeriesDisplay>;
  valueLabels?: "main" | "all";
  share?: { title: string; values: (number | null)[] };
  /** 仅时间趋势折线标记最新完整时间桶的实心点。 */
  markLatest?: boolean;
};

export function buildCartesianChart(input: CartesianChartInput<"line">): ViewChart<"line">;
export function buildCartesianChart(input: CartesianChartInput<"bar">): ViewChart<"bar">;
export function buildCartesianChart(input: CartesianChartInput): ViewChart<"line" | "bar">;
export function buildCartesianChart(input: CartesianChartInput): ViewChart<"line" | "bar"> {
  const series = resolveSeries(
    input.series,
    input.rows,
    input.display,
    defaultMarkOf(input.series, input.form),
  );
  // 最新点取所有系列均有值的最后一个时间桶，避免当月未结账时存量有数而流量为空导致截面残缺。
  const latestIndex = input.markLatest
    ? lastIndexWhere(input.rows.length, (i) => series.every((s) => s.values[i] !== null))
    : -1;
  const latest =
    latestIndex >= 0 ? { index: latestIndex, label: input.categories[latestIndex] } : undefined;
  const ctx: SeriesContext = {
    multi: series.length > 1,
    orientation: "vertical",
    latest: latest?.index,
    valueLabels: input.valueLabels,
  };
  const axes = valueAxes(series);
  const hasBar = series.some((s) => s.mark === "bar");
  const base = {
    height: CHART_HEIGHT.cartesian,
    ...valueLabelInset(series, ctx),
    option: {
      ...OPTION_BASE,
      grid: GRID,
      tooltip: pointerOption(hasBar),
      xAxis: {
        type: "category",
        data: input.categories,
        axisLabel: axisLabelStyle,
        axisLine: axisLineStyle,
        axisTick: axisTickStyle,
        splitLine: hasBar ? noSplit : gridSplitEdge,
      },
      yAxis: axes.formats.map((_, i) => valueAxisOption(i === 0 ? "left" : "right", i === 0)),
      series: seriesWithHalo(series, ctx),
    },
    model: {
      categories: input.categories,
      legend: legendOf(series),
      axes: { y: axes.formats },
      ...axisDecimals("y", axes.decimals),
      ...(input.share ? { share: input.share } : {}),
      ...(latest ? { latest } : {}),
      pointer: "axis" as const,
      ...(input.sourceRows
        ? { records: recordPoints(input.rows, input.sourceRows, input.series) }
        : {}),
    },
  };
  return input.form === "line" ? { ...base, form: "line" } : { ...base, form: "bar" };
}

export type HorizontalBarChartInput = {
  categories: string[];
  rows: ChartRow[];
  sourceRows?: ChartSourceRow[];
  series: SeriesDef[];
  format: ColumnFormat;
  stacked?: boolean;
  display?: Record<string, SeriesDisplay>;
  valueLabels?: "main" | "all";
  share?: { title: string; values: (number | null)[] };
};

export function buildHorizontalBarChart(input: HorizontalBarChartInput): ViewChart<"bar"> {
  const series = resolveSeries(
    input.series,
    input.rows,
    input.display,
    defaultMarkOf(input.series, "bar"),
  );
  const declared = series.flatMap((s) => (s.decimals === undefined ? [] : [s.decimals]));
  const model: ChartModel = {
    categories: input.categories,
    legend: legendOf(series),
    axes: { x: [input.format] },
    ...axisDecimals("x", [declared.length ? Math.max(...declared) : null]),
    ...(input.share ? { share: input.share } : {}),
    pointer: "axis",
    ...(input.sourceRows
      ? { records: recordPoints(input.rows, input.sourceRows, input.series) }
      : {}),
  };
  if (series.length === 1 && !input.stacked) {
    return {
      form: "bar",
      height: input.categories.length * RANK_ROW.height,
      layout: "rank",
      option: {},
      model,
    };
  }
  const ctx: SeriesContext = {
    multi: series.length > 1,
    orientation: "horizontal",
    stacked: input.stacked,
    valueLabels: input.valueLabels,
  };
  const gutter = { left: labelColumnWidth(input.categories) + LABEL_COLUMN.gap };
  return {
    form: "bar",
    height: barChartHeight(input.categories.length, input.stacked ? 1 : series.length) + 24,
    plot_gutter: gutter,
    ...valueLabelInset(series, ctx),
    option: {
      ...OPTION_BASE,
      grid: GRID,
      tooltip: pointerOption(true),
      xAxis: {
        type: "value",
        splitNumber: VALUE_SPLIT,
        axisLabel: axisLabelStyle,
        axisLine: axisLineStyle,
        axisTick: axisTickStyle,
        splitLine: gridSplit,
      },
      yAxis: {
        type: "category",
        data: input.categories,
        inverse: true,
        axisLabel: {
          ...axisLabelStyle,
          width: gutter.left - LABEL_COLUMN.gap,
          overflow: "truncate",
        },
        axisLine: axisLineStyle,
        axisTick: axisTickStyle,
        splitLine: noSplit,
      },
      series: seriesWithHalo(series, ctx),
    },
    model,
  };
}

export type PieChartInput = {
  seriesName: string;
  column?: string;
  format: ColumnFormat;
  decimals?: number;
  total: number;
  rows: { label: string; value: number | null; share: number | null }[];
  sourceRows?: ChartSourceRow[];
};

export function buildPieChart(input: PieChartInput): ViewChart<"pie"> {
  const legend: ChartLegendItem[] = input.rows.map((r, i) => ({
    name: r.label,
    color: seriesColorAt(i),
    format: input.format,
    ...(input.decimals === undefined ? {} : { decimals: input.decimals }),
    values: [r.value],
    axis: 0 as const,
    share: r.share,
  }));
  return {
    form: "pie",
    height: CHART_HEIGHT.pie,
    option: {
      ...OPTION_BASE,
      color: legend.map((item) => item.color),
      tooltip: { show: false },
      series: [
        {
          name: input.seriesName,
          type: "pie",
          radius: [...PIE_DONUT.radius],
          center: [...PIE_DONUT.center],
          label: { show: false },
          labelLine: { show: false },
          itemStyle: { borderColor: CHART_SURFACE, borderWidth: PIE_DONUT.borderWidth },
          emphasis: { disabled: true },
          data: input.rows.map((r) => ({ name: r.label, value: r.value })),
        },
      ],
    },
    model: {
      categories: [input.seriesName],
      legend,
      axes: {},
      total: {
        value: input.total,
        format: input.format,
        ...(input.decimals === undefined ? {} : { decimals: input.decimals }),
      },
      pointer: "item",
      ...(input.sourceRows && input.column
        ? {
            records: {
              points: input.rows.map((_, rowIndex) => {
                const source = input.sourceRows?.[rowIndex]?.row;
                return [source === undefined ? null : { row: source, column: input.column! }];
              }),
            },
          }
        : {}),
    },
  };
}
