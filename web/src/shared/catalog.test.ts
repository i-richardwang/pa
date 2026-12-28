import { describe, expect, test } from "bun:test";
import type { WorkspaceSource, WorkspaceUnit } from "@pa/server/console-protocol";
import {
  filterMetrics,
  filterOfficialViews,
  groupByDomain,
  matchedDescription,
  resolveDimensionTitle,
  resolveSourceTitle,
} from "./catalog";

describe("catalog", () => {
  test("groupByDomain 按业务域首次出现的顺序分组，未标注的归入其他", () => {
    expect(
      groupByDomain([
        { id: "a", domain: "人员规模" },
        { id: "b", domain: "人员流动" },
        { id: "c", domain: "人员规模" },
        { id: "d" },
      ]).map((g) => [g.domain, g.items.map((item) => item.id)]),
    ).toEqual([
      ["人员规模", ["a", "c"]],
      ["人员流动", ["b"]],
      ["其他", ["d"]],
    ]);
  });

  test("目录仅在说明能解释额外命中原因时补充说明", () => {
    const note = "按月末在职人数计算";
    const result = (text: string) => matchedDescription(text, note, "在职人数", "人员规模");
    expect(result("")).toBeUndefined();
    expect(result("在职")).toBeUndefined();
    expect(result("人员规模")).toBeUndefined();
    expect(result("headcount")).toBeUndefined();
    expect(result(" 月末 ")).toBe(note);
  });

  test("官方视图与指标按标题、标识、业务域或说明检索", () => {
    const views = [
      { id: "ytd_turnover_overview", title: "年初至今离职率总览", domain: "人员流动", metrics: [] },
    ];
    expect(filterOfficialViews(views, "流动")).toHaveLength(1);
    expect(filterOfficialViews(views, "绩效")).toHaveLength(0);
    const units = [{ id: "active_headcount", title: "在职人数" }] as WorkspaceUnit[];
    expect(filterMetrics(units, " Headcount ")).toHaveLength(1);
    expect(filterMetrics(units, "离职")).toHaveLength(0);
  });

  test("数据源与字段显示业务名称，未知标识原样返回", () => {
    const sources = [
      { id: "employee", title: "员工快照", columns: [{ name: "org_name", title: "组织" }] },
    ] as WorkspaceSource[];
    expect(resolveSourceTitle("employee", sources)).toBe("员工快照");
    expect(resolveSourceTitle("gone", sources)).toBe("gone");
    expect(resolveDimensionTitle("org_name", sources)).toBe("组织");
    expect(resolveDimensionTitle("gone", sources)).toBe("gone");
  });
});
