import type { AdminUserDto, CatalogDto, OrgScope } from "@pa/semantic";
import type { UsersListParams } from "#/queries";
import type { SortState } from "#/ui/index";
import type { RoleFilterValue, UserRole } from "./users_guard";

export const USERS_PAGE_SIZE = 20;
export const USERS_SEARCH_DEBOUNCE_MS = 250;
export const MIN_PASSWORD_LENGTH = 8;

export type UserSortKey = "created_at" | "name" | "email" | "role";

export const DEFAULT_USER_SORT: NonNullable<SortState<UserSortKey>> = {
  key: "created_at",
  dir: "desc",
};

export const ORG_SCOPE_MODE_OPTIONS = [
  { value: "all", label: "全部组织" },
  { value: "scoped", label: "指定组织或部门" },
] as const;

export function isUserRole(value: unknown): value is UserRole {
  return value === "viewer" || value === "analyst" || value === "admin";
}

export function userInitial(user: Pick<AdminUserDto, "name" | "email">): string {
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
  pageSize?: number;
}): UsersListParams {
  return {
    ...(input.search ? { search: input.search } : {}),
    ...(input.roleFilter !== "all" ? { role: input.roleFilter } : {}),
    sort: input.sort?.key ?? DEFAULT_USER_SORT.key,
    order: input.sort?.dir ?? DEFAULT_USER_SORT.dir,
    page: input.page,
    page_size: input.pageSize ?? USERS_PAGE_SIZE,
  };
}

export function buildDepartmentNameMap(catalog: CatalogDto | null): Map<string, string> {
  return new Map(
    (catalog?.org_directory.departments ?? []).map((dept) => [
      dept.department_id,
      dept.department_name,
    ]),
  );
}

export function buildSensitiveTitleMap(catalog: CatalogDto | null): Map<string, string> {
  return new Map((catalog?.sensitive_domains ?? []).map((domain) => [domain.id, domain.title]));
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

export function resolveOrgScopeForMode(mode: unknown): OrgScope | null {
  if (mode === "all") return { kind: "all" };
  if (mode === "scoped") return { kind: "scoped" };
  return null;
}

export function canSubmitCreateUser(input: {
  name: string;
  email: string;
  password: string;
}): boolean {
  return Boolean(
    input.name.trim() && input.email.trim() && input.password.length >= MIN_PASSWORD_LENGTH,
  );
}
