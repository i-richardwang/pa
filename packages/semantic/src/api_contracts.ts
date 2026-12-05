import { z } from "zod";
import { id, name, names, orgScope, orgSelection, valueFormat, decimals } from "./primitives.ts";
import { presentation, chartType } from "./presentation.ts";
import { queryResult, timeContext } from "./query_result.ts";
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
  org_filter: orgSelection.optional(),
  query: semanticQuery,
  presentation: presentation.optional(),
});
export const reportCreate = queryInput.omit({ org_filter: true }).extend({
  name,
  visibility: visibility.optional(),
  is_official: z.boolean().optional(),
});
export const reportPatch = reportCreate.partial();
export const overrides = z.strictObject({
  time_override: timeSpec.nullish(),
  org_filter: z.union([names, orgSelection]).nullish(),
});
export const defaults = orgSelection.extend({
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
export const tile = z
  .discriminatedUnion("type", [
    z.strictObject({
      ...position,
      id: name.optional(),
      type: z.literal("report"),
      report_id: name,
    }),
    z.strictObject({
      ...position,
      id: name.optional(),
      type: z.literal("text"),
      text: z.string().max(30000),
    }),
  ])
  .refine(fitsGrid, "Tile exceeds grid width");
export const boardCreate = z.strictObject({ name, visibility: visibility.optional() });
export const boardPatch = boardCreate.partial().extend({
  is_official: z.boolean().optional(),
  default_filters: defaults.optional(),
  tiles: z.array(tile).max(200).optional(),
});
export const revision = z.int().positive();
const principalDto = authorization.extend({
  userId: name,
  email: z.string(),
  name,
  orgFilter: orgSelection.extend({ kind: z.literal("scoped") }).optional(),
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
  time_override_status: z.enum(["none", "applied", "partial"]).optional(),
});
const queryRunListItemDto = z.object({
  run_id: name,
  query: semanticQuery,
  presentation,
  metadata: z.object({
    presentation,
    org_filter: orgSelection.optional(),
    snapshot_fingerprint: name,
    row_count: z.int(),
    export_row_count: z.int().nonnegative().optional(),
    as_of_month: name,
    duration_ms: z.number(),
  }),
  created_at: name,
  expires_at: name,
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
export const reportPatchInputDto = reportPatch.extend({ if_revision: revision });
const boardTileDto = z
  .discriminatedUnion("type", [
    tile.options[0].extend({
      available: z.boolean().optional(),
      name: name.optional(),
      presentation_type: chartType.optional(),
    }),
    tile.options[1],
  ])
  .refine(fitsGrid, "Tile exceeds grid width");
export const boardDto = asset.extend({ tiles: z.array(boardTileDto), default_filters: defaults });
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
export const feedbackGroupDto = z.object({
  topic_key: name,
  topic_title: name,
  status: z.enum(["open", "accepted", "rejected"]),
  count: z.int(),
  last_seen: name,
  note: z.string().nullable(),
  entries: z.array(z.object({ id: name, ask: name, detail: z.string() })),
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
export const usageSummaryDto = z.object({
  overview: stat.extend({ active_users: z.int() }),
  by_user: z.array(stat.extend({ user_id: name })),
  by_capability: z.array(stat.extend({ capability: name, label: name })),
  recent_logs: z.array(
    z.object({
      id: z.int(),
      user_id: name,
      capability: name,
      label: name,
      outcome: z.enum(["ok", "error"]),
      duration_ms: z.number().nullable(),
      created_at: name,
    }),
  ),
});
const directoryGroup = z.object({ id: name, title: name, description: z.string() });
const feasibilityDto = z.object({
  monthly: z.boolean(),
  year_scoped: z.boolean(),
  explicit: z.boolean(),
  calendar: z.boolean(),
  dimensions: z.array(id),
  incompatible_dimensions: z.array(z.object({ dimension: id, reason: z.string() })),
});
const hierarchyDto = z.object({ id, title: z.string().optional(), levels: z.array(id) });
export const catalogMeasure = directoryGroup.extend({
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
export const catalogDimension = directoryGroup.extend({
  type: dimension.shape.type,
  dimension_group: id,
  entity_label: id.optional(),
  value_order: dimension.shape.value_order,
  numeric_filterable: z.boolean(),
  user_note: dimension.shape.user_note,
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
