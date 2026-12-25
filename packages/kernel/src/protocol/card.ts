import {
  TrustBadgeSchema as trustBadge,
  type TrustBadge,
  ScalarSchema as scalar,
  ScalarTypeSchema,
  QuantityKindSchema as quantityKind,
  ValueUnitSchema,
  TRUST_BADGE_LABEL,
} from "./schema_primitives.ts";
import { versionLabel, ViewSpecSchema, type ViewSpec } from "./view_spec.ts";
import { z } from "zod";
import { MetricChangeSchema, type DefinitionDiff, type MetricChange } from "./diff.ts";
import {
  DefinitionSchema,
  ObservationExclusionSchema,
  RunFactsSchema,
  type BoundArg,
  type Definition,
  type MetricUse,
  type RunFacts,
} from "./reading.ts";
import { ClockSpecSchema, type ClockSpec } from "./clock.ts";
import { type KernelOrgDirectoryView, KernelOrgDirectoryViewSchema } from "./org.ts";
import {
  own,
  type ExecutionMeta,
  type KernelRow,
  type OutputColumn,
  type PrivacyTier,
  type ScalarType,
  type SourceRole,
} from "./types.ts";

export interface CrystalBoxPayload {
  view_spec: ViewSpec;
  /** Only departments selected by this view and visible in the reader's live directory. */
  department_labels?: Record<string, string>;
  /** The column that answers for a card of a single metric. */
  primary_measure?: string;
  run_id: string;
  trust_badge: TrustBadge;
  title: string;
  description?: string;
  clock: ClockSpec;
  publication_version: string;
  effective_watermarks: Record<string, string>;
  columns: OutputColumn[];
  rows: KernelRow[];
  /**
   * Benchmark row of the same query at `group_by: []`. Under k-anonymity it accompanies only a
   * result that shows every cell, which rules out differencing it against these rows but not
   * against other queries.
   */
  overall_row?: KernelRow;
  meta: ExecutionMeta;
  /** One use per measure column, kept under the column's key; `columnDefinition` reads one. */
  reading: Definition;
  run_facts: RunFacts;
  /** Each derived metric shown against its official parent. */
  diffs?: MetricChange[];
  comparison?: QueryComparison;
  can_drilldown: boolean;
  /** Output columns that key a drilldown cell, in the order `drilldown.ts` expects them. */
  drilldown_dimensions?: string[];
}

/** A derived run re-run against its certified parent under the same clock and shared params. */
export interface BaselineComparison {
  derived_run_id: string;
  baseline_run_id: string;
  parent: { id: string; version: string; title: string };
  baseline: CrystalBoxPayload;
  comparison: QueryComparison;
}

export const CSV_MIME_TYPE = "text/csv; charset=utf-8";

export function comparisonPair(comparison: Pick<QueryComparison, "measure_pairs">, key: string) {
  return comparison.measure_pairs.find(({ current }) => current.key === key);
}

/** Charts mark affected values. A result note also explains selection. A run contains both and unscoped facts. */
export function observationExclusions(
  {
    run_facts,
    comparison,
  }: Pick<CrystalBoxPayload, "run_facts"> & {
    comparison?: Pick<QueryComparison, "measure_pairs" | "reference_exclusions">;
  },
  measure?: string,
  side: "current" | "reference" = "current",
  scope?: "value" | "result",
) {
  const gates =
    side === "reference"
      ? (comparison?.reference_exclusions ?? [])
      : run_facts.gates.filter((gate) => gate.kind === "censored");
  if (measure === undefined) {
    if (!scope) return gates;
    return gates.filter(
      (gate) => gate.columns.length || (scope === "result" && gate.selection?.length),
    );
  }
  const key =
    side === "current" ? measure : comparison && comparisonPair(comparison, measure)?.reference.key;
  if (key === undefined) return [];
  return gates.filter(
    (gate) => gate.columns.includes(key) || (scope === "result" && gate.selection?.includes(key)),
  );
}

/** The calls of metrics behind a card, each by the first of the columns it yields. */
export const cardCalls = ({ reading }: Pick<CrystalBoxPayload, "reading">): MetricUse[] =>
  Object.values(reading.uses).filter((use) => use.key === use.site.step);

/** What one measure column of a card computes: the metric behind it, read by itself. */
export interface ColumnDefinition
  extends Pick<
    MetricUse,
    "reading" | "unit_id" | "version" | "title" | "status" | "measure_key" | "bound_args"
  > {
  /** How the metric departs from its official parent, all its measures included. */
  diff?: DefinitionDiff;
}

