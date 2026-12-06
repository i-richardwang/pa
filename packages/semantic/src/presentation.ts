import { z } from "zod";
import { id } from "./primitives.ts";
import type { PresentationFallback } from "./api_contracts.ts";
import type { ColumnMetadata, QueryResult } from "./query_result.ts";
import {
  chronologicalBucketIndices,
  comparisonPairs,
  resultDimensionKey,
  resultNumber,
  rowBucketIndex,
} from "./result_coordinates.ts";
import {
  MAX_TABLE_LEAF_COLUMNS,
  resolveTablePresentation,
  validateTableAxes,
  type TablePresentationPlan,
} from "./table_presentation.ts";

export { companionShareColumn, resultNumber, rowBucketIndex } from "./result_coordinates.ts";
export {
  isMonthlyYearPivotEligible,
  resolveTablePresentation,
  type TableAxisValue,
  type TableComparisonGroup,
  type TableLayoutStatus,
  type TablePresentationPlan,
} from "./table_presentation.ts";
export const chartType = z.enum(["table", "kpi", "line", "bar", "pie"]);
export type PresentationType = z.infer<typeof chartType>;
export const presentationIntent = z.strictObject({
  type: chartType,
  x: id.optional(),
  y: z.array(id).optional(),
  y2: z.array(id).optional(),
  groupBy: id.optional(),
  stack: z.boolean().optional(),
  columns: z.array(id).optional(),
});
const hexColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .toLowerCase();
const seriesPreferences = z.strictObject({
  color: hexColor.optional(),
  form: z.enum(["line", "bar"]).optional(),
});

export type SeriesPreferences = z.infer<typeof seriesPreferences>;

export const shadingPaletteNames = ["traffic_lights", "red_blue", "viridis", "magma"] as const;

export const tableShadingPreferences = z.strictObject({
  palette: z.union([hexColor, z.enum(shadingPaletteNames)]),
  flipped: z.boolean().optional(),
  thresholds: z
    .strictObject({
      min: z.number().optional(),
      mid: z.number().optional(),
      max: z.number().optional(),
    })
    .superRefine((thresholds, context) => {
      if (
        thresholds.min !== undefined &&
        thresholds.max !== undefined &&
        thresholds.min > thresholds.max
      ) {
        context.addIssue({ code: "custom", message: "色阶下限不能大于上限" });
      }
      if (
        thresholds.mid !== undefined &&
        ((thresholds.min !== undefined && thresholds.mid < thresholds.min) ||
          (thresholds.max !== undefined && thresholds.mid > thresholds.max))
      ) {
        context.addIssue({ code: "custom", message: "色阶中点必须位于上下限之间" });
      }
    })
    .optional(),
  values: z.boolean().optional(),
});

export type TableShadingPreferences = z.infer<typeof tableShadingPreferences>;

const visualPreferences = z.strictObject({
  series: z.record(id, seriesPreferences).optional(),
  value_labels: z.enum(["main", "all"]).optional(),
  table_shading: tableShadingPreferences.optional(),
});

export type VisualPreferences = z.infer<typeof visualPreferences>;
export type ViewPreferences = VisualPreferences;

export function normalizeVisualPreferences(value: unknown): ViewPreferences {
  const parsed = visualPreferences.safeParse(value === undefined ? {} : value);
  if (!parsed.success) {
    throw new Error(
      `视觉偏好无效：${parsed.error.issues.map((issue) => issue.message).join("；")}`,
    );
  }
  const series = parsed.data.series
    ? Object.fromEntries(
        Object.entries(parsed.data.series)
          .filter(([, preferences]) => Object.keys(preferences).length > 0)
          .sort(([left], [right]) => left.localeCompare(right)),
      )
    : undefined;
  return {
    ...(series && Object.keys(series).length ? { series } : {}),
    ...(parsed.data.value_labels ? { value_labels: parsed.data.value_labels } : {}),
    ...(parsed.data.table_shading ? { table_shading: parsed.data.table_shading } : {}),
  };
}

