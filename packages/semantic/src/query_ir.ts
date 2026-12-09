import type { CatalogDto } from "./api_contracts.ts";
import { z } from "zod";
import {
  TIME_BUCKET_KEY,
  calcOperand,
  id,
  orgSelection,
  label,
  decimals,
  predicates,
  valueFormat,
} from "./primitives.ts";
import { resolveTimeSpec, singlePeriodTime, timeSpec, type TimeSpec } from "./time_contract.ts";
import {
  type SemanticCatalog,
  type Metric,
  dependencies,
  requireReference,
} from "./package_schema.ts";

const filter = z.union(predicates("dimension", 500));
const filters = z.array(filter).max(30).optional();
const output = { key: id, title: label.optional() };
export type CalcOperand = z.infer<typeof calcOperand>;
const havingFilter = z.union([
  z.strictObject({
    column: id,
    op: z.enum(["gt", "gte", "lt", "lte", "eq", "ne"]),
    value: z.number(),
  }),
  z.strictObject({ column: id, op: z.enum(["is_not_null", "is_null"]) }),
]);
const queryColumn = z.discriminatedUnion("kind", [
  z.strictObject({
    ...output,
    kind: z.literal("metric"),
    metric: id,
    time: singlePeriodTime.optional(),
    filters: filters.describe("仅作用于该指标列的专属维度筛选条件"),
  }),
  z.strictObject({
    ...output,
    kind: z.literal("percent_of_total"),
    metric: id,
    over_dimension: id,
  }),
  z.strictObject({
    ...output,
    title: label,
    kind: z.literal("calc"),
    expr: z
      .strictObject({
        op: z.enum(["+", "-", "*", "/", "pct_diff"]),
        left: calcOperand,
        right: calcOperand,
      })
      .refine(
        ({ left, right }) => typeof left === "string" || typeof right === "string",
        "计算列至少引用一个结果列",
      ),
    format: valueFormat.optional(),
    decimals: decimals.optional(),
  }),
]);
const sortDirection = z.enum(["asc", "desc"]);
const sortCount = z.int().positive();
const querySort = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("dimension"),
    dimension: id,
    direction: sortDirection,
    limit: z
      .strictObject({ count: sortCount })
      .optional()
      .describe("保留排序后的前 N 个维度值，每个值的下级细分全部保留"),
  }),
  z.strictObject({
    kind: z.literal("column"),
    column: id,
    direction: sortDirection,
    limit: z
      .strictObject({
        count: sortCount,
        level: id
          .optional()
          .describe(
            "排名层级：按该维度连同其上级层级汇总后排名，保留下级细分；省略时按完整分组排名",
          ),
      })
      .optional()
      .describe("多期间查询按最后一个主期间排名，锚点见结果 metadata.selection_scope"),
  }),
]);
export const semanticQuery = z.strictObject({
  org_filter: orgSelection
    .optional()
    .describe("在当前查看者已授权组织范围内进一步收窄组织或部门，与权限范围取交集"),
  dimensions: z.array(id).max(12).optional(),
  time: timeSpec,
  filters: filters.describe("作用于整次查询的共享维度筛选条件"),
  columns: z.array(queryColumn).min(1).max(30),
  having: z
    .array(havingFilter)
    .max(20)
    .optional()
    .describe("按结果列过滤结果行；受保护单元格不满足任何条件（含 is_null 与 is_not_null）"),
  sort: querySort.optional(),
  summary: z.literal("grand_total").optional(),
});
export type SemanticQuery = z.infer<typeof semanticQuery>;
export interface Diagnostic {
  code: string;
  field: string;
  message: string;
  suggestion: string;
}
function monthBuckets(t: TimeSpec) {
  return (
    t.kind === "month" ||
    t.kind === "latest_month" ||
    ("grain" in t && t.grain === "month") ||
    (t.kind === "range" && t.from === t.to) ||
    (t.kind === "trailing" && t.count === 1 && t.unit === "month")
  );
}
export function metricFeasibility(catalog: SemanticCatalog, metric: Metric) {
  const incompatible = new Map<string, string>();
  const visited = new Set<string>();
  let monthly = false,
    yearScoped = false,
    explicit = false,
    calendar = false;
  const chains = new Map<string, { levels: string[] }>();
  let available: Set<string> | undefined;
  function visit(m: Metric) {
    if (visited.has(m.id)) return;
    visited.add(m.id);
    for (const rule of m.incompatible_dimensions ?? [])
      if (catalog.dimensions.has(rule.dimension)) incompatible.set(rule.dimension, rule.reason);
    const constraints = m.time_contract.time_constraints;
    monthly ||= constraints?.grain === "month";
    yearScoped ||= !!constraints?.year_scoped || m.time_contract.window === "ytd";
    explicit ||= constraints?.comparison === "explicit_only";
    if ("dataset" in m) {
      const ds = requireReference(catalog.datasets, m.dataset);
      const source = requireReference(catalog.timeSources, ds.time_source);
      calendar ||= source.kind === "calendar";
      explicit ||= source.kind === "observation" || source.comparison_policy === "explicit_only";
      for (const chain of ds.hierarchies)
        if (chain.levels.every((key) => catalog.dimensions.has(key)))
          chains.set(JSON.stringify(chain.levels), { levels: chain.levels });
      const dims = ds.dimensions.filter((d) => !d.internal).map((d) => d.id);
      available = new Set(dims.filter((id) => !available || available.has(id)));
    }
    for (const id of dependencies(m)) visit(requireReference(catalog.metrics, id));
  }
  visit(metric);
  return {
    monthly,
    year_scoped: yearScoped,
    explicit,
    calendar,
    hierarchies: [...chains.values()],
    dimensions: [...(available ?? [])],
    incompatible_dimensions: [...incompatible].map(([dimension, reason]) => ({
      dimension,
      reason,
    })),
  };
}
export interface FeasibilityCatalog {
  hierarchies?: readonly { levels: readonly string[] }[];
  as_of_month?: string;
  dimensions: ReadonlyMap<
    string,
    {
      id: string;
      title?: string;
      entity_label?: string;
      type: string;
      internal?: boolean;
      numeric_filterable?: boolean;
      dimension_kind?: "categorical" | "overlapping";
    }
  >;
  metrics: ReadonlyMap<
    string,
    {
      id: string;
      title?: string;
      internal?: boolean;
      capabilities?: { percent_of_total?: boolean };
      format?: string;
      additive?: boolean;
      feasibility: CatalogDto["measures"][number]["feasibility"];
    }
  >;
}
export function buildFeasibilityCatalog(catalog: CatalogDto): FeasibilityCatalog {
  return {
    hierarchies: catalog.hierarchies,
    as_of_month: catalog.as_of_month,
    dimensions: new Map(catalog.dimensions.map((dimension) => [dimension.id, dimension])),
    metrics: new Map(catalog.measures.map((measure) => [measure.id, measure])),
  };
}

