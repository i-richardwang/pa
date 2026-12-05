import type { CatalogDto, PrincipalDto } from "@pa/semantic";

export type UserRole = PrincipalDto["role"];
export type RoleFilterValue = "all" | UserRole;
export type SensitiveDomainDef = NonNullable<CatalogDto["sensitive_domains"]>[number];

export const USER_ROLE_LABELS: Record<UserRole, string> = {
  admin: "管理员",
  analyst: "分析师",
  viewer: "查看者",
};

export const ROLE_FILTER_OPTIONS: ReadonlyArray<{ value: RoleFilterValue; label: string }> = [
  { value: "all", label: "全部" },
  { value: "admin", label: "管理员" },
  { value: "analyst", label: "分析师" },
  { value: "viewer", label: "查看者" },
];

export const USER_ROLE_OPTIONS: ReadonlyArray<{ value: UserRole; label: string }> = [
  { value: "viewer", label: "查看者" },
  { value: "analyst", label: "分析师" },
  { value: "admin", label: "管理员" },
];

export const SELF_ROLE_DEMOTION_HINT = "不能修改自己的管理员角色";
export const SELF_BAN_HINT = "不能封禁当前登录账号";

export function isSelfAccount(userId: string, currentUserId: string): boolean {
  return userId === currentUserId;
}

export function guardSelfRoleChange(
  userId: string,
  currentUserId: string,
  nextRole: UserRole,
): { allowed: boolean; reason?: string } {
  if (isSelfAccount(userId, currentUserId) && nextRole !== "admin") {
    return { allowed: false, reason: SELF_ROLE_DEMOTION_HINT };
  }
  return { allowed: true };
}

export function guardSelfBan(
  userId: string,
  currentUserId: string,
): { allowed: boolean; reason?: string } {
  if (isSelfAccount(userId, currentUserId)) {
    return { allowed: false, reason: SELF_BAN_HINT };
  }
  return { allowed: true };
}

export function isSensitiveDomainAllowedForRole(
  domain: SensitiveDomainDef,
  role: UserRole,
): boolean {
  return !domain.allowed_roles || domain.allowed_roles.includes(role);
}

export function reconcileSensitiveScopesForRole(
  scopes: readonly string[],
  role: UserRole,
  domains: readonly SensitiveDomainDef[],
): string[] {
  const allowedIds = new Set(
    domains
      .filter((domain) => isSensitiveDomainAllowedForRole(domain, role))
      .map((domain) => domain.id),
  );
  return scopes.filter((scopeId) => allowedIds.has(scopeId));
}

const SENSITIVE_SCOPE_FALLBACK_LABELS: Record<string, string> = {
  restricted_metrics: "受限指标",
  restricted_detail: "人员明细",
};

export function formatSensitiveScopeTitle(
  scopeId: string,
  titleById: ReadonlyMap<string, string>,
): string {
  return titleById.get(scopeId) ?? SENSITIVE_SCOPE_FALLBACK_LABELS[scopeId] ?? "受限敏感域";
}

export function formatAllowedRolesHint(domain: SensitiveDomainDef): string | null {
  if (!domain.allowed_roles?.length) return null;
  return `仅限${domain.allowed_roles.map((role) => USER_ROLE_LABELS[role]).join("、")}`;
}

export function clampPage(page: number, total: number, pageSize: number): number {
  const safeSize = Math.max(Math.trunc(pageSize), 1);
  const totalPages = Math.max(Math.ceil(Math.max(total, 0) / safeSize), 1);
  const safePage = Number.isFinite(page) ? Math.trunc(page) : 1;
  return Math.min(Math.max(safePage, 1), totalPages);
}

export function summarizeUserOrgScope(
  scope: PrincipalDto["orgScope"],
  departmentNameById: ReadonlyMap<string, string>,
): { kind: "all" | "scoped" | "empty"; text: string } {
  if (scope.kind === "all") {
    return { kind: "all", text: "全部组织" };
  }
  const labels = [
    ...(scope.organizations ?? []),
    ...(scope.department_ids ?? []).map((id) => departmentNameById.get(id) ?? id),
  ];
  if (labels.length === 0) {
    return { kind: "empty", text: "未授权" };
  }
  return { kind: "scoped", text: labels.join("、") };
}

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function formatAdminDateTime(iso: string | null | undefined, emptyLabel = "—"): string {
  if (!iso) return emptyLabel;
  // SQLite CURRENT_TIMESTAMP returns "YYYY-MM-DD HH:MM:SS" in UTC without timezone indicator.
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(iso)
    ? `${iso.replace(" ", "T")}Z`
    : iso;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return iso;
  return DATE_TIME_FORMATTER.format(parsed);
}