export function validateVisualPreferences(
  intent: PresentationIntent,
  value: unknown,
): ViewPreferences {
  const preferences = normalizeVisualPreferences(value);
  const hasSeries = preferences.series !== undefined;
  if (intent.type === "table") {
    if (hasSeries || preferences.value_labels !== undefined) {
      throw new Error("表格视觉偏好不接受系列样式或数值标签");
    }
    return preferences;
  }
  if (preferences.table_shading !== undefined) {
    throw new Error("热力着色只支持 table 图型");
  }
  if (intent.type === "kpi" || intent.type === "pie") {
    if (hasSeries || preferences.value_labels !== undefined) {
      throw new Error(`${intent.type} 图不支持系列设置`);
    }
    return preferences;
  }
  if (intent.groupBy && hasSeries) {
    throw new Error("使用拆分维度时系列由分类值生成，不能为指标单独设置系列样式");
  }
  if (intent.groupBy && preferences.value_labels === "main") {
    throw new Error("使用拆分维度时没有主系列；数值标签请改为 all 或去掉");
  }
  return preferences;
}
export const presentation = presentationIntent.extend({
  preferences: visualPreferences.optional(),
});
export type Presentation = z.infer<typeof presentation>;

export type PresentationIntent = z.infer<typeof presentationIntent>;
export function stripVisualPreferences({
  preferences: _,
  ...intent
}: Presentation): PresentationIntent {
  return intent;
}

export type ChannelForm = Exclude<PresentationType, "table">;

type ChannelSpec = {
  axis: "none" | "time" | "dimension";
  split: 0 | 1;
  scales: 1 | 2;
  singleValue?: true;
};

const CHART_CHANNELS: Record<ChannelForm, ChannelSpec> = {
  kpi: { axis: "none", split: 0, scales: 1 },
  line: { axis: "time", split: 1, scales: 2 },
  bar: { axis: "dimension", split: 1, scales: 2 },
  pie: { axis: "dimension", split: 0, scales: 1, singleValue: true },
};

export type ChannelPool = {
  dimensions: string[];
  measures: string[];
  scales?: Record<string, string>;
  additive?: Record<string, boolean>;
  hasTime?: boolean;
};

function isAdditiveMeasure(column: ColumnMetadata): boolean {
  if (
    column.additive === false ||
    column.format === "percent" ||
    column.format === "percentage_point"
  )
    return false;
  if (column.additive === true) return true;
  return column.provenance?.kind !== "percent_of_total" && column.provenance?.kind !== "calc";
}

function isConstantEchoDimension(result: QueryResult, column: ColumnMetadata): boolean {
  const first = resultDimensionKey(result.rows[0]?.[column.key]);
  return (
    column.locked_single_value === true ||
    (result.rows.length > 1 &&
      result.rows.every((row) => resultDimensionKey(row[column.key]) === first))
  );
}

export function normalizeChannelPool(
  result: QueryResult,
  viewType: PresentationType,
  selectedMeasures: readonly string[] = [],
): ChannelPool {
  const table = viewType === "table";
  const dimensions = result.columns
    .filter(
      (c) =>
        c.role === "dimension" && !c.label_for && (table || !isConstantEchoDimension(result, c)),
    )
    .map((c) => c.key);
  const measures = result.columns.filter((c) => c.role === "measure");
  const baseMetrics = new Set(
    measures
      .filter(({ provenance }) => !provenance || provenance.kind === "metric")
      .map(({ provenance, metric }) => (provenance ? provenance.metric : metric)),
  );
  const eligible = measures.filter(
    (c) =>
      table ||
      c.provenance?.kind !== "percent_of_total" ||
      c.provenance.metric === undefined ||
      !baseMetrics.has(c.provenance.metric) ||
      selectedMeasures.includes(c.key),
  );
  return {
    dimensions,
    measures: eligible.map((c) => c.key),
    scales: Object.fromEntries(eligible.map((c) => [c.key, c.format ?? "number"])),
    additive: Object.fromEntries(eligible.map((c) => [c.key, isAdditiveMeasure(c)])),
    hasTime: result.metadata.buckets.length > 1,
  };
}

