import {
  App,
  applyDocumentTheme as applyHostDocumentTheme,
  type McpUiDisplayMode,
  type McpUiHostCapabilities,
  type McpUiHostContext,
  type McpUiTheme,
  type McpUiToolCancelledNotification,
  type McpUiToolInputNotification,
  type McpUiToolResultNotification,
} from "@modelcontextprotocol/ext-apps";
import { type CSSProperties, useSyncExternalStore } from "react";

type SafeAreaInsets = {
  top: number;
  right: number;
  bottom: number;
  left: number;
};

export const EMPTY_SAFE_AREA_INSETS: SafeAreaInsets = {
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
};

export type HostShellState = {
  displayMode: McpUiDisplayMode;
  canFullscreen: boolean;
  safeAreaInsets: SafeAreaInsets;
  containerDimensions?: McpUiHostContext["containerDimensions"];
  connected: boolean;
  capabilities: McpUiHostCapabilities | undefined;
};

export const HOST_SHELL_INITIAL: HostShellState = {
  displayMode: "inline",
  canFullscreen: false,
  safeAreaInsets: EMPTY_SAFE_AREA_INSETS,
  connected: false,
  capabilities: undefined,
};

type HostStore<S> = {
  get: () => S;
  set: (patch: Partial<S> | ((current: S) => Partial<S>)) => void;
  use: () => S;
  clear: () => void;
};

export type HostShellLifecycleApp = Pick<
  App,
  "connect" | "getHostContext" | "getHostCapabilities" | "onteardown" | "addEventListener"
>;

export type ConnectHostShellHandlers = {
  onToolInput?: (params: McpUiToolInputNotification["params"]) => void;
  onToolResult?: (params: McpUiToolResultNotification["params"]) => void;
  onToolCancelled?: (params: McpUiToolCancelledNotification["params"]) => void;
  onTheme?: (theme: McpUiTheme) => void;
  onTeardown?: () => Promise<void> | void;
  onConnected?: () => Promise<void> | void;
  onConnectError?: (message: string, error: unknown) => void;
};

export function createHostStore<S>(initial: S): HostStore<S> {
  let state = initial;
  const listeners = new Set<() => void>();
  const subscribe = (notify: () => void) => {
    listeners.add(notify);
    return () => {
      listeners.delete(notify);
    };
  };
  return {
    get: () => state,
    set(patch) {
      const nextPatch = typeof patch === "function" ? patch(state) : patch;
      state = { ...state, ...nextPatch };
      for (const notify of listeners) notify();
    },
    use: () => useSyncExternalStore(subscribe, () => state),
    clear: () => listeners.clear(),
  };
}

export function createHostApp(name: string, version = "0.2.0"): App {
  return new App({ name, version }, { availableDisplayModes: ["inline", "fullscreen"] });
}

export function safeAreaPaddingStyle(insets: SafeAreaInsets): CSSProperties | undefined {
  if (insets.top <= 0 && insets.right <= 0 && insets.bottom <= 0 && insets.left <= 0) {
    return undefined;
  }
  return {
    paddingTop: insets.top,
    paddingRight: insets.right,
    paddingBottom: insets.bottom,
    paddingLeft: insets.left,
  };
}

function syncDocumentTheme(theme: McpUiTheme, onTheme?: (theme: McpUiTheme) => void): void {
  if (typeof document !== "undefined" && document.documentElement) {
    if (typeof document.documentElement.setAttribute === "function") {
      applyHostDocumentTheme(theme);
    } else {
      if (document.documentElement.dataset) document.documentElement.dataset.theme = theme;
      if (document.documentElement.style) document.documentElement.style.colorScheme = theme;
    }
  }
  onTheme?.(theme);
}

