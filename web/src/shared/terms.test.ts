import { expect, test } from "bun:test";
import type { BusinessTerm, CertifiedUnitView, WorkspaceSource } from "@pa/server/console-protocol";
import { buildTermMemberOptions, filterBusinessTerms } from "./terms";

const source = (id: string, columns: string[], withheld: string[] = []): WorkspaceSource => ({
  id,
  title: `${id} 表`,
  role: "entity_state",
  privacy_tier: "governed_business",
  time_column: "period_month",
  time_grain: "month",
  watermark: null,
  columns: columns.map((name) => ({ name, title: `${name} 标题`, scalar: "string" })),
  withheld_columns: withheld,
});

const unit = { id: "active_headcount", title: "在职人数", version: "1.0.0" } as CertifiedUnitView;

test("buildTermMemberOptions 跳过受限字段并按 id 去重", () => {
  const options = buildTermMemberOptions(
    [
      source("employee_snapshot", ["period_month", "employee_name", "gender"], ["employee_name"]),
      source("employee_leave", ["period_month", "leave_type"]),
    ],
    [unit],
  );
  expect(options.map((o) => [o.kind, o.id])).toEqual([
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
  for (const keyword of ["", "自愿", "LEAVE_TYPE"])
    expect(filterBusinessTerms(terms, keyword)).toHaveLength(1);
  expect(filterBusinessTerms(terms, "绩效")).toHaveLength(0);
});
