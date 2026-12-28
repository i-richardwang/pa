import type { KernelOrgDirectoryView, OrgScope } from "@pa/kernel/protocol";
import type {
  AccessPack,
  AdminUser,
  AdminUsersListQuery,
  AuthorizationGrant,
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
  { key: "name", dir: "asc", label: "姓名升序" },
  { key: "name", dir: "desc", label: "姓名降序" },
  { key: "email", dir: "asc", label: "按邮箱" },
  { key: "role", dir: "asc", label: "管理员在前" },
  { key: "role", dir: "desc", label: "普通用户在前" },
  { key: "banned", dir: "desc", label: "已停用在前" },
];

export const ORG_SCOPE_MODE_OPTIONS = [
  { value: "all", label: "全部组织" },
  { value: "scoped", label: "指定组织与部门" },
] as const;

export function isUserRole(value: unknown): value is UserRole {
  return value === "user" || value === "admin";
}

export function userAvatarName(user: Pick<AdminUser, "name" | "email">): string {
  return user.name.trim() || user.email || "?";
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
  departmentLabels?: Readonly<Record<string, string>>,
): Map<string, string> {
  const names = new Map(Object.entries(departmentLabels ?? {}));
  for (const dept of directory?.departments ?? [])
    names.set(dept.department_id, dept.department_name);
  return names;
}

/** Assigned access-pack names joined in one line; empty string when no packs are assigned. */
export function summarizeUserPacks(
  packIds: readonly string[],
  packsById: ReadonlyMap<string, Pick<AccessPack, "id" | "name">>,
): string {
  return packIds.map((id) => packsById.get(id)?.name ?? id).join("、");
}

export function togglePackId(
  selectedPackIds: readonly string[],
  packId: string,
  checked: boolean,
): string[] {
  if (!checked) {
    return selectedPackIds.filter((item) => item !== packId);
  }
  return selectedPackIds.includes(packId) ? [...selectedPackIds] : [...selectedPackIds, packId];
}

export function resolveOrgScopeForMode(mode: unknown): OrgScope | null {
  if (mode === "all") return { kind: "all" };
  if (mode === "scoped") return { kind: "scoped" };
  return null;
}

/** Pack ids referenced on a grant that are absent from the currently loaded pack catalog. */
export function findUnknownPackIds(
  packIds: readonly string[],
  packs: readonly Pick<AccessPack, "id">[],
): string[] {
  const known = new Set(packs.map((pack) => pack.id));
  return [...new Set(packIds)].filter((id) => !known.has(id)).sort();
}

/** Normalized grant payload: deduplicated sorted pack ids preserved verbatim for all roles. */
export function permittedGrant({
  role,
  orgScope,
  packIds,
}: AuthorizationGrant): AuthorizationGrant {
  return {
    role,
    orgScope,
    packIds: [...new Set(packIds)].sort(),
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
  role: "user",
  orgScope: { kind: "scoped" },
  packIds: [],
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
