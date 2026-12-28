import {
  type AnalysisUnit,
  ClockSpecSchema,
  ComparisonShiftSchema,
  type CrystalBoxPayload,
  DEFAULT_ATTRIBUTION_SLICES,
  DomainSchema,
  FigurePrecisionSchema,
  IdentSchema,
  isReservedMetricId,
  type KernelDiagnostic,
  MAX_ATTRIBUTION_DIMENSIONS,
  MAX_ATTRIBUTION_SLICES,
  PresentationInputSchema,
  ScalarSchema,
  ViewFilterSchema,
  ViewMetricRefSchema,
  ViewSpecSchema,
} from "@pa/kernel";
import { z } from "zod";
import type { ResolvedPins } from "../protocol/artifacts.ts";
import type { CertificationEvidence } from "../protocol/workspace.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import type { ExecutionGateOptions } from "./execution.ts";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_RUN_TTL_MS = DAY_MS;

const ident = IdentSchema;
const clockShorthandSchema = z.union([
  z.string(),
  z.array(z.string()),
  z.record(z.string(), z.unknown()),
]);
const jsonList = z.union([z.array(z.record(z.string(), z.unknown())), z.string()]);
const basedOnInput = z.strictObject({ unit_id: ident, version: z.string().min(1).optional() });
/** A metric's full Hybrid DAG definition, separated from call-site arguments. */
export const inlineMetricInput = z.strictObject({
  title: z.string().trim().min(1).max(200),
  steps: jsonList,
  output: ident.optional(),
  params: jsonList.optional().describe("参数定义，实参写在 inline 外"),
  based_on: basedOnInput.optional(),
  primary_measure: ident.optional(),
});
/**
 * Single-source aggregate shorthand shape for compact tool schemas; `compileAggregateShorthand`
 * validates every measure against `AggregateShorthandSchema` with structured Chinese hints.
 */
const aggregateShapeInput = z.strictObject({
  title: z.string().trim().min(1).max(200),
  source: ident,
  time: z.string().trim().min(1),
  where: z.string().trim().min(1).optional(),
  measures: z.record(ident, z.record(z.string(), z.unknown())),
  based_on: basedOnInput.optional(),
  primary_measure: ident.optional(),
});
export const aggregateMetricInput = z.union([aggregateShapeInput, z.string()]);
/** One metric slot in a query: named metric, local reference, inline DAG, or aggregate shorthand. */
export const metricItemInput = z.union([
  ident,
  z.strictObject({
    unit_id: ident,
    version: z.string().min(1).optional(),
    local: z.literal(true).optional(),
    as: ident.optional(),
    params: z.record(ident, z.unknown()).optional().describe("参数值，null 恢复默认"),
    measures: ViewMetricRefSchema.shape.measures,
  }),
  z.strictObject({
    inline: inlineMetricInput,
    as: ident.optional(),
    params: z.record(ident, z.unknown()).optional(),
    measures: ViewMetricRefSchema.shape.measures,
  }),
  z.strictObject({
    aggregate: aggregateMetricInput,
    as: ident.optional(),
    measures: ViewMetricRefSchema.shape.measures,
  }),
]);
export const queryFilterInput = z.strictObject({
  column: ident,
  op: z
    .enum(ViewFilterSchema.options.flatMap((s) => s.shape.op.options))
    .describe("仅用 is_null/is_not_null 判空")
    .optional(),
  value: ScalarSchema.optional(),
  values: z.array(ScalarSchema).min(1).optional(),
});
/**
 * The organization narrowing a request writes into a view: a list of clauses a row must all pass.
 * Edits replace the view's own list as a whole and `null` clears it; replays add to it.
 */
export const orgScopeInput = ViewSpecSchema.shape.org_scope;
/** One side of a comparison: the slice a query and its peer may each choose. */
export const querySliceInput = z.strictObject({
  clock: clockShorthandSchema.optional(),
  metrics: z.array(metricItemInput).min(1).optional(),
  filters: z.array(queryFilterInput).optional(),
  org_scope: orgScopeInput.nullable().describe("取交集，对照侧替换，null 清除，受授权限制"),
});
/** A view's display hints as a request writes them: unknown keys are refused. */
const presentationInput = PresentationInputSchema.optional().describe(
  "仅按明确要求指定图表，plot 引用 plottable_measures 原始列名",
);
const queryFields = querySliceInput.extend({
  clock: querySliceInput.shape.clock.describe(
    "latest、YYYY-MM、YYYY-MM-DD、YYYY-MM..YYYY-MM、last_N_months / last_N_years、时点数组或 ClockSpec",
  ),
  from: z.string().min(1).optional().describe("官方视图、已存视图或本人的 run_id"),
  pin_mode: z.enum(["pinned", "latest"]).optional(),
  group_by: ViewSpecSchema.shape.group_by,
  sort: z
    .union([z.string(), z.array(z.string()), ViewSpecSchema.shape.sort.unwrap()])
    .optional()
    .describe("-列降序、+列升序；对照支持 delta、abs_delta、pct_change"),
  limit: ViewSpecSchema.shape.limit.nullable().describe("null 清除继承的条数限制").optional(),
  compare_to: z
    .union([z.string().min(1), querySliceInput, ComparisonShiftSchema])
    .nullable()
    .optional()
    .describe("省略继承可重放对照，null 清除；一次性用 latest 或 run_id"),
  presentation: PresentationInputSchema.optional(),
  present: z
    .union([
      z.boolean(),
      z.strictObject({
        records: z.union([z.literal(true), z.array(ident).min(1)]),
        row: z.literal("overall").optional(),
      }),
    ])
    .optional()
    .describe("false 静默，名单用 records"),
});
export const queryInput = queryFields;

