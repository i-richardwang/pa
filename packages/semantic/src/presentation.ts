import { z } from "zod";
import type { SemanticCatalog } from "./package_schema.ts";
import {
  buildFeasibilityCatalog,
  completeGroupingDimensions,
  isLockedGroupingDimension,
  metricIsAdditive,
  queryHierarchies,
  type FeasibilityCatalog,
  type SemanticQuery,
} from "./query_ir.ts";
import { resolveTimeSpec } from "./time_contract.ts";
import { id } from "./primitives.ts";
import type { CatalogDto, PresentationFallback } from "./api_contracts.ts";
import type { Bucket, ColumnMetadata, QueryResult } from "./query_result.ts";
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
  orientation: z.enum(["horizontal", "vertical"]).optional(),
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

function definedFields<T extends object>(fields: T): T {
  const defined = { ...fields };
  for (const key in defined) {
    if (defined[key] === undefined) delete defined[key];
  }
  return defined;
}

function normalizeVisualPreferences(value: unknown = {}): VisualPreferences {
  const parsed = visualPreferences.safeParse(value);
  if (!parsed.success) {
    throw new Error(
      `视觉偏好无效：${parsed.error.issues.map((issue) => issue.message).join("；")}`,
    );
  }
  const { series, value_labels, table_shading } = parsed.data;
  const styles: Record<string, SeriesPreferences> = Object.fromEntries(
    Object.entries(series ?? {})
      .filter(([, style]) => style.color !== undefined || style.form !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, style]) => [key, definedFields(style)]),
  );
  const clean: VisualPreferences = {};
  if (Object.keys(styles).length) clean.series = styles;
  if (value_labels) clean.value_labels = value_labels;
  if (table_shading) {
    clean.table_shading = definedFields(table_shading);
    if (table_shading.thresholds)
      clean.table_shading.thresholds = definedFields(table_shading.thresholds);
  }
  return clean;
}

