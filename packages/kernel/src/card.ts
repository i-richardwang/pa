import {
  TrustBadgeSchema as trustBadge,
  type TrustBadge,
  TimeUnitSchema as timeUnit,
  ScalarSchema as scalar,
  ScalarTypeSchema,
  QuantityKindSchema as quantityKind,
} from "./schema_primitives.ts";
import { ViewSpecSchema, type ViewSpec } from "./view_spec.ts";
import { z } from "zod";
import { HybridUnitSchema } from "./hybrid_shape.ts";
import { ParamDefSchema, type ParamDef } from "./ir.ts";

import type { DiffSummary } from "./lifecycle.ts";
import { ClockSpecSchema, type ClockSpec } from "./temporal.ts";
import type {
  CaliberCard,
  CaliberFormulaRef,
  CaliberMetricItem,
  CaliberStage,
  ExecutionMeta,
  KernelRow,
  NarrativeReport,
  OutputColumn,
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
  /** Kernel-computed `group_by: []` benchmark row when provably safe against complementary disclosure. */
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
    params: payload.params,
  };
}

/** Follow-up prompt carrying only the card's structural handle, never result rows. */
export function agentHandoffPrompt(handoff: CrystalAgentHandoff): string {
  const params = Object.keys(handoff.params).length ? JSON.stringify(handoff.params) : "无";
  return [
    "请基于这张 PA 分析卡片继续调整分析结构：",
    `- 卡片：《${handoff.title}》（${TRUST_BADGE_LABEL[handoff.trust_badge]} · ${handoff.unit_id} v${handoff.unit_version}）`,
    `- run_id：${handoff.run_id}`,
    `- 观察时钟：${JSON.stringify(handoff.clock)}`,
    `- 参数：${params}`,
    "切片、分组、趋势或对比请用 query，从上述 run_id 继续。若需改变指标计算结构，请先用 define_metric 定义指标，再用 query 运行。若我尚未说明具体调整，请先向我确认。",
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

export const CaliberFormulaRefSchema: z.ZodType<CaliberFormulaRef> = z.lazy(() =>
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
export const CaliberMetricItemSchema: z.ZodType<CaliberMetricItem> = z.strictObject({
  key: z.string(),
  title: z.string(),
  formula: z.string(),
  source: z.string().optional(),
  time_window: z.string().optional(),
  org_context: z.string().optional(),
  refs: z.array(CaliberFormulaRefSchema),
});
export const CaliberStageSchema: z.ZodType<CaliberStage> = z.strictObject({
  stage: z.string(),
  detail: z.string(),
});
export const CaliberCardSchema: z.ZodType<CaliberCard> = z.strictObject({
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

const DiffSummarySchema: z.ZodType<DiffSummary> = z.strictObject({
  base: z.strictObject({ id: z.string(), version: z.string(), title: z.string() }),
  changed: z.boolean(),
  summary: z.string(),
  changes: z.array(
    z.strictObject({
      change: z.enum(["added", "removed", "modified"]),
      category: z.enum([
        "filter",
        "join",
        "derive",
        "measure",
        "group_by",
        "org_attribution",
        "param",
        "time_binding",
        "output",
        "node",
      ]),
      node_id: z.string(),
      description: z.string(),
      before: z.unknown().optional(),
      after: z.unknown().optional(),
      group_with: z.string().optional(),
      rewired: z
        .array(
          z.strictObject({
            node_id: z.string(),
            before_inputs: z.array(z.string()),
            after_inputs: z.array(z.string()),
          }),
        )
        .optional(),
    }),
  ),
  unchanged_steps: z.number().int().min(0),
});

export const QueryComparisonDeltaSchema = z.strictObject({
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
  reference_run_id: z.string().min(1),
  reference_clock: ClockSpecSchema,
  reference_row_count: z.number().int().nonnegative(),
  reference_publication_version: z.string().min(1).optional(),
  diff: z.union([DiffSummarySchema, z.array(DiffSummarySchema)]).optional(),
  deltas: z.array(QueryComparisonDeltaSchema),
  overall_delta: z.array(QueryComparisonDeltaSchema).optional(),
  suppressed_delta_count: z.number().int().nonnegative(),
  truncated: z.boolean().optional(),
  /** The `compare_to` slice of a `peer` comparison, kept so an edited card can be compared again. */
  slice: z.record(z.string(), z.unknown()).optional(),
});
export type QueryComparison = z.infer<typeof QueryComparisonSchema>;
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

/** Candidate filter values of one column of a card, as the card UI receives them. */
export const DimensionValuesSchema = z.strictObject({
  column: z.string(),
  values: z.array(scalar),
});
export type DimensionValues = z.infer<typeof DimensionValuesSchema>;

export const CsvExportResultSchema: z.ZodType<CsvExportResult> = z.strictObject({
  run_id: z.string().min(1),
  filename: z.string().min(1),
  mime_type: z.literal(CSV_MIME_TYPE),
  content: z.string(),
  row_count: z.number().int().min(0),
});
