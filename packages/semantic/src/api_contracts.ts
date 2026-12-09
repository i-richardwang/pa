import { z } from "zod";
import { id, name, names, orgScope, orgSelection, valueFormat, decimals } from "./primitives.ts";
import { presentation, chartType } from "./presentation.ts";
import { queryResult, scalar, timeContext } from "./query_result.ts";
import { semanticQuery } from "./query_ir.ts";
import { timeSpec, valueBasis, timeConstraints } from "./time_contract.ts";
import { dimension, manifestSchema, policiesSchema } from "./package_members.ts";
export const authorization = z.strictObject({
  role: z.enum(["viewer", "analyst", "admin"]),
  orgScope,
  sensitiveScopes: names,
});
export const visibility = z.enum(["private", "shared"]);
export const queryInput = z.strictObject({
  query: semanticQuery,
  presentation: presentation.optional(),
});
export const reportCreate = queryInput.extend({
  name,
  visibility: visibility.optional(),
  is_official: z.boolean().optional(),
});
export const reportPatch = reportCreate.partial();
export const recordCell = z.strictObject({
  column: id.describe("run_query 结果中指标列的 key"),
  cell_coordinates: z
    .object({ bucket_idx: z.int().min(0).optional() })
    .catchall(scalar)
    .describe(
      "单元格所在结果行全部分组维度列的取值，不含标签列和指标列；多期间结果另含该行的 bucket_idx",
    ),
  summary: z
    .boolean()
    .optional()
    .describe("定位 summary_rows 中的总计单元格；此时 cell_coordinates 只填 bucket_idx 或留空"),
});
export type RecordCell = z.infer<typeof recordCell>;
export const recordCardInput = z.strictObject({ run_id: name, ...recordCell.shape });
export type RecordCardInput = z.infer<typeof recordCardInput>;
export const queryOverrides = z.strictObject({
  time_override: timeSpec.nullish(),
  org_filter: z.union([names, orgSelection]).nullish(),
});
export const boardDefaults = orgSelection.extend({
  time: timeSpec.nullish(),
  org_filter_enabled: z.boolean().optional(),
});
const position = {
  x: z.int().min(0).max(11),
  y: z.int().nonnegative(),
  w: z.int().min(1).max(12),
  h: z.int().positive(),
};
const fitsGrid = (t: { x: number; w: number }) => t.x + t.w <= 12;
const GRID_WIDTH_ERROR = "卡片宽度超出 12 列网格，请调整 x 和 w 使 x + w <= 12";
const reportTile = z.strictObject({
  ...position,
  id: name.optional(),
  type: z.literal("report"),
  report_id: name,
});
const textTile = z.strictObject({
  ...position,
  id: name.optional(),
  type: z.literal("text"),
  text: z.string().max(30000),
});
export const boardTile = z
  .discriminatedUnion("type", [reportTile, textTile])
  .refine(fitsGrid, GRID_WIDTH_ERROR);