function validateVisualPreferences(intent: PresentationIntent, value: unknown): VisualPreferences {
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

type ChannelForm = Exclude<PresentationType, "table">;

type TimeShape = "single" | "single_compare" | "series";

function resolveTimeShape(buckets: readonly Bucket[]): TimeShape {
  if (buckets.length <= 1) return "single";
  return buckets.filter((bucket) => bucket.kind === "primary").length === 1
    ? "single_compare"
    : "series";
}

export type ChannelPool = {
  dimensions: string[];
  measures: string[];
  defaultMeasures?: string[];
  scales?: Record<string, string>;
  additive?: Record<string, boolean>;
  timeShape: TimeShape;
};

type PresentationCatalog = SemanticCatalog | FeasibilityCatalog | CatalogDto;
type PoolOptions = { as_of_month?: string; viewType?: PresentationType };

function queryTimeShape(time: SemanticQuery["time"], anchor: string): TimeShape {
  if (time.kind === "observation") {
    const selection = time.selection;
    if (selection.kind === "occurrence" && selection.compare_id) return "single_compare";
    if (
      selection.kind === "trend" ||
      (selection.kind === "last_n" && selection.count > 1) ||
      (selection.kind === "occurrences" && selection.ids.length > 1)
    )
      return "series";
    return "single";
  }
  try {
    const periods = resolveTimeSpec(time, { as_of_month: anchor });
    if (periods.kind === "calendar") {
      if (periods.buckets.length > 1) return "series";
      return periods.comparison?.length ? "single_compare" : "single";
    }
  } catch {
    // 未完成的时间草稿仍需展示编辑控件。
  }
  if ("grain" in time && time.grain && time.grain !== "total") return "series";
  return time.compare ? "single_compare" : "single";
}

export function deriveChannelPoolFromQuery(
  query: SemanticQuery,
  source: PresentationCatalog,
  options: PoolOptions = {},
): ChannelPool {
  const catalog = "measures" in source ? buildFeasibilityCatalog(source) : source;
  const grouped = completeGroupingDimensions(
    query,
    catalog.dimensions,
    queryHierarchies(catalog, query),
  );
  const dimensions =
    options.viewType === "table"
      ? grouped
      : grouped.filter((key) => !isLockedGroupingDimension(query, key));
  const measures = query.columns.map((col) => {
    const metric = col.kind === "metric" ? catalog.metrics.get(col.metric) : undefined;
    return {
      key: col.key,
      kind: col.kind,
      metric: col.kind === "calc" ? undefined : col.metric,
      scale:
        col.kind === "percent_of_total"
          ? "percent"
          : ((col.kind === "calc" ? col.format : metric?.format) ?? "decimal"),
      additive: metric
        ? "time_contract" in metric
          ? metricIsAdditive(metric)
          : metric.additive === true
        : false,
    };
  });
  const anchor =
    options.as_of_month ?? ("as_of_month" in catalog ? catalog.as_of_month : undefined);
  return {
    dimensions,
    ...measureChannels(measures),
    timeShape: queryTimeShape(query.time, anchor ?? "5000-12"),
  };
}

function measureChannels(
  columns: { key: string; kind: string; metric?: string; scale: string; additive: boolean }[],
  selected?: readonly string[],
) {
  const base = new Set(columns.filter((col) => col.kind === "metric").map((col) => col.metric));
  const defaults = columns
    .filter((col) => col.kind !== "percent_of_total" || !col.metric || !base.has(col.metric))
    .map((col) => col.key);
  const eligible = selected
    ? columns.filter((col) => defaults.includes(col.key) || selected.includes(col.key))
    : columns;
  return {
    measures: eligible.map((col) => col.key),
    ...(defaults.length !== eligible.length && { defaultMeasures: defaults }),
    scales: Object.fromEntries(eligible.map((col) => [col.key, col.scale])),
    additive: Object.fromEntries(eligible.map((col) => [col.key, col.additive])),
  };
}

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
  selectedMeasures: readonly string[] | "all" = [],
): ChannelPool {
  const table = viewType === "table";
  const dimensions = result.columns
    .filter(
      (c) =>
        c.role === "dimension" && !c.label_for && (table || !isConstantEchoDimension(result, c)),
    )
    .map((c) => c.key);
  const measures = result.columns
    .filter((c) => c.role === "measure")
    .map((c) => ({
      key: c.key,
      metric: c.provenance?.metric ?? c.metric,
      kind: c.provenance?.kind ?? "metric",
      scale: c.format ?? "number",
      additive: isAdditiveMeasure(c),
    }));
  return {
    dimensions,
    ...measureChannels(
      measures,
      table || selectedMeasures === "all" ? undefined : selectedMeasures,
    ),
    timeShape: resolveTimeShape(result.metadata.buckets),
  };
}

type ChannelAssignment = { x?: string; y: string[]; y2?: string[]; groupBy?: string };

type ChannelPreferences = Omit<Presentation, "type" | "preferences">;

const scalesOf = (series: string[], scaleOf: (measure: string) => string): string[] => [
  ...new Set(series.map(scaleOf)),
];

function measureAxes(series: string[], pool: ChannelPool, y: string[], y2: string[]) {
  const scale = (key: string) => {
    const unit = pool.scales?.[key] ?? "number";
    return ["integer", "decimal"].includes(unit) ? "number" : unit;
  };
  if (y.length) {
    if (scalesOf(y, scale).length > 1 || scalesOf(y2, scale).length > 1)
      throw new Error("同一数值轴只能使用一种单位");
    return y2.length ? { y, y2 } : { y };
  }
  const scales = scalesOf(series, scale);
  if (scales.length > 2) throw new Error("图表最多支持两种指标单位");
  if (scales.length < 2) return { y: series };
  const left = scales.includes("number") ? "number" : scales[0];
  return {
    y: series.filter((key) => scale(key) === left),
    y2: series.filter((key) => scale(key) !== left),
  };
}

