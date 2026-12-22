import type { OrgScope } from "@pa/kernel/protocol";
import type { Role } from "@pa/server/console-protocol";
import { ROLE_LABELS } from "#/shared/labels";

export type UserRole = Role;
export type RoleFilterValue = "all" | UserRole;

const roleOption = (value: UserRole) => ({ value, label: ROLE_LABELS[value] });

export const ROLE_FILTER_OPTIONS: ReadonlyArray<{ value: RoleFilterValue; label: string }> = [
  { value: "all", label: "全部" },
  ...(["admin", "analyst", "viewer"] as const).map(roleOption),
];

export const USER_ROLE_OPTIONS = (["viewer", "analyst", "admin"] as const).map(roleOption);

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

export function clampPage(page: number, total: number, pageSize: number): number {
  const safeSize = Math.max(Math.trunc(pageSize), 1);
  const totalPages = Math.max(Math.ceil(Math.max(total, 0) / safeSize), 1);
  const safePage = Number.isFinite(page) ? Math.trunc(page) : 1;
  return Math.min(Math.max(safePage, 1), totalPages);
}

export function summarizeUserOrgScope(
  scope: OrgScope,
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
