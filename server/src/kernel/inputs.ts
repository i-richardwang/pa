import {
  type AnalysisUnit,
  BasedOnSchema,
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
/** A metric's full Hybrid DAG definition, separated from call-site arguments. */
export const inlineMetricInput = z.strictObject({
  title: z.string().trim().min(1).max(200),
  steps: jsonList,
  output: ident.optional(),
  params: jsonList.optional().describe("参数定义，实参写在 inline 外"),
  based_on: BasedOnSchema.optional(),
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
  based_on: BasedOnSchema.optional(),
  primary_measure: ident.optional(),
});
export const aggregateMetricInput = z.union([aggregateShapeInput, z.string()]);
const metricCallArgs = {
  as: ident.optional().describe("输出列别名"),
  params: z.record(ident, z.unknown()).optional().describe("业务参数值，null 恢复默认"),
  measures: ViewMetricRefSchema.shape.measures.describe("primary 仅主指标，all 全部子指标"),
};
/** One metric slot in a query: named metric, local reference, inline DAG or aggregate shorthand. */
export const metricItemInput = z
  .union([
    ident,
    z.strictObject({
      unit_id: ident,
      version: z.string().min(1).optional(),
      local: z.literal(true).optional(),
      ...metricCallArgs,
    }),
    z.strictObject({
      inline: inlineMetricInput,
      ...metricCallArgs,
    }),
    z.strictObject({
      aggregate: aggregateMetricInput,
      ...metricCallArgs,
    }),
  ])
  .meta({ id: "MetricItem" });
export const queryFilterInput = z.strictObject({
  column: ident.describe("筛选字段名"),
  op: z
    .enum(ViewFilterSchema.options.flatMap((s) => s.shape.op.options))
    .describe(
      "传入 values 默认 in，否则默认 eq；判空只用 is_null / is_not_null（勿传 value: null）",
    )
    .optional(),
  value: ScalarSchema.optional().describe("单值条件（用于 eq/neq/gt/gte/lt/lte）"),
  values: z.array(ScalarSchema).min(1).optional().describe("多值集合（用于 in/not_in）"),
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
  org_scope: orgScopeInput
    .nullable()
    .describe("对照侧组织范围：传入替换主查询范围，传 null 对照全部授权范围，省略沿用主查询范围"),
});
/** A view's display hints as a request writes them: unknown keys are refused. */
const presentationInput = PresentationInputSchema.optional().describe(
  "展示方式（默认自动推荐，仅按明确要求指定图表或表格时传）：plot 可选 series、rank（含 delta 差值条）或 matrix，指标名须取自 plottable_measures",
);
const queryFields = querySliceInput.extend({
  metrics: querySliceInput.shape.metrics.describe(
    "查询指标列表（新查询必填）：支持指标 ID、带参数/别名的对象、单源 aggregate 简写或 inline 自定义公式，可多指标并排混查",
  ),
  clock: querySliceInput.shape.clock.describe(
    '观察时点或时段，默认 latest（续查继承）：支持 "latest"、"YYYY-MM"、"YYYY-MM-DD"、"YYYY-Q1"、"YYYY"、"YYYY-MM..YYYY-MM"、"last_6_months" / "last_N_years"、时点数组或 ClockSpec 对象',
  ),
  from: z
    .string()
    .min(1)
    .optional()
    .describe(
      "续查起点：官方视图 ID、已存视图 ID 或本人的 run_id（不能传指标 ID）；仅传 run_id 与 presentation 换图不重算",
    ),
  pin_mode: z
    .enum(["pinned", "latest"])
    .optional()
    .describe(
      '配合 from 使用："pinned"（默认）按视图或原运行自身策略重放，"latest" 改用最新数据与允许升级的口径',
    ),
  group_by: ViewSpecSchema.shape.group_by.describe(
    "分组维度列名列表；新查询省略按最小合法粒度汇总，续查传 [] 清除可选分组（须保留 required_group_by，固定分组指标不可取消）",
  ),
  filters: querySliceInput.shape.filters.describe(
    "切片筛选条件（各项取交集，数值按基本单位如 5% 填 0.05）；续查省略继承，传入数组整体替换（追加须带回原筛选），传 [] 清除",
  ),
  org_scope: orgScopeInput
    .nullable()
    .describe(
      '按组织或部门缩小范围（受授权限制），例：[{"kind":"scoped","organizations":["组织名"]}] 或 department_ids；多项取交集，续查传 null 清除继承范围',
    ),
  sort: z
    .union([z.string(), z.array(z.string()), ViewSpecSchema.shape.sort.unwrap()])
    .optional()
    .describe(
      '排序规则：支持 "-指标"（降序）/"+维度"（升序）或对象数组；对比排行传 [{column:"指标列名",direction:"desc",value:"delta"}]（支持 delta/abs_delta/pct_change）',
    ),
  limit: ViewSpecSchema.shape.limit
    .nullable()
    .describe("返回行数上限，常与 sort 配合取 Top N；续查传 null 清除继承限制")
    .optional(),
  compare_to: z
    .union([z.string().min(1), querySliceInput, ComparisonShiftSchema])
    .nullable()
    .optional()
    .describe(
      '对比目标："yoy"（同比）、"mom"（环比）、{shift:{years:-2}}、切片对象（如 {clock:"2025-11"} 或 {org_scope:null}）、"baseline"（对比官方）、"latest"（已存视图对比最新）或已有 run_id；续查省略继承可重放对照，传 null 取消',
    ),
  presentation: presentationInput,
  present: z
    .union([
      z.boolean(),
      z.strictObject({
        records: z.union([z.literal(true), z.array(ident).min(1)]),
        row: z.literal("overall").optional(),
      }),
    ])
    .optional()
    .describe(
      '前台呈现：默认 true 展示卡片；中间核对设 false；用户明确要看名单/构成记录时传 {records:true}（多指标传列名数组），查看整体行加 row:"overall"',
    ),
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
  clock: clockShorthandSchema.describe("固定时点（不支持 last_N_*）"),
  group_by: viewFields.group_by,
  params: z.record(z.string(), z.unknown()).optional(),
  row_where: z
    .record(z.string(), ScalarSchema)
    .optional()
    .describe("多行结果时定位唯一行的维度键值"),
  column: z.string().min(1).describe("核对的指标列名"),
  expect: z.number().describe("基本单位期望值（3.2% 填 0.032，3.2 万元填 32000）"),
  decimals: FigurePrecisionSchema.describe(
    "基本单位小数位（3.2% 填 3，3.2 万元填 -3；0 精确整数，units 取整到个位）",
  ),
});

/** Which metric to certify and under what official name; how it computes is not up for change. */
export const certifyInput = z.strictObject({
  metric_id: ident.describe("待认证的个人指标 ID"),
  version_to_certify: z.string().optional().describe("个人版本号，省略取最新"),
  id: ident.refine((id) => !isReservedMetricId(id), "请使用业务指标标识").describe("官方指标 ID"),
  version: z.string().min(1).max(40).describe("官方版本号"),
  title: z.string().trim().min(1).max(200).optional().describe("官方名称，省略沿用原名"),
  domain: DomainSchema.optional().describe("所属业务域"),
  description: z.string().max(2000).optional().describe("官方口径说明"),
  checks: z
    .array(certificationCheckInput)
    .max(50)
    .default([])
    .describe("外部已核对的真实数值；无留底值或含无默认参数时必填"),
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
  action: z
    .enum(["save", "archive"])
    .optional()
    .describe('操作类型：默认 "save" 保存新视图，"archive" 归档已有视图'),
  view_id: artifactId.optional().describe('要归档的视图 ID（仅 action="archive" 时必填）'),
  intent: z
    .enum(["live", "snapshot"])
    .optional()
    .describe(
      '保存意图（默认 "live"）："live" 动态追踪最新数据与时钟，"snapshot" 定格口径、数据版本与时点',
    ),
  run_id: artifactId.optional().describe("要保存的查询 run_id（保存时必填）"),
  title: saveArtifactInput.shape.title.describe("视图标题（省略时沿用原查询标题）"),
  description: saveArtifactInput.shape.description.describe("视图说明（可选）"),
  visibility: saveArtifactInput.shape.visibility.describe(
    '可见范围：默认 "private" 仅本人可见，"shared" 共享给其他成员（仍按各自权限裁剪数据）',
  ),
  presentation: saveArtifactInput.shape.presentation,
  trailing_window: z
    .enum(["latest", "last_6_months", "last_12_months"])
    .optional()
    .describe("动态追踪的相对时间窗口（仅用于 live，不能与 snapshot 同传）"),
  advanced_pins: z
    .strictObject({
      logic_mode: saveArtifactInput.shape.logic_mode.removeDefault().optional(),
      vintage_mode: saveArtifactInput.shape.vintage_mode.removeDefault().optional(),
      clock_mode: saveArtifactInput.shape.clock_mode.removeDefault().optional(),
      relative_clock: relativeClockInput.optional(),
    })
    .optional()
    .describe("高级锁定策略覆盖（仅需自定义口径/数据版本/时钟组合时使用，一般用 intent 即可）"),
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
export const explainInput = z.strictObject({
  run_id: z.string().min(1).describe("单时点或对比卡片的 run_id，或已有归因的 attr_ 标识"),
  measure: ident.optional().describe("待拆解的指标列名（单指标卡可省略）"),
  dimensions: z
    .array(ident)
    .min(1)
    .max(MAX_ATTRIBUTION_DIMENSIONS)
    .optional()
    .describe("指定拆解维度键；省略时扫描可用分类维度"),
  top_n: z
    .number()
    .int()
    .min(1)
    .max(MAX_ATTRIBUTION_SLICES)
    .optional()
    .describe(`每维返回的代表分组数，默认 ${DEFAULT_ATTRIBUTION_SLICES}（卡片含全量）`),
  present: z.boolean().optional().describe("默认 true 展示卡片，false 静默"),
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
