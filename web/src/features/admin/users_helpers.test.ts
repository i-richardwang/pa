import { describe, expect, test } from "bun:test";
import type { CatalogDto } from "@pa/semantic";
import {
  buildDepartmentNameMap,
  buildSensitiveTitleMap,
  buildUsersQueryParams,
  canSubmitCreateUser,
  DEFAULT_USER_SORT,
  isUserRole,
  nextUserSort,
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

  test("canSubmitCreateUser 与目录名称映射辅助函数工作正确", () => {
    expect(canSubmitCreateUser({ name: "Alice", email: "a@b.com", password: "12345678" })).toBe(
      true,
    );
    expect(canSubmitCreateUser({ name: "   ", email: "a@b.com", password: "12345678" })).toBe(
      false,
    );
    expect(canSubmitCreateUser({ name: "Alice", email: "a@b.com", password: "short" })).toBe(false);

    const partialCatalog = {
      org_directory: {
        organizations: ["研发中心"],
        departments: [{ department_id: "d_ai", department_name: "人工智能实验室" }],
      },
      sensitive_domains: [{ id: "restricted_metrics", title: "受限指标" }],
    } as unknown as CatalogDto;

    expect(buildDepartmentNameMap(partialCatalog).get("d_ai")).toBe("人工智能实验室");
    expect(buildSensitiveTitleMap(partialCatalog).get("restricted_metrics")).toBe("受限指标");
    expect(buildDepartmentNameMap(null).size).toBe(0);
    expect(buildSensitiveTitleMap(null).size).toBe(0);
  });
});
