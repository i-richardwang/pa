import type { KernelOrgDirectoryView, OrgScope } from "@pa/kernel/protocol";
import type {
  AdminUser,
  AdminUsersListQuery,
  AuthorizationGrant,
  GrantableSensitivity,
} from "@pa/server/console-protocol";
import type { SortState } from "#/ui/index";
import type { RoleFilterValue, UserRole } from "./users_guard";

export const USERS_PAGE_SIZE = 20;
export const USERS_SEARCH_DEBOUNCE_MS = 250;
export const MIN_PASSWORD_LENGTH = 8;

export type UserSortKey = NonNullable<AdminUsersListQuery["sort"]>;

export const DEFAULT_USER_SORT: NonNullable<SortState<UserSortKey>> = {
  key: "created_at",
  dir: "desc",
};

/** Orders the member list offers by name; clicking a column head reverses its direction. */
export const USER_SORT_OPTIONS: ReadonlyArray<
  NonNullable<SortState<UserSortKey>> & { label: string }
> = [
  { ...DEFAULT_USER_SORT, label: "最近加入" },
  { key: "name", dir: "asc", label: "按姓名" },
  { key: "email", dir: "asc", label: "按邮箱" },
  { key: "role", dir: "asc", label: "按角色" },
  { key: "banned", dir: "desc", label: "已停用在前" },
];

export const ORG_SCOPE_MODE_OPTIONS = [
  { value: "all", label: "全部组织" },
  { value: "scoped", label: "指定组织或部门" },
] as const;

export function isUserRole(value: unknown): value is UserRole {
  return value === "viewer" || value === "analyst" || value === "admin";
}

export function userInitial(user: Pick<AdminUser, "name" | "email">): string {
  return (user.name.trim().charAt(0) || user.email.charAt(0) || "?").toUpperCase();
}

export function nextUserSort(
  current: SortState<UserSortKey>,
  key: UserSortKey,
): NonNullable<SortState<UserSortKey>> {
  return current?.key === key
    ? { key, dir: current.dir === "asc" ? "desc" : "asc" }
    : { key, dir: "asc" };
}

export function buildUsersQueryParams(input: {
  search: string;
  roleFilter: RoleFilterValue;
  sort: SortState<UserSortKey>;
  page: number;
}): AdminUsersListQuery {
  return {
    ...(input.search ? { search: input.search } : {}),
    ...(input.roleFilter !== "all" ? { role: input.roleFilter } : {}),
    sort: input.sort?.key ?? DEFAULT_USER_SORT.key,
    order: input.sort?.dir ?? DEFAULT_USER_SORT.dir,
    page: input.page,
    page_size: USERS_PAGE_SIZE,
  };
}

/** The list as the panel first shows it, which the route loads ahead under the same query key. */
export const DEFAULT_USERS_QUERY = buildUsersQueryParams({
  search: "",
  roleFilter: "all",
  sort: DEFAULT_USER_SORT,
  page: 1,
});

export function buildDepartmentNameMap(
  directory: KernelOrgDirectoryView | undefined,
): Map<string, string> {
  return new Map(
    (directory?.departments ?? []).map((dept) => [dept.department_id, dept.department_name]),
  );
}

/** What a member may see beyond the ordinary data, in one line; empty when nothing. */
export function summarizeSensitiveScopes(
  user: Pick<AdminUser, "implicit_all_sensitivities" | "sensitiveScopes" | "allowDrilldown">,
  domains: readonly GrantableSensitivity[],
): string {
  if (user.implicit_all_sensitivities) return "全部";
  const titles = user.sensitiveScopes.map(
    (id) => domains.find((domain) => domain.id === id)?.title ?? id,
  );
  return [...titles, ...(user.allowDrilldown ? ["实名明细"] : [])].join("、");
}

export function toggleSensitiveScope(
  selectedScopes: readonly string[],
  domainId: string,
  checked: boolean,
): string[] {
  if (!checked) {
    return selectedScopes.filter((item) => item !== domainId);
  }
  return selectedScopes.includes(domainId) ? [...selectedScopes] : [...selectedScopes, domainId];
}

export function isDomainGrantableForRole(domain: GrantableSensitivity, role: UserRole): boolean {
  return !domain.allowed_roles || domain.allowed_roles.includes(role);
}

/** Drops sensitive scopes not permitted for `role`, matching server-side `grantableBy` rules. */
export function pruneSensitiveScopesForRole(
  selectedScopes: readonly string[],
  domains: readonly GrantableSensitivity[],
  role: UserRole,
): string[] {
  const disallowed = new Set(
    domains.filter((domain) => !isDomainGrantableForRole(domain, role)).map((domain) => domain.id),
  );
  if (disallowed.size === 0) return [...selectedScopes];
  return selectedScopes.filter((scope) => !disallowed.has(scope));
}

export function resolveOrgScopeForMode(mode: unknown): OrgScope | null {
  if (mode === "all") return { kind: "all" };
  if (mode === "scoped") return { kind: "scoped" };
  return null;
}

/** The grant as the server accepts it: nothing the role implies or may not hold. */
export function permittedGrant(
  { role, orgScope, allowDrilldown, sensitiveScopes }: AuthorizationGrant,
  domains: readonly GrantableSensitivity[],
): AuthorizationGrant {
  return {
    role,
    orgScope,
    allowDrilldown: role === "analyst" && allowDrilldown,
    sensitiveScopes:
      role === "admin" ? [] : pruneSensitiveScopesForRole(sensitiveScopes, domains, role),
  };
}

export interface CreateUserForm extends AuthorizationGrant {
  name: string;
  email: string;
  password: string;
}

/** 新建成员对话框每次打开的初始表单：最小权限，不继承上一次填写的任何授权。 */
export const NEW_USER_FORM: CreateUserForm = {
  name: "",
  email: "",
  password: "",
  role: "viewer",
  orgScope: { kind: "scoped" },
  allowDrilldown: false,
  sensitiveScopes: [],
};

/** What is wrong with an address before the server is asked; it has the last word. */
export function emailProblem(value: string): string | null {
  if (!value.trim()) return "请填写邮箱";
  return /^\S+@\S+\.\S+$/.test(value.trim()) ? null : "请填写有效的邮箱地址";
}

export function passwordProblem(value: string): string | null {
  if (!value) return "请填写密码";
  return value.length < MIN_PASSWORD_LENGTH ? `密码至少 ${MIN_PASSWORD_LENGTH} 位` : null;
}
