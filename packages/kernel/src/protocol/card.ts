import {
  TrustBadgeSchema as trustBadge,
  type TrustBadge,
  TimeUnitSchema as timeUnit,
  ScalarSchema as scalar,
  ScalarTypeSchema,
  QuantityKindSchema as quantityKind,
  ParamDefSchema,
  type ParamDef,
} from "./schema_primitives.ts";
import { versionLabel, ViewSpecSchema, type ViewSpec } from "./view_spec.ts";
import { z } from "zod";
import { HybridUnitSchema } from "./hybrid_shape.ts";
import { DiffSummarySchema, type DiffSummary } from "./diff.ts";
import { ClockSpecSchema, type ClockSpec } from "./clock.ts";
import { type KernelOrgDirectoryView, KernelOrgDirectoryViewSchema } from "./org.ts";
import type {
  CaliberCard,
  CaliberFormulaRef,
  CaliberMetricItem,
  CaliberStage,
  ExecutionMeta,
  KernelRow,
  NarrativeReport,
  OutputColumn,
  PrivacyTier,
  ScalarType,
  SourceRole,
} from "./types.ts";

export interface CrystalBoxPayload {
  view_spec: ViewSpec;
  primary_measure?: string;
  run_id: string;
  trust_badge: TrustBadge;
  unit_id: string;
  unit_version: string;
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
  narrative: NarrativeReport;
  diff?: DiffSummary;
  comparison?: QueryComparison;
  hybrid_unit: z.infer<typeof HybridUnitSchema>;
  params: Record<string, unknown>;
  param_defs: ParamDef[];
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

export const TRUST_BADGE_LABEL: Record<TrustBadge, string> = {
  certified: "官方认证",
  derived: "基于官方派生",
  draft: "探索草稿",
};

/** Compact structural handle of a card, handed to an agent for structural edits; never rows. */
export interface CrystalAgentHandoff {
  run_id: string;
  title: string;
  trust_badge: TrustBadge;
  unit_id: string;
  unit_version: string;
  clock: ClockSpec;
  /** The organization narrowing of the card's view, which a query continued from it inherits. */
  org_scope?: ViewSpec["org_scope"];
  params: Record<string, unknown>;
}

export function agentHandoff(payload: CrystalBoxPayload): CrystalAgentHandoff {
  const metric = payload.view_spec.metrics.length === 1 ? payload.view_spec.metrics[0] : undefined;
  return {
    run_id: payload.run_id,
    title: payload.title,
    trust_badge: payload.trust_badge,
    unit_id: metric?.unit_id ?? payload.unit_id,
    unit_version: metric?.version ?? payload.unit_version,
    clock: payload.clock,
    ...(payload.view_spec.org_scope && { org_scope: payload.view_spec.org_scope }),
    params: payload.params,
  };
}

/** Follow-up prompt carrying only the card's structural handle, never result rows. */
export function agentHandoffPrompt(handoff: CrystalAgentHandoff): string {
  const params = Object.keys(handoff.params).length ? JSON.stringify(handoff.params) : "无";
  return [
    "请基于这张 PA 分析卡片继续调整分析结构：",
    `- 卡片：「${handoff.title}」（${TRUST_BADGE_LABEL[handoff.trust_badge]} · ${handoff.unit_id} ${versionLabel({ unit_id: handoff.unit_id, version: handoff.unit_version })}）`,
    `- run_id：${handoff.run_id}`,
    `- 观察时钟：${JSON.stringify(handoff.clock)}`,
    ...(handoff.org_scope ? [`- 组织范围 org_scope：${JSON.stringify(handoff.org_scope)}`] : []),
    `- 参数：${params}`,
    "切片、分组、趋势或对比请用 query，从上述 run_id 继续。若需改变指标计算结构，请用 query 的 recipe 提交配方；需要命名留存时，先用 define_metric 定义指标，再用 query 运行。若我尚未说明具体调整，请先向我确认。",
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
const OutputColumnSchema: z.ZodType<OutputColumn> = z.strictObject({
  key: z.string(),
  title: z.string(),
  scalar: ScalarTypeSchema,
  role: z.enum(["clock", "dimension", "measure"]),
  quantity: quantityKind.optional(),
  ordered_values: z.array(z.string().min(1)).min(1).optional(),
  suppressible: z.boolean(),
});

const KernelRowSchema: z.ZodType<KernelRow> = z.record(
  z.string(),
  z.strictObject({ value: scalar, suppressed: z.literal(true).optional() }),
);

const ExecutionMetaSchema: z.ZodType<ExecutionMeta> = z.strictObject({
  vintage: z.string(),
  clock_points: z.array(z.string()),
  effective_watermarks: stringRecord,
  censored_counts: z.array(
    z.strictObject({
      node_id: z.string(),
      clock_label: z.string(),
      count: z.number().int().min(0).nullable(),
      suppressed: z.literal(true).optional(),
      amount: z.number(),
      unit: timeUnit,
    }),
  ),
  suppressed_cell_count: z.number().int().min(0),
});

const CaliberFormulaRefSchema: z.ZodType<CaliberFormulaRef> = z.lazy(() =>
  z.strictObject({
    unit_id: z.string(),
    version: z.string(),
    title: z.string(),
    status: trustBadge,
    summary: z.string(),
    source: z.string().optional(),
    time_window: z.string().optional(),
    org_context: z.string().optional(),
    children: z.array(CaliberFormulaRefSchema).optional(),
  }),
);
const CaliberMetricItemSchema: z.ZodType<CaliberMetricItem> = z.strictObject({
  key: z.string(),
  title: z.string(),
  formula: z.string(),
  source: z.string().optional(),
  time_window: z.string().optional(),
  org_context: z.string().optional(),
  refs: z.array(CaliberFormulaRefSchema),
});
const CaliberStageSchema: z.ZodType<CaliberStage> = z.strictObject({
  stage: z.string(),
  detail: z.string(),
});
const CaliberCardSchema: z.ZodType<CaliberCard> = z.strictObject({
  diff_highlight: z.string().optional(),
  metrics: z.array(CaliberMetricItemSchema),
  exploration_stages: z.array(CaliberStageSchema).min(2).max(4).optional(),
  scope: z.array(z.string()),
  filters: z.array(z.string()),
  time_and_org: z.string(),
  notices: z.array(z.string()),
  watermarks: z.array(z.strictObject({ source: z.string(), through: z.string() })),
});

export const NarrativeReportSchema: z.ZodType<NarrativeReport> = z.strictObject({
  title: z.string(),
  trust_badge: trustBadge,
  diff_from_certified: z.string().optional(),
  effective_dates: stringRecord,
  caliber: CaliberCardSchema,
  steps: z.array(z.string()),
});

const QueryComparisonDeltaSchema = z.strictObject({
  key_values: z.record(z.string(), scalar),
  measure_key: z.string().min(1),
  measure_title: z.string(),
  quantity: quantityKind.optional(),
  diff: z.number(),
  pct_change: z.number().nullable(),
  clock_label: z.string().optional(),
  reference_clock_label: z.string().optional(),
  reference_measure_key: z.string().optional(),
  reference_measure_title: z.string().optional(),
  current_value: z.number(),
  reference_value: z.number(),
});
export type QueryComparisonDelta = z.infer<typeof QueryComparisonDeltaSchema>;
export const QueryComparisonSchema = z.strictObject({
  kind: z.enum(["yoy", "mom", "baseline", "latest", "run", "peer"]),
  current_label: z.string(),
  reference_label: z.string(),
  comparable: z.boolean(),
  note: z.string().optional(),
  formula: z.literal("current - reference"),
  /** Left out when the reference could not run; `note` says why. */
  reference_run_id: z.string().min(1).optional(),
  reference_clock: ClockSpecSchema.optional(),
  reference_row_count: z.number().int().nonnegative(),
  reference_publication_version: z.string().min(1).optional(),
  diff: z.union([DiffSummarySchema, z.array(DiffSummarySchema)]).optional(),
  deltas: z.array(QueryComparisonDeltaSchema),
  overall_delta: z.array(QueryComparisonDeltaSchema).optional(),
  suppressed_delta_count: z.number().int().nonnegative(),
  /** Aligned rows only one side holds; left out where a top-N limit may have cut the other side. */
  unmatched_current_count: z.number().int().positive().optional(),
  unmatched_reference_count: z.number().int().positive().optional(),
  /** Rows of both sides under a group key that is not unique on one of them. */
  ambiguous_key_count: z.number().int().positive().optional(),
  /** Values of matched rows without a number on both sides. */
  unpaired_value_count: z.number().int().positive().optional(),
  /** Marks a stored comparison that holds only the first of its deltas. */
  truncated: z.boolean().optional(),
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
  primary_measure: z.string().min(1).optional(),
  run_id: z.string().min(1),
  trust_badge: trustBadge,
  unit_id: z.string().min(1),
  unit_version: z.string().min(1),
  title: z.string(),
  description: z.string().optional(),
  clock: ClockSpecSchema,
  publication_version: z.string().min(1),
  effective_watermarks: stringRecord,
  columns: z.array(OutputColumnSchema),
  rows: z.array(KernelRowSchema),
  overall_row: KernelRowSchema.optional(),
  meta: ExecutionMetaSchema,
  narrative: NarrativeReportSchema,
  diff: DiffSummarySchema.optional(),
  comparison: QueryComparisonSchema.optional(),
  hybrid_unit: HybridUnitSchema,
  params: z.record(z.string(), z.unknown()),
  param_defs: z.array(ParamDefSchema),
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
 * Columns every non-survival source of a card offers alike, so a slice applies to each of its
 * metrics. A source the viewer cannot read leaves nothing to offer; without any workspace source
 * the card's own dimension columns stand in.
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
  return {
    dimensions,
    org_hierarchy:
      readable.map((s) => s.org_hierarchy ?? []).toSorted((a, b) => b.length - a.length)[0] ?? [],
    membership_only: readable.some((s) => s.privacy_tier === "strict_anonymous"),
  };
}

/** The control context an MCP card host receives beside the card it shows. */
export interface CardHostContext extends CardContext {
  org_directory: KernelOrgDirectoryView;
  available_metrics: { id: string; title: string }[];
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
  available_metrics: z.array(z.strictObject({ id: z.string(), title: z.string() })),
});

/** Grouping columns a card ran with: its view's, or a certified metric's dimensions parameter. */
export function activeGroupBy(payload: CrystalBoxPayload): string[] {
  if (payload.view_spec.group_by !== undefined) return [...payload.view_spec.group_by];
  const param = payload.param_defs.find((p) => p.type === "dimensions");
  const raw = param && (payload.params[param.name] ?? param.default);
  if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === "string");
  return payload.columns.filter((c) => c.role === "dimension").map((c) => c.key);
}

/**
 * Whether the card's grouping can be edited. A single metric takes another grouping only through
 * its dimensions parameter; without one its grouping is part of its definition.
 */
export function regroupable(payload: CrystalBoxPayload): boolean {
  return (
    payload.view_spec.metrics.length > 1 || payload.param_defs.some((p) => p.type === "dimensions")
  );
}