type ChannelAssignment = { x?: string; y: string[]; y2?: string[]; groupBy?: string };

type ChannelPreferences = Omit<Presentation, "type" | "preferences">;

const scalesOf = (series: string[], scaleOf: (measure: string) => string): string[] => [
  ...new Set(series.map(scaleOf)),
];

function splitScales(
  series: string[],
  scaleOf: (measure: string) => string,
  preferredY2?: string[],
): { y: string[]; y2?: string[] } | null {
  const scales = scalesOf(series, scaleOf);
  if (scales.length > 2) return null;
  if (preferredY2?.length) {
    const y2 = series.filter((measure) => preferredY2.includes(measure));
    const y = series.filter((measure) => !y2.includes(measure));
    if (y.length && scalesOf(y, scaleOf).length <= 1 && scalesOf(y2, scaleOf).length <= 1) {
      return y2.length ? { y, y2 } : { y };
    }
  }
  if (scales.length < 2) return { y: series };
  const left = scales.includes("number") ? "number" : scales[0];
  return {
    y: series.filter((measure) => scaleOf(measure) === left),
    y2: series.filter((measure) => scaleOf(measure) !== left),
  };
}

// 所有维度必须全部映射到通道：多余维度会导致同一坐标对应多行，而呈现层不做聚合。
export function assignChannels(
  type: ChannelForm,
  pool: ChannelPool,
  preferences: ChannelPreferences = {},
): ChannelAssignment | null {
  const spec = CHART_CHANNELS[type];
  if (!pool.measures.length) return null;
  if (type === "line" && pool.hasTime === false) return null;
  if (preferences.groupBy && (!spec.split || !pool.dimensions.includes(preferences.groupBy)))
    return null;
  if (
    preferences.x &&
    (spec.axis !== "dimension" ||
      !pool.dimensions.includes(preferences.x) ||
      preferences.groupBy === preferences.x)
  )
    return null;
  const specified = [...(preferences.y ?? []), ...(preferences.y2 ?? [])];
  if (
    specified.some((k) => !pool.measures.includes(k)) ||
    new Set(specified).size !== specified.length ||
    (preferences.y2?.length && !preferences.y?.length)
  )
    return null;
  if (preferences.y2?.length && (spec.scales !== 2 || preferences.groupBy)) return null;

  const free = [...pool.dimensions];
  const take = (name: string | undefined): string | undefined => {
    const index = name === undefined ? -1 : free.indexOf(name);
    return index < 0 ? undefined : free.splice(index, 1)[0];
  };
  const groupBy = spec.split ? take(preferences.groupBy) : undefined;
  const x = spec.axis === "dimension" ? (take(preferences.x) ?? take(free[0])) : undefined;
  if (spec.axis === "dimension" && x === undefined) return null;
  const split = groupBy ?? (spec.split ? take(free[0]) : undefined);
  if (free.length) return null;

  const chosenY = preferences.y ?? [];
  const chosenY2 = preferences.y2 ?? [];
  const eligible = spec.singleValue
    ? pool.measures.filter((k) => pool.additive?.[k])
    : pool.measures;
  const series = chosenY.length
    ? [...chosenY, ...chosenY2]
    : split || spec.singleValue
      ? eligible.slice(0, 1)
      : eligible;
  if (!series.length) return null;
  if ((split || spec.singleValue) && (series.length !== 1 || chosenY2.length)) return null;
  if (spec.singleValue && !pool.additive?.[series[0]]) return null;
  const scale = (key: string) => {
    const unit = pool.scales?.[key] ?? "number";
    return ["integer", "decimal"].includes(unit) ? "number" : unit;
  };
  if (
    spec.scales === 2 &&
    (scalesOf(chosenY, scale).length > 1 || scalesOf(chosenY2, scale).length > 1)
  )
    return null;
  const sides =
    split !== undefined || spec.singleValue
      ? { y: series.slice(0, 1) }
      : spec.scales === 2
        ? splitScales(series, scale, preferences.y2)
        : { y: series };
  if (!sides) return null;
  return {
    ...(x !== undefined ? { x } : {}),
    ...sides,
    ...(split !== undefined ? { groupBy: split } : {}),
  };
}