export function columnDefinition(
  { reading: view, diffs }: Pick<CrystalBoxPayload, "reading" | "diffs">,
  key: string,
): ColumnDefinition | undefined {
  const use = own(view.uses, key);
  if (!use) return undefined;
  const { reading, unit_id, version, title, status, measure_key, bound_args, site } = use;
  const diff = diffs?.find(({ use_id }) => use_id === site.step)?.diff;
  return {
    reading,
    unit_id,
    version,
    title,
    status,
    measure_key,
    bound_args,
    ...(diff && { diff }),
  };
}

/** Conditions of the authorized view, shared by the model's query, inspection and handoff. */
export function agentScope(
  payload: Pick<CrystalBoxPayload, "view_spec" | "clock" | "columns" | "department_labels">,
) {
  const { view_spec, clock, department_labels } = payload;
  const { description, filters, org_scope, sort, limit } = view_spec;
  return {
    group_by: activeGroupBy(payload),
    clock,
    ...(description && { description }),
    ...(filters?.length ? { filters } : {}),
    ...(org_scope && { org_scope }),
    ...(department_labels && { department_labels }),
    ...(sort?.length ? { sort } : {}),
    ...(limit !== undefined && { limit }),
  };
}

/** Compact structural handle of a card, handed to an agent for structural edits; never rows. */
export interface CrystalAgentHandoff extends ReturnType<typeof agentScope> {
  run_id: string;
  title: string;
  trust_badge: TrustBadge;
  /** Each metric as the card calls it; `measure` is a column it yields. */
  metrics: {
    measure: string;
    title: string;
    unit_id: string;
    version: string;
    params: Record<string, unknown>;
  }[];
}

export function agentHandoff(payload: CrystalBoxPayload): CrystalAgentHandoff {
  const { run_id, title, trust_badge } = payload;
  return {
    run_id,
    title,
    trust_badge,
    ...agentScope(payload),
    metrics: cardCalls(payload).map(({ key, title, unit_id, version, bound_args }) => ({
      measure: key,
      title,
      unit_id,
      version,
      params: Object.fromEntries(
        Object.entries(bound_args).flatMap(([name, { type, value }]) =>
          type === "dimensions" ? [] : [[name, value]],
        ),
      ),
    })),
  };
}

/** Follow-up prompt carrying only the card's structural handle, never result rows. */
export function agentHandoffPrompt(handoff: CrystalAgentHandoff): string {
  const {
    title,
    trust_badge,
    run_id,
    metrics,
    group_by,
    clock,
    org_scope,
    department_labels,
    description,
    filters,
    sort,
    limit,
  } = handoff;
  return [
    "请基于这张 PA 分析卡片继续调整分析结构：",
    `- 卡片：「${title}」（${TRUST_BADGE_LABEL[trust_badge]}）`,
    `- run_id：${run_id}`,
    ...metrics.map((metric) => {
      const { measure, params } = metric;
      const bound = Object.keys(params).length ? `，参数 ${JSON.stringify(params)}` : "";
      return `- 指标：「${metric.title}」（${metric.unit_id} ${versionLabel(metric)}，列 ${measure}${bound}）`;
    }),
    `- 分组 group_by：${JSON.stringify(group_by)}`,
    `- 观察时钟：${JSON.stringify(clock)}`,
    ...(org_scope ? [`- 组织范围 org_scope：${JSON.stringify(org_scope)}`] : []),
    ...(department_labels && Object.keys(department_labels).length
      ? [`- 部门名称：${JSON.stringify(department_labels)}`]
      : []),
    ...(filters ? [`- 筛选 filters：${JSON.stringify(filters)}`] : []),
    ...(sort ? [`- 排序 sort：${JSON.stringify(sort)}`] : []),
    ...(limit !== undefined ? [`- 取前 ${limit} 项（limit）`] : []),
    ...(description ? [`- 视图说明：${JSON.stringify(description)}`] : []),
    "切片、分组、趋势或对比请用 query，从上述 run_id 继续。若需改变指标计算结构，请先用 catalog 的 inspect 传入 run_id 与 measure 取得该列指标的配方，再用 query 的 recipe 提交；需要命名留存时，先用 define_metric 定义指标，再用 query 运行。若我尚未说明具体调整，请先向我确认。",
  ].join("\n");
}

export interface CsvExportResult {
  run_id: string;
  filename: string;
  mime_type: typeof CSV_MIME_TYPE;
  content: string;
  row_count: number;
}

