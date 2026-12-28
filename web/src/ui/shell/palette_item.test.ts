import { expect, test } from "bun:test";
import {
  activeNavPath,
  navigationSection,
  routeTitle,
  searchablePages,
  visibleNavItems,
} from "./navigation.ts";
import {
  buildPaletteGroups,
  idlePaletteGroups,
  itemHint,
  itemLabel,
  itemText,
  type PaletteItem,
  paletteItemPath,
  resultHint,
  searchPalette,
} from "./palette_item.tsx";
import { buildPaletteSources } from "./palette_sources.ts";

test("官方视图可按标题与业务域搜索，选择后在探索页按 view 打开", () => {
  const view: PaletteItem = {
    kind: "view",
    id: "org_health_snapshot",
    title: "组织健康度总览",
    domain: "组织健康",
    description: "对齐在职规模、离职率与敬业度",
  };
  expect(itemHint(view)).toBe("官方视图");
  expect(itemText(view)).toContain("组织健康");
  expect(paletteItemPath(view)).toBe("/explore?view=org_health_snapshot");
});

test("官方指标可按标题、标识和说明搜索，选择后在探索页打开", () => {
  const unit: PaletteItem = {
    kind: "unit",
    id: "active_headcount",
    title: "在职人数",
    description: "月末在职正式员工",
  };
  expect(itemHint(unit)).toBe("官方指标");
  expect(itemText(unit)).toBe("在职人数 active_headcount 月末在职正式员工");
  expect(itemLabel(unit)).toBe("在职人数");
  expect(paletteItemPath(unit)).toBe("/explore?unit=active_headcount");
});

test("看板按布局标注类型，已存视图在探索页打开", () => {
  const report: PaletteItem = {
    kind: "board",
    id: "b 1",
    title: "组织健康",
    preset: "dashboard",
    layout_mode: "document",
  };
  expect(itemHint(report)).toBe("分析报告");
  expect(itemHint({ ...report, preset: "report", layout_mode: "grid" })).toBe("看板");
  expect(paletteItemPath(report)).toBe("/boards/b%201");
  expect(paletteItemPath({ kind: "artifact", id: "a1", title: "离职率" })).toBe(
    "/explore?artifact=a1",
  );
  expect(paletteItemPath({ kind: "settings", tab: "keys" })).toBeNull();
});

test("命令面板按快捷操作、官方指标、看板、已存视图分组且隐藏空组", () => {
  const sources = buildPaletteSources({
    units: [
      {
        id: "active_headcount",
        version: "1",
        title: "在职人数",
        supports_group_by: true,
        params: [],
        output: "by_org",
        sources: ["employee_snapshot"],
        calls: [],
      },
    ],
    boards: [],
    artifacts: undefined,
    isLoading: false,
  });
  expect(sources.artifacts).toBeNull();
  const groups = buildPaletteGroups(sources, visibleNavItems(false), {
    hasAccount: true,
    hasKeys: true,
  });
  expect(groups.map((g) => g.value)).toEqual(["快捷操作", "官方指标"]);
  expect(groups[0]?.items.map(itemLabel)).toEqual([
    "新建看板或报告",
    "看板",
    "探索",
    "指标字典",
    "账户",
    "API 密钥",
  ]);
  expect(groups[1]?.items[0]).toEqual({
    kind: "unit",
    id: "active_headcount",
    title: "在职人数",
    description: "",
  });
});

test("导航为看板、探索、指标字典，系统管理仅管理员可见", () => {
  expect(visibleNavItems(false).map((item) => item.label)).toEqual(["看板", "探索", "指标字典"]);
  expect(visibleNavItems(true).map((item) => item.path)).toEqual([
    "/boards",
    "/explore",
    "/units",
    "/admin",
  ]);

  const paths = ["/boards", "/explore", "/boards/abc"];
  expect(activeNavPath("/boards/abc", paths)).toBe("/boards/abc");
  expect(activeNavPath("/boards/other", paths)).toBe("/boards");
  expect(activeNavPath("/boards-archive", paths)).toBeUndefined();
  expect(activeNavPath("/explore?unit=x", paths)).toBe("/explore");

  expect(routeTitle("/units", visibleNavItems(false))).toBe("指标字典");
  // 成员看不到系统管理的入口，打开它的网址时标题仍说出这是哪一页。
  expect(routeTitle("/admin")).toBe("系统管理");
  expect(routeTitle("/missing")).toBe("");
});

