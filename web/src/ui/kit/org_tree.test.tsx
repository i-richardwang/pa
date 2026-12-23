import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { dirname } from "node:path";
import type { OrgSelection } from "@pa/kernel/protocol";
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
    expect(level9Row?.style.paddingInlineStart).toBe("12rem");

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

  test("选择组织与部门、展示已含于上级标记、点击已选标签移除与一键清除", async () => {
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

    rtl.fireEvent.click(view.getByText("产品研发部"));
    expect(view.getByRole("button", { name: "移除组织产品研发部" })).toBeTruthy();

    rtl.fireEvent.click(view.getByRole("button", { name: "展开第1层部门" }));
    rtl.fireEvent.click(view.getByText("第1层部门"));
    expect(view.getByRole("button", { name: "移除部门第1层部门" })).toBeTruthy();
    expect(view.getByText("已含于上级")).toBeTruthy();

    rtl.fireEvent.click(view.getByRole("button", { name: "移除组织产品研发部" }));
    expect(view.queryByRole("button", { name: "移除组织产品研发部" })).toBeNull();
    expect(view.getByRole("button", { name: "移除部门第1层部门" })).toBeTruthy();

    rtl.fireEvent.click(view.getByRole("button", { name: "清除选择" }));
    await rtl.act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(view.queryByLabelText("已选范围")).toBeNull();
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
    expect(view.getByText("最多显示 2 个部门，请细化搜索。")).toBeTruthy();
    await rtl.act(() => Promise.resolve());
  });
});
