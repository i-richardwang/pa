import type { GovernancePolicy } from "./policy.ts";
import { z } from "zod";

/** Accounts, grants, glossary, feedback and API keys shared by the server and the web console. */

export const EntityIdSchema = z.string().trim().min(1).max(300);
const entityIds = z.array(EntityIdSchema).max(500);
const listLimit = z.coerce.number<number>().int().min(1).max(200);
const listOffset = z.coerce.number<number>().int().nonnegative().default(0);
const listOrder = z.enum(["asc", "desc"]).default("desc");

export const RoleSchema = z.enum(["viewer", "analyst", "admin"]);
export type Role = z.infer<typeof RoleSchema>;

export const OrgSelectionSchema = z.strictObject({
  organizations: entityIds.optional(),
  department_ids: z
    .array(
      EntityIdSchema.refine((v) => !v.includes("/"), "部门 ID 不能包含「/」，请传入单个部门 ID"),
    )
    .max(500)
    .optional(),
});
export type OrgSelection = z.infer<typeof OrgSelectionSchema>;

export const OrgScopeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("all") }),
  OrgSelectionSchema.extend({ kind: z.literal("scoped") }),
]);
export type OrgScope = z.infer<typeof OrgScopeSchema>;
export type ScopedOrgScope = Extract<OrgScope, { kind: "scoped" }>;

export const AuthorizationGrantSchema = z.strictObject({
  role: RoleSchema,
  orgScope: OrgScopeSchema,
  sensitiveScopes: entityIds,
});
export type AuthorizationGrant = z.infer<typeof AuthorizationGrantSchema>;

/** The signed-in account as the console sees it. */
export interface PrincipalView extends AuthorizationGrant {
  sensitivity_domain_meta?: GovernancePolicy["sensitivity_domains"];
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
export type CreateUserInput = z.input<typeof CreateUserInputSchema>;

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
}

export interface AdminUsersPage {
  users: AdminUser[];
  page: number;
  page_size: number;
  total: number;
}

/** Organizations and departments one caller may see; labels never widen its grant. */
export interface KernelOrgDepartment {
  department_id: string;
  department_name: string;
  department_id_path: string;
  organization: string | null;
  /** Nearest visible department whose path is a proper prefix of this one's. */
  parent_id: string | null;
}

export interface KernelOrgDirectoryView {
  organizations: string[];
  departments: KernelOrgDepartment[];
}

export const TermInputSchema = z.strictObject({
  name: EntityIdSchema,
  definition: z.string().trim().min(1).max(8000),
  context: z.string().max(8000).nullish(),
  aliases: entityIds.optional(),
  /** Public sources, columns or certified units the term explains. */
  members: entityIds.optional(),
});
export type TermInput = z.infer<typeof TermInputSchema>;
export const TermCreateInputSchema = TermInputSchema.extend({
  feedback_topic_key: EntityIdSchema.optional(),
});
export const TermUpdateInputSchema = TermInputSchema.partial();

export interface BusinessTerm {
  id: string;
  name: string;
  definition: string;
  context: string | null;
  aliases: string[];
  members: string[];
  /** `offline`: the member left the public workspace since the term was saved. */
  member_status: Record<string, "active" | "offline">;
  archived_at: string | null;
  updated_at: string;
}

const feedbackStatus = z.enum(["open", "accepted", "rejected"]);
export type FeedbackStatus = z.infer<typeof feedbackStatus>;

export const FeedbackSubmitInputSchema = z.strictObject({
  ask: EntityIdSchema,
  detail: z.string().max(8000).default(""),
});
export const FeedbackListQuerySchema = z.strictObject({
  status: feedbackStatus.optional(),
  limit: listLimit.default(50),
  offset: listOffset,
  sort: z.enum(["last_seen", "status", "count"]).default("last_seen"),
  order: listOrder,
});
export type FeedbackListQuery = z.input<typeof FeedbackListQuerySchema>;
export const FeedbackResolveInputSchema = z.strictObject({
  status: z.enum(["accepted", "rejected"]),
  note: z.string().max(8000).default(""),
});

export interface UserProfile {
  user_id: string;
  name: string;
  email: string;
}

