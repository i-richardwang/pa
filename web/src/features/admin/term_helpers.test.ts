import { describe, expect, test } from "bun:test";
import type { BusinessTerm } from "@pa/server/console-protocol";
import type { TermMemberOption } from "#/shared/terms";
import {
  filterTermMemberOptions,
  linkedFirst,
  parseTermAliases,
  resolveTermMembers,
} from "./term_helpers";

const options: TermMemberOption[] = [
  { id: "leave_type", title: "离职类型", kind: "column", group: "离职记录" },
  { id: "active_headcount", title: "在职人数", kind: "unit", group: "1.0.0" },
];

describe("term_helpers", () => {
  test("parseTermAliases 拆分中英文分隔符并去重", () => {
    expect(parseTermAliases("骨干，核心、骨干; key\n")).toEqual(["骨干", "核心", "key"]);
  });

  test("filterTermMemberOptions 按名称、标识或所属来源检索", () => {
    expect(filterTermMemberOptions(options, "在职").map((o) => o.id)).toEqual(["active_headcount"]);
    expect(filterTermMemberOptions(options, "离职记录").map((o) => o.id)).toEqual(["leave_type"]);
    expect(filterTermMemberOptions(options, " ")).toEqual(options);
  });

  test("linkedFirst 把已关联的排在前面，其余保持原序", () => {
    expect(linkedFirst(options, ["active_headcount"]).map((o) => o.id)).toEqual([
      "active_headcount",
      "leave_type",
    ]);
    expect(linkedFirst(options, [])).toEqual(options);
  });

  test("resolveTermMembers 反映成员的名称、类型与下线状态", () => {
    const term: Pick<BusinessTerm, "members" | "member_status"> = {
      members: ["leave_type", "job_level"],
      member_status: { leave_type: "active", job_level: "offline" },
    };
    expect(resolveTermMembers(term, new Map(options.map((o) => [o.id, o])))).toEqual([
      { id: "leave_type", title: "离职类型", kind: "column", offline: false },
      { id: "job_level", title: "job_level", kind: null, offline: true },
    ]);
  });
});