export function metricDatasets(c: SemanticCatalog, metrics: Iterable<Metric>) {
  const datasets = new Set<string>(),
    visited = new Set<string>();
  function visit(metric: Metric) {
    if (visited.has(metric.id)) return;
    visited.add(metric.id);
    if ("dataset" in metric) datasets.add(metric.dataset);
    for (const id of dependencies(metric)) visit(requireReference(c.metrics, id));
  }
  for (const metric of metrics) visit(metric);
  return datasets;
}
export function queryHierarchies(
  catalog: SemanticCatalog | FeasibilityCatalog,
  q: Pick<SemanticQuery, "columns">,
) {
  if (!("datasets" in catalog)) {
    return q.columns.flatMap((col) =>
      col.kind === "calc"
        ? []
        : (catalog.metrics.get(col.metric)?.feasibility.hierarchies ?? catalog.hierarchies ?? []),
    );
  }
  const metrics = q.columns.flatMap((col) => {
    const metric = col.kind !== "calc" && catalog.metrics.get(col.metric);
    return metric ? [metric] : [];
  });
  return [...metricDatasets(catalog, metrics)].flatMap(
    (id) => requireReference(catalog.datasets, id).hierarchies,
  );
}

export function isLockedGroupingDimension(query: SemanticQuery, key: string) {
  return (
    query.filters?.some(
      (filter) =>
        filter.dimension === key && filter.op === "one_of" && new Set(filter.value).size === 1,
    ) ?? false
  );
}

