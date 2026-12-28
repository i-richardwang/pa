import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { dirname } from "node:path";
import type { OrgSelection } from "@pa/kernel/protocol";
import { ORG_HISTORY_ATTRIBUTION_NOTE } from "@pa/result-view";
import { Window } from "happy-dom";
import * as React from "react";
import type { OrgDepartment, OrgDirectory } from "./org_tree.tsx";

const DOM_GLOBALS = [
  "window",
  "self",
  "document",
  "navigator",
  "HTMLElement",
  "SVGElement",
  "Element",
  "Node",
  "Text",
  "Comment",
  "DocumentFragment",
  "Document",
  "HTMLInputElement",
  "HTMLButtonElement",
  "HTMLDivElement",
  "HTMLSpanElement",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "KeyboardEvent",
  "FocusEvent",
  "PointerEvent",
  "InputEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "NodeFilter",
  "Range",
] as const;

function installHappyDom(): {
  resetBody: () => void;
  teardown: () => Promise<void>;
} {
  const win = new Window({ url: "http://localhost:8788/" });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const globalRecord = globalThis as Record<string, unknown>;

  saved.set(
    "IS_REACT_ACT_ENVIRONMENT",
    Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT"),
  );
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    configurable: true,
    writable: true,
    value: true,
  });

  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value =
      key === "window" || key === "self" ? win : (win as unknown as Record<string, unknown>)[key];
    if (value !== undefined) {
      const bound =
        typeof value === "function" &&
        (key === "getComputedStyle" ||
          key === "requestAnimationFrame" ||
          key === "cancelAnimationFrame")
          ? value.bind(win)
          : value;
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value: bound,
      });
    }
  }

  if (typeof globalRecord.PointerEvent === "undefined") {
    Object.defineProperty(globalThis, "PointerEvent", {
      configurable: true,
      writable: true,
      value: win.MouseEvent,
    });
  }
  if (typeof globalRecord.ResizeObserver === "undefined") {
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
  }

  const pendingRafs = new Set<ReturnType<typeof setTimeout>>();
  Object.defineProperty(globalThis, "requestAnimationFrame", {
    configurable: true,
    writable: true,
    value: (cb: FrameRequestCallback) => {
      const id = setTimeout(() => {
        pendingRafs.delete(id);
        cb(Date.now());
      }, 0);
      pendingRafs.add(id);
      return id as unknown as number;
    },
  });
  Object.defineProperty(globalThis, "cancelAnimationFrame", {
    configurable: true,
    writable: true,
    value: (id: number) => {
      const handle = id as unknown as ReturnType<typeof setTimeout>;
      clearTimeout(handle);
      pendingRafs.delete(handle);
    },
  });

  return {
    resetBody: () => {
      for (const id of pendingRafs) clearTimeout(id);
      pendingRafs.clear();
      win.document.body.innerHTML = "";
    },
    teardown: async () => {
      for (const id of pendingRafs) clearTimeout(id);
      pendingRafs.clear();
      await win.happyDOM.close();
      for (const [key, desc] of saved) {
        if (desc) {
          Object.defineProperty(globalThis, key, desc);
        } else {
          delete globalRecord[key];
        }
      }
    },
  };
}

function buildNineLevelDirectory(): OrgDirectory {
  const departments: OrgDepartment[] = [];
  const ancestors: string[] = [];
  for (let level = 1; level <= 9; level++) {
    const id = `dept_${level}`;
    const parentId = level === 1 ? null : `dept_${level - 1}`;
    departments.push({
      department_id: id,
      department_name: `第${level}层部门`,
      department_id_path: [...ancestors, id].join("/"),
      organization: "产品研发部",
      parent_id: parentId,
    });
    ancestors.push(id);
  }
  departments.push({
    department_id: "dept_sibling",
    department_name: "职能支持部",
    department_id_path: "dept_sibling",
    organization: "职能中心",
    parent_id: null,
  });
  return {
    organizations: ["产品研发部", "职能中心"],
    departments,
  };
}

