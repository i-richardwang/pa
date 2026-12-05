import { expect, test } from "bun:test";
import {
  isNavPathActive,
  resolveNavPath,
  routeTitle,
  visibleNavGroups,
  visibleNavItems,
} from "./navigation.ts";
import { buildPaletteGroups, itemLabel, itemText, type PaletteItem } from "./palette_item.tsx";

test("术语别名和指标域别名都能在命令面板中搜到", () => {
  const term: PaletteItem = {
    kind: "business_term",
    id: "t1",
    canonicalTerm: "主动离职",
    aliases: ["自愿离职"],
    definition: "由员工主动提出的离职事件。",
  };
  expect(itemText(term)).toContain("自愿离职");
  expect(itemText({ ...term, aliases: [] })).not.toContain("自愿离职");
  expect(itemLabel(term)).toBe("主动离职");

  const domain: PaletteItem = {
    kind: "metric_domain",
    id: "metric_domain:turnover",
    title: "人员流动",
    synonyms: ["Turnover"],
  };
  expect(itemText(domain)).toContain("Turnover");
  expect(itemLabel(domain)).toBe("人员流动");
});

test("成员的语义 id 可被搜索，但不显示在标签里", () => {
  const member: PaletteItem = {
    kind: "member",
    name: "dimension:work_location",
    title: "工作地点",
    memberKind: "dimension",
  };
  expect(itemText(member)).toBe("工作地点 dimension:work_location");
  expect(itemLabel(member)).toBe("工作地点");
});

test("命令面板按快捷操作、看板、报告、指标、维度、业务术语分组且隐藏空组", () => {
  const groups = buildPaletteGroups(
    {
      boards: [{ id: "b1", name: "人力总览" }],
      reports: [{ id: "r1", name: "离职趋势" }],
      measures: [{ id: "headcount", title: "在职人数" }],
      dimensions: [{ id: "work_location", title: "工作地点" }],
      businessTerms: [
        { id: "t1", canonicalTerm: "主动离职", aliases: ["自愿离职"], definition: "定义" },
      ],
    },
    visibleNavItems(false),
    { hasAccount: true, hasKeys: true },
  );

  expect(groups.map((g) => g.value)).toEqual([
    "快捷操作",
    "看板",
    "报告",
    "指标",
    "维度",
    "业务术语",
  ]);
  expect(groups[0]?.items.some((i) => i.kind === "action" && i.label === "新建探索")).toBe(true);
});

test("导航分组按管理员权限裁剪并匹配 History API 路径", () => {
  const userGroups = visibleNavGroups(false);
  const adminGroups = visibleNavGroups(true);

  expect(userGroups.some((g) => g.id === "admin")).toBe(false);
  expect(adminGroups.some((g) => g.id === "admin")).toBe(true);

  expect(isNavPathActive("/reports/abc", "/reports")).toBe(true);
  expect(isNavPathActive("/reports-archive", "/reports")).toBe(false);
  expect(isNavPathActive("/boards/123?tab=1", "/boards")).toBe(true);

  expect(resolveNavPath("/admin", false)).toBe("/boards");
  expect(resolveNavPath("/admin", true)).toBe("/admin");
  expect(routeTitle("/catalog/metrics", visibleNavItems(false))).toBe("数据字典");
});