export function chartLayout(type: ChannelForm, pool: ChannelPool) {
  const { timeShape, dimensions } = pool;
  const count = dimensions.length;
  const timeAxis =
    type === "line" ||
    (type === "bar" && (timeShape === "series" || (timeShape === "single_compare" && !count)));
  const compareSeries = type === "bar" && timeShape === "single_compare" && count > 0;
  const dimensionAxis = type === "pie" || (type === "bar" && !timeAxis);
  const split = (type === "bar" || type === "line") && (dimensionAxis ? count > 1 : count > 0);
  const singleMeasure = type === "pie" || split || compareSeries;
  const canStyleSeries = (type === "line" || type === "bar") && !singleMeasure;
  return { timeAxis, compareSeries, dimensionAxis, split, singleMeasure, canStyleSeries };
}

function validateChartShape(type: ChannelForm, { dimensions, timeShape }: ChannelPool) {
  switch (type) {
    case "kpi":
      if (dimensions.length) throw new Error("指标卡不支持按业务维度分组");
      break;
    case "pie":
      if (timeShape !== "single") throw new Error("饼图仅支持单个期间");
      if (dimensions.length !== 1) throw new Error("饼图需要 1 个分类维度");
      break;
    case "line":
      if (timeShape === "single") throw new Error("折线图需要多个连续期间");
      if (timeShape === "single_compare") throw new Error("折线图需要多个连续期间，当前为单期对比");
      if (dimensions.length > 1) throw new Error("折线图最多支持 1 个拆分维度");
      break;
    case "bar":
      if (timeShape === "series" && dimensions.length > 1)
        throw new Error("多期间柱状图最多支持 1 个拆分维度");
      if (timeShape === "single_compare" && dimensions.length > 1)
        throw new Error("同期对比柱状图最多支持 1 个分类维度");
      if (timeShape === "single" && !dimensions.length)
        throw new Error("柱状图需要至少 1 个分类维度");
      if (timeShape === "single" && dimensions.length > 2)
        throw new Error("柱状图最多支持 2 个分类维度");
      break;
  }
}

function resolveChartChannels(
  type: ChannelForm,
  preferences: ChannelPreferences,
  pool: ChannelPool,
  layout = chartLayout(type, pool),
): ChannelAssignment {
  validateChartShape(type, pool);
  const { dimensions, measures } = pool;
  const { groupBy, x, y = [], y2 = [] } = preferences;
  if (groupBy && (!layout.split || !dimensions.includes(groupBy)))
    throw new Error("当前图型无法绑定所选拆分维度");
  if (x && (!layout.dimensionAxis || !dimensions.includes(x) || x === groupBy))
    throw new Error("当前图型无法绑定所选分类维度");
  const category = layout.dimensionAxis
    ? (x ?? dimensions.find((key) => key !== groupBy))
    : undefined;
  const split = layout.split ? (groupBy ?? dimensions.find((key) => key !== category)) : undefined;
  const specified = [...y, ...y2];
  if (
    specified.some((key) => !measures.includes(key)) ||
    new Set(specified).size !== specified.length
  )
    throw new Error("所选指标重复或不存在");
  if (y2.length && (!y.length || !layout.canStyleSeries))
    throw new Error("当前通道不支持所选副轴指标");
  const defaults = pool.defaultMeasures ?? measures;
  const eligible = type === "pie" ? defaults.filter((key) => pool.additive?.[key]) : defaults;
  const series = specified.length
    ? specified
    : layout.singleMeasure
      ? eligible.slice(0, 1)
      : eligible;
  if (type === "pie" && (!series.length || !pool.additive?.[series[0]]))
    throw new Error("饼图仅支持可加总的数量类指标");
  if (!series.length) throw new Error("图表需要至少一个指标");
  if (layout.singleMeasure && series.length !== 1)
    throw new Error("当前图型与维度组合只能展示单个指标");
  const sides = layout.canStyleSeries ? measureAxes(series, pool, y, y2) : { y: series };
  return { ...(category && { x: category }), ...sides, ...(split && { groupBy: split }) };
}