const stringRecord = z.record(z.string(), z.string());
const OutputColumnSchema: z.ZodType<OutputColumn> = z
  .strictObject({
    key: z.string(),
    title: z.string(),
    scalar: ScalarTypeSchema,
    role: z.enum(["clock", "dimension", "measure"]),
    quantity: quantityKind.optional(),
    value_unit: ValueUnitSchema.optional(),
    ordered_values: z.array(z.string().min(1)).min(1).optional(),
    suppressible: z.boolean(),
  })
  .refine((c) => !c.value_unit || c.scalar === "number", "value_unit 只能用于数值列");

const KernelRowSchema: z.ZodType<KernelRow> = z.record(
  z.string(),
  z.strictObject({ value: scalar, suppressed: z.literal(true).optional() }),
);

const ExecutionMetaSchema: z.ZodType<ExecutionMeta> = z.strictObject({
  vintage: z.string(),
  clock_points: z.array(z.string()),
  effective_watermarks: stringRecord,
  suppressed_cell_count: z.number().int().min(0),
});

const ComparedMeasureSchema = z.strictObject({ key: z.string().min(1), title: z.string() });

const QueryComparisonDeltaSchema = z.strictObject({
  key_values: z.record(z.string(), scalar),
  measure_key: z.string().min(1),
  measure_title: z.string(),
  quantity: quantityKind.optional(),
  value_unit: ValueUnitSchema.optional(),
  diff: z.number(),
  pct_change: z.number().nullable(),
  clock_label: z.string().optional(),
  reference_clock_label: z.string().optional(),
  current_value: z.number(),
  reference_value: z.number(),
});
export type QueryComparisonDelta = z.infer<typeof QueryComparisonDeltaSchema>;
export const QueryComparisonSchema = z.strictObject({
  kind: z.enum(["yoy", "mom", "baseline", "latest", "run", "peer"]),
  current_label: z.string(),
  reference_label: z.string(),
  /** All differences named by the side labels are already visible in the paired columns. */
  labels_by_measure: z.literal(true).optional(),
  comparable: z.boolean(),
  note: z.string().optional(),
  formula: z.literal("current - reference"),
  /** Left out when the reference could not run; `note` says why. */
  reference_run_id: z.string().min(1).optional(),
  reference_clock: ClockSpecSchema.optional(),
  reference_row_count: z.number().int().nonnegative(),
  /** Each side names its own columns, even when no row can contribute a difference. */
  measure_pairs: z.array(
    z.strictObject({
      current: ComparedMeasureSchema,
      reference: ComparedMeasureSchema,
    }),
  ),
  unpaired_measures: z
    .strictObject({ current: z.array(z.string()), reference: z.array(z.string()) })
    .optional(),
  /** The reference's own observation dates and column keys. */
  reference_exclusions: z.array(ObservationExclusionSchema).optional(),
  reference_publication_version: z.string().min(1).optional(),
  diffs: z.array(MetricChangeSchema).optional(),
  deltas: z.array(QueryComparisonDeltaSchema),
  overall_delta: z.array(QueryComparisonDeltaSchema).optional(),
  suppressed_delta_count: z.number().int().nonnegative(),
  /** Aligned rows only one side holds; left out where a top-N limit may have cut the other side. */
  unmatched_current_count: z.number().int().positive().optional(),
  unmatched_reference_count: z.number().int().positive().optional(),
  /** Rows without a partner where the other side reached its query limit. */
  unmatched_limited_count: z.number().int().positive().optional(),
  /** Rows of both sides under a group key that is not unique on one of them. */
  ambiguous_key_count: z.number().int().positive().optional(),
  /** Values of matched rows without a number on both sides. */
  unpaired_value_count: z.number().int().positive().optional(),
  /** The `compare_to` slice of a `peer` comparison, kept so an edited card can be compared again. */
  slice: z.record(z.string(), z.unknown()).optional(),
});
export type QueryComparison = z.infer<typeof QueryComparisonSchema>;
/** A comparison whose reference ran, the only kind that is recorded. */
export type AlignedComparison = QueryComparison &
  Required<Pick<QueryComparison, "reference_run_id" | "reference_clock">>;
export type QueryComparisonKind = QueryComparison["kind"];

