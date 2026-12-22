import { EntityIdSchema, EntityIdsSchema, OrgScopeSchema } from "@pa/kernel/protocol";
import { z } from "zod";

/** Accounts, their grants and their API keys. */

const listLimit = z.coerce.number<number>().int().min(1).max(200);
const listOrder = z.enum(["asc", "desc"]).default("desc");

const RoleSchema = z.enum(["viewer", "analyst", "admin"]);
export type Role = z.infer<typeof RoleSchema>;

export const AuthorizationGrantSchema = z.strictObject({
  role: RoleSchema,
  orgScope: OrgScopeSchema,
  sensitiveScopes: EntityIdsSchema,
  allowDrilldown: z.boolean().default(false),
});
export type AuthorizationGrant = z.infer<typeof AuthorizationGrantSchema>;

/** Display names of the sensitivity domains a governance policy declares. */
export type SensitivityDomainMeta = Record<string, { title: string; description?: string }>;

/** The signed-in account as the console sees it. */
export interface PrincipalView extends AuthorizationGrant {
  sensitivity_domain_meta?: SensitivityDomainMeta;
  userId: string;
  email: string;
  name: string;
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
  name: string;
  email: string;
  banned: boolean;
  implicit_all_sensitivities: boolean;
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