export function assignChannels(
  type: ChannelForm,
  pool: ChannelPool,
  preferences: ChannelPreferences = {},
): ChannelAssignment | null {
  try {
    return resolveChartChannels(type, preferences, pool);
  } catch {
    return null;
  }
}

export function splitCandidates(type: ChannelForm, pool: ChannelPool): string[] {
  return pool.dimensions.filter(
    (dimension) => assignChannels(type, pool, { groupBy: dimension })?.groupBy === dimension,
  );
}

export const PRESENTATION_LIMITS = {
  maxSeries: 60,
  maxPieSlices: 12,
  maxVerticalCategories: 120,
  maxHorizontalCategories: 300,
  maxKpiMetrics: 12,
  maxTableLeafColumns: MAX_TABLE_LEAF_COLUMNS,
} as const;

function defaultChartType(pool: ChannelPool): ChannelForm | undefined {
  if (pool.timeShape === "series") return "line";
  if (pool.dimensions.length) return "bar";
  return pool.measures.length <= PRESENTATION_LIMITS.maxKpiMetrics ? "kpi" : undefined;
}

export function defaultPresentation(
  query: SemanticQuery,
  source: PresentationCatalog,
  options: Omit<PoolOptions, "viewType"> = {},
): Presentation {
  const pool = deriveChannelPoolFromQuery(query, source, options);
  const type = query.summary ? undefined : defaultChartType(pool);
  const channels = type && assignChannels(type, pool);
  const shown = channels ? channels.y.length + (channels.y2?.length ?? 0) : 0;
  // 图型只能画出部分默认指标时改用表格，避免静默丢列。
  if (!type || shown !== (pool.defaultMeasures ?? pool.measures).length) return { type: "table" };
  return { type };
}

function parsePresentationIntent(input: PresentationIntent): PresentationIntent {
  const intent = presentationIntent.parse(input);
  if (intent.orientation !== undefined && intent.type !== "bar")
    throw new Error("只有柱状图支持方向设置");
  if (intent.stack !== undefined && intent.type !== "bar") throw new Error("只有柱状图支持堆叠");
  if (intent.type === "table" && (intent.x || intent.y || intent.y2 || intent.groupBy))
    throw new Error("表格只接受列轴设置");
  if (intent.type !== "table" && intent.columns) throw new Error("只有表格支持列轴设置");
  return intent;
}