/** Contract for the Crystal-Box card payload crossing the MCP App / widget boundary. */
export const CrystalBoxPayloadSchema: z.ZodType<CrystalBoxPayload> = z.strictObject({
  view_spec: ViewSpecSchema,
  department_labels: z.record(z.string(), z.string()).optional(),
  primary_measure: z.string().min(1).optional(),
  run_id: z.string().min(1),
  trust_badge: trustBadge,
  title: z.string(),
  description: z.string().optional(),
  clock: ClockSpecSchema,
  publication_version: z.string().min(1),
  effective_watermarks: stringRecord,
  columns: z.array(OutputColumnSchema),
  rows: z.array(KernelRowSchema),
  overall_row: KernelRowSchema.optional(),
  meta: ExecutionMetaSchema,
  reading: DefinitionSchema,
  run_facts: RunFactsSchema,
  diffs: z.array(MetricChangeSchema).optional(),
  comparison: QueryComparisonSchema.optional(),
  can_drilldown: z.boolean(),
  drilldown_dimensions: z.array(z.string()).optional(),
});

export const BaselineComparisonSchema: z.ZodType<BaselineComparison> = z.strictObject({
  derived_run_id: z.string().min(1),
  baseline_run_id: z.string().min(1),
  parent: z.strictObject({ id: z.string().min(1), version: z.string().min(1), title: z.string() }),
  baseline: CrystalBoxPayloadSchema,
  comparison: QueryComparisonSchema,
});

/** Candidate filter values of one column of a card; `truncated` when it holds more than listed. */
export const DimensionValuesSchema = z.strictObject({
  column: z.string(),
  values: z.array(scalar),
  truncated: z.boolean(),
});
export type DimensionValues = z.infer<typeof DimensionValuesSchema>;

export const CsvExportResultSchema: z.ZodType<CsvExportResult> = z.strictObject({
  run_id: z.string().min(1),
  filename: z.string().min(1),
  mime_type: z.literal(CSV_MIME_TYPE),
  content: z.string(),
  row_count: z.number().int().min(0),
});

/** Most candidate values a column lists. */
export const MAX_DIMENSION_CANDIDATES = 100;

/** A column of a card's sources that the card may filter on and, when `groupable`, group by. */
export interface CrystalDimensionOption {
  key: string;
  title: string;
  scalar: ScalarType;
  groupable: boolean;
  ordered_values?: readonly string[];
}

/** A column of a source, as far as a card's query controls depend on it. */
export interface CardSourceColumn {
  name: string;
  title: string;
  scalar: ScalarType;
  hidden?: boolean;
  groupable?: boolean;
  display_order?: number;
  ordered_values?: readonly string[];
  identity?: string;
}

/** A source a card reads, as far as its query controls depend on it. */
export interface CardSourceMeta {
  id: string;
  role: SourceRole;
  privacy_tier: PrivacyTier;
  time_column: string;
  org_hierarchy?: readonly string[];
  safe_slice_dimensions?: readonly string[];
  columns: readonly CardSourceColumn[];
}

/** What a card's query controls may offer, derived from the sources its viewer can read. */
export interface CardContext {
  dimensions: CrystalDimensionOption[];
  /** Organization levels from coarse to fine; grouping by one can drill into the next. */
  org_hierarchy: readonly string[];
  /** Strict-anonymous sources take only membership filters on their safe slice dimensions. */
  membership_only: boolean;
}

const RANGE_SCALARS: ReadonlySet<ScalarType> = new Set(["number", "date", "timestamp"]);

function dimensionOf(source: CardSourceMeta, col: CardSourceColumn): CrystalDimensionOption | null {
  if (col.identity || col.hidden || col.name === source.time_column) return null;
  const anonymous = source.privacy_tier === "strict_anonymous";
  const groupable =
    (col.scalar === "string" || col.scalar === "boolean") &&
    col.groupable !== false &&
    (!anonymous || Boolean(source.safe_slice_dimensions?.includes(col.name)));
  if (!groupable && (anonymous || !RANGE_SCALARS.has(col.scalar))) return null;
  return {
    key: col.name,
    title: col.title,
    scalar: col.scalar,
    groupable,
    ...(col.ordered_values && { ordered_values: col.ordered_values }),
  };
}

/** Non-survival source IDs read by a card run. */
export function cardSourceIds(
  payload: Pick<CrystalBoxPayload, "effective_watermarks">,
  sources: readonly CardSourceMeta[],
): string[] {
  const byId = new Map(sources.map((s) => [s.id, s]));
  return Object.keys(payload.effective_watermarks).filter(
    (id) => byId.get(id)?.role !== "entity_survival",
  );
}

/**
 * Shared columns may regroup every source. An axis already published by the result can also
 * slice those output rows when one source lacks it. An unreadable source leaves nothing to
 * offer; without any workspace source the card's own dimension columns stand in.
 */
