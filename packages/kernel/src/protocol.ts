import { ViewSpecSchema, type ViewSpec } from "./view.ts";
import { z } from "zod";
import { compileHybridUnit, type HybridUnit } from "./hybrid.ts";
import { ParamDefSchema, type ParamDef } from "./ir.ts";
import type { ClockPin, LogicPin, VintagePin } from "./console.ts";
import type { UnitDiff, UnitDiffEntry } from "./lifecycle.ts";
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
  QuantityKind,
  Scalar,
} from "./types.ts";

// 服务端、Web 控制台与 MCP 卡片都经由本模块加载内核协议，zod 校验报错在此统一使用中文。
z.config(z.locales.zhCN());

export * from "./types.ts";
export * from "./view.ts";
export * from "./catalog.ts";
export * from "./temporal.ts";
export * from "./ir.ts";
export * from "./type_checker.ts";
export * from "./policy.ts";
export * from "./lifecycle.ts";
export * from "./narrator.ts";
export * from "./expr_parser.ts";
export * from "./hybrid.ts";
export * from "./instructions.ts";
export * from "./platform.ts";
export * from "./console.ts";

export type TrustBadge = "certified" | "derived" | "draft";

export type SaveIntent = "live" | "snapshot" | "custom";
export type RelativeClockSpec = NonNullable<ClockPin["relative"]>;
const snapshotPins = { logic_mode: "pinned", vintage_mode: "pinned", clock_mode: "fixed" } as const;
export type ArtifactPinModes = {
  logic_pin: Pick<LogicPin, "mode">;
  vintage_pin: Pick<VintagePin, "mode">;
  clock_pin: Pick<ClockPin, "mode">;
};
export function isArtifactFullyLocked(artifact: ArtifactPinModes) {
  return (
    artifact.logic_pin.mode === snapshotPins.logic_mode &&
    artifact.vintage_pin.mode === snapshotPins.vintage_mode &&
    artifact.clock_pin.mode === snapshotPins.clock_mode
  );
}

export function pinsForIntent(
  intent: Exclude<SaveIntent, "custom">,
  trustBadge: TrustBadge,
  relative: RelativeClockSpec = { kind: "latest" },
) {
  return intent === "snapshot"
    ? snapshotPins
    : ({
        logic_mode: trustBadge === "certified" ? "follow" : "pinned",
        vintage_mode: "latest",
        clock_mode: "relative",
        relative_clock: relative,
      } as const);
}

export function classifyPinIntent(
  pins: {
    logic_mode: "follow" | "latest" | "pinned";
    vintage_mode: "latest" | "pinned";
    clock_mode: "relative" | "fixed" | "trial";
  },
  trustBadge: TrustBadge,
): SaveIntent {
  const logic = pins.logic_mode === "latest" ? "follow" : pins.logic_mode;
  for (const intent of ["live", "snapshot"] as const) {
    const preset = pinsForIntent(intent, trustBadge);
    if (
      logic === preset.logic_mode &&
      pins.vintage_mode === preset.vintage_mode &&
      pins.clock_mode === preset.clock_mode
    )
      return intent;
  }
  return "custom";
}

export interface DiffSummary {
  base: UnitDiff["base"];
  changed: boolean;
  summary: string;
  changes: UnitDiffEntry[];
  unchanged_steps: number;
}

export function summarizeDiff(diff: UnitDiff): DiffSummary {
  return {
    base: diff.base,
    changed: diff.entries.length > 0,
    summary: diff.summary,
    changes: diff.entries,
    unchanged_steps: diff.unchanged_steps,
  };
}

export interface CrystalBoxPayload {
  view_spec?: ViewSpec;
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
  hybrid_unit: HybridUnit;
  params: Record<string, unknown>;
  param_defs: ParamDef[];
  can_drilldown: boolean;
  /** Output columns that key a drilldown cell, in the order `drilldown.ts` expects them. */
  drilldown_dimensions?: string[];
}

/** One shared measure of one aligned row: derived value against the certified baseline. */
export interface BaselineDeltaEntry {
  key_values: Record<string, Scalar>;
  measure_key: string;
  measure_title: string;
  quantity?: QuantityKind;
  baseline_value: number;
  derived_value: number;
  diff: number;
  /** `null` when the baseline is 0. */
  pct_change: number | null;
}

/** A derived run re-run against its certified parent under the same clock and shared params. */
export interface BaselineComparison {
  derived_run_id: string;
  baseline_run_id: string;
  parent: { id: string; version: string; title: string };
  baseline: CrystalBoxPayload;
  deltas: BaselineDeltaEntry[];
  /** Aligned cells left without a delta because either side was suppressed. */
  suppressed_delta_count: number;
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
  const metric = payload.view_spec?.metrics.length === 1 ? payload.view_spec.metrics[0] : undefined;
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

const trustBadge = z.enum(["certified", "derived", "draft"]);
const timeUnit = z.enum(["day", "month", "year"]);
const stringRecord = z.record(z.string(), z.string());
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const quantityKind = z.enum(["stock", "flow", "rate", "duration", "ordinal", "attribute"]);

const OutputColumnSchema: z.ZodType<OutputColumn> = z.strictObject({
  key: z.string(),
  title: z.string(),
  scalar: z.enum(["string", "number", "boolean", "date", "timestamp"]),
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

const HybridUnitSchema = z.custom<HybridUnit>((value) => {
  if (typeof value !== "object" || value === null || !("steps" in value)) return false;
  try {
    compileHybridUnit(value);
    return true;
  } catch {
    return false;
  }
}, "hybrid_unit 不是可编译的 Strict-Op Hybrid 单元");

const deltaFields = {
  key_values: z.record(z.string(), scalar),
  measure_key: z.string().min(1),
  measure_title: z.string(),
  quantity: quantityKind.optional(),
  diff: z.number(),
  pct_change: z.number().nullable(),
};
export const BaselineDeltaEntrySchema: z.ZodType<BaselineDeltaEntry> = z.strictObject({
  ...deltaFields,
  baseline_value: z.number(),
  derived_value: z.number(),
});
export const QueryComparisonDeltaSchema = z.strictObject({
  ...deltaFields,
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
});
export type QueryComparison = z.infer<typeof QueryComparisonSchema>;
export type QueryComparisonKind = QueryComparison["kind"];

/** Contract for the Crystal-Box card payload crossing the MCP App / widget boundary. */
export const CrystalBoxPayloadSchema: z.ZodType<CrystalBoxPayload> = z.strictObject({
  view_spec: ViewSpecSchema.optional(),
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
  deltas: z.array(BaselineDeltaEntrySchema),
  suppressed_delta_count: z.number().int().min(0),
});

export const CrystalAgentHandoffSchema: z.ZodType<CrystalAgentHandoff> = z.strictObject({
  run_id: z.string().min(1).max(200),
  title: z.string().max(200),
  trust_badge: trustBadge,
  unit_id: z.string().min(1).max(200),
  unit_version: z.string().min(1).max(40),
  clock: ClockSpecSchema,
  params: z.record(z.string().max(100), z.union([scalar, z.array(scalar).max(100)])),
});

export const CsvExportResultSchema: z.ZodType<CsvExportResult> = z.strictObject({
  run_id: z.string().min(1),
  filename: z.string().min(1),
  mime_type: z.literal(CSV_MIME_TYPE),
  content: z.string(),
  row_count: z.number().int().min(0),
});