export const boardCreate = z.strictObject({ name, visibility: visibility.optional() });
export const revision = z.int().positive();
export const reportPublicationConsent = z.strictObject({ id: name, if_revision: revision });
export type ReportPublicationConsent = z.infer<typeof reportPublicationConsent>;
export const privateReportsConflictDetails = z.strictObject({
  reports: z.array(z.strictObject({ id: name, name, revision })),
});
export type PrivateReportsConflictDetails = z.infer<typeof privateReportsConflictDetails>;
export const boardPatch = boardCreate.partial().extend({
  is_official: z.boolean().optional(),
  default_filters: boardDefaults.optional(),
  tiles: z.array(boardTile).max(200).optional(),
  publish_private_reports: z.array(reportPublicationConsent).max(200).optional(),
});
const principalDto = authorization.extend({
  userId: name,
  email: z.string(),
  name,
});
export const sessionInfoDto = z.object({
  principal: principalDto.nullable(),
  authenticated: z.boolean(),
  authEnabled: z.boolean().optional(),
});
export const presentationFallback = z.object({
  requested: chartType,
  actual: chartType,
  reason: z.string(),
});
export const queryRunResponseDto = z.object({
  run_id: name,
  query: semanticQuery,
  presentation,
  result: queryResult,
  explore_url: z.url(),
  structure_title: z.string(),
  presentation_fallback: presentationFallback.optional(),
  time_override_status: z.enum(["none", "applied", "partial", "ignored"]).optional(),
});
const queryRunSource = z.enum(["explore", "mcp", "report", "board"]);
export type QueryRunSource = z.infer<typeof queryRunSource>;
const listDays = z.coerce.number<number>().int().min(1).max(365).default(30);
const listLimit = z.coerce.number<number>().int().min(1).max(200);
const listOffset = z.coerce.number<number>().int().nonnegative().default(0);
const listOrder = z.enum(["asc", "desc"]).default("desc");
const dateBoundary = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);
export const queryHistoryListQuery = z.strictObject({
  days: listDays,
  limit: listLimit.default(50),
  offset: listOffset,
  sources: z.array(queryRunSource).min(1).max(queryRunSource.options.length).optional(),
  search: z.string().max(200).optional(),
  from: dateBoundary.optional(),
  to: dateBoundary.optional(),
});
export type QueryHistoryListQuery = z.input<typeof queryHistoryListQuery>;
export const queryRunListItemDto = z.object({
  run_id: name,
  query: semanticQuery,
  presentation,
  metadata: z.object({
    presentation,
    snapshot_fingerprint: name,
    row_count: z.int(),
    export_row_count: z.int().nonnegative().optional(),
    as_of_month: name,
    duration_ms: z.number(),
  }),
  source: queryRunSource,
  title: z.string().nullable().optional(),
  created_at: name,
  expires_at: name,
});
export const queryRunsPageDto = z.object({
  runs: z.array(queryRunListItemDto),
  total: z.int().nonnegative(),
  limit: z.int().positive(),
  offset: z.int().nonnegative(),
});
const asset = z.object({
  id: name,
  owner_id: name,
  name,
  visibility,
  is_official: z.boolean(),
  revision,
  archived_at: z.string().nullable(),
  created_at: name,
  updated_at: name,
});
export const reportDto = asset.extend({ query_ir: semanticQuery, presentation });
export const reportRevisionDto = reportDto
  .pick({ name: true, query_ir: true, presentation: true, revision: true, created_at: true })
  .extend({
    editor_id: name,
    editor_name: z.string().optional(),
    editor_email: z.string().optional(),
  });
export const reportPatchInputDto = reportPatch.extend({ if_revision: revision });
const boardTileDto = z
  .discriminatedUnion("type", [
    reportTile.extend({
      available: z.boolean().optional(),
      unavailable_reason: z.enum(["archived", "unavailable"]).optional(),
      name: name.optional(),
      presentation_type: chartType.optional(),
    }),
    textTile,
  ])
  .refine(fitsGrid, GRID_WIDTH_ERROR);
export const boardDto = asset.extend({
  tiles: z.array(boardTileDto),
  default_filters: boardDefaults,
});
export const boardPatchInputDto = boardPatch.extend({ if_revision: revision });
export const termInput = z.strictObject({
  name,
  definition: z.string().trim().min(1).max(8000),
  context: z.string().max(8000).nullish(),
  aliases: names.optional(),
  members: names.optional(),
});
export const termCreateInputDto = termInput.extend({ feedback_topic_key: name.optional() });
export const termUpdateInputDto = termInput.partial();
export const businessTermDto = termInput.extend({
  id: name,
  aliases: names,
  members: names,
  member_status: z.record(id, z.enum(["active", "offline"])),
  archived_at: z.string().nullable(),
  updated_at: name,
});
export const feedbackSubmitInputDto = z.strictObject({
  ask: name,
  detail: z.string().max(8000).default(""),
});
const userProfile = z.object({ user_id: name, name: z.string(), email: z.string() });
const feedbackStatus = z.enum(["open", "accepted", "rejected"]);
export const feedbackListQuery = z.strictObject({
  status: feedbackStatus.optional(),
  limit: listLimit.default(50),
  offset: listOffset,
  sort: z.enum(["last_seen", "status", "count"]).default("last_seen"),
  order: listOrder,
});
export type FeedbackListQuery = z.input<typeof feedbackListQuery>;
export const feedbackGroupDto = z.object({
  topic_key: name,
  topic_title: name,
  status: feedbackStatus,
  count: z.int(),
  last_seen: name,
  note: z.string().nullable(),
  entries: z.array(z.object({ id: name, ask: name, detail: z.string() })),
  callers: z.array(userProfile).optional(),
});
export const feedbackPageDto = z.object({
  groups: z.array(feedbackGroupDto),
  total: z.int().nonnegative(),
  limit: z.int().positive(),
  offset: z.int().nonnegative(),
});
export const createUserInputDto = authorization
  .partial()
  .extend({ name, email: z.email(), password: z.string().min(8).max(128) });
