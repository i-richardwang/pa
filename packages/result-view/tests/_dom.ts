import { Window } from "happy-dom";
import type { ReactElement } from "react";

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
  "matchMedia",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "NodeFilter",
  "Range",
] as const;

let activeWin: Window | null = null;
let savedDescriptors: Map<string, PropertyDescriptor | undefined> | null = null;
let rtlMod: typeof import("@testing-library/react") | null = null;
let mounts = 0;

function installDom(): void {
  if (activeWin) return;
  const globalRecord = globalThis as Record<string, unknown>;
  savedDescriptors = new Map();
  savedDescriptors.set(
    "IS_REACT_ACT_ENVIRONMENT",
    Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT"),
  );
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    configurable: true,
    writable: true,
    value: true,
  });
  const win = new Window({ url: "http://localhost/" });
  // happy-dom 不计算布局，给图表挂载容器提供可测量的视口。
  Object.defineProperties(win.HTMLDivElement.prototype, {
    clientWidth: { configurable: true, get: () => 640 },
    clientHeight: { configurable: true, get: () => 320 },
  });
  activeWin = win;
  const winRecord = win as unknown as Record<string, unknown>;
  for (const key of DOM_GLOBALS) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    let value: unknown = winRecord[key];
    if (key === "window" || key === "self") value = win;
    else if (key === "getComputedStyle") value = win.getComputedStyle.bind(win);
    else if (key === "matchMedia") value = win.matchMedia.bind(win);
    else if (key === "requestAnimationFrame")
      value = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0);
    else if (key === "cancelAnimationFrame")
      value = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
    Object.defineProperty(globalRecord, key, {
      configurable: true,
      writable: true,
      value,
    });
  }
}

function uninstallDom(): void {
  if (!activeWin) return;
  const win = activeWin;
  activeWin = null;
  const saved = savedDescriptors;
  savedDescriptors = null;
  void win.close();
  if (!saved) return;
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete (globalThis as Record<string, unknown>)[key];
  }
}

function getRtl(): typeof import("@testing-library/react") {
  if (!rtlMod) {
    // Load only after happy-dom globals are installed so react-dom binds to a live DOM.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    rtlMod = require("@testing-library/react/pure") as typeof import("@testing-library/react");
  }
  return rtlMod;
}

export const fireEvent: typeof import("@testing-library/react")["fireEvent"] = new Proxy(
  (() => undefined) as unknown as typeof import("@testing-library/react")["fireEvent"],
  {
    get(_target, prop) {
      return Reflect.get(getRtl().fireEvent, prop);
    },
    apply(_target, thisArg, argArray) {
      return Reflect.apply(getRtl().fireEvent, thisArg, argArray);
    },
  },
);

export async function act(callback: () => void | Promise<void>): Promise<void> {
  await getRtl().act(callback);
}

export function render(
  element: ReactElement,
): ReturnType<typeof import("@testing-library/react")["render"]> {
  installDom();
  mounts += 1;
  return getRtl().render(element);
}

/**
 * Unmounts everything and takes the DOM away. Unmounting can queue microtasks that still read the
 * DOM (a popup handing focus back), so the DOM goes only after them, and stays if the test has
 * rendered again by then.
 */
export function cleanup(): Promise<void> {
  if (rtlMod) rtlMod.cleanup();
  const at = mounts;
  return Promise.resolve().then(() => {
    if (at === mounts) uninstallDom();
  });
}

export function renderHtml(element: ReactElement): string {
  const { container } = render(element);
  const html = container.innerHTML;
  cleanup();
  return html;
}

// Floating UI 在模块加载时判定一次有无 document，此后不再改变：须趁 DOM 就位时先加载它，
// 浮层才会在测试里挂载。因此组件测试要先于被测组件导入本文件。
installDom();
await import("@floating-ui/react");
uninstallDom();
