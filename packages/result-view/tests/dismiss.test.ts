import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  type EscapeLayer,
  innermostLayer,
  type PressHost,
  watchOutsidePress,
} from "../src/theme/dismiss.ts";
import {
  applyDocumentTheme,
  getThemePreference,
  setThemePreference,
  subscribeTheme,
  themeSnapshot,
} from "../src/theme/theme_store.ts";

const INSIDE = "inside" as unknown as Node;

function pressing(within: { contains(node: Node): boolean } | null) {
  const handlers = new Set<(event: { target?: unknown }) => void>();
  const host: PressHost = {
    addEventListener: (_type, handler) => void handlers.add(handler),
    removeEventListener: (_type, handler) => void handlers.delete(handler),
  };
  let pressed = 0;
  const release = watchOutsidePress(
    host,
    () => within,
    () => pressed++,
  );
  const press = (target: unknown) => {
    for (const handler of handlers) handler({ target });
  };
  return { release, press, attached: () => handlers.size, count: () => pressed };
}

test("在元素外按下鼠标才算离开它，退订后不留监听", () => {
  const watch = pressing({ contains: (node: Node) => node === INSIDE });
  watch.press(INSIDE);
  assert.equal(watch.count(), 0, "在卡片内按下不应关闭卡片");
  watch.press("elsewhere");
  assert.equal(watch.count(), 1);
  watch.release();
  assert.equal(watch.attached(), 0);

  const orphan = pressing(null);
  orphan.press(INSIDE);
  assert.equal(orphan.count(), 1);
});

describe("一次 Esc 只关最里面的一层", () => {
  const layer = (kind: EscapeLayer["kind"], element = kind as string): EscapeLayer<string> => ({
    kind,
    element: () => element,
    close: () => {},
  });
  const holding = (...elements: string[]) => ({
    contains: (element: string | null) => element !== null && elements.includes(element),
  });

  test("就地编辑先于浮层，浮层先于固定的读数，最后才是全屏，与打开先后无关", () => {
    const fullscreen = layer("fullscreen");
    const readout = layer("readout");
    const popup = layer("popup");
    const inline = layer("inline");
    const closing = (open: EscapeLayer<string>[]) => innermostLayer(open, null)?.kind;
    assert.equal(closing([popup, fullscreen, inline, readout]), "inline");
    assert.equal(closing([popup, fullscreen, readout]), "popup");
    assert.equal(closing([readout, fullscreen]), "readout");
    assert.equal(closing([fullscreen]), "fullscreen");
    assert.equal(closing([]), undefined);
  });

  test("同类的几层里后打开的先关", () => {
    const first = layer("popup", "a");
    const second = layer("popup", "b");
    assert.equal(innermostLayer([first, second], null), second);
  });

  test("焦点在对话框里时只有它里面的层响应：别的对话框里的 Esc 归那个对话框", () => {
    const popup = layer("popup");
    const fullscreen = layer("fullscreen");
    assert.equal(innermostLayer([fullscreen, popup], holding("popup")), popup);
    assert.equal(innermostLayer([fullscreen, popup], holding("drawer")), undefined);
    assert.equal(innermostLayer([fullscreen], holding("fullscreen", "popup")), fullscreen);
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
