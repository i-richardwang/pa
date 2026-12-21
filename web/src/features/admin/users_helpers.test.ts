import { describe, expect, test } from "bun:test";
import {
  buildDepartmentNameMap,
  buildUsersQueryParams,
  canSubmitCreateUser,
  DEFAULT_USER_SORT,
  isDomainGrantableForRole,
  isUserRole,
  NEW_USER_FORM,
  nextUserSort,
  pruneSensitiveScopesForRole,
  resolveOrgScopeForMode,
  toggleSensitiveScope,
  USERS_PAGE_SIZE,
  userInitial,
} from "./users_helpers";

describe("users_helpers", () => {
  test("isUserRole 仅接受合法角色值", () => {
    expect(isUserRole("viewer")).toBe(true);
    expect(isUserRole("analyst")).toBe(true);
    expect(isUserRole("admin")).toBe(true);
    expect(isUserRole("all")).toBe(false);
    expect(isUserRole(null)).toBe(false);
  });

  test("userInitial 优先取姓名首字，缺省回退邮箱首字母或问号", () => {
    expect(userInitial({ name: " 张三", email: "zhang@example.com" })).toBe("张");
    expect(userInitial({ name: "alice", email: "a@example.com" })).toBe("A");
    expect(userInitial({ name: "   ", email: "bob@example.com" })).toBe("B");
    expect(userInitial({ name: "", email: "" })).toBe("?");
  });

  test("nextUserSort 在同列翻转方向并在切换列时默认升序", () => {
    expect(nextUserSort(DEFAULT_USER_SORT, "created_at")).toEqual({
      key: "created_at",
      dir: "asc",
    });
    expect(nextUserSort({ key: "name", dir: "asc" }, "name")).toEqual({
      key: "name",
      dir: "desc",
    });
    expect(nextUserSort({ key: "name", dir: "desc" }, "email")).toEqual({
      key: "email",
      dir: "asc",
    });
    expect(nextUserSort(null, "role")).toEqual({ key: "role", dir: "asc" });
  });

  test("buildUsersQueryParams 按筛选、排序与分页构建查询参数", () => {
    expect(
      buildUsersQueryParams({
        search: "",
        roleFilter: "all",
        sort: null,
        page: 1,
      }),
    ).toEqual({
      sort: "created_at",
      order: "desc",
      page: 1,
      page_size: USERS_PAGE_SIZE,
    });

    expect(
      buildUsersQueryParams({
        search: "alice",
        roleFilter: "analyst",
        sort: { key: "name", dir: "asc" },
        page: 3,
        pageSize: 10,
      }),
    ).toEqual({
      search: "alice",
      role: "analyst",
      sort: "name",
      order: "asc",
      page: 3,
      page_size: 10,
    });
  });

  test("toggleSensitiveScope 与 resolveOrgScopeForMode 保持无重复状态转换", () => {
    expect(toggleSensitiveScope(["a"], "b", true)).toEqual(["a", "b"]);
    expect(toggleSensitiveScope(["a", "b"], "b", true)).toEqual(["a", "b"]);
    expect(toggleSensitiveScope(["a", "b"], "a", false)).toEqual(["b"]);

    expect(resolveOrgScopeForMode("all")).toEqual({ kind: "all" });
    expect(resolveOrgScopeForMode("scoped")).toEqual({ kind: "scoped" });
    expect(resolveOrgScopeForMode("other")).toBeNull();
  });

  test("新建用户表单的初始值是最小权限，重开对话框不残留实名下钻或敏感域授权", () => {
    expect(NEW_USER_FORM).toEqual({
      name: "",
      email: "",
      password: "",
      role: "viewer",
      orgScope: { kind: "scoped" },
      allowDrilldown: false,
      sensitiveScopes: [],
    });
  });

  test("canSubmitCreateUser 与目录名称映射辅助函数工作正确", () => {
    expect(canSubmitCreateUser({ name: "Alice", email: "a@b.com", password: "12345678" })).toBe(
      true,
    );
    expect(canSubmitCreateUser({ name: "   ", email: "a@b.com", password: "12345678" })).toBe(
      false,
    );
    expect(canSubmitCreateUser({ name: "Alice", email: "a@b.com", password: "short" })).toBe(false);

    const directory = {
      organizations: ["研发中心"],
      departments: [
        {
          department_id: "d_ai",
          department_name: "人工智能实验室",
          department_id_path: "d_rd/d_ai",
          organization: "研发中心",
          parent_id: null,
        },
      ],
    };

    expect(buildDepartmentNameMap(directory).get("d_ai")).toBe("人工智能实验室");
    expect(buildDepartmentNameMap(undefined).size).toBe(0);
  });

  test("restricted_compensation 等角色限定敏感域仅允许 analyst/admin，降级 viewer 时自动剔除", () => {
    const domains = [
      { id: "restricted_plan" },
      { id: "restricted_compensation", allowed_roles: ["analyst" as const, "admin" as const] },
    ];
    expect(isDomainGrantableForRole(domains[0]!, "viewer")).toBe(true);
    expect(isDomainGrantableForRole(domains[1]!, "viewer")).toBe(false);
    expect(isDomainGrantableForRole(domains[1]!, "analyst")).toBe(true);
    expect(isDomainGrantableForRole(domains[1]!, "admin")).toBe(true);

    expect(
      pruneSensitiveScopesForRole(
        ["restricted_plan", "restricted_compensation"],
        domains,
        "viewer",
      ),
    ).toEqual(["restricted_plan"]);
    expect(
      pruneSensitiveScopesForRole(
        ["restricted_plan", "restricted_compensation"],
        domains,
        "analyst",
      ),
    ).toEqual(["restricted_plan", "restricted_compensation"]);
  });
});
