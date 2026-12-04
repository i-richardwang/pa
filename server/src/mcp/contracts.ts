import { z } from "zod";
import { MCP_ACCESS_SCOPE } from "../contracts/mcp_access.js";
import {
  QUERY_PAYLOAD_OUTPUT,
  COLUMN_FORMATS,
  PUBLIC_TIME_CONTEXT_SCHEMA,
} from "../semantic_core/query_payload.js";
import {
  ANALYSIS_DEFINITION_INPUT,
  SEMANTIC_VIEW_INTENT_INPUT,
} from "../semantic_core/semantic_analysis.js";
import { METRIC_TIME_INPUT } from "../semantic_core/time_contract.js";
import { BUSINESS_TERM_RESOLUTION_SCHEMA } from "../contracts/business_term_contract.js";
import { EXPORT_TICKET_TTL_MINUTES } from "../contracts/export_contract.js";
import { ACCESS_SCOPE_DEFINITION_SCHEMA } from "../contracts/access_scope.js";
import {
  MEASURE_QUERY_CAPABILITIES_SCHEMA,
  MEASURE_DATA_AS_OF_SCHEMA,
} from "../contracts/catalog_contract.js";

export const SERVER_INSTRUCTIONS =
  "用 catalog(terms) 取可见语义 id，遵守 query_capabilities、time.constraints 和 report_calculations。取值用 values_of，术语有歧义先确认。按要求选范围和对比，只用正式指标，不开放 SQL。" +
  "同期间用 query，逐列选期用 composition。用 time.constraints.observation 指向的维度查期次编码。" +
  "明细限单结果格、单时间桶且 records_available 的分析，逐人数据只在 PA 记录卡展示。";

export const TOOL_DESCRIPTIONS = {
  catalog:
    "查询当前用户可用的指标、维度与业务术语。查数时传 terms 按概念筛选；省略 terms 返回全量目录。",
  values_of: "检索分类维度在当前权限范围内的真实取值，可按 contains 过滤。",
  run_analysis:
    "按目录语义 id 执行分析。同期间用 query，跨期并列用 composition + table。失败返回含 code/details 的错误 JSON。",
  rerun_analysis: "基于当前数据重跑已有 analysis_id 并生成新 view_id，不修改分析定义。",
  show_analysis: "打开本人已有 view_id 的交互结果卡（只读展示，不重查）。",
  load_analysis_result: "加载本人 view_id 的分析定义、呈现意图与当前结果，供后续修改。",
  load_analysis_card: "加载当前结果，仅供 PA 结果卡渲染。",
  show_records:
    "打开本人分析中单个结果格、单个时间桶的明细记录；人群筛选写在 filters，不可用 dimensions 展开名单。",
  load_records_page: "分页加载明细记录，仅供 PA 记录卡渲染。",
  export_result: `为本人 view_id 生成 CSV 下载链接，${EXPORT_TICKET_TTL_MINUTES} 分钟内有效。`,
  save_report: "将本人 view_id 保存为报告（不重查）。",
  update_report: "修改本人报告的名称、view_id 或归档状态。",
  find_report: "按名称查找本人未归档报告，返回 analysis_id、view_id 与控制台链接。",
  feedback: "当前目录无法满足需求时提交能力缺口；不影响本次回答，也不会改动指标或口径。",
} as const;

// MCP SDK 通过 _meta 序列化该安全声明；实际 OAuth 验签在 HTTP 入口执行。
export const OAUTH_SECURITY_SCHEMES = [{ type: "oauth2", scopes: [MCP_ACCESS_SCOPE] }] as const;

export const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
} as const;

export const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

export const UI_RESOURCE_URI = "ui://pa/result.html";
export const RECORDS_UI_RESOURCE_URI = "ui://pa/records.html";
export const UI_RESOURCE_META = {
  prefersBorder: false,
  csp: { connectDomains: [], resourceDomains: [] },
};
export const OPENAI_WIDGET_CSP = {
  connect_domains: [],
  resource_domains: [],
} as const;

const CATALOG_MEMBER_OUTPUT = z.strictObject({
  id: z.string().describe("语义成员 id，用于分析和 values_of"),
  title: z.string(),
  description: z.string(),
  format: z
    .enum(COLUMN_FORMATS)
    .optional()
    .describe("显示格式；percent 与 percentage_point 原始值为 0–1"),
  ai_context: z.string().optional().describe("成员选用、查询方式与避坑说明"),
  sensitivity: z.literal("restricted").optional(),
});