// 仅同步深浅色主题，不调用 applyHostStyleVariables 以免覆盖 PA 自身设计令牌
export function applyHostContext<S extends HostShellState>(
  store: HostStore<S>,
  ctx: McpUiHostContext | undefined,
  onTheme?: (theme: McpUiTheme) => void,
): void {
  if (!ctx) return;
  if (ctx.theme === "light" || ctx.theme === "dark") {
    syncDocumentTheme(ctx.theme, onTheme);
  }
  const current = store.get();
  store.set({
    containerDimensions: ctx.containerDimensions ?? current.containerDimensions,
    displayMode: ctx.displayMode ?? current.displayMode,
    canFullscreen: ctx.availableDisplayModes
      ? ctx.availableDisplayModes.includes("fullscreen")
      : current.canFullscreen,
    safeAreaInsets: ctx.safeAreaInsets
      ? {
          top: Math.max(0, ctx.safeAreaInsets.top),
          right: Math.max(0, ctx.safeAreaInsets.right),
          bottom: Math.max(0, ctx.safeAreaInsets.bottom),
          left: Math.max(0, ctx.safeAreaInsets.left),
        }
      : current.safeAreaInsets,
  } as Partial<S>);
}

async function setDisplayMode<S extends HostShellState>(
  app: Pick<App, "requestDisplayMode">,
  store: HostStore<S>,
  mode: "inline" | "fullscreen",
): Promise<void> {
  const result = await app.requestDisplayMode({ mode });
  // 部分宿主切换后不派发 hostcontextchanged，须先按响应更新状态
  store.set({ displayMode: result.mode } as Partial<S>);
  if (result.mode !== mode) {
    throw new Error(mode === "fullscreen" ? "无法切换到全屏。" : "无法退出全屏。");
  }
}

export function requestFullscreen<S extends HostShellState>(
  app: Pick<App, "requestDisplayMode">,
  store: HostStore<S>,
): Promise<void> {
  return setDisplayMode(app, store, "fullscreen");
}

export function exitFullscreen<S extends HostShellState>(
  app: Pick<App, "requestDisplayMode">,
  store: HostStore<S>,
): Promise<void> {
  return setDisplayMode(app, store, "inline");
}

export function connectFailure(error: unknown): string {
  return `无法连接到 MCP 客户端：${error instanceof Error ? error.message : String(error)}`;
}

export async function connectHostShell<S extends HostShellState>(
  app: HostShellLifecycleApp,
  store: HostStore<S>,
  handlers: ConnectHostShellHandlers,
): Promise<boolean> {
  // MCP Apps 要求 onteardown 与 tool* 监听必须在 connect() 握手前注册
  app.onteardown = async () => {
    await handlers.onTeardown?.();
    store.clear();
    return {};
  };
  if (handlers.onToolInput) {
    app.addEventListener("toolinput", handlers.onToolInput);
  }
  if (handlers.onToolResult) {
    app.addEventListener("toolresult", handlers.onToolResult);
  }
  if (handlers.onToolCancelled) {
    app.addEventListener("toolcancelled", handlers.onToolCancelled);
  }
  app.addEventListener("hostcontextchanged", (ctx) =>
    applyHostContext(store, ctx, handlers.onTheme),
  );

  try {
    await app.connect();
    applyHostContext(store, app.getHostContext(), handlers.onTheme);
    store.set({
      connected: true,
      capabilities: app.getHostCapabilities(),
    } as Partial<S>);
    await handlers.onConnected?.();
    return true;
  } catch (error) {
    const message = connectFailure(error);
    store.set({ connected: false } as Partial<S>);
    handlers.onConnectError?.(message, error);
    return false;
  }
}

export async function toggleFullscreen<S extends HostShellState & { actionError: string | null }>(
  app: Pick<App, "requestDisplayMode">,
  store: HostStore<S>,
) {
  const exit = store.get().displayMode === "fullscreen";
  try {
    await (exit ? exitFullscreen : requestFullscreen)(app, store);
  } catch (error) {
    store.set({
      actionError:
        error instanceof Error && error.message
          ? error.message
          : exit
            ? "无法退出全屏。"
            : "无法切换到全屏。",
    } as Partial<S>);
  }
}
