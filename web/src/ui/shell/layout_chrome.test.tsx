import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { dirname } from "node:path";
import { Window } from "happy-dom";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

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

  return {
    resetBody: () => {
      win.document.body.innerHTML = "";
    },
    teardown: async () => {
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

describe("ShellChromeProvider 交互", () => {
  let dom: ReturnType<typeof installHappyDom>;
  let rtl: typeof import("@testing-library/react/pure");
  let chrome: typeof import("./layout_chrome.tsx");
  let shellMod: typeof import("./app_shell.tsx");
  let ebMod: typeof import("../kit/error_boundary.tsx");
  let toastMod: typeof import("../primitives/toast.tsx");
  let tooltipMod: typeof import("../primitives/tooltip.tsx");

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
    chrome = await import("./layout_chrome.tsx");
    shellMod = await import("./app_shell.tsx");
    ebMod = await import("../kit/error_boundary.tsx");
    toastMod = await import("../primitives/toast.tsx");
    tooltipMod = await import("../primitives/tooltip.tsx");
  });

  afterEach(() => {
    rtl.cleanup();
    dom.resetBody();
  });

  afterAll(async () => {
    await dom.teardown();
  });

  test("卸载页面后外壳清空该页的面包屑", () => {
    const { ShellChromeProvider, useSetDetailCrumb, useDetailCrumb } = chrome;
    const crumb = { parentHref: "/boards", parentLabel: "看板", current: "留存" };
    function Page() {
      useSetDetailCrumb(crumb);
      return null;
    }
    function Header() {
      return useDetailCrumb()?.current ?? null;
    }
    const tree = (open: boolean) => (
      <ShellChromeProvider>
        <Header />
        {open && <Page />}
      </ShellChromeProvider>
    );
    const view = rtl.render(tree(true));
    expect(view.container.textContent).toBe("留存");
    view.rerender(tree(false));
    expect(view.container.textContent).toBe("");
  });

  test("同一批可见性通知里，面包屑只跟随最终的正文标题位置", () => {
    const { AppShell } = shellMod;
    const { ToastProvider } = toastMod;
    const { TooltipProvider } = tooltipMod;
    const heading = React.createRef<HTMLHeadingElement>();
    const crumb = { parentHref: "/boards", parentLabel: "看板", current: "月报", heading };
    function Page() {
      chrome.useSetDetailCrumb(crumb);
      return <h1 ref={heading}>月报</h1>;
    }
    const previous = Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver");
    let deliver: (entries: { isIntersecting: boolean }[]) => void;
    class Observer {
      constructor(callback: typeof deliver) {
        deliver = callback;
      }
      observe() {}
      disconnect() {}
    }
    Object.defineProperty(globalThis, "IntersectionObserver", {
      configurable: true,
      value: Observer,
    });
    try {
      const view = rtl.render(
        <TooltipProvider>
          <ToastProvider>
            <AppShell
              onNavigate={() => {}}
              onSignOut={() => {}}
              pathname="/boards/demo"
              user={{ email: "alice@example.com", name: "Alice", role: "admin" }}
            >
              <Page />
            </AppShell>
          </ToastProvider>
        </TooltipProvider>,
      );
      const trail = view.getByRole("navigation", { name: "面包屑" });
      rtl.act(() => deliver([{ isIntersecting: true }, { isIntersecting: false }]));
      expect(trail.textContent).toContain("月报");
      rtl.act(() => deliver([{ isIntersecting: false }, { isIntersecting: true }]));
      expect(trail.textContent).not.toContain("月报");
    } finally {
      if (previous) Object.defineProperty(globalThis, "IntersectionObserver", previous);
      else Reflect.deleteProperty(globalThis, "IntersectionObserver");
    }
  });

  test("页面宽度跟随正在显示的内容，标题与正文共用列宽，跳转期间不提前换版", async () => {
    const { AppShell } = shellMod;
    const { ToastProvider } = toastMod;
    const { TooltipProvider } = tooltipMod;
    const { ListPageBody, DocumentColumn } = chrome;
    const page = (path: string, canvas = false) => (
      <TooltipProvider>
        <ToastProvider>
          <AppShell
            onNavigate={() => {}}
            onSignOut={() => {}}
            pathname="/explore"
            shownPathname={path}
            user={{ email: "alice@example.com", name: "Alice", role: "admin" }}
          >
            {canvas ? <DocumentColumn>画布</DocumentColumn> : <ListPageBody>列表</ListPageBody>}
          </AppShell>
        </ToastProvider>
      </TooltipProvider>
    );
    const view = rtl.render(page("/admin/governance"));
    for (const [path, measure] of [
      ["/admin", "list"],
      ["/admin/governance", "list"],
      ["/sources", "reading"],
      ["/terms", "reading"],
      ["/admin/packs", "list"],
      ["/admin/users", "list"],
      ["/admin/terms", "list"],
      ["/units", "workspace"],
      ["/admin/audit", "list"],
      ["/boards", "workspace"],
      ["/boards/demo", "canvas"],
      ["/explore", "canvas"],
    ] as const) {
      await rtl.act(async () => view.rerender(page(path, measure === "canvas")));
      const pane = view.container.querySelector("[data-page-measure]")!;
      expect(pane.getAttribute("data-page-measure")).toBe(measure);
      for (const slot of [
        "titlebar",
        measure === "canvas" ? "document-column" : "list-page-body",
      ]) {
        expect(
          pane.querySelector(`[data-slot="${slot}"]`)?.classList.contains("max-w-(--page-width)"),
        ).toBe(true);
      }
    }
  });

  test("AppShell 支持 Cmd/Ctrl+K 命令面板、Cmd/Ctrl+B 切换侧栏与 ? 快捷键说明", async () => {
    const { AppShell } = shellMod;
    const { ToastProvider } = toastMod;
    const { TooltipProvider } = tooltipMod;
    const paletteEvents: boolean[] = [];
    const navigated: string[] = [];

    const { baseElement } = rtl.render(
      <TooltipProvider>
        <ToastProvider>
          <AppShell
            onNavigate={(path) => navigated.push(path)}
            onPaletteOpenChange={(open) => paletteEvents.push(open)}
            onSignOut={() => {}}
            paletteSources={{
              boards: [{ id: "b1", title: "人力总览", preset: "dashboard" }],
              artifacts: [{ id: "a1", title: "离职趋势" }],
            }}
            pathname="/boards"
            user={{ email: "alice@example.com", name: "Alice", role: "user" }}
          >
            <div>主内容区</div>
          </AppShell>
        </ToastProvider>
      </TooltipProvider>,
    );
    const view = rtl.within(baseElement);

    rtl.fireEvent.keyDown(window, { key: "[" });
    expect(document.documentElement.dataset.sidebar !== "collapsed").toBe(true);
    rtl.fireEvent.keyDown(window, { key: "b", metaKey: true });
    expect(document.documentElement.dataset.sidebar !== "collapsed").toBe(false);

    rtl.fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    expect(document.documentElement.dataset.sidebar !== "collapsed").toBe(true);
    // 带 Shift 的组合属于浏览器，外壳不响应。
    rtl.fireEvent.keyDown(window, { key: "K", metaKey: true, shiftKey: true });
    rtl.fireEvent.keyDown(window, { key: "B", metaKey: true, shiftKey: true });
    expect(paletteEvents).toEqual([]);
    expect(document.documentElement.dataset.sidebar !== "collapsed").toBe(true);
    rtl.fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(paletteEvents).toEqual([true]);
    const search = view.getByRole("combobox", { name: "全局搜索" });
    expect(view.getByRole("option", { name: /人力总览/ })).toBeTruthy();
    expect(view.getByRole("option", { name: /人力总览/ }).getAttribute("href")).toBe("/boards/b1");

    rtl.fireEvent.change(search, { target: { value: "人力" } });
    expect(view.getByRole("option", { name: /人力总览/ })).toBeTruthy();

    rtl.fireEvent.click(view.getByRole("option", { name: /人力总览/ }));
    expect(navigated).toEqual(["/boards/b1"]);
    expect(paletteEvents).toEqual([true, false]);

    rtl.fireEvent.keyDown(window, { key: "?" });
    expect(view.getByText("快捷键说明")).toBeTruthy();
    await rtl.act(() => Promise.resolve());
  });

  test("ErrorBoundary 捕获渲染异常并在点击重试后恢复", () => {
    const { ErrorBoundary } = ebMod;
    let shouldThrow = true;
    const originalError = console.error;
    console.error = () => {};

    function Flaky(): React.ReactElement {
      if (shouldThrow) throw new Error("渲染测试异常");
      return <div>恢复成功</div>;
    }

    try {
      const { container } = rtl.render(
        <ErrorBoundary>
          <Flaky />
        </ErrorBoundary>,
      );
      const view = rtl.within(container);
      expect(view.getByRole("alert")).toBeTruthy();
      expect(view.getByText("页面出错了")).toBeTruthy();
      expect(view.getByText("渲染测试异常")).toBeTruthy();
      expect(view.getByText("返回看板").getAttribute("href")).toBe("/boards");

      shouldThrow = false;
      rtl.fireEvent.click(view.getByRole("button", { name: "重试" }));
      expect(view.getByText("恢复成功")).toBeTruthy();
    } finally {
      console.error = originalError;
    }
  });
});

