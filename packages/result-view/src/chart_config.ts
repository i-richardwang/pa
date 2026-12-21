import { CHART_CHROME, CHART_SERIES, FONT_FAMILY } from "./design_tokens.ts";

import type { ViewScene } from "./scene.ts";
import type {
  ChartLegendItem,
  ChartRow,
  ChartSourceRow,
  SeriesDef,
  ViewChart,
} from "./components/ViewModels.ts";

export { CHART_CHROME };

const MOTION = {
  animation: true,
  animationDuration: 0,
  animationDurationUpdate: 1,
  stateAnimation: { duration: 0 },
} as const;

export const SERIES_COLORS: readonly string[] = CHART_SERIES.map((pair) => pair.light);

const GRID_LINE = CHART_CHROME.gridLine.light;
const GRID_EDGE = CHART_CHROME.gridEdge.light;
const AXIS_TEXT = CHART_CHROME.axisText.light;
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
  return `flex shrink-0 flex-wrap items-center gap-x-1.5 pt-3 pb-4${touch} ${sceneInsetClass(scene)}`;
}

export function chartMarkerClass(variant: "row" | "lead" = "row"): string {
  const drop =
    variant === "lead"
      ? "translate-y-[7px] pointer-coarse:translate-y-[4.5px]"
      : "translate-y-[4.5px] pointer-coarse:translate-y-[3px]";
  return `${drop} size-2 shrink-0 self-start rounded-full pointer-coarse:size-3`;
}

export const RANK_ROW = { bar: 14, radius: 3 } as const;
export function seriesColorAt(index: number): string {
  return SERIES_COLORS[index % SERIES_COLORS.length];
}

const axisLabelStyle = {
  hideOverlap: true,
  color: AXIS_TEXT,
  fontWeight: 400,
  fontSize: 12,
  margin: 6,
} as const;

