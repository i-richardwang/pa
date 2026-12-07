import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { dirname } from "node:path";
import { Window } from "happy-dom";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resolveAsideFace, STAGE_ASIDE_WIDTH } from "./layout_chrome.tsx";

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

test("右栏宽度按用途分两种且模式映射正确", () => {
  expect(STAGE_ASIDE_WIDTH.settings).toBe(320);
  expect(STAGE_ASIDE_WIDTH.profile).toBeGreaterThan(STAGE_ASIDE_WIDTH.settings);
  expect(resolveAsideFace("inspector")).toBe("settings");
  expect(resolveAsideFace("settings")).toBe("settings");
  expect(resolveAsideFace("detail")).toBe("profile");
  expect(resolveAsideFace("profile")).toBe("profile");
});

describe("StageAside 与 ShellChromeProvider 交互", () => {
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

  test("inspector 模式右栏紧凑且忽略 Esc", () => {
    const { StageAside } = chrome;
    let dismissed = 0;

    const { container } = rtl.render(
      <StageAside mode="inspector" onDismiss={() => dismissed++}>
        <div>配置内容</div>
      </StageAside>,
    );

    const asideEl = container.querySelector('[data-slot="chart-stage-aside"]');
    expect(asideEl?.getAttribute("data-face")).toBe("settings");
    expect((asideEl as HTMLElement | null)?.style.getPropertyValue("--stage-aside")).toBe("320px");

    rtl.fireEvent.keyDown(document.body, { key: "Escape" });
    expect(dismissed).toBe(0);
  });

  test("detail 模式右栏宽松：无浮层时 Esc 收起，浮层或输入框内不收起", () => {
    const { StageAside } = chrome;
    let dismissed = 0;

    const { container } = rtl.render(
      <div>
        <div role="dialog">
          <button type="button">弹窗按钮</button>
        </div>
        <StageAside mode="detail" onDismiss={() => dismissed++}>
          <input aria-label="备注" />
          <div>详情内容</div>
        </StageAside>
      </div>,
    );

    const asideEl = container.querySelector('[data-slot="chart-stage-aside"]');
    expect(asideEl?.getAttribute("data-face")).toBe("profile");
    expect((asideEl as HTMLElement | null)?.style.getPropertyValue("--stage-aside")).toBe("380px");

    const dialogBtn = rtl.within(container).getByRole("button", { name: "弹窗按钮" });
    rtl.fireEvent.keyDown(dialogBtn, { key: "Escape" });
    expect(dismissed).toBe(0);

    const input = rtl.within(container).getByLabelText("备注");
    rtl.fireEvent.keyDown(input, { key: "Escape" });
    expect(dismissed).toBe(0);

    rtl.fireEvent.keyDown(document.body, { key: "Escape" });
    expect(dismissed).toBe(1);
  });

  test("ShellChromeProvider 与 useShellChrome 驱动标题栏与右栏状态", () => {
    const { ShellChromeProvider, StageAside, useShellChrome } = chrome;

    function Demo(): React.ReactElement {
      const { detailCrumb, setDetailCrumb, stageAside, setStageAside, dismissStageAside } =
        useShellChrome();
      return (
        <div>
          <button
            onClick={() => {
              setDetailCrumb({
                parentHref: "/reports",
                parentLabel: "报告",
                current: "Q4 留存",
              });
              setStageAside({
                face: "profile",
                node: <div>指标详情</div>,
                dismiss: () => {},
              });
            }}
            type="button"
          >
            打开详情
          </button>
          <button onClick={dismissStageAside} type="button">
            关闭右栏
          </button>
          {detailCrumb ? <span>{detailCrumb.current}</span> : null}
          <StageAside aside={stageAside} />
        </div>
      );
    }

    const { container } = rtl.render(
      <ShellChromeProvider>
        <Demo />
      </ShellChromeProvider>,
    );
    const view = rtl.within(container);

    rtl.fireEvent.click(view.getByRole("button", { name: "打开详情" }));
    expect(view.getByText("Q4 留存")).toBeTruthy();
    expect(view.getByText("指标详情")).toBeTruthy();

    rtl.fireEvent.click(view.getByRole("button", { name: "关闭右栏" }));
    expect(view.queryByText("指标详情")).toBeNull();
  });

  test("页面的同步更新与标题栏、右栏在同一次提交内呈现", async () => {
    const { ShellChromeProvider, TitlebarActionsOutlet, useSetStageAside, useSetTitlebarActions } =
      chrome;
    const { flushSync } = await import("react-dom");
    let setDirection: (next: string) => void = () => {};

    function Page(): React.ReactElement {
      const [direction, set] = React.useState("纵向");
      setDirection = set;
      useSetTitlebarActions(() => <span data-testid="titlebar">{direction}</span>, [direction]);
      useSetStageAside(
        () => <span data-testid="aside">{direction}</span>,
        [direction],
        () => {},
      );
      return <span data-testid="stage">{direction}</span>;
    }

    function Rail(): React.ReactNode {
      return chrome.useStageAside()?.node ?? null;
    }

    const view = rtl.render(
      <ShellChromeProvider>
        <TitlebarActionsOutlet />
        <Page />
        <Rail />
      </ShellChromeProvider>,
    );
    const texts = () =>
      ["stage", "titlebar", "aside"].map((id) => view.getByTestId(id).textContent);
    expect(texts()).toEqual(["纵向", "纵向", "纵向"]);

    const actEnvironment = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      configurable: true,
      writable: true,
      value: false,
    });
    try {
      flushSync(() => setDirection("横向"));
      expect(texts()).toEqual(["横向", "横向", "横向"]);
    } finally {
      if (actEnvironment)
        Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
    }
  });

  test("AppShell 支持 Cmd/Ctrl+K 命令面板、[ 切换侧栏与 ? 快捷键说明", () => {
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
              boards: [{ id: "b1", name: "人力总览" }],
              reports: [{ id: "r1", name: "离职趋势" }],
            }}
            pathname="/boards"
            user={{ email: "alice@example.com", name: "Alice", role: "analyst" }}
          >
            <div>主内容区</div>
          </AppShell>
        </ToastProvider>
      </TooltipProvider>,
    );
    const view = rtl.within(baseElement);

    rtl.fireEvent.keyDown(window, { key: "[" });
    expect(view.getByTitle("打开侧栏")).toBeTruthy();

    rtl.fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(paletteEvents).toEqual([true]);
    const search = view.getByLabelText("全局搜索");
    expect(view.queryByText("人力总览")).toBeNull();
    expect(view.getByText("搜索指标、维度、报告、看板和页面")).toBeTruthy();

    rtl.fireEvent.change(search, { target: { value: "人力" } });
    expect(view.getByText("人力总览")).toBeTruthy();

    rtl.fireEvent.click(view.getByText("人力总览"));
    expect(navigated).toEqual(["/boards/b1"]);
    expect(paletteEvents).toEqual([true, false]);

    rtl.fireEvent.keyDown(window, { key: "?" });
    expect(view.getByText("打开快捷键说明")).toBeTruthy();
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
      expect(view.getByText("页面渲染出错")).toBeTruthy();
      expect(view.getByText("渲染测试异常")).toBeTruthy();

      shouldThrow = false;
      rtl.fireEvent.click(view.getByRole("button", { name: "重试" }));
      expect(view.getByText("恢复成功")).toBeTruthy();
    } finally {
      console.error = originalError;
    }
  });
});

test("SSR 安全：无 window 环境下导入统一 ui barrel 并渲染 AppShell 不抛错", async () => {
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
  expect(html).toContain('data-slot="sidebar-wrapper"');
  expect(html).toContain("Alice");
  expect(html).toContain("系统管理");
  expect(html).toContain("暂无看板");
});