test("SSR 安全：无 window 环境下导入统一 ui barrel 并渲染 AppShell 不抛错，有页签的页面先留出那一行", async () => {
  expect(typeof window).toBe("undefined");
  const ui = await import("../index.ts");
  const html = renderToStaticMarkup(
    <ui.TooltipProvider>
      <ui.ToastProvider>
        <ui.AppShell
          onNavigate={() => {}}
          onSignOut={() => {}}
          pathname="/boards"
          user={{ email: "alice@example.com", name: "Alice", role: "admin" }}
        >
          <ui.EmptyPanel description="创建第一张看板" text="暂无看板" />
        </ui.AppShell>
      </ui.ToastProvider>
    </ui.TooltipProvider>,
  );
  expect(html).toContain("<nav");
  expect(html).toContain("Alice");
  expect(html).toContain("系统管理");
  expect(html).toContain("暂无看板");
  expect(html).not.toContain('data-slot="titlebar-tabs"');

  const tabbed = renderToStaticMarkup(
    <ui.TooltipProvider>
      <ui.ToastProvider>
        <ui.AppShell
          onNavigate={() => {}}
          onSignOut={() => {}}
          pathname="/units"
          tabbed
          user={{ email: "alice@example.com", name: "Alice", role: "admin" }}
        >
          <p>指标</p>
        </ui.AppShell>
      </ui.ToastProvider>
    </ui.TooltipProvider>,
  );
  expect(tabbed).toContain('data-slot="titlebar-tabs"');
});
