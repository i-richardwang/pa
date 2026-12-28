import { describe, expect, test } from "bun:test";
import { summarizeUserOrgScope } from "#/shared/labels";
import {
  clampPage,
  guardSelfBan,
  guardSelfRoleChange,
  ROLE_FILTER_OPTIONS,
  SELF_BAN_HINT,
  SELF_ROLE_DEMOTION_HINT,
  USER_ROLE_OPTIONS,
} from "./users_guard";

describe("users_guard", () => {
  test("角色选项仅包含普通用户与管理员", () => {
    expect(USER_ROLE_OPTIONS).toEqual([
      { value: "user", label: "普通用户" },
      { value: "admin", label: "管理员" },
    ]);
    expect(ROLE_FILTER_OPTIONS).toEqual([
      { value: "all", label: "全部角色" },
      { value: "user", label: "普通用户" },
      { value: "admin", label: "管理员" },
    ]);
  });

  test("禁止管理员降低自身角色或停用当前登录账号", () => {
    expect(guardSelfRoleChange("u_admin", "u_admin", "user")).toEqual({
      allowed: false,
      reason: SELF_ROLE_DEMOTION_HINT,
    });
    expect(guardSelfRoleChange("u_admin", "u_admin", "admin")).toEqual({ allowed: true });
    expect(guardSelfRoleChange("u_other", "u_admin", "user")).toEqual({ allowed: true });

    expect(guardSelfBan("u_admin", "u_admin")).toEqual({
      allowed: false,
      reason: SELF_BAN_HINT,
    });
    expect(guardSelfBan("u_other", "u_admin")).toEqual({ allowed: true });
  });

  test("clampPage 在筛选缩减总条数或输入越界页码时安全夹紧", () => {
    expect(clampPage(5, 25, 20)).toBe(2);
    expect(clampPage(3, 0, 20)).toBe(1);
    expect(clampPage(0, 100, 20)).toBe(1);
    expect(clampPage(-4, 40, 20)).toBe(1);
    expect(clampPage(2, 40, 20)).toBe(2);
    expect(clampPage(3, 40, 20)).toBe(2);
  });

  test("summarizeUserOrgScope 正确展示全部组织、未授权和部门名称", () => {
    const deptNames = new Map([["d_ai", "人工智能实验室"]]);
    expect(summarizeUserOrgScope({ kind: "all" }, deptNames)).toEqual({
      kind: "all",
      text: "全部组织",
    });
    expect(summarizeUserOrgScope({ kind: "scoped" }, deptNames)).toEqual({
      kind: "empty",
      text: "未授权",
    });
    expect(
      summarizeUserOrgScope(
        { kind: "scoped", organizations: ["研发中心"], department_ids: ["d_ai", "unknown"] },
        deptNames,
      ),
    ).toEqual({
      kind: "scoped",
      text: "研发中心、人工智能实验室、unknown",
    });
  });
});