const jsonish = z.union([z.record(z.string(), z.unknown()), z.string()]);
export const clockInput = z
  .union([ClockSpecSchema, z.record(z.string(), z.unknown()), z.string()])
  .describe(
    '推荐传 JSON 对象：{"kind":"point","at":"2026-11"}、{"kind":"latest"}、{"kind":"series","points":[...]} 或 {"kind":"range","from":"2026-01","to":"2026-11","grain":"month"}（按周 range 使用 YYYY-MM-DD 与 grain:"week"）',
  );
const paramsInput = jsonish.describe("键为参数名，值为 null 时恢复该参数默认值").optional();

const viewFields = ViewSpecSchema.shape;
const viewSliceArgs = {
  group_by: z
    .union([viewFields.group_by.unwrap(), z.string()])
    .optional()
    .describe("追加分组维度，重设时须包含原表的 required_group_by"),
  filters: z
    .union([viewFields.filters.unwrap(), z.string()])
    .optional()
    .describe(
      "视图切片，数值条件按汇总前的源字段基本单位输入（百分比用小数），比较用 value，in/not_in 用 values，is_null/is_not_null 无需值",
    ),
};
/** A figure whoever certifies knows from elsewhere, as it reads there: 3.2% is 0.032 to 3 decimals. */
const certificationCheckInput = z.strictObject({
  clock: clockShorthandSchema,
  group_by: viewFields.group_by,
  params: z.record(z.string(), z.unknown()).optional(),
  row_where: z.record(z.string(), ScalarSchema).optional(),
  column: z.string().min(1),
  expect: z.number().describe("基本单位值，3.2% 填 0.032，3.2 万元填 32000 元"),
  decimals: FigurePrecisionSchema.describe(
    "基本单位小数位，3.2% 填 3，3.2 万元填 -3。0 为精确整数，units 为四舍五入到个位",
  ),
});

/** Which metric to certify and under what official name; how it computes is not up for change. */
export const certifyInput = z.strictObject({
  metric_id: ident.describe("个人指标"),
  version_to_certify: z.string().optional(),
  id: ident.refine((id) => !isReservedMetricId(id), "请使用业务指标标识"),
  version: z.string().min(1).max(40),
  title: z.string().trim().min(1).max(200).optional().describe("省略时沿用原名"),
  domain: DomainSchema.optional(),
  description: z.string().max(2000).optional(),
  checks: z
    .array(certificationCheckInput)
    .max(50)
    .default([])
    .describe("外部已核对的数值，须与真实数据相符；最新结果没有可留底的数值时必填"),
});

export const relativeClock = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("latest") }),
  z.strictObject({
    kind: z.literal("trailing"),
    count: z.number().int().min(1).max(60),
    unit: z.enum(["month", "year"]),
  }),
]);
const relativeClockInput = z
  .union([relativeClock, z.string()])
  .describe(
    'clock_mode="relative" 时必填，推荐传 JSON 对象：{"kind":"latest"} 或 {"kind":"trailing","count":12,"unit":"month"}',
  );
const artifactId = z.string().min(1).max(200);

export const saveArtifactInput = z.strictObject({
  run_id: z.string().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  visibility: z.enum(["private", "shared"]).default("private"),
  logic_mode: z.enum(["pinned", "follow"]).default("pinned"),
  vintage_mode: z.enum(["pinned", "latest"]).default("pinned"),
  clock_mode: z.enum(["fixed", "relative"]).default("fixed"),
  relative_clock: relativeClockInput.optional(),
  presentation: presentationInput,
});