export function validatePresentationIntent(
  input: PresentationIntent,
  pool: ChannelPool,
  options: { includeTotals?: boolean } = {},
): PresentationIntent {
  const intent = parsePresentationIntent(input);
  if (intent.type === "table") {
    if (!intent.columns) return intent;
    const axes = validateTableAxes(
      intent.columns,
      pool.dimensions,
      pool.timeShape !== "single",
      options.includeTotals ?? false,
    );
    if (!axes.valid) throw new Error(axes.message);
    return { ...intent, columns: axes.columns };
  }
  const active = { ...intent, ...resolveChartChannels(intent.type, intent, pool) };
  const lock = barOrientationLockedReason(active);
  if (active.orientation === "horizontal" && lock) throw new Error(lock);
  return active;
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

export function barOrientationLockedReason(
  intent: PresentationIntent,
  preferences?: VisualPreferences,
  timeShape: TimeShape = "single",
): string | undefined {
  if (
    intent.type === "bar" &&
    (intent.y2?.length ||
      (!intent.groupBy &&
        !(timeShape === "single_compare" && intent.x) &&
        intent.y?.some((key) => preferences?.series?.[key]?.form === "line")))
  ) {
    return "使用双轴或折线系列时仅支持纵向柱状图";
  }
}

function barStackUnavailableReason(
  active: PresentationIntent,
  preferences: VisualPreferences,
  pool: ChannelPool,
  layout = chartLayout("bar", pool),
): string | undefined {
  if (active.type !== "bar") return "只有柱状图支持堆叠";
  if (layout.compareSeries) return "同期对比柱状图不支持堆叠";
  if (active.y2?.length) return "堆叠柱状图不能使用第二数值轴";
  if (layout.canStyleSeries && active.y?.some((key) => preferences.series?.[key]?.form === "line"))
    return "堆叠柱状图不能使用折线系列";
  if (active.y?.some((key) => !pool.additive?.[key])) return "堆叠柱状图仅支持可加总的数量类指标";
}

export function reconcilePresentation(
  view: Presentation,
  pool: ChannelPool,
  options: { includeTotals?: boolean } = {},
): Presentation {
  const { type } = view;
  const next: Presentation = { type };
  if (type === "table") {
    if (view.columns)
      next.columns = [
        ...new Set(
          view.columns.filter(
            (key) =>
              key === "metrics" ||
              (key === "time"
                ? pool.timeShape !== "single"
                : !options.includeTotals && pool.dimensions.includes(key)),
          ),
        ),
      ];
    if (view.preferences?.table_shading)
      next.preferences = normalizeVisualPreferences({
        table_shading: view.preferences.table_shading,
      });
    return next;
  }
  const layout = chartLayout(type, pool);
  if (pool.dimensions.length > 1) {
    if (layout.dimensionAxis && view.x && pool.dimensions.includes(view.x)) next.x = view.x;
    if (
      layout.split &&
      view.groupBy &&
      view.groupBy !== next.x &&
      pool.dimensions.includes(view.groupBy)
    )
      next.groupBy = view.groupBy;
  }
  const valid = (keys: string[] = []) => [
    ...new Set(keys.filter((key) => pool.measures.includes(key))),
  ];
  let y = valid(view.y);
  let y2 = valid(view.y2).filter((key) => !y.includes(key));
  if (!y.length || !layout.canStyleSeries) {
    y = [...y, ...y2];
    y2 = [];
  }
  if (type === "pie") y = y.filter((key) => pool.additive?.[key]);
  if (layout.singleMeasure) y = y.slice(0, 1);
  if (y.length) next.y = y;
  if (y2.length) next.y2 = y2;
  const labels = view.preferences?.value_labels;
  const prefs = normalizeVisualPreferences({
    series:
      layout.canStyleSeries && view.preferences?.series
        ? Object.fromEntries(
            Object.entries(view.preferences.series).filter(([key]) => pool.measures.includes(key)),
          )
        : undefined,
    value_labels:
      type === "kpi" || type === "pie"
        ? undefined
        : layout.split && labels === "main"
          ? "all"
          : labels,
  });
  if (Object.keys(prefs).length) next.preferences = prefs;
  if (type === "bar") {
    const active = { ...next, ...assignChannels(type, pool, next) };
    if (
      view.orientation &&
      (view.orientation !== "horizontal" ||
        !barOrientationLockedReason(active, prefs, pool.timeShape))
    )
      next.orientation = view.orientation;
    if (
      view.stack !== undefined &&
      (!view.stack || !barStackUnavailableReason(active, prefs, pool, layout))
    )
      next.stack = view.stack;
  }
  return next;
}

export function validateStaticPresentation(
  catalog: PresentationCatalog,
  query: SemanticQuery,
  view: Presentation,
  options: { as_of_month?: string } = {},
): void {
  const parsed = presentation.parse(view);
  const intent = stripVisualPreferences(parsed);
  const pool = deriveChannelPoolFromQuery(query, catalog, { ...options, viewType: intent.type });
  const active = validatePresentationIntent(intent, pool, {
    includeTotals: query.summary === "grand_total",
  });
  const prefs = validateVisualPreferences(active, parsed.preferences);
  if (Object.keys(parsed.preferences?.series ?? {}).some((key) => !pool.measures.includes(key)))
    throw new Error("系列样式引用了不存在的指标");
  if (active.type === "table") return;
  if (prefs.series && !chartLayout(active.type, pool).canStyleSeries)
    throw new Error("当前图型与维度组合不支持指标系列样式");
  if (active.orientation === "horizontal") {
    const reason = barOrientationLockedReason(active, prefs, pool.timeShape);
    if (reason) throw new Error(reason);
  }
  if (active.stack) {
    const reason = barStackUnavailableReason(active, prefs, pool);
    if (reason) throw new Error(reason);
  }
  if (active.type === "kpi" && (active.y?.length ?? 0) > PRESENTATION_LIMITS.maxKpiMetrics)
    throw new Error(`指标卡最多展示 ${PRESENTATION_LIMITS.maxKpiMetrics} 个指标，当前超出上限`);
}

export function isVerticalBarChart(
  intent: PresentationIntent,
  preferences?: VisualPreferences,
  timeShape: TimeShape = "single",
): boolean {
  if (intent.type !== "bar") return false;
  if (barOrientationLockedReason(intent, preferences, timeShape)) return true;
  if (intent.orientation) return intent.orientation === "vertical";
  return timeShape === "series" || (timeShape === "single_compare" && !intent.x);
}

function categoryLimit(vertical: boolean) {
  return vertical
    ? PRESENTATION_LIMITS.maxVerticalCategories
    : PRESENTATION_LIMITS.maxHorizontalCategories;
}

type Mark = NonNullable<SeriesPreferences["form"]>;

type ActiveSeries = {
  measure: ColumnMetadata;
  axis: 0 | 1;
  mark: Mark;
  color?: string;
};

type ChartChannels = Pick<
  ReturnType<typeof chartLayout>,
  "singleMeasure" | "canStyleSeries" | "timeAxis" | "compareSeries"
> & {
  channels: ChannelAssignment;
  preferences: VisualPreferences;
};

type CartesianCapabilities = ChartChannels & {
  type: "line" | "bar";
  series: ActiveSeries[];
  vertical: boolean;
  overlay: [number[], number[]] | null;
  orientationLockedReason?: string;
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
  intent: PresentationIntent & { type: ChannelForm },
  channels: ChannelAssignment,
  preferences: VisualPreferences,
  pool: ChannelPool,
  layout: ReturnType<typeof chartLayout>,
): ChartCapabilities {
  const { type } = intent;
  const byKey = new Map(result.columns.map((col) => [col.key, col]));
  const y2 = channels.y2 ?? [];
  const measures = [...channels.y, ...y2].map((key) => {
    const measure = byKey.get(key);
    if (!measure) throw new Error(`结果缺少指标「${key}」`);
    return measure;
  });
  const { singleMeasure, canStyleSeries, timeAxis, compareSeries } = layout;
  const base = { channels, preferences, singleMeasure, canStyleSeries, timeAxis, compareSeries };
  if (type === "pie" || type === "kpi") return { ...base, type, measures };
  const { timeShape } = pool;
  const series = measures.map((measure): ActiveSeries => {
    const axis = y2.includes(measure.key) ? 1 : 0;
    const style = canStyleSeries ? preferences.series?.[measure.key] : undefined;
    return { measure, axis, mark: style?.form ?? type, color: style?.color };
  });
  const vertical = isVerticalBarChart(intent, preferences, timeShape);
  const orientationLockedReason = barOrientationLockedReason(intent, preferences, timeShape);
  const overlay =
    timeAxis && !channels.groupBy && series.length === 1 && result.metadata.comparison_pairs?.length
      ? pairedBuckets(result, chronologicalBucketIndices(result.metadata.buckets))
      : null;
  const stackUnavailableReason = barStackUnavailableReason(intent, preferences, pool, layout);
  return {
    ...base,
    type,
    series,
    vertical,
    overlay,
    orientationLockedReason,
    stackUnavailableReason,
  };
}

function resolveChartSettings(result: QueryResult, view: Presentation) {
  const intent = parsePresentationIntent(stripVisualPreferences(view));
  if (intent.type === "table") throw new Error("表格不使用图表通道");
  const pool = normalizeChannelPool(result, intent.type, [
    ...(intent.y ?? []),
    ...(intent.y2 ?? []),
  ]);
  const layout = chartLayout(intent.type, pool);
  const channels = resolveChartChannels(intent.type, intent, pool, layout);
  const activeIntent = { ...intent, type: intent.type, ...channels };
  const preferences = validateVisualPreferences(activeIntent, view.preferences);
  return {
    intent: activeIntent,
    chart: chartSettings(result, activeIntent, channels, preferences, pool, layout),
  };
}

export type PresentationCapabilities = {
  candidates: ChannelPool;
  chart: ChartCapabilities | null;
};

export function getPresentationCapabilities(
  result: QueryResult,
  view: Presentation,
): PresentationCapabilities {
  const candidates = normalizeChannelPool(result, view.type, "all");
  try {
    const chart = view.type === "table" ? null : resolveChartSettings(result, view).chart;
    return { candidates, chart };
  } catch {
    return { candidates, chart: null };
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
  valueLabels?: VisualPreferences["value_labels"];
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

function pairedBuckets(result: QueryResult, ordered: number[]): [number[], number[]] | null {
  const { buckets } = result.metadata;
  const primary = ordered.filter((index) => buckets[index].kind === "primary");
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
  const { type, channels, preferences, timeAxis, compareSeries } = settings;
  const { x, groupBy } = channels;
  const buckets = result.metadata.buckets;
  const ordered = chronologicalBucketIndices(buckets);
  const { overlay } = settings;
  const categoryBuckets = timeAxis ? (overlay?.[0] ?? ordered) : [];
  const categories: ChartCoordinate[] = categoryBuckets.map((index) => ({ kind: "bucket", index }));
  const slots = new Map(categoryBuckets.map((index, position) => [index, { position, series: 0 }]));
  overlay?.[1].forEach((index, position) => {
    slots.set(index, { position, series: 1 });
  });
  if (compareSeries) {
    for (const [series, index] of ordered.entries()) slots.set(index, { position: 0, series });
  }
  const series: GridSeries[] = overlay
    ? overlay.map((buckets) => ({ ...settings.series[0], buckets }))
    : compareSeries
      ? ordered.map((index) => ({ ...settings.series[0], label: { kind: "bucket", index } }))
      : groupBy
        ? []
        : [...settings.series];
  const groupIndex = new Map<string, number>();
  const categoryIndex = new Map<string, number>();
  const sources: ChartGrid["sources"] = [];
  for (const [source, row] of result.rows.entries()) {
    let position = 0;
    let unit = 0;
    if (timeAxis || compareSeries) {
      const bucket = rowBucketIndex(row, buckets.length);
      const slot = bucket === null ? undefined : slots.get(bucket);
      if (!slot) throw new Error("图表数据缺少有效的期间坐标");
      position = slot.position;
      unit = slot.series;
    }
    if (x) {
      const key = resultDimensionKey(row[x]);
      position = categoryIndex.get(key) ?? categories.length;
      if (!categoryIndex.has(key)) {
        categoryIndex.set(key, position);
        categories.push({ kind: "dimension", source, column: x });
      }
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
      const coordinate = timeAxis ? "时间" : "分类";
      const split = groupBy
        ? "与拆分维度坐标"
        : compareSeries
          ? "与期间坐标"
          : timeAxis
            ? "坐标"
            : "";
      throw new Error(
        `同一${coordinate}${split}包含多行数据，无法绘制${type === "line" ? "折线图" : "柱状图"}`,
      );
    }
    entries[unit] = source;
  }
  if (series.length > PRESENTATION_LIMITS.maxSeries)
    throw new Error(
      `图表系列数（${series.length} 条）超过上限（${PRESENTATION_LIMITS.maxSeries} 条）`,
    );
  if (type === "bar") {
    const limit = categoryLimit(settings.vertical);
    if (categories.length > limit)
      throw new Error(`柱状图分类数（${categories.length} 项）超过上限（${limit} 项）`);
  }
  return { categories, series, sources, valueLabels: preferences.value_labels };
}

function resolveChart(
  result: QueryResult,
  { intent, chart: settings }: ReturnType<typeof resolveChartSettings>,
): ActivePlan {
  if (!result.rows.length) throw new Error("查询结果为空");
  if (result.columns.length > MAX_TABLE_LEAF_COLUMNS) {
    const { layout } = resolveTablePresentation(result, []);
    if (layout.state === "error") throw new Error(layout.message);
  }
  const { channels } = settings;
  if ("series" in settings) {
    const { type, stackUnavailableReason, vertical } = settings;
    if (intent.orientation === "horizontal" && settings.orientationLockedReason)
      throw new Error(settings.orientationLockedReason);
    if (intent.stack && stackUnavailableReason) throw new Error(stackUnavailableReason);
    const grid = resolveGrid(result, settings);
    return type === "line"
      ? { type, grid }
      : {
          type,
          grid,
          vertical,
          stacked: intent.stack === true && !settings.overlay,
        };
  }
  const { type, measures } = settings;
  if (type === "kpi") {
    const limit = PRESENTATION_LIMITS.maxKpiMetrics;
    if (measures.length > limit) throw new Error(`指标卡最多展示 ${limit} 个指标，当前超出上限`);
    if (result.totals?.metrics.length) {
      const byColumn = new Map(result.totals.metrics.map((metric) => [metric.column, metric]));
      const metrics = channels.y.map((key) => {
        const metric = byColumn.get(key);
        if (!metric) throw new Error("所选指标缺少整段合计");
        return metric;
      });
      return { type: "kpi", totals: { kind: "aggregate", metrics } };
    }
    if (result.rows.length !== 1) throw new Error("当前结果缺少整段合计，无法展示指标卡");
    return {
      type: "kpi",
      totals: { kind: "single_row", measures },
    };
  }
  const category = channels.x;
  if (!category) throw new Error("当前维度或指标结构不适合饼图");
  const limit = PRESENTATION_LIMITS.maxPieSlices;
  if (result.rows.length > limit)
    throw new Error(`饼图分类数（${result.rows.length} 项）超过上限（${limit} 项）`);
  const [measure] = measures;
  const seen = new Set<string>();
  let total = 0;
  const values = result.rows.map((row) => {
    const key = resultDimensionKey(row[category]);
    if (seen.has(key)) throw new Error("同一分类包含多行数据，无法绘制饼图");
    seen.add(key);
    const value = resultNumber(row[measure.key]);
    if (value !== null && value < 0) throw new Error("饼图不支持负数项");
    total += value ?? 0;
    return value;
  });
  if (!(total > 0)) throw new Error("饼图需要至少一个大于零的数值");
  return { type: "pie", category, measure, values, total };
}

type ChartFormAvailability = { enabled: true } | { enabled: false; reason: string };

export function inspectChartForm(
  source: ChannelPool,
  form: PresentationType,
): ChartFormAvailability;
export function inspectChartForm(
  source: QueryResult,
  form: PresentationType | Presentation,
): ChartFormAvailability;
export function inspectChartForm(
  source: QueryResult | ChannelPool,
  form: PresentationType | Presentation,
): ChartFormAvailability {
  const view = typeof form === "string" ? { type: form } : form;
  try {
    if (!("rows" in source)) {
      validatePresentationIntent(view, source);
      return { enabled: true };
    }
    if (view.type === "table") {
      const intent = parsePresentationIntent(stripVisualPreferences(view));
      validateVisualPreferences(intent, view.preferences);
      return { enabled: true };
    }
    resolveChart(source, resolveChartSettings(source, view));
    return { enabled: true };
  } catch (error) {
    return { enabled: false, reason: errorMessage(error) };
  }
}

function tableFallbackMessage(reason: string): string {
  return `${reason.replace(/[。，.]+$/u, "")}，当前以表格展示。`;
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
    fallbackReason: reason ? tableFallbackMessage(reason) : tableFallback,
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

  try {
    const settings = resolveChartSettings(result, view);
    const chart = resolveChart(result, settings);
    return {
      ...backing,
      ...chart,
      presentation: {
        ...settings.intent,
        ...(view.preferences && { preferences: settings.chart.preferences }),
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