export function metricIsAdditive(metric: Metric) {
  return (
    "agg" in metric &&
    ["count", "sum"].includes(metric.agg.op) &&
    metric.time_contract.aggregation !== "average" &&
    !["percent", "percentage_point"].includes(metric.format)
  );
}

export function completeGroupingDimensions(
  q: Pick<SemanticQuery, "dimensions" | "filters" | "columns">,
  dimensions: FeasibilityCatalog["dimensions"],
  hierarchies: readonly { levels: readonly string[] }[],
): string[] {
  const selected = q.dimensions ?? [];
  const grouped = new Set<string>();
  const referenced = [
    ...selected,
    ...(q.filters ?? []).map((f) => f.dimension),
    ...q.columns.flatMap((col) =>
      col.kind === "metric" ? (col.filters ?? []).map((f) => f.dimension) : [],
    ),
  ];
  for (const key of referenced) {
    if (!dimensions.get(key)?.entity_label)
      for (const chain of hierarchies) {
        const index = chain.levels.indexOf(key);
        for (const level of chain.levels.slice(0, Math.max(0, index))) grouped.add(level);
      }
    if (selected.includes(key)) grouped.add(key);
  }
  return [...grouped];
}
function reservedDimensionResultKeys(
  dimensions: FeasibilityCatalog["dimensions"],
  expanded: Iterable<string>,
): Set<string> {
  const reserved = new Set<string>([TIME_BUCKET_KEY]);
  for (const key of expanded) {
    reserved.add(key);
    const label = dimensions.get(key)?.entity_label;
    if (label) reserved.add(label);
  }
  return reserved;
}
export function occupiedColumnKeys(
  catalog: SemanticCatalog | FeasibilityCatalog,
  q: Pick<SemanticQuery, "dimensions" | "filters" | "columns">,
  extraMetrics: readonly string[] = [],
): Set<string> {
  const candidate = extraMetrics.length
    ? {
        ...q,
        columns: [
          ...q.columns,
          ...extraMetrics.map((metric) => ({ kind: "metric" as const, key: metric, metric })),
        ],
      }
    : q;
  const hierarchies = queryHierarchies(catalog, candidate);
  const expanded = completeGroupingDimensions(candidate, catalog.dimensions, hierarchies);
  const occupied = reservedDimensionResultKeys(catalog.dimensions, expanded);
  for (const col of q.columns) occupied.add(col.key);
  return occupied;
}
export function rankingGrain(
  target: string,
  dimensions: readonly string[],
  hierarchies: readonly { levels: readonly string[] }[],
): string[] {
  const ancestors = new Set(
    hierarchies.flatMap(({ levels }) => levels.slice(0, Math.max(0, levels.indexOf(target)))),
  );
  return dimensions.filter((key) => key === target || ancestors.has(key));
}