export const adminUserDto = authorization.extend({
  id: name,
  name,
  email: z.email(),
  banned: z.boolean(),
});
export const adminUsersListQuery = z.strictObject({
  search: z.string().default(""),
  role: authorization.shape.role.optional(),
  sort: z.enum(["created_at", "name", "email", "role", "banned"]).default("created_at"),
  order: listOrder,
  page: z.coerce.number<number>().int().min(1).max(100000).default(1),
  page_size: listLimit.optional(),
  limit: listLimit.optional(),
});
export type AdminUsersListQuery = z.input<typeof adminUsersListQuery>;
export const adminUsersPageDto = z.object({
  users: z.array(adminUserDto),
  page: z.int(),
  page_size: z.int(),
  total: z.int(),
});
export const apiKeyDto = z.object({
  id: name,
  name: z.string().nullable(),
  prefix: z.string().nullable(),
  created_at: name,
  last_request: z.string().nullable(),
  expires_at: z.string().nullable(),
});
export const createApiKeyInputDto = z.strictObject({
  name,
  expires_in_days: z.int().min(1).max(365).nullish(),
});
const createApiKeyResponseDto = apiKeyDto.extend({ key: name });
const stat = z.object({ count: z.int(), errors: z.int(), avg_duration_ms: z.number() });
const usageOutcome = z.enum(["ok", "error"]);
export const usageSummaryQuery = z.strictObject({
  days: listDays,
  search: z.string().default(""),
  user_id: name.optional(),
  capability: name.optional(),
  outcome: usageOutcome.optional(),
  limit: z.coerce.number<number>().int().min(0).max(200).default(50),
  offset: listOffset,
});
export type UsageSummaryQuery = z.input<typeof usageSummaryQuery>;
export const usageSummaryDto = z.object({
  overview: stat.extend({ active_users: z.int() }),
  by_user: z.array(stat.extend({ user_id: name })),
  users: z.array(userProfile),
  by_capability: z.array(stat.extend({ capability: name, label: name })),
  recent_logs: z.array(
    z.object({
      id: z.int(),
      user_id: name,
      capability: name,
      label: name,
      outcome: usageOutcome,
      duration_ms: z.number().nullable(),
      subject_label: z.string().nullable().optional(),
      unmatched_count: z.int().nonnegative().optional(),
      error_code: z.string().nullable().optional(),
      error_summary: z.string().nullable().optional(),
      row_count: z.int().nullable().optional(),
      truncated: z.boolean().optional(),
      created_at: name,
    }),
  ),
  recent_logs_total: z.int().nonnegative(),
  catalog_diagnostics: z.object({
    total_searches: z.int(),
    zero_hit_searches: z.int(),
    partial_unmatched_searches: z.int(),
    unmatched_term_total: z.int(),
  }),
  error_groups: z.array(
    z.object({
      capability: z.string(),
      label: z.string(),
      error_code: z.string(),
      error_summary: z.string(),
      count: z.int(),
      last_seen: z.string(),
    }),
  ),
});
const directoryGroup = z.object({ id: name, title: name, description: z.string() });
const feasibilityDto = z.object({
  hierarchies: z.array(z.object({ levels: z.array(id) })).optional(),
  monthly: z.boolean(),
  year_scoped: z.boolean(),
  explicit: z.boolean(),
  calendar: z.boolean(),
  dimensions: z.array(id),
  incompatible_dimensions: z.array(z.object({ dimension: id, reason: z.string() })),
});
const hierarchyDto = z.object({ id, title: z.string().optional(), levels: z.array(id) });
export const catalogMeasure = directoryGroup.extend({
  additive: z.boolean().optional(),
  domain: id,
  format: valueFormat,
  decimals,
  value_basis: valueBasis,
  time_constraints: timeConstraints.optional(),
  capabilities: z.object({ percent_of_total: z.boolean().optional() }),
  drilldown_available: z.boolean(),
  feasibility: feasibilityDto,
  formula: z.string(),
  guards: z.array(
    z.object({
      kind: z.literal("minimum_support"),
      support_metric: id.optional(),
      threshold: z.int(),
    }),
  ),
  incompatible_dimensions: feasibilityDto.shape.incompatible_dimensions,
  ai_context: z.string().optional(),
  sensitivity: z.enum(["public", "restricted"]),
});
export const catalogOverviewMeasure = catalogMeasure.omit({
  formula: true,
  incompatible_dimensions: true,
  ai_context: true,
});
export const catalogDimension = directoryGroup.extend({
  type: dimension.shape.type,
  dimension_group: id,
  entity_label: id.optional(),
  value_order: dimension.shape.value_order,
  numeric_filterable: z.boolean(),
  user_note: z.string().optional(),
  dimension_kind: dimension.shape.dimension_kind,
  ai_context: dimension.shape.ai_context,
  hierarchies: z.array(id),
});
const memberGroup = directoryGroup.extend({ members: z.array(id), member_count: z.int() });
const capabilityMapDto = z.object({
  dimension_groups: z.array(memberGroup),
  domains: z.array(memberGroup),
  datasets: z.array(
    z.object({
      id,
      title: name,
      time_source: id,
      dimensions: z.array(id),
      measures: z.array(id),
      member_count: z.int(),
    }),
  ),
});
export const catalogDto = z.object({
  domains: manifestSchema.shape.domains,
  measures: z.array(catalogMeasure),
  dimensions: z.array(catalogDimension),
  dimension_groups: manifestSchema.shape.dimension_groups,
  hierarchies: z.array(hierarchyDto),
  org_scope: manifestSchema.shape.org_scope,
  org_directory: z.object({
    organizations: z.array(z.string()),
    departments: z.array(
      z.object({
        department_id: name,
        department_name: name,
        department_id_path: z.string(),
        organization: z.string().nullable(),
        parent_id: z.string().nullable(),
        covered_by: z.array(z.string()),
      }),
    ),
  }),
  as_of_month: name,
  time_context: timeContext,
  business_terms: z.array(businessTermDto),
  sensitive_domains: policiesSchema.shape.sensitive_domains.optional(),
  capability_map: capabilityMapDto.optional(),
});
const appErrorCode = z.enum([
  "VALIDATION_ERROR",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "private_reports_on_shared_board",
  "LIMIT_EXCEEDED",
  "QUERY_TIMEOUT",
  "TOO_MANY_REQUESTS",
  "INTERNAL_ERROR",
]);
export const appErrorPayload = z.object({
  code: appErrorCode,
  message: z.string(),
  details: z.unknown().optional(),
  diagnostics: z
    .array(z.object({ code: name, field: z.string(), message: z.string(), suggestion: z.string() }))
    .optional(),
});
export type PrincipalDto = z.infer<typeof principalDto>;
export type SessionInfoDto = z.infer<typeof sessionInfoDto>;
export type QueryRunResponseDto = z.infer<typeof queryRunResponseDto>;
export type QueryRunListItemDto = z.infer<typeof queryRunListItemDto>;
export type ReportDto = z.infer<typeof reportDto>;
export type BoardTileDto = z.infer<typeof boardTileDto>;
export type BoardDto = z.infer<typeof boardDto>;
export type BoardPatchInputDto = z.infer<typeof boardPatchInputDto>;
export type BusinessTermDto = z.infer<typeof businessTermDto>;
export type FeedbackGroupDto = z.infer<typeof feedbackGroupDto>;
export type AdminUserDto = z.infer<typeof adminUserDto>;
export type ApiKeyDto = z.infer<typeof apiKeyDto>;
export type CreateApiKeyResponseDto = z.infer<typeof createApiKeyResponseDto>;
export type UsageSummaryDto = z.infer<typeof usageSummaryDto>;
export type HierarchyDto = z.infer<typeof hierarchyDto>;
export type CapabilityMapDto = z.infer<typeof capabilityMapDto>;
export type CatalogDto = z.infer<typeof catalogDto>;
export type AppErrorCode = z.infer<typeof appErrorCode>;
export type AppErrorPayload = z.infer<typeof appErrorPayload>;
export type PresentationFallback = z.infer<typeof presentationFallback>;
