import { describe, expect, test } from "bun:test";
import type { BusinessTerm, CertifiedUnitView, WorkspaceSource } from "@pa/server/console-protocol";
import {
  buildTermMemberOptions,
  filterBusinessTerms,
  filterTermMemberOptions,
  parseTermAliases,
  resolveTermMembers,
} from "./term_helpers";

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

describe("term_helpers", () => {
  test("parseTermAliases 拆分中英文分隔符并去重", () => {
    expect(parseTermAliases("骨干，核心、骨干; key\n")).toEqual(["骨干", "核心", "key"]);
  });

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
    expect(filterTermMemberOptions(options, "在职").map((o) => o.id)).toEqual(["active_headcount"]);
  });

  test("resolveTermMembers 与 filterBusinessTerms 反映下线状态与关键词", () => {
    const term: BusinessTerm = {
      id: "t1",
      name: "主动离职",
      definition: "员工主动提出的离职",
      context: null,
      aliases: ["自愿离职"],
      members: ["leave_type", "job_level"],
      member_status: { leave_type: "active", job_level: "offline" },
      archived_at: null,
      updated_at: "2026-12-01T00:00:00Z",
    };
    const byId = new Map(
      buildTermMemberOptions([source("employee_leave", ["leave_type"])], []).map((o) => [o.id, o]),
    );
    expect(resolveTermMembers(term, byId)).toEqual([
      { id: "leave_type", title: "leave_type 标题", kind: "column", offline: false },
      { id: "job_level", title: "job_level", kind: null, offline: true },
    ]);
    expect(filterBusinessTerms([term], "自愿")).toHaveLength(1);
    expect(filterBusinessTerms([term], "绩效")).toHaveLength(0);
  });
});
