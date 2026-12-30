// @vitest-environment happy-dom
import { describe, expect, mock, test } from "bun:test";
import * as rtl from "@testing-library/react";
import { createRef, type ReactElement, type ReactNode, useRef } from "react";
import { ErrorBoundary } from "../kit/error_boundary.tsx";
import { ToastProvider } from "../primitives/toast.tsx";
import { TooltipProvider } from "../primitives/tooltip.tsx";
import { AppShell } from "./app_shell.tsx";
import { CommandPalette } from "./command_palette.tsx";
import { useExclusivePage } from "./workspace_keys";
import {
  DocumentColumn,
  ListPageBody,
  ShellChromeProvider,
  useDetailCrumb,
  useSetDetailCrumb,
} from "./layout_chrome.tsx";

describe("ShellChromeProvider 交互", () => {
  test("卸载页面后外壳清空该页的面包屑", () => {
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

  test("同一批可见性通知里，面包屑只跟随最终的正文标题位置", async () => {
    const heading = createRef<HTMLHeadingElement>();
    const crumb = { parentHref: "/boards", parentLabel: "看板", current: "月报", heading };
    function Page() {
      useSetDetailCrumb(crumb);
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
      await rtl.act(async () => deliver([{ isIntersecting: true }, { isIntersecting: false }]));
      expect(trail.textContent).toContain("月报");
      await rtl.act(async () => deliver([{ isIntersecting: false }, { isIntersecting: true }]));
      expect(trail.textContent).not.toContain("月报");
    } finally {
      if (previous) Object.defineProperty(globalThis, "IntersectionObserver", previous);
      else Reflect.deleteProperty(globalThis, "IntersectionObserver");
    }
  });

  test("页面宽度跟随正在显示的内容，标题与正文共用列宽，跳转期间不提前换版", async () => {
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

  test("全局搜索在原页发起新建，修饰键仍可打开创建链接", async () => {
    const onNavigate = mock(() => {});
    const onCreateBoard = mock(() => {});
    const onOpenChange = mock((_open: boolean) => {});
    const view = rtl.render(
      <CommandPalette
        navItems={[]}
        onNavigate={onNavigate}
        onCreateBoard={onCreateBoard}
        onOpenChange={onOpenChange}
        open
      />,
    );
    const create = view.getByRole("option", { name: "新建看板或报告" });
    expect(create.getAttribute("href")).toBe("/boards?create=true");
    // 在浏览器执行默认行为前拦下链接，验证面板本身没有接管修饰键。
    const defaultPrevented: boolean[] = [];
    document.addEventListener(
      "click",
      (event) => {
        defaultPrevented.push(event.defaultPrevented);
        event.preventDefault();
      },
      { once: true },
    );
    rtl.fireEvent.click(create, { metaKey: true });
    expect(defaultPrevented).toEqual([false]);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(onCreateBoard).not.toHaveBeenCalled();

    expect(rtl.fireEvent.click(create)).toBe(false);
    expect(onCreateBoard).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onNavigate).not.toHaveBeenCalled();
    await rtl.act(() => Promise.resolve());
  });

  test("演示内打开全屏预览只恢复本层操作，退出演示后两组折叠键才可用", async () => {
    function Surface({ active, children }: { active: boolean; children: ReactNode }) {
      const root = useRef<HTMLDivElement>(null);
      useExclusivePage(root, active);
      return <div ref={root}>{children}</div>;
    }
    const onToggle = mock(() => {});
    const render = (presenting: boolean, expanded: boolean) => (
      <TooltipProvider>
        <ToastProvider>
          <AppShell
            onNavigate={() => {}}
            onSignOut={() => {}}
            pathname="/boards/demo"
            user={{ email: "alice@example.com", name: "Alice", role: "user" }}
            copilot={{ presentation: "docked", running: false, onToggle }}
            aside={<aside>助手</aside>}
          >
            <Surface active={presenting}>
              <button type="button">演示操作</button>
              <Surface active={expanded}>预览</Surface>
            </Surface>
          </AppShell>
        </ToastProvider>
      </TooltipProvider>
    );
    const view = rtl.render(render(true, false));
    const previous = document.documentElement.dataset.sidebar;
    const press = (key: string) =>
      rtl.fireEvent.keyDown(view.getByText("预览"), {
        key,
        code: key === "[" ? "BracketLeft" : undefined,
        ctrlKey: true,
      });
    for (const expanded of [true, false]) {
      await rtl.act(async () => view.rerender(render(true, expanded)));
      expect(view.getByText("演示操作").inert).toBe(expanded);
      expect(view.getByText("助手").inert).toBe(true);
      for (const key of ["b", "[", "j", "k"]) {
        press(key);
        expect(document.documentElement.dataset.sidebar).toBe(previous);
      }
      expect(onToggle).not.toHaveBeenCalled();
      expect(view.queryByRole("combobox", { name: "全局搜索" })).toBeNull();
    }
    await rtl.act(async () => view.rerender(render(false, false)));
    expect(view.getByText("助手").inert).toBe(false);
    press("[");
    expect(document.documentElement.dataset.sidebar).not.toBe(previous);
    press("b");
    expect(document.documentElement.dataset.sidebar).toBe(previous);
  });

  test("AppShell 支持 Cmd/Ctrl+K 命令面板、Cmd/Ctrl+B 切换侧栏与 ? 快捷键说明", async () => {
    const paletteEvents: boolean[] = [];
    const navigated: string[] = [];
    const onCreateBoard = mock(() => {});

    const { baseElement } = rtl.render(
      <TooltipProvider>
        <ToastProvider>
          <AppShell
            onNavigate={(path) => navigated.push(path)}
            onPaletteOpenChange={(open) => paletteEvents.push(open)}
            onCreateBoard={onCreateBoard}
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
    expect(onCreateBoard).not.toHaveBeenCalled();
    expect(paletteEvents).toEqual([true, false]);

    rtl.fireEvent.click(view.getAllByRole("link", { name: "PA Studio 首页" })[0]!);
    expect(navigated).toEqual(["/boards/b1", "/boards"]);

    rtl.fireEvent.keyDown(window, { key: "?" });
    expect(view.getByText("快捷键说明")).toBeTruthy();
    await rtl.act(() => Promise.resolve());
  });

  test("ErrorBoundary 捕获渲染异常并在点击重试后恢复", () => {
    let shouldThrow = true;
    const originalError = console.error;
    console.error = () => {};

    function Flaky(): ReactElement {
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
      expect(view.getByText("重新加载并前往看板").getAttribute("href")).toBe("/boards");

      shouldThrow = false;
      rtl.fireEvent.click(view.getByRole("button", { name: "重试" }));
      expect(view.getByText("恢复成功")).toBeTruthy();
    } finally {
      console.error = originalError;
    }
  });
});
