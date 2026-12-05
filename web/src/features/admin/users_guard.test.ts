import { describe, expect, test } from "bun:test";
import {
  clampPage,
  formatAllowedRolesHint,
  formatSensitiveScopeTitle,
  guardSelfBan,
  guardSelfRoleChange,
  isSensitiveDomainAllowedForRole,
  reconcileSensitiveScopesForRole,
  SELF_BAN_HINT,
  SELF_ROLE_DEMOTION_HINT,
  type SensitiveDomainDef,
  summarizeUserOrgScope,
} from "./users_guard";

describe("users_guard", () => {
  test("禁止管理员降低自身角色或封禁当前登录账号", () => {
    expect(guardSelfRoleChange("u_admin", "u_admin", "analyst")).toEqual({
      allowed: false,
      reason: SELF_ROLE_DEMOTION_HINT,
    });
    expect(guardSelfRoleChange("u_admin", "u_admin", "viewer")).toEqual({
      allowed: false,
      reason: SELF_ROLE_DEMOTION_HINT,
    });
    expect(guardSelfRoleChange("u_admin", "u_admin", "admin")).toEqual({ allowed: true });
    expect(guardSelfRoleChange("u_other", "u_admin", "viewer")).toEqual({ allowed: true });

    expect(guardSelfBan("u_admin", "u_admin")).toEqual({
      allowed: false,
      reason: SELF_BAN_HINT,
    });
    expect(guardSelfBan("u_other", "u_admin")).toEqual({ allowed: true });
  });

  test("角色切换时自动裁剪该角色不可授权的敏感域", () => {
    const metricsDomain: SensitiveDomainDef = { id: "restricted_metrics", title: "受限指标" };
    const detailDomain: SensitiveDomainDef = {
      id: "restricted_detail",
      title: "人员明细",
      allowed_roles: ["admin", "analyst"],
    };
    const domains: SensitiveDomainDef[] = [metricsDomain, detailDomain];

    expect(isSensitiveDomainAllowedForRole(metricsDomain, "viewer")).toBe(true);
    expect(isSensitiveDomainAllowedForRole(detailDomain, "viewer")).toBe(false);
    expect(isSensitiveDomainAllowedForRole(detailDomain, "analyst")).toBe(true);
    expect(formatAllowedRolesHint(detailDomain)).toBe("仅限管理员、分析师");

    expect(
      reconcileSensitiveScopesForRole(
        ["restricted_metrics", "restricted_detail"],
        "viewer",
        domains,
      ),
    ).toEqual(["restricted_metrics"]);
    expect(
      reconcileSensitiveScopesForRole(
        ["restricted_metrics", "restricted_detail"],
        "analyst",
        domains,
      ),
    ).toEqual(["restricted_metrics", "restricted_detail"]);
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
        { kind: "scoped", organizations: ["研发中心"], department_ids: ["d_ai"] },
        deptNames,
      ),
    ).toEqual({
      kind: "scoped",
      text: "研发中心、人工智能实验室",
    });

    const titleMap = new Map([["custom_salary", "薪酬数据"]]);
    expect(formatSensitiveScopeTitle("custom_salary", titleMap)).toBe("薪酬数据");
    expect(formatSensitiveScopeTitle("restricted_metrics", titleMap)).toBe("受限指标");
    expect(formatSensitiveScopeTitle("restricted_detail", titleMap)).toBe("人员明细");
    expect(formatSensitiveScopeTitle("unknown_scope", titleMap)).toBe("受限敏感域");
  });
});
