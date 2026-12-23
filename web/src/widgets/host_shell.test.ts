import { describe, expect, test } from "bun:test";
import type {
  App,
  McpUiHostCapabilities,
  McpUiHostContext,
} from "@modelcontextprotocol/ext-apps/app-with-deps";
import type { CSSProperties } from "react";
import {
  applyHostContext,
  CONNECT_FAILURE,
  connectHostShell,
  createHostStore,
  EMPTY_SAFE_AREA_INSETS,
  exitFullscreen,
  HOST_SHELL_INITIAL,
  type HostShellLifecycleApp,
  requestFullscreen,
  toggleFullscreen,
  widgetFrame,
} from "./host_shell.ts";

describe("host_shell", () => {
  test("状态存储合并部分更新并支持函数式更新", () => {
    const store = createHostStore({ ...HOST_SHELL_INITIAL, payload: null as string | null });
    store.set({ payload: "first" });
    expect(store.get().payload).toBe("first");
    store.set((current) => ({ payload: `${current.payload}-second` }));
    expect(store.get()).toEqual({
      ...HOST_SHELL_INITIAL,
      payload: "first-second",
    });
  });

  test("宿主上下文只更新它提供的字段，其余字段保持不变", () => {
    const store = createHostStore({ ...HOST_SHELL_INITIAL });
    applyHostContext(store, undefined);
    expect(store.get()).toEqual(HOST_SHELL_INITIAL);

    applyHostContext(store, { availableDisplayModes: ["inline", "fullscreen"] });
    expect(store.get().displayMode).toBe("inline");
    expect(store.get().canFullscreen).toBe(true);

    applyHostContext(store, {
      displayMode: "fullscreen",
      safeAreaInsets: { top: 12, right: -4, bottom: 16, left: 8 },
    });
    expect(store.get().displayMode).toBe("fullscreen");
    expect(store.get().canFullscreen).toBe(true);
    expect(store.get().safeAreaInsets).toEqual({ top: 12, right: 0, bottom: 16, left: 8 });
  });

  test("全屏外框占满视口：16px 边距与安全区相加，不受内联尺寸约束", () => {
    const inlineBox = { width: 320, maxHeight: 480 };
    const fullscreen = widgetFrame({
      displayMode: "fullscreen",
      safeAreaInsets: { top: 44, right: 0, bottom: 34, left: 4 },
      containerDimensions: inlineBox,
    });
    expect(fullscreen.style).toEqual({
      paddingTop: 60,
      paddingRight: 16,
      paddingBottom: 50,
      paddingLeft: 20,
    });
    expect(fullscreen.className?.split(" ")).toEqual(
      expect.arrayContaining(["flex", "h-dvh", "flex-col"]),
    );
    expect(
      widgetFrame({ displayMode: "fullscreen", safeAreaInsets: EMPTY_SAFE_AREA_INSETS }).style,
    ).toEqual({ paddingTop: 16, paddingRight: 16, paddingBottom: 16, paddingLeft: 16 });
  });

  test("内联外框遵守宿主的宽高上限与安全区；只有限定高度时卡片才在框内滚动", () => {
    const insets = { top: 10, right: 0, bottom: 20, left: 4 };
    const frame = (containerDimensions?: McpUiHostContext["containerDimensions"]) =>
      widgetFrame({ displayMode: "inline", safeAreaInsets: insets, containerDimensions });
    expect(frame({ width: 320, maxHeight: 480 })).toEqual({
      className: "widget-inline widget-limited",
      style: {
        "--widget-limit": "480px",
        paddingTop: 10,
        paddingRight: 0,
        paddingBottom: 20,
        paddingLeft: 4,
        maxWidth: 320,
        maxHeight: 480,
      } as CSSProperties,
    });
    expect(frame({ maxWidth: 640 })).toMatchObject({
      className: "widget-inline",
      style: { maxWidth: 640 },
    });
    expect(frame().style).toMatchObject({ maxWidth: undefined, maxHeight: undefined });
  });

  test("宿主主题只写一次：默认写入文档根节点，提供 onTheme 时完全交给它", () => {
    const prevDocument = globalThis.document;
    const writes: string[] = [];
    const root = {
      dataset: {} as Record<string, string>,
      style: { colorScheme: "" },
      setAttribute(name: string, value: string) {
        writes.push(`${name}=${value}`);
        if (name === "data-theme") root.dataset.theme = value;
      },
    };
    (globalThis as unknown as { document: unknown }).document = { documentElement: root };
    try {
      const store = createHostStore({ ...HOST_SHELL_INITIAL });
      applyHostContext(store, { theme: "dark" });
      expect(root.dataset.theme).toBe("dark");
      expect(root.style.colorScheme).toBe("dark");

      applyHostContext(store, { theme: "light" });
      expect(root.dataset.theme).toBe("light");
      expect(root.style.colorScheme).toBe("light");

      writes.length = 0;
      const themes: string[] = [];
      applyHostContext(store, { theme: "dark" }, (theme) => void themes.push(theme));
      expect(themes).toEqual(["dark"]);
      expect(writes).toEqual([]);
      expect(root.style.colorScheme).toBe("light");
    } finally {
      (globalThis as unknown as { document: unknown }).document = prevDocument;
    }
  });

  test("全屏与退出全屏先按宿主响应更新状态，未达到目标模式时抛错", async () => {
    const store = createHostStore({ ...HOST_SHELL_INITIAL, canFullscreen: true });
    const fakeApp = (mode: "inline" | "fullscreen") =>
      ({ requestDisplayMode: async () => ({ mode }) }) as unknown as App;

    await requestFullscreen(fakeApp("fullscreen"), store);
    expect(store.get().displayMode).toBe("fullscreen");

    await expect(requestFullscreen(fakeApp("inline"), store)).rejects.toThrow("全屏");
    expect(store.get().displayMode).toBe("inline");

    store.set({ displayMode: "fullscreen" });
    await exitFullscreen(fakeApp("inline"), store);
    expect(store.get().displayMode).toBe("inline");

    await expect(exitFullscreen(fakeApp("fullscreen"), store)).rejects.toThrow("退出全屏");
    expect(store.get().displayMode).toBe("fullscreen");
  });

  test("connectHostShell 在握手前注册所有生命周期事件并在 teardown 时清理", async () => {
    const events: string[] = [];
    const listeners = new Map<string, ((params: unknown) => void)[]>();
    let teardownCalled = false;

    const fakeApp: HostShellLifecycleApp = {
      onteardown: undefined,
      addEventListener(event, handler) {
        events.push(`listen:${event}`);
        const list = listeners.get(event) ?? [];
        list.push(handler as (params: unknown) => void);
        listeners.set(event, list);
      },
      async connect() {
        expect(typeof fakeApp.onteardown).toBe("function");
        events.push("connect");
      },
      getHostContext(): McpUiHostContext {
        return {
          displayMode: "inline",
          availableDisplayModes: ["inline", "fullscreen"],
          safeAreaInsets: { top: 6, right: 0, bottom: 6, left: 0 },
        };
      },
      getHostCapabilities(): McpUiHostCapabilities {
        return { downloadFile: {}, openLinks: {} };
      },
    };

    const store = createHostStore({ ...HOST_SHELL_INITIAL });
    const received: string[] = [];

    const connected = await connectHostShell(fakeApp, store, {
      onToolInput: () => received.push("input"),
      onToolResult: () => received.push("result"),
      onToolCancelled: () => received.push("cancelled"),
      onTeardown: () => {
        teardownCalled = true;
      },
    });

    expect(connected).toBe(true);
    expect(events.slice(0, 4)).toEqual([
      "listen:toolinput",
      "listen:toolresult",
      "listen:toolcancelled",
      "listen:hostcontextchanged",
    ]);
    expect(events[4]).toBe("connect");
    expect(store.get()).toMatchObject({
      connected: true,
      canFullscreen: true,
      capabilities: { downloadFile: {}, openLinks: {} },
      safeAreaInsets: { top: 6, right: 0, bottom: 6, left: 0 },
    });

    for (const fn of listeners.get("toolinput") ?? []) fn({ arguments: {} });
    for (const fn of listeners.get("toolresult") ?? []) fn({ content: [] });
    for (const fn of listeners.get("toolcancelled") ?? []) fn({ reason: "user" });
    for (const fn of listeners.get("hostcontextchanged") ?? []) fn({ displayMode: "fullscreen" });
    expect(received).toEqual(["input", "result", "cancelled"]);
    expect(store.get().displayMode).toBe("fullscreen");

    const teardownRes = await fakeApp.onteardown?.({}, {} as never);
    expect(teardownRes).toEqual({});
    expect(teardownCalled).toBe(true);
  });

  test("connectHostShell 在连接失败时给读者固定说法，原始原因另行交出", async () => {
    const fakeApp: HostShellLifecycleApp = {
      onteardown: undefined,
      addEventListener() {},
      async connect() {
        throw new Error("handshake failed");
      },
      getHostContext: () => undefined,
      getHostCapabilities: () => undefined,
    };
    const store = createHostStore({ ...HOST_SHELL_INITIAL });
    let captured: string[] = [];

    const ok = await connectHostShell(fakeApp, store, {
      onConnectError: (message, error) => {
        captured = [message, (error as Error).message];
      },
    });

    expect(ok).toBe(false);
    expect(store.get().connected).toBe(false);
    expect(captured).toEqual([CONNECT_FAILURE, "handshake failed"]);
  });
});

test("宿主尺寸变动独立于主题，进入和退出全屏被拒时提示错误并保留显示模式", async () => {
  const store = createHostStore({ ...HOST_SHELL_INITIAL, actionError: null as string | null });
  applyHostContext(store, { containerDimensions: { width: 320, maxHeight: 480 } });
  applyHostContext(store, { availableDisplayModes: ["inline", "fullscreen"] });
  expect(store.get().containerDimensions).toEqual({ width: 320, maxHeight: 480 });
  for (const displayMode of ["inline", "fullscreen"] as const) {
    store.set({ displayMode, actionError: null });
    await toggleFullscreen(
      {
        requestDisplayMode: async () => {
          throw new Error("宿主拒绝切换");
        },
      },
      store,
    );
    expect(store.get().actionError).toBe("宿主拒绝切换");
    expect(store.get().displayMode).toBe(displayMode);
  }
});
