import { expect, test } from "bun:test";
import {
  isNavPathActive,
  resolveNavPath,
  routeTitle,
  visibleNavGroups,
  visibleNavItems,
} from "./navigation.ts";
import {
  buildPaletteGroups,
  itemHint,
  itemLabel,
  itemText,
  type PaletteItem,
  paletteItemPath,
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
  expect(paletteItemPath(view)).toBe("/studio?view=org_health_snapshot");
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
  expect(paletteItemPath(unit)).toBe("/studio?unit=active_headcount");
});

test("看板按预设标注类型，已存视图在探索页打开", () => {
  const report: PaletteItem = { kind: "board", id: "b 1", title: "组织健康", preset: "report" };
  expect(itemHint(report)).toBe("定稿汇报");
  expect(itemHint({ ...report, preset: "dashboard" })).toBe("看板");
  expect(paletteItemPath(report)).toBe("/boards/b%201");
  expect(paletteItemPath({ kind: "artifact", id: "a1", title: "离职率" })).toBe(
    "/studio?artifact=a1",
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
        params: [],
        output: "by_org",
        node_ids: [],
        sources: ["employee_snapshot"],
        calls: [],
        assertion_count: 3,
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
  expect(groups[0]?.items.some((i) => i.kind === "action" && i.label === "打开探索")).toBe(true);
  expect(groups[1]?.items[0]).toEqual({
    kind: "unit",
    id: "active_headcount",
    title: "在职人数",
    description: "",
  });
});

test("导航为看板、探索、指标字典，系统管理仅管理员可见", () => {
  expect(visibleNavItems(false).map((item) => item.label)).toEqual(["看板", "探索", "指标字典"]);
  expect(visibleNavGroups(false).some((g) => g.id === "admin")).toBe(false);
  expect(visibleNavItems(true).map((item) => item.path)).toEqual([
    "/boards",
    "/studio",
    "/units",
    "/admin",
  ]);

  expect(isNavPathActive("/boards/abc", "/boards")).toBe(true);
  expect(isNavPathActive("/boards-archive", "/boards")).toBe(false);
  expect(isNavPathActive("/studio?unit=x", "/studio")).toBe(true);

  expect(resolveNavPath("/admin", false)).toBe("/boards");
  expect(resolveNavPath("/admin", true)).toBe("/admin");
  expect(routeTitle("/units", visibleNavItems(false))).toBe("指标字典");
  expect(routeTitle("/missing", visibleNavItems(false))).toBe("探索");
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
  expect(paletteItemPath(terms[0]!)).toBe("/units?tab=terms&term=term%201");
  expect(paletteItemPath(personal[0]!)).toBe("/studio?unit=metric_id");
});
