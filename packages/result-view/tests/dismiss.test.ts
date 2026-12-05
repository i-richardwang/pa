import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { watchDismiss, type DismissEvent, type DismissHost } from "../src/theme/dismiss.ts";
import {
  applyDocumentTheme,
  getThemePreference,
  setThemePreference,
  subscribeTheme,
  themeSnapshot,
} from "../src/theme/theme_store.ts";

const INSIDE = "inside" as unknown as Node;

function stubHost() {
  const handlers = new Map<string, ((event: DismissEvent) => void)[]>();
  const host: DismissHost = {
    addEventListener: (type, handler) =>
      void handlers.set(type, [...(handlers.get(type) ?? []), handler]),
    removeEventListener: (type, handler) =>
      void handlers.set(
        type,
        (handlers.get(type) ?? []).filter((each) => each !== handler),
      ),
  };
  return {
    host,
    types: () => [...handlers.keys()].sort(),
    attached: () => [...handlers.values()].flat().length,
    fire: (event: DismissEvent) => {
      for (const handler of handlers.get(event.type) ?? []) handler(event);
    },
  };
}

function watching(within: { contains(node: Node): boolean } | null) {
  const stub = stubHost();
  let dismissed = 0;
  const release = watchDismiss(
    stub.host,
    () => within,
    () => dismissed++,
  );
  return { ...stub, release, count: () => dismissed };
}

describe("watchDismiss", () => {
  test("按 Esc 关闭，其他按键不关闭", () => {
    const block = { contains: (node: Node) => node === INSIDE };
    const watch = watching(block);
    watch.fire({ type: "keydown", key: "Escape" });
    assert.equal(watch.count(), 1);
    watch.fire({ type: "keydown", key: "e" });
    watch.fire({ type: "keydown", key: "Enter" });
    assert.equal(watch.count(), 1);
  });

  test("在元素外按下鼠标时关闭，在元素内按下时不关闭", () => {
    const block = { contains: (node: Node) => node === INSIDE };
    const watch = watching(block);
    watch.fire({ type: "mousedown", target: INSIDE });
    assert.equal(watch.count(), 0, "在卡片内按下不应关闭卡片");
    watch.fire({ type: "mousedown", target: "elsewhere" });
    assert.equal(watch.count(), 1);

    const orphan = watching(null);
    orphan.fire({ type: "mousedown", target: INSIDE });
    assert.equal(orphan.count(), 1);
  });

  test("只监听 keydown 和 mousedown，退订后不再响应", () => {
    const watch = watching({ contains: () => false });
    assert.deepEqual(watch.types(), ["keydown", "mousedown"]);

    watch.release();
    assert.equal(watch.attached(), 0, "浮层关闭后仍有未移除的事件监听");
    watch.fire({ type: "keydown", key: "Escape" });
    assert.equal(watch.count(), 0);
  });
});

describe("theme_store SSR 与主题切换", () => {
  test("SSR 环境无 document/window 时安全降级不抛错", () => {
    const prevDocument = globalThis.document;
    const prevWindow = globalThis.window;
    delete (globalThis as Record<string, unknown>).document;
    delete (globalThis as Record<string, unknown>).window;
    try {
      assert.equal(themeSnapshot(), false);
      assert.equal(getThemePreference(), "system");
      assert.doesNotThrow(() => applyDocumentTheme("dark"));
      assert.doesNotThrow(() => setThemePreference("system"));
      const unsubscribe = subscribeTheme(() => {});
      assert.doesNotThrow(() => unsubscribe());
    } finally {
      if (prevDocument !== undefined) Object.assign(globalThis, { document: prevDocument });
      if (prevWindow !== undefined) Object.assign(globalThis, { window: prevWindow });
    }
  });

  test("applyDocumentTheme 同步设置 data-theme 与 colorScheme 并通知订阅者", () => {
    const styleState: { colorScheme: string; removeProperty: (name: string) => void } = {
      colorScheme: "",
      removeProperty(name: string) {
        if (name === "color-scheme") this.colorScheme = "";
      },
    };
    const dataset: Record<string, string | undefined> = {};
    const storage = new Map<string, string>();
    const prevDocument = globalThis.document;
    const prevWindow = globalThis.window;

    Object.assign(globalThis, {
      document: { documentElement: { dataset, style: styleState } },
      window: {
        matchMedia: () => ({
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => void storage.set(key, value),
          removeItem: (key: string) => void storage.delete(key),
        },
      },
    });

    try {
      let notifications = 0;
      const unsub = subscribeTheme(() => {
        notifications += 1;
      });
      assert.equal(themeSnapshot(), false);

      setThemePreference("dark");
      assert.equal(dataset.theme, "dark");
      assert.equal(styleState.colorScheme, "dark");
      assert.equal(themeSnapshot(), true);
      assert.equal(getThemePreference(), "dark");
      assert.equal(notifications, 1);

      setThemePreference("light");
      assert.equal(dataset.theme, "light");
      assert.equal(styleState.colorScheme, "light");
      assert.equal(themeSnapshot(), false);
      assert.equal(getThemePreference(), "light");
      assert.equal(notifications, 2);

      setThemePreference("system");
      assert.equal(dataset.theme, undefined);
      assert.equal(styleState.colorScheme, "");
      assert.equal(getThemePreference(), "system");
      assert.equal(storage.has("pa-theme"), false);

      unsub();
    } finally {
      if (prevDocument === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        Object.assign(globalThis, { document: prevDocument });
      }
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        Object.assign(globalThis, { window: prevWindow });
      }
    }
  });
});