describe("OrgTree 9 层部门树", () => {
  let dom: ReturnType<typeof installHappyDom>;
  let rtl: typeof import("@testing-library/react/pure");
  let mod: typeof import("./org_tree.tsx");

  beforeAll(async () => {
    const baseUiDir = dirname(Bun.resolveSync("@base-ui/react/package.json", import.meta.dir));
    const isoEffectPath = Bun.resolveSync("@base-ui/utils/useIsoLayoutEffect", baseUiDir);
    const runLayoutEffect = React.useLayoutEffect;
    mock.module(isoEffectPath, () => ({
      useIsoLayoutEffect(effect: React.EffectCallback, deps?: React.DependencyList) {
        if (typeof document !== "undefined") {
          runLayoutEffect(effect, deps);
        }
      },
    }));
    dom = installHappyDom();
    rtl = await import("@testing-library/react/pure");
    mod = await import("./org_tree.tsx");
  });

  afterEach(() => {
    rtl.cleanup();
    dom.resetBody();
  });

  afterAll(async () => {
    await dom.teardown();
  });

  test("支持逐层展开至第 9 层并按层级缩进，收起后隐藏子级", async () => {
    const { OrgTree } = mod;
    const directory = buildNineLevelDirectory();
    const { container } = rtl.render(
      <OrgTree
        directory={directory}
        onChange={() => {}}
        value={{ organizations: [], department_ids: [] }}
      />,
    );
    const view = rtl.within(container);

    expect(view.getByText("第1层部门")).toBeTruthy();
    expect(view.queryByText("第2层部门")).toBeNull();

    for (let level = 1; level <= 8; level++) {
      rtl.fireEvent.click(view.getByRole("button", { name: `展开第${level}层部门` }));
      expect(view.getByText(`第${level + 1}层部门`)).toBeTruthy();
    }

    const level9Row = view.getByText("第9层部门").closest("li");
    expect(level9Row?.getAttribute("data-depth")).toBe("8");
    expect(level9Row?.style.paddingInlineStart).toBe("min(12rem, 40%)");

    rtl.fireEvent.click(view.getByRole("button", { name: "收起第1层部门" }));
    expect(view.queryByText("第2层部门")).toBeNull();
    expect(view.queryByText("第9层部门")).toBeNull();
    await rtl.act(() => Promise.resolve());
  });

  test("搜索第 9 层部门自动展开完整祖先链，并同步过滤组织列表", async () => {
    const { OrgTree } = mod;
    const directory = buildNineLevelDirectory();
    const { container } = rtl.render(
      <OrgTree
        directory={directory}
        onChange={() => {}}
        value={{ organizations: [], department_ids: [] }}
      />,
    );
    const view = rtl.within(container);

    const searchInput = view.getByLabelText("搜索组织或部门");
    const list = view
      .getByLabelText("部门")
      .querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")?.parentElement;
    if (!list) throw new Error("缺少部门列表");
    Object.defineProperty(list, "offsetHeight", { configurable: true, value: 240 });
    rtl.fireEvent.change(searchInput, { target: { value: "dept_9" } });
    expect(list.style.minHeight).toBe("240px");

    expect(view.getByText("第1层部门")).toBeTruthy();
    expect(view.getByText("第5层部门")).toBeTruthy();
    expect(view.getByText("第9层部门")).toBeTruthy();
    expect(view.queryByText("职能支持部")).toBeNull();
    expect(view.getByText("未找到匹配的组织")).toBeTruthy();

    rtl.fireEvent.change(searchInput, { target: { value: "" } });
    expect(list.style.minHeight).toBe("");
    await rtl.act(() => Promise.resolve());
  });

  test("兼容回退模式：选择组织与部门、父级选中后下级联动禁用、无已含于上级徽章、支持移除与清除", async () => {
    const { OrgTree } = mod;
    const directory = buildNineLevelDirectory();

    function Controlled(): React.ReactElement {
      const [selection, setSelection] = React.useState<OrgSelection>({
        organizations: [],
        department_ids: [],
      });
      return <OrgTree directory={directory} onChange={setSelection} value={selection} />;
    }

    const { container } = rtl.render(<Controlled />);
    const view = rtl.within(container);

    expect(view.getByLabelText("组织")).toBeTruthy();
    expect(view.getByLabelText("部门")).toBeTruthy();
    expect(view.queryByText(ORG_HISTORY_ATTRIBUTION_NOTE)).toBeNull();

    rtl.fireEvent.click(view.getByText("产品研发部"));
    expect(view.getByRole("button", { name: "移除组织产品研发部" })).toBeTruthy();
    expect(view.queryByText(ORG_HISTORY_ATTRIBUTION_NOTE)).toBeNull();
    rtl.fireEvent.click(view.getByRole("button", { name: "历史数据按当时归属计算" }));
    expect(view.getByText(ORG_HISTORY_ATTRIBUTION_NOTE)).toBeTruthy();

    rtl.fireEvent.click(view.getByRole("button", { name: "展开第1层部门" }));
    rtl.fireEvent.click(view.getByText("第1层部门"));
    expect(view.getByRole("button", { name: "移除部门第1层部门" })).toBeTruthy();
    expect(view.queryByText("已含于上级")).toBeNull();

    const level2Checkbox = view
      .getByText("第2层部门")
      .closest("label")
      ?.querySelector("[role='checkbox']");
    expect(level2Checkbox?.getAttribute("aria-checked")).toBe("true");
    expect(level2Checkbox?.getAttribute("aria-disabled")).toBe("true");

    rtl.fireEvent.click(view.getByRole("button", { name: "移除组织产品研发部" }));
    expect(view.queryByRole("button", { name: "移除组织产品研发部" })).toBeNull();
    expect(view.getByRole("button", { name: "移除部门第1层部门" })).toBeTruthy();

    rtl.fireEvent.click(view.getByRole("button", { name: "清除选择" }));
    await rtl.act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(view.queryByLabelText("已选范围")).toBeNull();
  });

  test("统一单树模式：represents_org 映射组织、展示层级标签、防呆禁用子孙并保留历史显式子勾选", async () => {
    const { OrgTree } = mod;
    const unifiedDirectory: OrgDirectory = {
      organizations: ["产品与技术事业部", "企业职能中心"],
      departments: [
        {
          department_id: "technology",
          department_name: "产品与技术事业部",
          department_id_path: "/technology/",
          organization: "产品与技术事业部",
          parent_id: null,
          tier_key: "organization",
          tier_label: "事业部",
          represents_org: "产品与技术事业部",
        },
        {
          department_id: "engineering",
          department_name: "工程研发",
          department_id_path: "/technology/engineering/",
          organization: "产品与技术事业部",
          parent_id: "technology",
          tier_key: "department",
          tier_label: "部门",
        },
        {
          department_id: "data",
          department_name: "数据分析",
          department_id_path: "/technology/engineering/data/",
          organization: "产品与技术事业部",
          parent_id: "engineering",
          tier_key: "sub_department",
          tier_label: "子部门",
        },
        {
          department_id: "corporate",
          department_name: "企业职能中心",
          department_id_path: "/corporate/",
          organization: "企业职能中心",
          parent_id: null,
          tier_key: "organization",
          tier_label: "事业部",
          represents_org: "企业职能中心",
        },
      ],
    };

    const changes: OrgSelection[] = [];
    function Controlled({ initial }: { initial: OrgSelection }): React.ReactElement {
      const [selection, setSelection] = React.useState<OrgSelection>(initial);
      return (
        <OrgTree
          directory={unifiedDirectory}
          layout="split"
          onChange={(next) => {
            changes.push(next);
            setSelection(next);
          }}
          value={selection}
        />
      );
    }

    const { container } = rtl.render(
      <Controlled initial={{ organizations: [], department_ids: [] }} />,
    );
    const view = rtl.within(container);

    // No separate 组织 or 其他组织 list when every org is represented in the tree; full-width single column.
    expect(view.getByLabelText("组织架构")).toBeTruthy();
    expect(view.queryByLabelText("组织")).toBeNull();
    expect(view.queryByLabelText("其他组织")).toBeNull();
    const sections = container.querySelector('[data-slot="org-tree-sections"]');
    expect(sections?.className).not.toContain("sm:grid-cols-");
    expect(view.getByText("事业部").closest("label")?.textContent).toContain("企业职能中心");
    expect(view.queryByText(ORG_HISTORY_ATTRIBUTION_NOTE)).toBeNull();

    // Selecting a node with represents_org writes to organizations, NOT department_ids.
    rtl.fireEvent.click(view.getByText("产品与技术事业部"));
    expect(changes.at(-1)).toEqual({
      organizations: ["产品与技术事业部"],
      department_ids: [],
    });
    expect(view.getByRole("button", { name: "移除组织产品与技术事业部" })).toBeTruthy();

    // Expanding shows descendants as checked + disabled, and no 已含于上级 badge.
    rtl.fireEvent.click(view.getByRole("button", { name: "展开产品与技术事业部" }));
    rtl.fireEvent.click(view.getByRole("button", { name: "展开工程研发" }));
    expect(view.queryByText("已含于上级")).toBeNull();
    expect(view.getByText("部门")).toBeTruthy();
    expect(view.getByText("子部门")).toBeTruthy();

    const engCheck = view
      .getByText("工程研发")
      .closest("label")
      ?.querySelector("[role='checkbox']");
    const dataCheck = view
      .getByText("数据分析")
      .closest("label")
      ?.querySelector("[role='checkbox']");
    expect(engCheck?.getAttribute("aria-checked")).toBe("true");
    expect(engCheck?.getAttribute("aria-disabled")).toBe("true");
    expect(dataCheck?.getAttribute("aria-checked")).toBe("true");
    expect(dataCheck?.getAttribute("aria-disabled")).toBe("true");

    // Clicking disabled descendant does not mutate selection.
    const countBefore = changes.length;
    rtl.fireEvent.click(view.getByText("工程研发"));
    expect(changes.length).toBe(countBefore);

    // Search matches tier_label and preserves tree + disabled state.
    rtl.fireEvent.change(view.getByLabelText("搜索组织或部门"), { target: { value: "子部门" } });
    const tree = rtl.within(view.getByLabelText("组织架构"));
    expect(tree.getByText("产品与技术事业部")).toBeTruthy();
    expect(tree.getByText("数据分析")).toBeTruthy();
    expect(tree.queryByText("企业职能中心")).toBeNull();
    expect(
      tree
        .getByText("数据分析")
        .closest("label")
        ?.querySelector("[role='checkbox']")
        ?.getAttribute("aria-disabled"),
    ).toBe("true");

    await rtl.act(() => Promise.resolve());
    rtl.cleanup();
    dom.resetBody();

    // Legacy explicit child selection under selected parent is preserved and remains removable.
    const legacy = rtl.render(
      <Controlled
        initial={{ organizations: ["产品与技术事业部"], department_ids: ["engineering"] }}
      />,
    );
    const legacyView = rtl.within(legacy.container);
    expect(legacyView.getByRole("button", { name: "移除组织产品与技术事业部" })).toBeTruthy();
    expect(legacyView.getByRole("button", { name: "移除部门工程研发" })).toBeTruthy();
    rtl.fireEvent.click(legacyView.getByRole("button", { name: "展开产品与技术事业部" }));
    const legacyTree = rtl.within(legacyView.getByLabelText("组织架构"));
    const legacyEngCheck = legacyTree
      .getByText("工程研发")
      .closest("label")
      ?.querySelector("[role='checkbox']");
    expect(legacyEngCheck?.getAttribute("aria-checked")).toBe("true");
    expect(legacyEngCheck?.getAttribute("aria-disabled")).toBeNull();
    rtl.fireEvent.click(legacyView.getByRole("button", { name: "移除部门工程研发" }));
    expect(changes.at(-1)).toEqual({
      organizations: ["产品与技术事业部"],
      department_ids: [],
    });

    rtl.cleanup();
    dom.resetBody();

    // Standalone off-tree org renders under 其他组织 and activates split layout.
    const withStandalone = rtl.render(
      <OrgTree
        directory={{
          ...unifiedDirectory,
          organizations: [...unifiedDirectory.organizations, "财务专项"],
        }}
        layout="split"
        onChange={() => {}}
        value={{ organizations: [], department_ids: [] }}
      />,
    );
    const standaloneView = rtl.within(withStandalone.container);
    expect(standaloneView.getByLabelText("组织架构")).toBeTruthy();
    expect(standaloneView.getByLabelText("其他组织")).toBeTruthy();
    expect(standaloneView.getByText("财务专项")).toBeTruthy();
    expect(
      withStandalone.container.querySelector('[data-slot="org-tree-sections"]')?.className,
    ).toContain("sm:grid-cols-");
    await rtl.act(() => Promise.resolve());
  });

  test("加载态、空目录与搜索截断分页正常工作", async () => {
    const { OrgTree } = mod;
    const { container, rerender } = rtl.render(
      <OrgTree isLoading onChange={() => {}} value={{ organizations: [], department_ids: [] }} />,
    );
    const view = rtl.within(container);
    expect(view.getByText("正在加载组织目录…")).toBeTruthy();

    rerender(
      <OrgTree
        directory={{ organizations: [], departments: [] }}
        onChange={() => {}}
        value={{ organizations: [], department_ids: [] }}
      />,
    );
    expect(view.getByText("暂无可选组织或部门")).toBeTruthy();

    const manyRoots: OrgDirectory = {
      organizations: [],
      departments: Array.from({ length: 5 }, (_, i) => ({
        department_id: `r${i}`,
        department_name: `根部门${i}`,
        department_id_path: `r${i}`,
        organization: null,
        parent_id: null,
      })),
    };
    rerender(
      <OrgTree
        directory={manyRoots}
        onChange={() => {}}
        pageSize={2}
        value={{ organizations: [], department_ids: [] }}
      />,
    );
    expect(view.getByText("显示更多（还有 3 个部门）")).toBeTruthy();
    rtl.fireEvent.click(view.getByText("显示更多（还有 3 个部门）"));
    expect(view.getByText("根部门3")).toBeTruthy();

    rtl.fireEvent.change(view.getByLabelText("搜索组织或部门"), { target: { value: "根部门" } });
    expect(view.getByText("显示更多（还有 3 个匹配）")).toBeTruthy();
    rtl.fireEvent.click(view.getByText("显示更多（还有 3 个匹配）"));
    expect(view.getByText("根部门3")).toBeTruthy();
    await rtl.act(() => Promise.resolve());
  });

  test("遗留 represents_org 部门项状态自洽且可显式移除，归档范围清晰标注可移除", async () => {
    const { OrgTree } = mod;
    const unifiedDirectory: OrgDirectory = {
      organizations: ["产品与技术事业部"],
      departments: [
        {
          department_id: "technology",
          department_name: "产品与技术事业部",
          department_id_path: "/technology/",
          organization: "产品与技术事业部",
          parent_id: null,
          tier_key: "organization",
          tier_label: "事业部",
          represents_org: "产品与技术事业部",
        },
        {
          department_id: "engineering",
          department_name: "工程研发",
          department_id_path: "/technology/engineering/",
          organization: "产品与技术事业部",
          parent_id: "technology",
          tier_key: "department",
          tier_label: "部门",
        },
      ],
    };

    const changes: OrgSelection[] = [];
    function Controlled(): React.ReactElement {
      const [selection, setSelection] = React.useState<OrgSelection>({
        organizations: ["已归档事业部"],
        department_ids: ["technology", "legacy_support"],
      });
      return (
        <OrgTree
          departmentLabels={{ legacy_support: "旧版客服组" }}
          directory={unifiedDirectory}
          onChange={(next) => {
            changes.push(next);
            setSelection(next);
          }}
          value={selection}
        />
      );
    }

    const { container } = rtl.render(<Controlled />);
    const view = rtl.within(container);

    // Legacy & archived items are clearly surfaced in top selected chips for explicit removal.
    expect(view.getByRole("button", { name: "移除组织已归档事业部" })).toBeTruthy();
    expect(view.getByRole("button", { name: "移除部门产品与技术事业部" })).toBeTruthy();
    expect(view.getByRole("button", { name: "移除部门旧版客服组" })).toBeTruthy();

    // Parent tree node is unchecked AND child is NOT disabled/checked (100% consistent).
    rtl.fireEvent.click(view.getByRole("button", { name: "展开产品与技术事业部" }));
    const tree = rtl.within(view.getByLabelText("组织架构"));
    const techCheck = tree
      .getByText("产品与技术事业部")
      .closest("label")
      ?.querySelector("[role='checkbox']");
    const engCheck = tree
      .getByText("工程研发")
      .closest("label")
      ?.querySelector("[role='checkbox']");
    expect(techCheck?.getAttribute("aria-checked")).toBe("false");
    expect(engCheck?.getAttribute("aria-checked")).toBe("false");
    expect(engCheck?.getAttribute("aria-disabled")).toBeNull();

    // Clicking the tree node writes only to `organizations`, never silently dropping legacy `department_ids`.
    rtl.fireEvent.click(tree.getByText("产品与技术事业部"));
    expect(changes.at(-1)).toEqual({
      organizations: ["已归档事业部", "产品与技术事业部"],
      department_ids: ["technology", "legacy_support"],
    });
    expect(engCheck?.getAttribute("aria-checked")).toBe("true");
    expect(engCheck?.getAttribute("aria-disabled")).toBe("true");

    // Explicitly removing legacy/archived chips cleans them out.
    rtl.fireEvent.click(view.getByRole("button", { name: "移除部门产品与技术事业部" }));
    rtl.fireEvent.click(view.getByRole("button", { name: "移除部门旧版客服组" }));
    rtl.fireEvent.click(view.getByRole("button", { name: "移除组织已归档事业部" }));
    expect(changes.at(-1)).toEqual({
      organizations: ["产品与技术事业部"],
      department_ids: [],
    });
    await rtl.act(() => Promise.resolve());
  });

  test("5000 节点宽树搜索、深层祖先不致空结果且支持搜索翻页加载", async () => {
    const { OrgTree } = mod;
    const nineLevel = buildNineLevelDirectory();
    // Deep 9-level tree with pageSize=2: ancestors must NOT exhaust match quota or cause empty results.
    const deepRender = rtl.render(
      <OrgTree
        directory={nineLevel}
        onChange={() => {}}
        pageSize={2}
        value={{ organizations: [], department_ids: [] }}
      />,
    );
    const deepView = rtl.within(deepRender.container);
    rtl.fireEvent.change(deepView.getByLabelText("搜索组织或部门"), {
      target: { value: "dept_9" },
    });
    const deepTree = rtl.within(deepView.getByLabelText("部门"));
    expect(deepTree.getByText("第1层部门")).toBeTruthy();
    expect(deepTree.getByText("第9层部门")).toBeTruthy();
    expect(deepTree.queryByText(/未找到匹配/)).toBeNull();
    expect(deepTree.queryByText(/显示更多/)).toBeNull();
    rtl.cleanup();
    dom.resetBody();

    // 5000-node wide directory search & pagination.
    const departments: OrgDepartment[] = [];
    for (let i = 0; i < 5000; i++) {
      departments.push({
        department_id: `node_${i}`,
        department_name: `宽树部门_${i}`,
        department_id_path: `/node_${i}/`,
        organization: null,
        parent_id: null,
      });
    }
    const { container } = rtl.render(
      <OrgTree
        directory={{ organizations: [], departments }}
        onChange={() => {}}
        pageSize={100}
        value={{ organizations: [], department_ids: [] }}
      />,
    );
    const view = rtl.within(container);
    expect(view.getByText("显示更多（还有 4900 个部门）")).toBeTruthy();
    rtl.fireEvent.click(view.getByText("显示更多（还有 4900 个部门）"));
    expect(view.getByText("宽树部门_150")).toBeTruthy();

    rtl.fireEvent.change(view.getByLabelText("搜索组织或部门"), {
      target: { value: "宽树部门_49" },
    });
    expect(view.getByText("显示更多（还有 11 个匹配）")).toBeTruthy();
    rtl.fireEvent.click(view.getByText("显示更多（还有 11 个匹配）"));
    expect(view.getByText("宽树部门_4999")).toBeTruthy();
    await rtl.act(() => Promise.resolve());
  });
});