export function splitCandidates(type: ChannelForm, pool: ChannelPool): string[] {
  return pool.dimensions.filter(
    (dimension) => assignChannels(type, pool, { groupBy: dimension })?.groupBy === dimension,
  );
}

export const PRESENTATION_LIMITS = {
  maxLineSeries: 5,
  maxPieSlices: 12,
  maxVerticalCategories: 30,
  maxHorizontalCategories: 50,
  maxKpiMetrics: 8,
  maxTableLeafColumns: MAX_TABLE_LEAF_COLUMNS,
} as const;
export function availableChartTypes(pool: ChannelPool): PresentationType[] {
  return chartType.options.filter(
    (type) => type === "table" || assignChannels(type, pool) !== null,
  );
}
function parsePresentationIntent(input: PresentationIntent): PresentationIntent {
  const intent = presentationIntent.parse(input);
  if (intent.stack !== undefined && intent.type !== "bar") throw new Error("只有柱状图支持堆叠");
  if (intent.type === "table" && (intent.x || intent.y || intent.y2 || intent.groupBy))
    throw new Error("表格只接受列轴设置");
  if (intent.type !== "table" && intent.columns) throw new Error("只有表格支持列轴设置");
  return intent;
}

export function validatePresentationIntent(
  input: PresentationIntent,
  pool: ChannelPool,
  options: { includeTotals?: boolean; hasTime?: boolean } = {},
): PresentationIntent {
  const intent = parsePresentationIntent(input);
  if (intent.type === "table") {
    if (!intent.columns) return intent;
    const axes = validateTableAxes(
      intent.columns,
      pool.dimensions,
      options.hasTime ?? pool.hasTime ?? true,
      options.includeTotals ?? false,
    );
    if (!axes.valid) throw new Error(axes.message);
    return { ...intent, columns: axes.columns };
  }
  return { ...intent, ...resolveChartChannels(intent.type, intent, pool) };
}
export function buildStructureTitle({
  columns,
  dimensions,
  hasTime,
}: {
  columns: readonly {
    title: string;
    key?: string;
    role?: string;
    metric?: string;
    provenance?: { kind: string };
  }[];
  dimensions: readonly string[];
  hasTime: boolean | string;
}): string {
  const primary = columns.filter((c) => c.provenance?.kind === "metric").map((c) => c.metric);
  const metrics = columns
    .filter(
      (c) =>
        (!c.role || c.role === "measure") &&
        !(c.provenance?.kind === "percent_of_total" && primary.includes(c.metric)),
    )
    .map((c) => c.title);
  const dims = dimensions.map((k) => columns.find((c) => c.key === k)?.title ?? k);
  if (!metrics.length) return dims.join("、");
  return [
    metrics.slice(0, 3).join("、") + (metrics.length > 3 ? " 等" : ""),
    dims.length && `按${dims.join(" × ")}`,
    hasTime && (typeof hasTime === "string" ? hasTime : "月度趋势"),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function isVerticalBarChart(
  intent: PresentationIntent,
  preferences?: VisualPreferences,
): boolean {
  return (
    intent.type === "bar" &&
    (Boolean(intent.y2?.length) ||
      (intent.y ?? []).some((key) => preferences?.series?.[key]?.form === "line"))
  );
}

export function barCategoryLimit(
  intent: PresentationIntent,
  preferences?: VisualPreferences,
): number {
  return isVerticalBarChart(intent, preferences)
    ? PRESENTATION_LIMITS.maxVerticalCategories
    : PRESENTATION_LIMITS.maxHorizontalCategories;
}

function presentationCandidatePool(
  result: QueryResult,
  type: PresentationType = "bar",
): ChannelPool {
  return normalizeChannelPool(
    result,
    type,
    result.columns.filter((c) => c.role === "measure").map((c) => c.key),
  );
}

type Mark = NonNullable<SeriesPreferences["form"]>;

export function defaultSeriesMark(type: "bar" | "line", axis: 0 | 1, dual: boolean): Mark {
  return dual ? (axis === 1 ? "line" : "bar") : type;
}

type ActiveSeries = {
  measure: ColumnMetadata;
  axis: 0 | 1;
  defaultMark: Mark;
  mark: Mark;
  color?: string;
};

type ChartChannels = { channels: ChannelAssignment; preferences: ViewPreferences };

type CartesianCapabilities = ChartChannels & {
  type: "line" | "bar";
  series: ActiveSeries[];
  vertical: boolean;
  stackUnavailableReason?: string;
};

type ChartCapabilities =
  | CartesianCapabilities
  | (ChartChannels & {
      type: "pie" | "kpi";
      measures: ColumnMetadata[];
    });

function chartSettings(
  result: QueryResult,
  type: ChannelForm,
  channels: ChannelAssignment,
  preferences: ViewPreferences,
): ChartCapabilities {
  const byKey = new Map(result.columns.map((col) => [col.key, col]));
  const y2 = channels.y2 ?? [];
  const measures = [...channels.y, ...y2].map((key) => {
    const measure = byKey.get(key);
    if (!measure) throw new Error(`结果缺少指标「${key}」`);
    return measure;
  });
  const base = { channels, preferences };
  if (type === "pie" || type === "kpi") return { ...base, type, measures };
  const dual = y2.length > 0;
  const series = measures.map((measure): ActiveSeries => {
    const axis = y2.includes(measure.key) ? 1 : 0;
    const defaultMark = defaultSeriesMark(type, axis, dual);
    const style = preferences.series?.[measure.key];
    return { measure, axis, defaultMark, mark: style?.form ?? defaultMark, color: style?.color };
  });
  const vertical = isVerticalBarChart({ type, ...channels }, preferences);
  const stackUnavailableReason =
    type !== "bar"
      ? "只有柱状图支持堆叠"
      : dual
        ? "堆叠柱状图不能使用第二数值轴。"
        : vertical
          ? "堆叠柱状图不能使用折线系列。"
          : series.some(({ measure }) => !isAdditiveMeasure(measure))
            ? "堆叠柱状图仅支持可加总的数量类指标，已切换为表格。"
            : undefined;
  return { ...base, type, series, vertical, stackUnavailableReason };
}

function channelError(intent: PresentationIntent, pool: ChannelPool): string {
  if (intent.type === "pie") {
    if (pool.hasTime) return "饼图仅支持单个期间，多期间结果已切换为表格。";
    if (intent.y && intent.y.length > 1) return "饼图只能展示单个指标，已切换为表格。";
    const requested = intent.y?.[0];
    if (requested && pool.additive?.[requested] === false)
      return "饼图仅支持可加总的数量类指标，比率或均值类指标已切换为表格。";
    if (!requested && !pool.measures.some((key) => pool.additive?.[key]))
      return "饼图仅支持可加总的数量类指标，当前无可加总指标，已切换为表格。";
    return "当前维度或指标结构不适合饼图，已切换为表格。";
  }
  if (intent.type === "line") {
    if (pool.hasTime === false) return "折线图需要多个期间，单期间结果已切换为表格。";
    if (pool.dimensions.length > 1)
      return "折线图最多支持 1 个拆分维度，当前分组过多，已切换为表格。";
    if (intent.y2?.length && intent.groupBy)
      return "折线图使用拆分维度时不支持双轴，已切换为表格。";
    return "当前维度、指标或单位与折线图不匹配，已切换为表格。";
  }
  if (intent.type === "bar") {
    if (pool.hasTime) return "柱状图仅支持单个期间，多期间结果已切换为表格。";
    if (!pool.dimensions.length) return "柱状图需要至少 1 个分类维度，已切换为表格。";
    if (pool.dimensions.length > 2)
      return "柱状图最多支持 2 个分类维度，当前分组过多，已切换为表格。";
    return "当前维度、指标或单位与柱状图不匹配，已切换为表格。";
  }
  return pool.dimensions.length
    ? "指标卡不支持按业务维度分组，已切换为表格。"
    : "当前指标配置与指标卡不匹配，已切换为表格。";
}

function resolveChartChannels(type: ChannelForm, intent: PresentationIntent, pool: ChannelPool) {
  const channels =
    pool.hasTime && (type === "bar" || type === "pie") ? null : assignChannels(type, pool, intent);
  if (!channels) throw new Error(channelError(intent, pool));
  return channels;
}

function resolveChartSettings(result: QueryResult, view: Presentation) {
  const intent = parsePresentationIntent(stripVisualPreferences(view));
  if (intent.type === "table") throw new Error("表格不使用图表通道");
  const pool = normalizeChannelPool(result, intent.type, [
    ...(intent.y ?? []),
    ...(intent.y2 ?? []),
  ]);
  const channels = resolveChartChannels(intent.type, intent, pool);
  const activeIntent = { ...intent, ...channels };
  const preferences = validateVisualPreferences(activeIntent, view.preferences);
  return { ...chartSettings(result, intent.type, channels, preferences), intent: activeIntent };
}

export type PresentationCapabilities = {
  candidates: ChannelPool;
  chart: ChartCapabilities | null;
  reason?: string;
};

export function getPresentationCapabilities(
  result: QueryResult,
  view: Presentation,
): PresentationCapabilities {
  const candidates = presentationCandidatePool(result, view.type);
  try {
    if (view.type === "table") return { candidates, chart: null };
    const { intent: _, ...chart } = resolveChartSettings(result, view);
    return { candidates, chart };
  } catch (error) {
    return { candidates, chart: null, reason: errorMessage(error) };
  }
}

type ChartCoordinate =
  | { kind: "dimension"; source: number; column: string }
  | { kind: "bucket"; index: number };
type GridSeries = ActiveSeries & { label?: ChartCoordinate; buckets?: number[] };
type ChartGrid = {
  categories: ChartCoordinate[];
  series: GridSeries[];
  sources: (number | undefined)[][];
  valueLabels?: ViewPreferences["value_labels"];
};

type TotalMetric = NonNullable<QueryResult["totals"]>["metrics"][number];
type ActivePlan =
  | {
      type: "kpi";
      totals:
        | { kind: "aggregate"; metrics: TotalMetric[] }
        | { kind: "single_row"; measures: ColumnMetadata[] };
    }
  | { type: "line"; grid: ChartGrid }
  | { type: "bar"; grid: ChartGrid; vertical: boolean; stacked: boolean }
  | {
      type: "pie";
      category: string;
      measure: ColumnMetadata;
      values: (number | null)[];
      total: number;
    };

export type PresentationPlan = {
  requestedType: PresentationType;
  presentation: Presentation;
  table: TablePresentationPlan;
  tableShading?: TableShadingPreferences;
  fallbackReason?: string;
  validationError?: string;
  isEmpty: boolean;
} & ({ type: "table" } | ActivePlan);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "展示设置无效";
}

function pairedBuckets(result: QueryResult): [number[], number[]] | null {
  const { buckets } = result.metadata;
  const primary = buckets.flatMap((bucket, index) => (bucket.kind === "primary" ? [index] : []));
  const baselineCount = buckets.length - primary.length;
  if (primary.length < 2 || baselineCount !== primary.length) return null;
  const pairs = comparisonPairs(result);
  if (pairs.size !== primary.length) return null;
  const baseline: number[] = [];
  for (const index of primary) {
    const matches = pairs.get(index);
    if (matches?.size !== 1) return null;
    const pair = matches.values().next().value;
    if (!pair || buckets[pair.comparison_bucket].kind !== "comparison") return null;
    baseline.push(pair.comparison_bucket);
  }
  return new Set(baseline).size === primary.length ? [primary, baseline] : null;
}

function resolveGrid(result: QueryResult, settings: CartesianCapabilities): ChartGrid {
  const { type, channels, preferences, vertical } = settings;
  const { x, groupBy } = channels;
  const buckets = result.metadata.buckets;
  const overlay =
    type === "line" && !groupBy && settings.series.length === 1 ? pairedBuckets(result) : null;
  const bucketIndices =
    type === "line" ? (overlay?.[0] ?? chronologicalBucketIndices(buckets)) : [];
  const categories: ChartCoordinate[] = bucketIndices.map((index) => ({ kind: "bucket", index }));
  const slots = new Map(bucketIndices.map((index, position) => [index, { position, series: 0 }]));
  overlay?.[1].forEach((index, position) => {
    slots.set(index, { position, series: 1 });
  });
  const series: GridSeries[] = overlay
    ? overlay.map((buckets) => ({ ...settings.series[0], buckets }))
    : groupBy
      ? []
      : [...settings.series];
  const groupIndex = new Map<string, number>();
  const categoryIndex = new Map<string, number>();
  const sources: ChartGrid["sources"] = [];
  for (const [source, row] of result.rows.entries()) {
    let position: number;
    let unit = 0;
    if (x) {
      const key = resultDimensionKey(row[x]);
      position = categoryIndex.get(key) ?? categories.length;
      if (!categoryIndex.has(key)) {
        categoryIndex.set(key, position);
        categories.push({ kind: "dimension", source, column: x });
      }
    } else {
      const bucket = rowBucketIndex(row, buckets.length);
      const slot = bucket === null ? undefined : slots.get(bucket);
      if (!slot) continue;
      position = slot.position;
      unit = slot.series;
    }

    if (groupBy) {
      const key = resultDimensionKey(row[groupBy]);
      unit = groupIndex.get(key) ?? series.length;
      if (!groupIndex.has(key)) {
        groupIndex.set(key, unit);
        series.push({
          ...settings.series[0],
          label: { kind: "dimension", source, column: groupBy },
        });
      }
    }

    sources[position] ??= [];
    const entries = sources[position];
    if (entries[unit] !== undefined) {
      const coordinate = type === "line" ? "时间" : "分类";
      const split = groupBy ? "与拆分维度坐标" : type === "line" ? "坐标" : "";
      throw new Error(
        `同一${coordinate}${split}包含多行数据，无法绘制${type === "line" ? "折线图" : "柱状图"}，已切换为表格。`,
      );
    }
    entries[unit] = source;
  }

  const limits = PRESENTATION_LIMITS;
  if (type === "line" && series.length > limits.maxLineSeries)
    throw new Error(
      `折线图系列数（${series.length} 条）超过可读上限（${limits.maxLineSeries} 条），已切换为表格。`,
    );
  if (type === "bar") {
    if (groupBy && series.length > limits.maxLineSeries)
      throw new Error(
        `柱状图拆分系列数（${series.length} 组）超过可读上限（${limits.maxLineSeries} 组），已切换为表格。`,
      );
    const limit = vertical ? limits.maxVerticalCategories : limits.maxHorizontalCategories;
    if (categories.length > limit)
      throw new Error(
        `柱状图分类数（${categories.length} 项）超过${vertical ? "纵向" : ""}可读上限（${limit} 项），已切换为表格。`,
      );
  }
  return { categories, series, sources, valueLabels: preferences.value_labels };
}

function resolveChart(
  result: QueryResult,
  settings: ReturnType<typeof resolveChartSettings>,
): ActivePlan {
  const { intent, channels } = settings;
  if ("series" in settings) {
    const { type, stackUnavailableReason, vertical } = settings;
    if (intent.stack && stackUnavailableReason) throw new Error(stackUnavailableReason);
    const grid = resolveGrid(result, settings);
    return type === "line"
      ? { type, grid }
      : { type, grid, vertical, stacked: intent.stack === true };
  }
  const { type, measures } = settings;
  if (type === "kpi") {
    const limit = PRESENTATION_LIMITS.maxKpiMetrics;
    if (measures.length > limit)
      throw new Error(`指标卡最多展示 ${limit} 个指标，当前超出上限，已切换为表格。`);
    if (result.totals?.metrics.length) {
      const byColumn = new Map(result.totals.metrics.map((metric) => [metric.column, metric]));
      const metrics = channels.y.map((key) => {
        const metric = byColumn.get(key);
        if (!metric) throw new Error("所选指标缺少整段合计，已切换为表格。");
        return metric;
      });
      return { type: "kpi", totals: { kind: "aggregate", metrics } };
    }
    if (
      result.rows.length !== 1 ||
      result.columns.some(
        (col) => col.role === "dimension" && !col.label_for && !col.locked_single_value,
      )
    )
      throw new Error("当前结果缺少整段合计，无法展示指标卡，已切换为表格。");
    return {
      type: "kpi",
      totals: { kind: "single_row", measures },
    };
  }
  const category = channels.x;
  if (!category) throw new Error("当前维度或指标结构不适合饼图，已切换为表格。");
  const limit = PRESENTATION_LIMITS.maxPieSlices;
  if (result.rows.length > limit)
    throw new Error(
      `饼图分类数（${result.rows.length} 项）超过可读上限（${limit} 项），已切换为表格。`,
    );
  const [measure] = measures;
  const seen = new Set<string>();
  let total = 0;
  const values = result.rows.map((row) => {
    const key = resultDimensionKey(row[category]);
    if (seen.has(key)) throw new Error("同一分类包含多行数据，无法绘制饼图，已切换为表格。");
    seen.add(key);
    const value = resultNumber(row[measure.key]);
    if (value !== null && value < 0) throw new Error("饼图不支持负数项，已切换为表格。");
    total += value ?? 0;
    return value;
  });
  if (!(total > 0)) throw new Error("饼图需要至少一个大于零的数值，已切换为表格。");
  return { type: "pie", category, measure, values, total };
}

export function resolvePresentationPlan(
  result: QueryResult,
  view: Presentation,
  includeTotals = result.summary_rows.length > 0,
): PresentationPlan {
  const isEmpty = result.rows.length === 0;
  const requestedType = view.type;
  const table = resolveTablePresentation(
    result,
    view.type === "table" ? view.columns : undefined,
    includeTotals,
  );
  const flatten =
    table.kind === "flat" &&
    (table.layout.state === "fallback" ||
      (table.layout.state === "error" && table.layout.leafColumns > table.measures.length));
  const backing = {
    requestedType,
    isEmpty,
    table: flatten && table.layout.state === "error" ? resolveTablePresentation(result, []) : table,
  };
  const tableFallback =
    flatten && table.layout.state !== "applied"
      ? table.layout.state === "error"
        ? "透视表列数超过可读范围，已切换为明细表。"
        : table.layout.message
      : undefined;
  const fallback = (reason?: string): PresentationPlan => ({
    ...backing,
    type: "table",
    presentation: { type: "table", ...(flatten && { columns: [] }) },
    fallbackReason: reason ?? tableFallback,
  });

  if (view.type === "table") {
    try {
      const intent = parsePresentationIntent(stripVisualPreferences(view));
      const preferences = validateVisualPreferences(intent, view.preferences);
      const columns = flatten ? [] : table.columns;
      return {
        ...fallback(),
        presentation: { type: "table", columns, ...(view.preferences && { preferences }) },
        tableShading: preferences.table_shading,
      };
    } catch (error) {
      const validationError = errorMessage(error);
      return { ...fallback(validationError), validationError };
    }
  }

  if (isEmpty) return fallback();
  if (backing.table.layout.state === "error") return fallback(backing.table.layout.message);
  try {
    const settings = resolveChartSettings(result, view);
    const chart = resolveChart(result, settings);
    return {
      ...backing,
      ...chart,
      presentation: {
        ...settings.intent,
        ...(view.preferences && { preferences: settings.preferences }),
      },
    };
  } catch (error) {
    return fallback(errorMessage(error));
  }
}

export function evaluatePresentationGuard(
  result: QueryResult,
  view: Presentation,
  includeTotals: boolean,
): { presentation: Presentation; presentation_fallback?: PresentationFallback } {
  const plan = resolvePresentationPlan(result, view, includeTotals);
  if (plan.validationError) throw new Error(plan.validationError);
  return {
    presentation: plan.presentation,
    ...(plan.fallbackReason && {
      presentation_fallback: {
        requested: plan.requestedType,
        actual: plan.type,
        reason: plan.fallbackReason,
      },
    }),
  };
}