test("侧栏只展开所在任务的页面，全局搜索可跨任务，管理入口随身份隔离", () => {
  expect(navigationSection("/explore", false)).toBeUndefined();
  expect(visibleNavItems(false, true).map((i) => i.path)).toEqual([
    "/chat",
    "/boards",
    "/explore",
    "/units",
  ]);
  expect(searchablePages(false, true).map((i) => i.path)).toContain("/chat");
  expect(searchablePages(true, false).map((i) => i.path)).not.toContain("/chat");
  expect(navigationSection("/terms?term=x", false)?.items.map((item) => item.path)).toEqual([
    "/terms",
    "/sources",
  ]);
  expect(navigationSection("/boards", true)).toBeUndefined();
  expect(navigationSection("/admin/packs", false)).toBeUndefined();
  expect(navigationSection("/admin/audit", true)?.items).toHaveLength(5);
  expect(searchablePages(false).some((item) => item.path.startsWith("/admin"))).toBe(false);
  expect(routeTitle("/admin/packs")).toBe("数据权限包");
  expect(routeTitle("/chat/abc")).toBe("AI 助手");
  const pages = buildPaletteGroups({}, searchablePages(false));
  expect(
    searchPalette(
      pages.flatMap((group) => group.items),
      "已存视图",
    ).map(paletteItemPath),
  ).toContain("/explore");
});

test("个人指标与业务术语可检索且跳转到对应对象", () => {
  const groups = buildPaletteGroups(
    {
      personal: [{ id: "metric_id", title: "人员结构" }],
      terms: [{ id: "term 1", name: "人员", definition: "定义", aliases: ["员工"] }],
    },
    visibleNavItems(false),
    { hasAccount: false, hasKeys: false },
  );
  const terms = groups.find((g) => g.value === "业务术语")!.items;
  const personal = groups.find((g) => g.value === "我的指标")!.items;
  expect(terms).toHaveLength(1);
  expect(personal).toHaveLength(1);
  expect(itemText(terms[0]!)).toContain("员工");
  expect(paletteItemPath(terms[0]!)).toBe("/terms?term=term%201");
  expect(paletteItemPath(personal[0]!)).toBe("/explore?unit=metric_id");
});

test("空输入只列最近四个看板与可以开始的事，看板为空时不留空标题", () => {
  const boards = Array.from({ length: 6 }, (_, i) => ({
    id: `b${i}`,
    title: `看板 ${i}`,
    preset: "dashboard" as const,
  }));
  const idle = (sources: Parameters<typeof buildPaletteGroups>[0]) =>
    idlePaletteGroups(buildPaletteGroups(sources, visibleNavItems(true), { hasKeys: true })).map(
      ({ value, items }) => [value, items.map(itemLabel)],
    );
  expect(idle({ boards, views: [{ id: "v", title: "总览", description: "" }] })).toEqual([
    ["最近看板", ["看板 0", "看板 1", "看板 2", "看板 3"]],
    ["快捷操作", ["新建看板或报告", "探索"]],
  ]);
  expect(idle({ boards: null })).toEqual([["快捷操作", ["新建看板或报告", "探索"]]]);
});

test("搜索按名称开头、名称包含、说明命中排序，多个词须同时命中", () => {
  const unit = (id: string, title: string, description = ""): PaletteItem => ({
    kind: "unit",
    id,
    title,
    description,
  });
  const items = [
    unit("tenure", "平均司龄", "按离职率口径的在职员工计算"),
    unit("ytd_rate", "年初至今离职率"),
    unit("rate", "离职率"),
    unit("ENPS", "员工净推荐值"),
  ];
  const found = (query: string) => searchPalette(items, query).map(itemLabel);
  expect(found("离职率")).toEqual(["离职率", "年初至今离职率", "平均司龄"]);
  expect(found(" 离职率  年初 ")).toEqual(["年初至今离职率"]);
  expect(found("ｅｎｐｓ")).toEqual(["员工净推荐值"]);
  expect(found("不存在")).toEqual([]);
});

test("别名优先于说明，完整代码可直查，不因代码片段混入无关资产", () => {
  const items: PaletteItem[] = [
    { kind: "unit", id: "planned_headcount", title: "计划编制", description: "" },
    { kind: "unit", id: "active", title: "在职人数", description: "Headcount 按月末统计" },
    { kind: "term", id: "term1", title: "月末在职人数", description: "", aliases: ["Headcount"] },
  ];
  const hits = searchPalette(items, "headcount");
  expect(hits.map(itemLabel)).toEqual(["月末在职人数", "在职人数"]);
  expect(resultHint(hits[0]!, "headcount")).toContain("Headcount");
  expect(searchPalette(items, "planned_headcount")).toEqual([items[0]!]);
});