export function validateQueryFeasibility(
  catalog: SemanticCatalog | FeasibilityCatalog,
  input: unknown,
  options: { as_of_month?: string } = {},
): Diagnostic[] {
  const parsed = semanticQuery.safeParse(input);
  if (!parsed.success)
    return parsed.error.issues.map((i) => ({
      code: "invalid_query",
      field: i.path.join("."),
      message: i.message,
      suggestion: "请按字段声明填写有效值。",
    }));
  const q = parsed.data,
    problems: Diagnostic[] = [];
  const issue = (code: string, field: string, message: string, suggestion: string) =>
    problems.push({ code, field, message, suggestion });
  const dims = q.dimensions ?? [],
    columns = new Map(q.columns.map((c) => [c.key, c]));
  if (new Set(dims).size !== dims.length)
    issue("duplicate_dimension", "dimensions", "分组维度重复", "每个分组维度只选一次。");
  if (columns.size !== q.columns.length)
    issue("duplicate_column", "columns", "结果列标识重复", "为每一列指定唯一标识。");
  function checkDimension(key: string, field: string) {
    const d = catalog.dimensions.get(key);
    if (!d || d.internal)
      issue("unknown_dimension", field, `维度不可用：${key}`, "请选择目录中可见的维度。");
    return d;
  }
  const dimTitle = (k: string) => catalog.dimensions.get(k)?.title ?? k;
  const hierarchies = queryHierarchies(catalog, q);
  const expanded = new Set(completeGroupingDimensions(q, catalog.dimensions, hierarchies));
  if (expanded.size > 12)
    issue(
      "too_many_dimensions",
      "dimensions",
      "层级补全后的分组维度超过 12 个",
      "请减少分组维度。",
    );
  const reserved = reservedDimensionResultKeys(catalog.dimensions, expanded);
  for (const k of columns.keys())
    if (reserved.has(k))
      issue("field_collision", "columns", `结果列与分组字段重名：${k}`, "请修改列标识。");
  const anchor =
    options.as_of_month ?? ("as_of_month" in catalog ? catalog.as_of_month : undefined);
  function periods(t: TimeSpec, field: string) {
    if (t.kind === "observation") return [];
    try {
      const result = resolveTimeSpec(t, { as_of_month: anchor ?? "5000-12" });
      return result.kind === "calendar" ? [...result.buckets, ...(result.comparison ?? [])] : [];
    } catch {
      issue(
        "invalid_period",
        field,
        "时间范围超出可查询的期间数或年份范围",
        "请缩短范围或使用更粗的时间粒度。",
      );
      return [];
    }
  }
  const primaryPeriods = periods(q.time, "time");
  for (const key of expanded) checkDimension(key, "dimensions");
  function checkFilters(selected: z.infer<typeof filters>, field: string) {
    for (const f of selected ?? []) {
      const d = checkDimension(f.dimension, field);
      if (!d || d.internal) continue;
      if (f.op === "one_of" || f.op === "none_of") {
        if (f.value.some((v) => typeof v !== (d.type === "date" ? "string" : d.type)))
          issue(
            "filter_type",
            field,
            `${d.title ?? d.id}的筛选值类型有误`,
            `请按维度类型填写筛选值。`,
          );
      } else if (!d.numeric_filterable)
        issue(
          "numeric_filter_unavailable",
          field,
          `${d.title ?? d.id}不支持范围筛选`,
          "请使用枚举筛选，或选择支持范围筛选的数值维度。",
        );
    }
  }
  checkFilters(q.filters, "filters");
  const visited = new Set<string>(),
    active = new Set<string>();
  function checkCalc(key: string) {
    if (visited.has(key)) return;
    if (active.has(key)) {
      issue(
        "column_cycle",
        key,
        `计算列存在循环引用：${columns.get(key)?.title ?? key}`,
        "请移除循环引用。",
      );
      return;
    }
    const c = columns.get(key);
    if (!c) {
      issue("unknown_column", key, `未知结果列：${key}`, "请选择本查询已声明的结果列。");
      return;
    }
    if (c.kind === "calc") {
      active.add(key);
      for (const operand of [c.expr.left, c.expr.right])
        if (typeof operand === "string") checkCalc(operand);
      active.delete(key);
    }
    visited.add(key);
  }
  for (const [i, c] of q.columns.entries()) {
    const field = `columns.${i}`;
    if (c.kind === "calc") {
      checkCalc(c.key);
      continue;
    }
    const m = catalog.metrics.get(c.metric);
    if (!m || m.internal) {
      issue("unknown_metric", field, `指标不可用：${c.metric}`, "请选择目录中可见的指标。");
      continue;
    }
    const local = c.kind === "metric" ? c.filters : undefined;
    checkFilters(local, `${field}.filters`);
    const members = new Set([
      ...expanded,
      ...[...(q.filters ?? []), ...(local ?? [])].map((f) => f.dimension),
    ]);
    const t = (c.kind === "metric" && c.time) || q.time;
    if (c.kind === "percent_of_total") {
      const conflict = hierarchies.some(
        (h) =>
          h.levels.includes(c.over_dimension) &&
          h.levels.slice(h.levels.indexOf(c.over_dimension) + 1).some((k) => expanded.has(k)),
      );
      if (catalog.dimensions.get(c.over_dimension)?.dimension_kind === "overlapping")
        issue(
          "query_calculation_overlapping_dimension",
          field,
          `「${dimTitle(c.over_dimension)}」的分类可重叠，不能加总计算占比。`,
          "请选择分类互斥的分组维度。",
        );
      else if (conflict)
        issue(
          "percent_of_total_hierarchy_conflict",
          field,
          `按「${dimTitle(c.over_dimension)}」计算占比时不能保留下级分组。`,
          "请改用最细分组维度计算占比，或移除下级维度。",
        );
      else if (!m.capabilities?.percent_of_total || !dims.includes(c.over_dimension))
        issue(
          "percent_of_total_unavailable",
          field,
          "当前指标或分组不支持该占比。",
          "请选择支持占比的指标和已分组的分母维度。",
        );
    }
    const rules =
      "feasibility" in m ? m.feasibility : metricFeasibility(catalog as SemanticCatalog, m);
    for (const d of rules.incompatible_dimensions)
      if (members.has(d.dimension))
        issue(
          "incompatible_dimension",
          field,
          d.reason,
          `请移除${dimTitle(d.dimension)}或改选指标。`,
        );
    for (const key of members)
      if (!rules.dimensions.includes(key))
        issue(
          "dimension_unavailable",
          field,
          `${m.title ?? m.id}不支持维度「${dimTitle(key)}」`,
          "请选择各组成指标均支持的维度。",
        );
    if (t.kind === "observation" && rules.calendar)
      issue("observation_unavailable", field, `${m.title ?? m.id}使用日历时间`, "请选择日历期间。");
    if (rules.explicit && "compare" in t && typeof t.compare === "string")
      issue(
        "explicit_comparison_required",
        field,
        "此指标需要明确指定对比期间。",
        "请选择观测期次或自定义对比期间。",
      );
    const selectedPeriods = t === q.time ? primaryPeriods : periods(t, `${field}.time`);
    if (
      rules.monthly &&
      (selectedPeriods.length ? selectedPeriods.some((p) => p.from !== p.to) : !monthBuckets(t))
    )
      issue("month_required", field, `${m.title ?? m.id}要求按月查询`, "请选择单月或按月分桶。");
    if (rules.year_scoped && selectedPeriods.some((p) => p.from.slice(0, 4) !== p.to.slice(0, 4)))
      issue("year_required", field, "所选汇总期间跨越自然年。", "请按年分桶或选择同一自然年。");
  }
  for (const h of q.having ?? [])
    if (!columns.has(h.column))
      issue("unknown_column", "having", `未知结果列：${h.column}`, "请选择查询中的结果列。");
  const sort = q.sort;
  if (sort?.kind === "dimension" && !expanded.has(sort.dimension))
    issue(
      "invalid_sort",
      "sort.dimension",
      `排序维度「${dimTitle(sort.dimension)}」不在分组维度中`,
      "请选择已分组的维度。",
    );
  if (sort?.kind === "column") {
    const level = sort.limit?.level;
    const column = columns.get(sort.column);
    if (!column)
      issue(
        "invalid_sort",
        "sort.column",
        `排序列「${sort.column}」不在结果列中`,
        "请选择本查询已声明的结果列。",
      );
    if (level !== undefined && !expanded.has(level))
      issue(
        "invalid_sort",
        "sort.limit.level",
        `排名层级「${dimTitle(level)}」不在分组维度中`,
        "请选择已分组的维度，或省略排名层级。",
      );
    else if (column && level !== undefined) {
      const grain = new Set(rankingGrain(level, [...expanded], hierarchies));
      const checked = new Set<string>();
      function losesDenominator(key: string): boolean {
        if (checked.has(key)) return false;
        checked.add(key);
        const col = columns.get(key);
        if (col?.kind === "percent_of_total") return !grain.has(col.over_dimension);
        return (
          col?.kind === "calc" &&
          [col.expr.left, col.expr.right].some(
            (operand) => typeof operand === "string" && losesDenominator(operand),
          )
        );
      }
      if (losesDenominator(sort.column))
        issue(
          "invalid_sort",
          "sort.limit.level",
          "排名层级缺少占比的分母维度",
          "请调整排名层级或改用其他排序列。",
        );
    }
  }
  return problems;
}
