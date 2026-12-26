import { EntityIdSchema, EntityIdsSchema, OrgScopeSchema } from "@pa/kernel/protocol";
import { z } from "zod";

/** Accounts, access packs, grants and API keys. */

const listLimit = z.coerce.number<number>().int().min(1).max(200);
const listOrder = z.enum(["asc", "desc"]).default("desc");

export const RoleSchema = z.enum(["user", "admin"]);
export type Role = z.infer<typeof RoleSchema>;

export const AccessPackSourceRuleSchema = z.strictObject({
  columns: EntityIdsSchema,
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
  email: string;
  name: string;
  packs?: AccessPackSummary[];
  openMode?: boolean;
  drilldownSources?: string[];
}

export interface SessionInfo {
  principal: PrincipalView | null;
  authenticated: boolean;
  authEnabled: boolean;
}

export const CreateUserInputSchema = AuthorizationGrantSchema.partial().extend({
  name: EntityIdSchema,
  email: z.email(),
  password: z.string().min(8).max(128),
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
