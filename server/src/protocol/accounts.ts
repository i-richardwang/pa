import { EntityIdSchema, EntityIdsSchema, OrgScopeSchema } from "@pa/kernel/protocol";
import { z } from "zod";
import type { AdminCatalogSource } from "./workspace.ts";

/** Accounts, access packs, grants and API keys. */

const listLimit = z.coerce.number<number>().int().min(1).max(200);
const listOrder = z.enum(["asc", "desc"]).default("desc");

export const RoleSchema = z.enum(["user", "admin"]);
export type Role = z.infer<typeof RoleSchema>;

export const AccessPackSourceRuleSchema = z.strictObject({
  columns: EntityIdsSchema,
  record_columns: EntityIdsSchema.optional(),
  /** Legacy packs grant only their own listed columns, never those of another pack. */
  drilldown: z.boolean().optional(),
  drilldown_pii_columns: EntityIdsSchema.optional(),
});
export type AccessPackSourceRule = z.infer<typeof AccessPackSourceRuleSchema>;

export const AccessPackSourcesSchema = z.record(EntityIdSchema, AccessPackSourceRuleSchema);
export type AccessPackSources = z.infer<typeof AccessPackSourcesSchema>;

export const AccessPackInputSchema = z.strictObject({
  name: EntityIdSchema,
  description: z.string().max(1000).optional(),
  sources: AccessPackSourcesSchema,
});
export type AccessPackInput = z.infer<typeof AccessPackInputSchema>;

export const AccessPackUpdateInputSchema = z
  .strictObject({
    ...AccessPackInputSchema.partial().shape,
    revision: z.int().min(1),
  })
  .refine(
    (v) => v.name !== undefined || v.description !== undefined || v.sources !== undefined,
    "至少修改一项内容",
  );
export type AccessPackUpdateInput = z.infer<typeof AccessPackUpdateInputSchema>;

export const AccessPackDeleteInputSchema = z.strictObject({
  revision: z.int().min(1),
});
export type AccessPackDeleteInput = z.infer<typeof AccessPackDeleteInputSchema>;

export interface AccessPack {
  id: string;
  revision: number;
  name: string;
  description?: string;
  sources: AccessPackSources;
  user_count: number;
  created_at: string;
  updated_at: string;
}

export function recordColumns(rule: AccessPackSourceRule): readonly string[] {
  return rule.record_columns ?? (rule.drilldown ? rule.columns : []);
}

export function hasRecords(rule: AccessPackSourceRule): boolean {
  return recordColumns(rule).length > 0 || !!rule.drilldown_pii_columns?.length;
}

export interface FieldGrantSummary {
  id: string;
  title: string;
  analysis: string[];
  records: string[];
  /** Display labels of the personally identifying subset of records, never cell values. */
  personal?: string[];
}

export interface SourceFieldGrant {
  analysis: Set<string>;
  records: Set<string>;
  pii: Set<string>;
}

/** Compile each pack before taking unions. Hidden inputs retain analysis only, never record rights. */
export function grantedFields(
  packs: readonly Pick<AccessPack, "sources">[],
  sources: readonly AdminCatalogSource[],
) {
  const catalog = new Map(sources.map((source) => [source.id, source]));
  const grants = new Map<string, SourceFieldGrant>();
  for (const pack of packs) {
    for (const [id, rule] of Object.entries(pack.sources)) {
      const source = catalog.get(id);
      if (!source || source.role === "entity_survival") continue;
      let grant = grants.get(id);
      if (!grant) {
        grant = { analysis: new Set(), records: new Set(), pii: new Set() };
        grants.set(id, grant);
      }
      const columns = new Set(rule.columns);
      const records = new Set(recordColumns(rule));
      const pii = new Set(rule.drilldown_pii_columns);
      for (const field of source.columns) {
        const analysis = !field.pii && columns.has(field.name);
        if (analysis) grant.analysis.add(field.name);
        if (!source.supports_drilldown || field.hidden) continue;
        if (field.pii && pii.has(field.name)) grant.pii.add(field.name);
        if (analysis && records.has(field.name)) grant.records.add(field.name);
      }
    }
  }
  return grants;
}