function insideValueLabel(side: "left" | "right" = "left") {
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

const axisLineStyle = { show: false } as const;
const axisTickStyle = { show: false } as const;

const gridSplit = {
  show: true,
  showMinLine: false,
  showMaxLine: false,
  lineStyle: { color: GRID_LINE, type: [3, 3], width: 1 },
} as const;

const gridSplitEdge = {
  show: true,
  showMinLine: false,
  showMaxLine: false,
  lineStyle: { color: GRID_EDGE, type: [3, 3], width: 0.5 },
} as const;

const noSplit = { show: false } as const;

const VALUE_SPLIT = 4;

// 纵向柱图在绘图框内为数值轴标签留出的列宽：柱子从这一列之后开始，轴线与标签回到框边。
const BAR_TICK_GUTTER = 32;

// 每条系列占两层（衬底在下）；对照期系列整体压在主系列之下，聚焦系列置顶。
const MAX_SERIES = 60;
const FOCUSED_SERIES_Z = 1000;
const PRIMARY_SERIES_Z = 2 * MAX_SERIES + 2;
const seriesZ = (index: number, baseline = false) =>
  2 * index + 2 + (baseline ? 0 : PRIMARY_SERIES_Z);

// ECharts 默认平滑把控制点钳制在相邻两点的包围盒内，曲线不会越过数据极值；系数 1/3 时切线长度与单调三次插值一致。
const LINE_SMOOTHING = 1 / 3;
const POINT = { size: 6, stroke: 1.5 } as const;
// 衬底圆点比数据点大一圈，在线条交叠处留出与绘图面同色的描边环。
const POINT_HALO_SIZE = POINT.size + 3 * POINT.stroke;
export const haloId = (index: number) => `halo:${index}`;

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

// 焦点切换仅下发样式与层级补丁（不传 data），依赖系列样式中以字面量写入 item.color 供精确替换。
export function focusPatch(
  chart: ViewChart,
  focused: number | null,
): { series: Record<string, unknown>[] } {
  const items = chart.model.legend;
  const series = (Array.isArray(chart.option.series) ? chart.option.series : []) as Record<
    string,
    unknown
  >[];
  const patches: Record<string, unknown>[] = series.map(() => ({}));
  items.forEach((item, i) => {
    const active = focused === null || focused === i;
    const shown = active ? item.color : BLURRED;
    const source = series[i] ?? {};
    const styles = Object.fromEntries(
      STYLE_KEYS.filter((key) => key in source).map((key) => [
        key,
        recolor(source[key], item.color, shown),
      ]),
    );
    const z = focused === i ? FOCUSED_SERIES_Z : (source.z as number);
    patches[i] = {
      ...styles,
      z,
    };
    const haloIndex = series.findIndex((candidate) => candidate.id === haloId(i));
    const halo = series[haloIndex];
    if (halo) {
      const opacity = active ? 1 : 0;
      patches[haloIndex] = {
        z: z - 1,
        lineStyle: { ...(halo.lineStyle as object), opacity },
        itemStyle: { ...(halo.itemStyle as object), opacity },
      };
    }
  });
  return { series: patches };
}

// 折线描边底衬须追加在真实系列之后，保持 option.series 前段与 model.legend 索引一一对应。
function lineHalo(values: (number | null)[], index: number, axis: number, z: number) {
  return {
    id: haloId(index),
    type: "line",
    data: values,
    z: z - 1,
    yAxisIndex: axis,
    silent: true,
    smooth: LINE_SMOOTHING,
    showSymbol: true,
    symbol: "circle",
    symbolSize: POINT_HALO_SIZE,
    lineStyle: { width: 4, color: CHART_SURFACE },
    itemStyle: { color: CHART_SURFACE },
    emphasis: { disabled: true },
  };
}

// markPoint 须显式设置 itemStyle.color：焦点补丁只更新样式段，不重写系列级 color。
function latestMarkPoint(values: (number | null)[], latest: number | undefined, color: string) {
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
function lineSeriesPreferences(color: string, area: boolean) {
  return {
    color,
    smooth: LINE_SMOOTHING,
    showSymbol: true,
    symbol: "circle",
    symbolSize: POINT.size,
    lineStyle: { width: 1.5, color },
    itemStyle: { color: CHART_SURFACE, borderColor: color, borderWidth: POINT.stroke },
    ...(area ? { areaStyle: { color } } : {}),
    emphasis: {
      scale: 1.35,
      // 显式指定线色，防止 ECharts 悬停时自动提亮颜色
      lineStyle: { color },
      itemStyle: { color, borderColor: CHART_SURFACE, borderWidth: POINT.stroke },
    },
  };
}

function barSeriesPreferences(color: string) {
  return {
    color,
    itemStyle: { color },

    barCategoryGap: "40%",
    emphasis: { itemStyle: { color } },
  };
}

// 启用 tooltip 但关闭 showContent，仅用于驱动 axisPointer 并通过 updateAxisPointer 向自定义读数浮层报出索引。
function pointerOption(hasBar: boolean) {
  return {
    show: true,
    showContent: false,
    trigger: "axis",
    axisPointer: hasBar
      ? { type: "shadow", shadowStyle: { color: POINTER_BAND } }
      : {
          type: "line",
          lineStyle: { color: POINTER_LINE, type: [3, 3], width: 1 },
        },
  };
}

function valueAxisOption(side: "left" | "right", first: boolean, offset: number) {
  return {
    type: "value",
    splitNumber: VALUE_SPLIT,
    ...(offset ? { offset } : {}),
    axisLabel: insideValueLabel(side),
    axisLine: axisLineStyle,
    axisTick: axisTickStyle,
    splitLine: first ? gridSplit : noSplit,
  };
}

const OPTION_BASE = {
  textStyle: { fontFamily: FONT_FAMILY },
  ...MOTION,
} as const;

// containLabel 须为 false，确保绘图区边距由渲染端按 PLOT_PADDING 与 plot_inset 精确对齐 DOM 边框。
const GRID = { containLabel: false } as const;

type Mark = "line" | "bar";

type ResolvedSeries = SeriesDef & {
  mark: Mark;
  color: string;
  values: (number | null)[];
};
function resolveSeries(series: SeriesDef[], rows: ChartRow[], form: Mark): ResolvedSeries[] {
  return series.map((s, i) => ({
    ...s,
    mark: s.mark ?? form,
    color: s.color ?? seriesColorAt(i),
    values: rows.map((row, j) => (s.suppressed?.[j] ? null : (row[s.key] ?? null))),
  }));
}
function legendOf(series: ResolvedSeries[]): ChartLegendItem[] {
  return series.map(({ key, column, mark, ...item }) => item);
}
function recordPoints(rows: ChartRow[], sourceRows: ChartSourceRow[], series: SeriesDef[]) {
  return {
    points: series.map((item) =>
      rows.map((_, rowIndex) => {
        const source = sourceRows[rowIndex];
        const value = source?.series?.[item.key] ?? source?.row;
        return typeof value === "number" &&
          item.column &&
          !item.suppressed?.[rowIndex] &&
          rows[rowIndex]?.[item.key] != null
          ? { row: value, column: item.column }
          : null;
      }),
    ),
  };
}

function seriesOption(s: ResolvedSeries, index: number, area: boolean, latest?: number) {
  return {
    name: s.name,
    type: s.mark,
    data: s.values,
    z: seriesZ(index, s.baseline),
    yAxisIndex: s.axis,
    ...(s.mark === "bar"
      ? { ...barSeriesPreferences(s.color), barGap: "12%", barMaxWidth: 42 }
      : {
          ...lineSeriesPreferences(s.color, area),
          ...(s.baseline
            ? {
                lineStyle: { width: 1.5, type: "dashed", color: s.color },
                symbol: "circle",
                symbolSize: 3,
              }
            : latestMarkPoint(s.values, latest, s.color)),
        }),
  };
}

type ChartInput = { categories: string[]; rows: ChartRow[]; sourceRows?: ChartSourceRow[] };
export function buildCartesianChart<Form extends Mark>(
  input: ChartInput & {
    form: Form;
    series: SeriesDef[];
    markLatest?: boolean;
    censored?: string[];
  },
): ViewChart<Form> {
  const series = resolveSeries(input.series, input.rows, input.form);
  const current = series.filter((s) => !s.baseline);
  const latestIndex = input.markLatest
    ? input.categories.findLastIndex(
        (label, i) => !input.censored?.includes(label) && current.every((s) => s.values[i] != null),
      )
    : -1;
  const latest =
    latestIndex < 0 ? undefined : { index: latestIndex, label: input.categories[latestIndex] };
  const hasBar = series.some((s) => s.mark === "bar");
  const dual = series.some((s) => s.axis === 1);
  const gutter = hasBar || dual ? BAR_TICK_GUTTER : 0;
  const axes = Array.from({ length: dual ? 2 : 1 }, (_, i) => {
    const on = current.filter((s) => s.axis === i);
    const first = on[0]!;
    const axis = valueAxisOption(i === 0 ? "left" : "right", i === 0, gutter);
    if (!dual) return axis;
    const unit = first.quantity === "rate" ? " (%)" : "";
    return {
      ...axis,
      name: on.map((s) => s.name).join(" · ") + unit,
      nameGap: 8,
      nameTextStyle: {
        align: i === 0 ? "left" : "right",
        color: first.color,
        fontSize: 11,
        width: 128,
        overflow: "truncate",
      },
      axisLabel: { ...axis.axisLabel, color: first.color },
    };
  });
  return {
    form: input.form,
    plot_inset: { left: gutter, right: dual ? gutter : 0, top: dual ? 24 : 0 },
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
      yAxis: axes,
      series: [
        ...series.map((s, i) =>
          seriesOption(s, i, current.length === 1 && !s.baseline, latest?.index),
        ),
        ...series.flatMap((s, i) =>
          s.mark === "line" && !s.baseline ? [lineHalo(s.values, i, s.axis, seriesZ(i))] : [],
        ),
      ],
    },
    model: {
      categories: input.categories,
      legend: legendOf(series),
      latest,
      censored: input.censored,
      ...(input.sourceRows
        ? { records: recordPoints(input.rows, input.sourceRows, input.series) }
        : {}),
    },
  };
}

export function buildHorizontalBarChart(
  input: ChartInput & {
    series: [SeriesDef];
    categoryTitle?: string;
    total?: number;
    totalLabel?: string;
  },
): ViewChart<"bar"> {
  const series = resolveSeries(input.series, input.rows, "bar");
  return {
    form: "bar",
    layout: "rank",
    option: {},
    model: {
      categories: input.categories,
      categoryTitle: input.categoryTitle,
      legend: legendOf(series),
      ...(input.total !== undefined
        ? { total: { value: input.total, label: input.totalLabel } }
        : {}),
      ...(input.sourceRows
        ? { records: recordPoints(input.rows, input.sourceRows, input.series) }
        : {}),
    },
  };
}
