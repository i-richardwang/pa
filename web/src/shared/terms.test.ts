import { expect, test } from "bun:test";
import type {
  AdminCatalogMetric,
  AdminCatalogSource,
  BusinessTerm,
  CertifiedUnitView,
  WorkspaceSource,
} from "@pa/server/console-protocol";
import { buildTermMemberOptions, filterBusinessTerms } from "./terms";

const workspaceSource = (id: string, columns: string[]): WorkspaceSource => ({
  id,
  title: `${id} 表`,
  role: "entity_state",
  privacy_tier: "governed_business",
  time_column: "period_month",
  time_grain: "month",
  watermark: null,
  columns: columns.map((name) => ({ name, title: `${name} 标题`, scalar: "string" })),
});

const adminSource = (
  id: string,
  columns: { name: string; pii?: boolean }[],
): AdminCatalogSource => ({
  id,
  title: `${id} 表`,
  role: "entity_state",
  privacy_tier: "governed_business",
  time_grain: "month",
  supports_drilldown: true,
  columns: columns.map(({ name, pii = false }) => ({
    name,
    title: `${name} 标题`,
    scalar: "string",
    pii,
    structural: false,
  })),
});

const unit = { id: "active_headcount", title: "在职人数", version: "1.0.0" } as CertifiedUnitView;
const adminMetric: AdminCatalogMetric = {
  id: "turnover_rate",
  title: "离职率",
  domain: "流失",
  version: "2.0.0",
};

test("buildTermMemberOptions 按 id 去重并跳过管理员目录中的实名字段", () => {
  const fromAdmin = buildTermMemberOptions(
    [
      adminSource("employee_snapshot", [
        { name: "period_month" },
        { name: "employee_name", pii: true },
        { name: "gender" },
      ]),
      adminSource("employee_leave", [{ name: "period_month" }, { name: "leave_type" }]),
    ],
    [unit, adminMetric],
  );
  expect(fromAdmin.map((o) => [o.kind, o.id])).toEqual([
    ["source", "employee_snapshot"],
    ["source", "employee_leave"],
    ["column", "period_month"],
    ["column", "gender"],
    ["column", "leave_type"],
    ["unit", "active_headcount"],
    ["unit", "turnover_rate"],
  ]);

  const fromWorkspace = buildTermMemberOptions(
    [
      workspaceSource("employee_snapshot", ["period_month", "gender"]),
      workspaceSource("employee_leave", ["period_month", "leave_type"]),
    ],
    [unit],
  );
  expect(fromWorkspace.map((o) => [o.kind, o.id])).toEqual([
    ["source", "employee_snapshot"],
    ["source", "employee_leave"],
    ["column", "period_month"],
    ["column", "gender"],
    ["column", "leave_type"],
    ["unit", "active_headcount"],
  ]);
});

test("filterBusinessTerms 按名称、释义、别名与关联成员检索", () => {
  const terms = [
    {
      name: "主动离职",
      definition: "员工主动提出的离职",
      context: null,
      aliases: ["自愿离职"],
      members: ["leave_type"],
    },
  ] as unknown as BusinessTerm[];
  const members = new Map([["leave_type", { title: "离职类型" }]]);
  for (const keyword of ["", "自愿", "离职类型"])
    expect(filterBusinessTerms(terms, keyword, members)).toHaveLength(1);
  expect(filterBusinessTerms(terms, "LEAVE_TYPE", members)).toHaveLength(0);
  expect(filterBusinessTerms(terms, "离职类型")).toHaveLength(0);
  expect(filterBusinessTerms(terms, "绩效")).toHaveLength(0);
});