/** Cleanup/save must reflect the same field grants as the member preview. */
export function normalizeAccessPackSources(
  raw: AccessPackSources,
  catalogSources: readonly AdminCatalogSource[],
): AccessPackSources {
  const grants = grantedFields([{ sources: raw }], catalogSources);
  const normalized: AccessPackSources = {};
  for (const sourceId of [...grants.keys()].sort()) {
    const { analysis, records, pii } = grants.get(sourceId)!;
    normalized[sourceId] = {
      columns: [...analysis].sort(),
      ...(records.size > 0 && { record_columns: [...records].sort() }),
      ...(pii.size > 0 && { drilldown_pii_columns: [...pii].sort() }),
    };
  }
  return normalized;
}

export function effectiveFieldGrants(
  packs: readonly Pick<AccessPack, "sources">[],
  sources: readonly AdminCatalogSource[],
): FieldGrantSummary[] {
  const grants = grantedFields(packs, sources);
  return sources.flatMap(({ id, title, columns }) => {
    const grant = grants.get(id);
    if (!grant) return [];
    const summary: FieldGrantSummary = { id, title, analysis: [], records: [] };
    for (const col of columns) {
      if (col.hidden) continue;
      if (grant.pii.has(col.name)) {
        summary.personal ??= [];
        summary.personal.push(col.title);
      }
      if (grant.records.has(col.name) || grant.pii.has(col.name)) summary.records.push(col.title);
      else if (!col.identity && !col.pii && (col.structural || grant.analysis.has(col.name)))
        summary.analysis.push(col.title);
    }
    return [summary];
  });
}

export interface AccessPackSummary {
  id: string;
  name: string;
  description?: string;
  source_count: number;
  drilldown_sources: string[];
}

export const AuthorizationGrantSchema = z.strictObject({
  role: RoleSchema,
  orgScope: OrgScopeSchema,
  packIds: EntityIdsSchema.default([]),
});
export type AuthorizationGrant = z.infer<typeof AuthorizationGrantSchema>;

export const UpdateUserAuthorizationInputSchema = z.strictObject({
  ...AuthorizationGrantSchema.shape,
  revision: z.int().min(0),
});
export type UpdateUserAuthorizationInput = z.infer<typeof UpdateUserAuthorizationInputSchema>;

export interface UserAuthorizationResult extends AuthorizationGrant {
  revision: number;
}

/** The signed-in account as the console sees it. */
export interface PrincipalView extends AuthorizationGrant {
  userId: string;
  departmentLabels?: Record<string, string>;
  email: string;
  name: string;
  packs?: AccessPackSummary[];
  openMode?: boolean;
  drilldownSources?: string[];
  fieldGrants?: FieldGrantSummary[];
}

export const EMAIL_OTP_LENGTH = 6;
export const EMAIL_OTP_TTL_SECONDS = 300;
export const EMAIL_OTP_RESEND_SECONDS = 60;
export const AuthModeSchema = z.enum(["password", "email_otp"]);

export interface SessionInfo {
  authMode: z.infer<typeof AuthModeSchema> | null;
  principal: PrincipalView | null;
}

export const UserPasswordSchema = z.string().min(8).max(128);
export const CreateUserInputSchema = AuthorizationGrantSchema.partial().extend({
  name: EntityIdSchema,
  email: z.string().trim().pipe(z.email()),
  password: UserPasswordSchema.optional(),
});
export const AdminUsersListQuerySchema = z.strictObject({
  search: z.string().default(""),
  role: RoleSchema.optional(),
  sort: z.enum(["created_at", "name", "email", "role", "banned"]).default("created_at"),
  order: listOrder,
  page: z.coerce.number<number>().int().min(1).max(100000).default(1),
  page_size: listLimit.optional(),
  limit: listLimit.optional(),
});
export type AdminUsersListQuery = z.input<typeof AdminUsersListQuerySchema>;

export interface AdminUser extends AuthorizationGrant {
  id: string;
  revision: number;
  name: string;
  email: string;
  banned: boolean;
}

export interface AdminUsersPage {
  /** Only department IDs assigned to members on this page, including historical grants. */
  departmentLabels?: Record<string, string>;
  users: AdminUser[];
  page: number;
  page_size: number;
  total: number;
}

export const CreateApiKeyInputSchema = z.strictObject({
  name: EntityIdSchema,
  expires_in_days: z.int().min(1).max(365).nullish(),
});
export type CreateApiKeyInput = z.input<typeof CreateApiKeyInputSchema>;

export interface ApiKey {
  id: string;
  name: string | null;
  prefix: string | null;
  created_at: string;
  last_request: string | null;
  expires_at: string | null;
}

/** The secret is returned once, at creation. */
export interface CreatedApiKey extends ApiKey {
  key: string;
}
