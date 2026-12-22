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

describe("MonthPickerDialog", () => {
  let dom: ReturnType<typeof installHappyDom>;
  let rtl: typeof import("@testing-library/react/pure");
  let picker: typeof import("./month-picker.tsx");

  beforeAll(async () => {
    // Base UI 在模块首次加载时将 useIsoLayoutEffect 固定为 noop（若先跑了无 DOM 的 SSR 测试）；
    // 在测试环境中改写为按调用期 document 动态分发，避免测试顺序耦合或全局 DOM 污染。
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
    picker = await import("./month-picker.tsx");
  });

  afterEach(() => {
    rtl.cleanup();
    dom.resetBody();
  });

  afterAll(async () => {
    await dom.teardown();
  });

  test("单月选择器可切换年份并点击月份提交并关闭", () => {
    const { MonthPickerDialog } = picker;
    let selected = "2026-08";
    let closed = false;

    const { baseElement } = rtl.render(
      <MonthPickerDialog
        current="2026-08"
        label="选择月份"
        onOpenChange={(next) => {
          if (!next) closed = true;
        }}
        onValueChange={(next) => {
          selected = next;
        }}
        open
        value={selected}
      />,
    );
    const view = rtl.within(baseElement);

    expect(view.getByText("2026年")).toBeTruthy();
    expect(view.getByRole("button", { name: "8月" }).getAttribute("aria-pressed")).toBe("true");

    rtl.fireEvent.click(view.getByRole("button", { name: "上一年" }));
    expect(view.getByText("2025年")).toBeTruthy();

    rtl.fireEvent.click(view.getByRole("button", { name: "3月" }));
    expect(selected).toBe("2025-03");
    expect(closed).toBe(true);
  });

  test("单月选择器输入框仅提交合法 YYYY-MM，非法值标记 aria-invalid 并在失焦后恢复", () => {
    const { MonthPickerDialog } = picker;
    const changes: string[] = [];

    const { baseElement } = rtl.render(
      <MonthPickerDialog
        label="选择月份"
        onOpenChange={() => {}}
        onValueChange={(next) => changes.push(next)}
        open
        value="2026-08"
      />,
    );
    const view = rtl.within(baseElement);

    const input = view.getByLabelText("选择月份", { selector: "input" }) as HTMLInputElement;
    rtl.fireEvent.change(input, { target: { value: "2026-13" } });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(changes).toEqual([]);

    rtl.fireEvent.blur(input);
    expect(input.value).toBe("2026-08");

    rtl.fireEvent.change(input, { target: { value: "2025-11" } });
    expect(input.getAttribute("aria-invalid")).toBeNull();
    expect(changes).toEqual(["2025-11"]);
  });

  test("未选月份时停在默认时点所在年份并标出该月，选定后可恢复默认", () => {
    const { MonthPickerDialog } = picker;
    const changes: string[] = [];
    let open = true;
    const dialog = (value: string) => (
      <MonthPickerDialog
        current="2023-11"
        label="观察月份"
        onOpenChange={(next) => {
          open = next;
        }}
        onValueChange={(next) => changes.push(next)}
        open
        value={value}
      />
    );
    const { baseElement, rerender } = rtl.render(dialog(""));
    const view = rtl.within(baseElement);
    expect(view.getByText("2023年")).toBeTruthy();
    expect(view.getByRole("button", { name: "11月" }).getAttribute("aria-pressed")).toBe("false");
    expect(view.queryByRole("button", { name: "恢复默认时点" })).toBeNull();
    // 数字键盘没有连字符，手机上将无法输入 YYYY-MM。
    expect(view.getByLabelText("观察月份", { selector: "input" }).getAttribute("inputmode")).toBe(
      null,
    );

    rerender(dialog("2022-05"));
    expect(view.getByText("2022年")).toBeTruthy();
    rtl.fireEvent.click(view.getByRole("button", { name: "恢复默认时点" }));
    expect(changes).toEqual([""]);
    expect(open).toBe(false);
  });
});

test("清理 DOM 后 SSR 渲染不依赖浏览器全局对象", async () => {
  expect(typeof window).toBe("undefined");
  const [
    { Sidebar, SidebarInset, SidebarProvider },
    { ToastProvider },
    { ToggleGroup, ToggleGroupItem },
  ] = await Promise.all([
    import("./sidebar.tsx"),
    import("./toast.tsx"),
    import("./toggle-group.tsx"),
  ]);
  const markup = renderToStaticMarkup(
    <ToastProvider>
      <SidebarProvider onOpenChange={() => {}} open>
        <Sidebar>导航</Sidebar>
        <SidebarInset>
          <ToggleGroup defaultValue={"a"}>
            <ToggleGroupItem value="a">按月</ToggleGroupItem>
            <ToggleGroupItem value="b">按季</ToggleGroupItem>
          </ToggleGroup>
        </SidebarInset>
      </SidebarProvider>
    </ToastProvider>,
  );
  expect(markup).toContain('data-slot="sidebar-wrapper"');
  expect(markup).toContain('data-slot="toggle-group"');
});