const CATALOG_MEASURE_OUTPUT = CATALOG_MEMBER_OUTPUT.extend({
  kind: z.literal("measure"),
  data_as_of: MEASURE_DATA_AS_OF_SCHEMA,
  records_available: z.literal(true).optional().describe("支持查看明细记录"),
  query_capabilities: MEASURE_QUERY_CAPABILITIES_SCHEMA.describe("该指标支持的维度与层级"),
  report_calculations: z.array(z.literal("percent_of_total")).optional(),
  formula: z
    .strictObject({ numerator: z.string(), denominator: z.string() })
    .optional()
    .describe("比率指标的分子和分母标题"),
  relation: z
    .strictObject({ kind: z.literal("structure_share"), numerator_id: z.string() })
    .optional()
    .describe("structure_share 表示本指标为 numerator_id 的结构占比"),
  time: METRIC_TIME_INPUT.describe("value_basis 表示值覆盖期间，constraints 表示可选时间限制"),
});

const CATALOG_DIMENSION_OUTPUT = CATALOG_MEMBER_OUTPUT.extend({
  kind: z.literal("dimension"),
  dimension_kind: z.enum(["categorical", "overlapping"]).optional(),
  entity_label: z.string().optional().describe("可作组合表实体键；值为对应显示名称维度 id"),
});

export const CATALOG_OUTPUT_SCHEMA = z.strictObject({
  access_scope: ACCESS_SCOPE_DEFINITION_SCHEMA.describe("行级权限维度；过滤由服务端执行"),
  observation_scopes: z.array(z.string()),
  data_as_of: z.string().describe("数据截至月"),
  time_context: PUBLIC_TIME_CONTEXT_SCHEMA.describe("各数据源时间可用性"),
  metric_domains: z.array(
    z.strictObject({
      id: z.string().describe("指标域 id，仅用于导航，不作查询参数"),
      title: z.string(),
      query_contract: z.string().optional(),
      measure_ids: z.array(z.string()),
      dimension_ids: z.array(z.string()),
    }),
  ),
  measures: z.array(CATALOG_MEASURE_OUTPUT),
  dimensions: z.array(CATALOG_DIMENSION_OUTPUT),
  matched_terms: z.array(z.string()),
  ambiguous_terms: z.array(z.string()).describe("命中多义、需向用户确认的检索词"),
  unmatched_terms: z.array(z.string()),
  term_knowledge_status: z
    .enum(["available", "unavailable"])
    .describe("术语库本次是否可用；unavailable 不表示未收录"),
  term_resolutions: z.array(BUSINESS_TERM_RESOLUTION_SCHEMA),
});

export type AgentCatalogPayload = z.infer<typeof CATALOG_OUTPUT_SCHEMA>;

export const VALUES_OUTPUT_SCHEMA = z.strictObject({
  dimension: z.string(),
  title: z.string(),
  values: z.array(z.string()),
  truncated: z.string().optional(),
});

export const RUN_OUTPUT_SCHEMA = z.strictObject({
  ...QUERY_PAYLOAD_OUTPUT,
  analysis_id: z.string().describe("本次结果对应的分析定义 id（不可变）"),
  view_id: z.string().describe("本次结果对应的呈现视图 id（不可变）"),
  presentation_notes: z
    .array(
      z.strictObject({
        result_view_id: z.string(),
        kind: z.enum(["empty_result", "unsupported_shape"]),
        note: z.string(),
      }),
    )
    .optional()
    .describe(
      "呈现说明：empty_result 表示结果为空；unsupported_shape 表示声明的图型无法如实展示该结果",
    ),
});

export const LOAD_ANALYSIS_OUTPUT_SCHEMA = RUN_OUTPUT_SCHEMA.extend({
  analysis: ANALYSIS_DEFINITION_INPUT.describe(
    "该 analysis_id 对应的规范化分析定义；修改后用 run_analysis 生成新的 analysis_id",
  ),
  view_intent: SEMANTIC_VIEW_INTENT_INPUT.describe(
    "该 view_id 对应的呈现意图，Agent 可以修改后重新提交",
  ),
});

export const SHOW_ANALYSIS_OUTPUT_SCHEMA = z.strictObject({
  view_id: z.uuid().describe("结果卡展示的本人分析视图"),
});

export const RECORDS_OUTPUT_SCHEMA = z.strictObject({
  view_id: z.uuid().describe("名单卡对应的本人分析视图"),
  metric_id: z.string().describe("本次展开的语义指标 id"),
  metric_title: z.string(),
  record_set_title: z.string(),
  record_set_description: z.string(),
  offset: z.int().nonnegative(),
  displayed_records: z.int().nonnegative(),
  has_more: z.boolean(),
  limit_reached: z.literal(true).optional(),
  data_as_of: z.string(),
  data_changed: z.boolean(),
});

export const EXPORT_OUTPUT_SCHEMA = z.strictObject({
  analysis_id: z.uuid(),
  view_id: z.uuid(),
  url: z.string(),
  expires_at: z.string(),
  max_rows: z.int(),
  data_as_of: z.string(),
  time_context: PUBLIC_TIME_CONTEXT_SCHEMA,
});