export interface FeedbackGroup {
  topic_key: string;
  topic_title: string;
  status: FeedbackStatus;
  count: number;
  last_seen: string;
  note: string | null;
  entries: { id: string; ask: string; detail: string }[];
  callers: UserProfile[];
}

export interface FeedbackPage {
  groups: FeedbackGroup[];
  total: number;
  limit: number;
  offset: number;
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

export const AppErrorCodeSchema = z.enum([
  "VALIDATION_ERROR",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "LIMIT_EXCEEDED",
  "TOO_MANY_REQUESTS",
  "SERVICE_UNAVAILABLE",
  "INTERNAL_ERROR",
]);
export type AppErrorCode = z.infer<typeof AppErrorCodeSchema>;

export const AppErrorPayloadSchema = z.object({
  code: AppErrorCodeSchema,
  message: z.string(),
  details: z.unknown().optional(),
  diagnostics: z
    .array(z.object({ code: z.string(), message: z.string(), suggestion: z.string().optional() }))
    .optional(),
});
export type AppErrorPayload = z.infer<typeof AppErrorPayloadSchema>;

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "邮箱或密码不正确",
  INVALID_PASSWORD: "邮箱或密码不正确",
  USER_NOT_FOUND: "邮箱或密码不正确",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "该邮箱已被注册，请改用其他邮箱",
  INVALID_EMAIL: "请输入有效的邮箱地址",
  EMAIL_NOT_VERIFIED: "请先验证邮箱后再登录",
  YOU_ARE_NOT_ALLOWED_TO_CREATE_USERS: "当前账号无权创建用户",
  INVALID_ROLE_TYPE: "用户角色无效",
  YOU_ARE_NOT_ALLOWED_TO_SET_NON_EXISTENT_VALUE: "所选用户角色不存在",
  PASSWORD_TOO_SHORT: "密码过短，请增加密码长度",
  PASSWORD_TOO_LONG: "密码过长，请缩短密码",
  SESSION_EXPIRED: "登录已过期，请重新登录",
  SESSION_NOT_FRESH: "请重新登录后再执行此操作",
  UNAUTHORIZED_SESSION: "登录状态无效，请重新登录",
  UNAUTHORIZED: "请重新登录后再试",
  INVALID_ORIGIN: "请求来源未获授权",
  BANNED_USER: "该账号已被停用，请联系管理员",
  TOO_MANY_REQUESTS: "请求次数过多，请稍后重试",
  NAME_REQUIRED: "请填写 API 密钥名称",
  INVALID_NAME_LENGTH: "API 密钥名称长度不符合要求",
  EXPIRES_IN_IS_TOO_SMALL: "API 密钥有效期过短",
  EXPIRES_IN_IS_TOO_LARGE: "API 密钥有效期过长",
  KEY_DISABLED_EXPIRATION: "当前配置不支持自定义 API 密钥有效期",
  invalid_request: "授权请求无效，请从客户端重新连接",
  invalid_signature: "授权请求签名无效或已过期，请从客户端重新连接",
  invalid_client: "授权客户端无效，请从客户端重新连接",
  invalid_scope: "请求的授权范围无效，请从客户端重新连接",
  access_denied: "授权请求已被拒绝",
  not_found: "授权客户端不可用",
};

const AUTH_STATUS_MESSAGES: Record<number, string> = {
  400: "认证请求参数无效",
  401: "请重新登录后再试",
  403: "当前账号无权执行此操作",
  404: "请求的认证资源不存在",
  409: "账号信息已发生冲突，请刷新后重试",
  413: "认证请求内容过大",
  422: "认证请求字段无效",
  429: "请求次数过多，请稍后重试",
};

/** Chinese message for a Better Auth error code, when one is known. */
export function authErrorMessage(code: unknown): string | undefined {
  return typeof code === "string" && Object.hasOwn(AUTH_ERROR_MESSAGES, code)
    ? AUTH_ERROR_MESSAGES[code]
    : undefined;
}

export function authStatusMessage(status: number | undefined): string | undefined {
  return status !== undefined && Object.hasOwn(AUTH_STATUS_MESSAGES, status)
    ? AUTH_STATUS_MESSAGES[status]
    : undefined;
}
