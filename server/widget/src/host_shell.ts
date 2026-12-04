import { App, applyDocumentTheme } from "@modelcontextprotocol/ext-apps";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { useSyncExternalStore } from "react";
import { PRODUCT_VERSION, RESULT_WIDGET_NAME } from "@product";

export type HostShellState = {
  displayMode: string;
  canFullscreen: boolean;
};

export const HOST_SHELL_INITIAL: HostShellState = { displayMode: "inline", canFullscreen: false };

export type HostStore<S> = {
  get: () => S;
  set: (patch: Partial<S>) => void;
  use: () => S;
  clear: () => void;
};

export function createHostStore<S>(initial: S): HostStore<S> {
  let state = initial;
  const listeners = new Set<() => void>();
  const subscribe = (notify: () => void) => {
    listeners.add(notify);
    return () => listeners.delete(notify);
  };
  return {
    get: () => state,
    set(patch) {
      state = { ...state, ...patch };
      for (const notify of listeners) notify();
    },
    use: () => useSyncExternalStore(subscribe, () => state),
    clear: () => listeners.clear(),
  };
}

export function createHostApp(nameSuffix = ""): App {
  return new App(
    { name: `${RESULT_WIDGET_NAME}${nameSuffix}`, version: PRODUCT_VERSION },
    { availableDisplayModes: ["inline", "fullscreen"] },
  );
}

// 仅同步深浅色主题，不调用 applyHostStyleVariables 以免覆盖 PA 自身设计令牌
export function applyHostContext<S extends HostShellState>(
  store: HostStore<S>,
  ctx: McpUiHostContext | undefined,
): void {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  const current = store.get();
  store.set({
    displayMode: ctx.displayMode ?? current.displayMode,
    canFullscreen: ctx.availableDisplayModes
      ? ctx.availableDisplayModes.includes("fullscreen")
      : current.canFullscreen,
  } as Partial<S>);
}

export async function requestFullscreen<S extends HostShellState>(
  app: App,
  store: HostStore<S>,
): Promise<void> {
  const result = await app.requestDisplayMode({ mode: "fullscreen" });
  // 部分宿主切换后不派发 hostcontextchanged，须先按响应更新状态
  store.set({ displayMode: result.mode } as Partial<S>);
  if (result.mode !== "fullscreen") throw new Error("无法切换到全屏。");
}

export function connectFailure(error: unknown): string {
  return `无法连接到 MCP 客户端：${error instanceof Error ? error.message : String(error)}`;
}