export const saveViewInput = z.strictObject({
  action: z.enum(["save", "archive"]).optional(),
  view_id: artifactId.optional(),
  intent: z.enum(["live", "snapshot"]).optional(),
  run_id: artifactId.optional(),
  title: saveArtifactInput.shape.title,
  description: saveArtifactInput.shape.description,
  visibility: saveArtifactInput.shape.visibility,
  presentation: saveArtifactInput.shape.presentation,
  trailing_window: z.enum(["latest", "last_6_months", "last_12_months"]).optional(),
  advanced_pins: z
    .strictObject({
      logic_mode: saveArtifactInput.shape.logic_mode.removeDefault().optional(),
      vintage_mode: saveArtifactInput.shape.vintage_mode.removeDefault().optional(),
      clock_mode: saveArtifactInput.shape.clock_mode.removeDefault().optional(),
      relative_clock: relativeClockInput.optional(),
    })
    .optional(),
});
/** Which pins an upgrade moves to latest. */
export const upgradeTarget = z.enum(["logic", "vintage", "both"]);
export type UpgradeTarget = z.output<typeof upgradeTarget>;
/** Artifact replay: pins resolve per saved mode unless overridden; `clock` is a one-off trial clock. */
export const artifactRunInput = z.strictObject({
  artifact_id: artifactId,
  pin_mode: z.enum(["pinned", "latest"]).default("pinned"),
  logic_override: z.enum(["pinned", "latest"]).optional(),
  vintage_override: z.enum(["pinned", "latest"]).optional(),
  clock_override: z.enum(["fixed", "relative"]).optional(),
  clock: clockInput.optional(),
});

export const auditOverviewInput = z.strictObject({
  days: z.coerce.number<number>().int().min(1).max(90).default(30),
  user_id: z.string().min(1).max(300).optional(),
  action: z.string().min(1).max(100).optional(),
  outcome: z.enum(["ok", "error"]).optional(),
  limit: z.coerce.number<number>().int().min(1).max(200).default(50),
  offset: z.coerce.number<number>().int().min(0).default(0),
});

export const auditExportInput = auditOverviewInput.omit({ limit: true, offset: true });
export const AUDIT_EXPORT_MAX_ROWS = 10_000;

export const discoverInput = z.strictObject({
  search: z.string().max(200).optional(),
  include_instructions: z.boolean().default(true),
});

export const runIdInput = z.strictObject({ run_id: z.string().min(1) });
export const metricRecipeInput = runIdInput.extend({
  measure: ident.describe("指标列名，返回该列所属指标的配方"),
});
export const explainInput = runIdInput.extend({
  measure: ident.optional().describe("指标列名，卡片只有一个指标列时可省略"),
  dimensions: z
    .array(ident)
    .min(1)
    .max(MAX_ATTRIBUTION_DIMENSIONS)
    .optional()
    .describe("指定时仅计算所选维度，省略时扫描分类维度"),
  top_n: z
    .number()
    .int()
    .min(1)
    .max(MAX_ATTRIBUTION_SLICES)
    .optional()
    .describe(`每个维度返回的分组数，默认 ${DEFAULT_ATTRIBUTION_SLICES}，卡片始终含全部分组`),
  present: z.boolean().optional(),
});
export const rerunCardInput = z.strictObject({
  require_same_org_scope: z.literal(true).optional(),
  ...viewSliceArgs,
  metrics: queryFields.shape.metrics,
  sort: queryFields.shape.sort,
  limit: queryFields.shape.limit,
  compare_to: queryFields.shape.compare_to.describe(
    "省略时沿用卡片已有的业务对照、官方指标或指标切片对照，null 取消对比",
  ),
  pin_mode: queryFields.shape.pin_mode,
  org_scope: queryFields.shape.org_scope,
  run_id: z.string().min(1),
  clock: z.union([clockInput, z.array(z.string())]).optional(),
  params: paramsInput,
  measure: ident.optional().describe("params 所属的指标列名，卡片只有一个指标时可省略"),
});
export const dimensionValuesInput = z.strictObject({
  source_ids: z.array(ident).min(1).max(20),
  column: ident,
  org_scope: orgScopeInput,
});
export const cardDimensionValuesInput = runIdInput.extend({ column: ident });

/** Full gated card of a fresh run, for app-only fast paths that never reach a model. */
export type CardResult =
  | { ok: true; payload: CrystalBoxPayload }
  | { ok: false; diagnostics: KernelDiagnostic[] };

export type CertifyResult =
  | {
      ok: true;
      unit_id: string;
      version: string;
      title: string;
      params: AnalysisUnit["params"];
      /** The evidence on record; a refused check is a diagnostic at `checks.<index>` instead. */
      evidence: CertificationEvidence[];
    }
  | { ok: false; diagnostics: KernelDiagnostic[] };

export interface KernelServiceOptions extends ExecutionGateOptions {
  db: SqliteDatabase;
  authDb?: SqliteDatabase;
  packageDir: string;
  dataDir: string;
  /** DuckDB `memory_limit`, such as `1GB`. */
  memoryLimit?: string;
  threads?: number;
  runTtlMs?: number;
  /** Rows one card may materialize; a larger result is refused before it reaches the JS heap. */
  maxResultRows?: number;
  now?: () => Date;
}

/** A replayed artifact as a full gated card; pins are reported whether or not it ran. */
export type ArtifactRunResult = CardResult & { resolved_pins: ResolvedPins };