export function cardContext(
  payload: Pick<CrystalBoxPayload, "effective_watermarks" | "columns">,
  sources: readonly CardSourceMeta[],
): CardContext {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const active = cardSourceIds(payload, sources).map((id) => byId.get(id));
  const readable = active.filter((s): s is CardSourceMeta => s !== undefined);
  if (sources.length > 0 && readable.length < active.length)
    return { dimensions: [], org_hierarchy: [], membership_only: false };
  if (readable.length === 0)
    return {
      dimensions: payload.columns
        .filter((c) => c.role === "dimension")
        .map((c) => ({
          key: c.key,
          title: c.title,
          scalar: c.scalar,
          groupable: true,
          ...(c.ordered_values && { ordered_values: c.ordered_values }),
        })),
      org_hierarchy: [],
      membership_only: false,
    };
  const [first, ...rest] = readable as [CardSourceMeta, ...CardSourceMeta[]];
  const membership_only = readable.some((s) => s.privacy_tier === "strict_anonymous");
  const order = new Map(first.columns.map((c) => [c.name, c.display_order ?? 100]));
  const dimensions = first.columns
    .flatMap((col) => dimensionOf(first, col) ?? [])
    .flatMap((dim) => {
      const others = rest.map((source) => {
        const col = source.columns.find((c) => c.name === dim.key);
        return col && dimensionOf(source, col);
      });
      if (others.some((other) => !other || other.scalar !== dim.scalar)) return [];
      return [{ ...dim, groupable: dim.groupable && others.every((other) => other?.groupable) }];
    })
    .toSorted(
      (a, b) =>
        Number(b.groupable) - Number(a.groupable) ||
        (order.get(a.key) ?? 100) - (order.get(b.key) ?? 100) ||
        a.title.localeCompare(b.title, "zh-CN"),
    );
  if (rest.length && !membership_only) {
    for (const { key, role, scalar, title } of payload.columns) {
      if (role !== "dimension" || dimensions.some((d) => d.key === key)) continue;
      const offered = readable.flatMap((source) =>
        source.columns.filter((c) => c.name === key).map((c) => dimensionOf(source, c)),
      );
      if (
        offered.length &&
        offered.length < readable.length &&
        offered.every((d) => d?.scalar === scalar)
      )
        dimensions.push({ key, title, scalar, groupable: false });
    }
  }
  return {
    dimensions,
    org_hierarchy:
      readable.map((s) => s.org_hierarchy ?? []).toSorted((a, b) => b.length - a.length)[0] ?? [],
    membership_only,
  };
}

/** A metric the viewer may add. */
const CardMetricOptionSchema = z.strictObject({
  id: z.string(),
  title: z.string(),
  primary_measure: z.string().min(1).optional(),
});
export type CardMetricOption = z.infer<typeof CardMetricOptionSchema>;

/** The control context an MCP card host receives beside the card it shows. */
export interface CardHostContext extends CardContext {
  org_directory: KernelOrgDirectoryView;
  available_metrics: CardMetricOption[];
}

export const CardHostContextSchema: z.ZodType<CardHostContext> = z.strictObject({
  dimensions: z.array(
    z.strictObject({
      key: z.string(),
      title: z.string(),
      scalar: ScalarTypeSchema,
      groupable: z.boolean(),
      ordered_values: z.array(z.string()).optional(),
    }),
  ),
  org_hierarchy: z.array(z.string()),
  membership_only: z.boolean(),
  org_directory: KernelOrgDirectoryViewSchema,
  available_metrics: z.array(CardMetricOptionSchema),
});

const groupingOf = ({ bound_args }: MetricUse): BoundArg | undefined =>
  Object.values(bound_args).find(({ type }) => type === "dimensions");

/** A selected grouping takes precedence over extra labels. A fixed one is the output grain. */
export function activeGroupBy({
  view_spec,
  columns,
}: Pick<CrystalBoxPayload, "view_spec" | "columns">): string[] {
  return view_spec.group_by
    ? [...view_spec.group_by]
    : columns.filter((c) => c.role === "dimension").map((c) => c.key);
}

/**
 * Whether the card's grouping can be edited. A metric takes another grouping only through its
 * dimensions parameter; without one its grouping is part of its definition, and of every view that
 * shows it.
 */
export function regroupable(payload: Pick<CrystalBoxPayload, "reading">): boolean {
  const calls = cardCalls(payload);
  return calls.length > 0 && calls.every(groupingOf);
}
