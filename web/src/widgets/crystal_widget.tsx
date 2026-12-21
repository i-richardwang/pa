import "./widget.css";
import {
  type CardHostContext,
  type CrystalAgentHandoff,
  type CrystalBoxPayload,
  CrystalBoxPayloadSchema,
} from "@pa/kernel/protocol";
import {
  applyDocumentTheme,
  type CardHost,
  CrystalBoxCard,
  type ViewEditPatch,
} from "@pa/result-view";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  cardArguments,
  crystalToolError,
  type Delivered,
  deliverBaseline,
  deliverCard,
  deliverCsv,
  deliverDimensionValues,
  extractErrorMessage,
  handOffToAgent,
  saveCsv,
  widgetContextFrom,
  widgetTokenFrom,
} from "./crystal_actions.ts";
import {
  connectHostShell,
  createHostApp,
  createHostStore,
  HOST_SHELL_INITIAL,
  type HostShellState,
  safeAreaPaddingStyle,
  toggleFullscreen,
} from "./host_shell.ts";
import { createRequestCoordinator, isAbortError } from "./request_coordinator.ts";

const SILENT_STATUS = "中间查询已完成（静默模式，未展开卡片）";
const WAITING_STATUS = "等待分析结果…";
const EXPORTING_NOTICE = "正在导出 CSV…";
const NOTICE_MS = 4000;

type CrystalWidgetState = HostShellState & {
  payload: CrystalBoxPayload | null;
  context: CardHostContext | null;
  widgetToken: string | null;
  /** Counts the results the conversation delivered; an edit of the card on screen keeps it. */
  delivery: number;
  status: string;
  error: string | null;
  busy: boolean;
  actionError: string | null;
  actionNotice: string | null;
};

const CARD_RESET = {
  context: null,
  widgetToken: null,
  busy: false,
  actionError: null,
  actionNotice: null,
} satisfies Partial<CrystalWidgetState>;

const store = createHostStore<CrystalWidgetState>({
  ...HOST_SHELL_INITIAL,
  payload: null,
  delivery: 0,
  status: WAITING_STATUS,
  error: null,
  ...CARD_RESET,
});
const app = createHostApp("PA 分析结果");
const rerunRequests = createRequestCoordinator();
const exportRequests = createRequestCoordinator();
const cardRequests = [rerunRequests, exportRequests];

/** Drops every in-flight request bound to the card on screen, before it is replaced. */
function invalidateCardRequests(): void {
  for (const requests of cardRequests) requests.invalidate();
}

/** Calls an app tool for the card on screen; a failed delivery rejects with its message. */
async function callCardTool<T>(
  name: string,
  deliver: (result: Awaited<ReturnType<typeof app.callServerTool>>) => Delivered<T>,
  signal: AbortSignal,
  extra?: Record<string, unknown>,
): Promise<T> {
  const { payload, widgetToken } = store.get();
  if (!payload) throw new Error("卡片已不在当前页面。");
  const result = await app.callServerTool(
    { name, arguments: cardArguments(payload.run_id, widgetToken, extra) },
    { signal },
  );
  const delivered = deliver(result);
  if (!delivered.ok) throw new Error(delivered.error);
  return delivered.value;
}

async function rerunCard(patch: ViewEditPatch): Promise<void> {
  const { payload, widgetToken } = store.get();
  if (!payload) return;
  const handle = rerunRequests.begin();
  if (!handle) return;
  store.set({ busy: true, actionError: null, actionNotice: null });
  try {
    const result = await app.callServerTool(
      { name: "rerun_card", arguments: cardArguments(payload.run_id, widgetToken, { ...patch }) },
      { signal: handle.signal },
    );
    if (!rerunRequests.isCurrent(handle)) return;
    const card = deliverCard(result);
    if (!card.ok) {
      store.set({ busy: false, actionError: card.error });
      return;
    }
    exportRequests.invalidate();
    store.set({
      ...CARD_RESET,
      payload: card.value,
      context: widgetContextFrom(result),
      widgetToken: widgetTokenFrom(result),
    });
  } catch (error) {
    if (isAbortError(error, handle.signal) || !rerunRequests.isCurrent(handle)) return;
    store.set({ busy: false, actionError: extractErrorMessage(error, "无法按新条件重算卡片。") });
  }
}

async function exportCsv(): Promise<void> {
  const handle = exportRequests.begin();
  if (!handle) return;
  store.set({ actionError: null, actionNotice: EXPORTING_NOTICE });
  try {
    const csv = await callCardTool("export_csv", deliverCsv, handle.signal);
    if (!exportRequests.isCurrent(handle)) return;
    const delivery = await saveCsv(app, csv, { document, url: URL });
    if (exportRequests.isCurrent(handle))
      store.set({
        actionNotice:
          delivery === "host"
            ? `已导出 ${csv.filename}`
            : "已请求浏览器下载，若沙盒拦截请在 PA Web 控制台导出。",
      });
  } catch (error) {
    if (isAbortError(error, handle.signal) || !exportRequests.isCurrent(handle)) return;
    store.set({ actionNotice: null, actionError: extractErrorMessage(error, "导出 CSV 失败。") });
  }
}

async function askAgent(handoff: CrystalAgentHandoff): Promise<void> {
  store.set({ actionError: null, actionNotice: null });
  try {
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    const outcome = await handOffToAgent(app, handoff, clipboard);
    store.set({
      actionNotice:
        outcome === "sent" ? "已将卡片上下文发送到对话" : "已复制调整上下文，可粘贴到对话中继续",
    });
  } catch (error) {
    store.set({ actionError: extractErrorMessage(error, "无法交给 AI 助手调整。") });
  }
}

function connectCrystalHost(): void {
  void connectHostShell(app, store, {
    onTheme: applyDocumentTheme,
    onTeardown: () => {
      for (const requests of cardRequests) requests.close();
    },
    onToolInput: () => {
      invalidateCardRequests();
      store.set({
        busy: true,
        actionError: null,
        actionNotice: null,
        error: null,
        status: "正在加载分析结果…",
      });
    },
    onToolResult: (params) => {
      invalidateCardRequests();
      if (params.isError) {
        const message = crystalToolError(params, "无法读取分析结果。");
        store.set({ ...CARD_RESET, payload: null, error: message, status: message });
        return;
      }
      if (params._meta?.suppressed_card === true) {
        store.set({ ...CARD_RESET, payload: null, error: null, status: SILENT_STATUS });
        return;
      }
      const parsed = CrystalBoxPayloadSchema.safeParse(params._meta?.payload);
      if (!parsed.success) {
        const message = "分析结果的数据格式无效。";
        store.set({ ...CARD_RESET, payload: null, error: message, status: message });
        return;
      }
      store.set((current) => ({
        ...CARD_RESET,
        payload: parsed.data,
        context: widgetContextFrom(params),
        widgetToken: widgetTokenFrom(params),
        delivery: current.delivery + 1,
        error: null,
        status: "",
      }));
    },
    onToolCancelled: () => {
      store.set({ busy: false, error: null, status: "分析已取消。" });
    },
    onConnectError: (message) => {
      store.set({ ...CARD_RESET, payload: null, error: message, status: message });
    },
  });
}

/**
 * The card's host inside an MCP client. Real-name drilldown belongs to the web console alone, so
 * this host lends none of `drilldown`, `saveView`, `pinToBoard` or `crystallize`.
 */
function cardHost(state: CrystalWidgetState): CardHost {
  const context = state.context;
  return {
    edit: (patch) => void rerunCard(patch),
    busy: state.busy,
    feedback: {
      error: state.actionError,
      notice: state.actionNotice,
      dismiss: () => store.set({ actionError: null }),
    },
    dimensions: context?.dimensions,
    orgHierarchy: context?.org_hierarchy,
    membershipOnly: context?.membership_only,
    orgDirectory: context?.org_directory,
    orgScope: context?.org_scope,
    availableMetrics: context?.available_metrics,
    listDimensionValues: async (column, signal) =>
      (await callCardTool("list_dimension_values", deliverDimensionValues, signal, { column }))
        .values,
    compareBaseline: (signal) => callCardTool("compare_baseline", deliverBaseline, signal),
    exportCsv: () => void exportCsv(),
    handoff: (handoff) => void askAgent(handoff),
    fullscreen: {
      active: state.displayMode === "fullscreen",
      toggle: state.canFullscreen ? () => void toggleFullscreen(app, store) : undefined,
    },
  };
}

function HostedCrystalWidget() {
  const state = store.use();
  const fullscreen = state.displayMode === "fullscreen";
  const notice = state.actionNotice;
  useEffect(() => {
    if (!notice || notice === EXPORTING_NOTICE) return;
    const timer = setTimeout(
      () => store.set((current) => (current.actionNotice === notice ? { actionNotice: null } : {})),
      NOTICE_MS,
    );
    return () => clearTimeout(timer);
  }, [notice]);

  const dims = state.containerDimensions;
  const maxHeight = dims && ("height" in dims ? dims.height : dims.maxHeight);
  const frame = fullscreen ? "mx-auto h-dvh w-full max-w-5xl overflow-auto p-4" : "";
  const style = {
    ...safeAreaPaddingStyle(state.safeAreaInsets),
    maxWidth: dims && ("width" in dims ? dims.width : dims.maxWidth),
    maxHeight,
    // 只有宿主限定了高度才需要内部滚动；仅限定宽度时卡片按内容自然撑高。
    overflow: maxHeight === undefined ? undefined : "auto",
  } as const;
  if (!state.payload)
    return (
      <div className={frame} style={style}>
        <p
          role={state.error ? "alert" : "status"}
          className={
            state.status === SILENT_STATUS
              ? "inline-flex rounded-full bg-surface-primary px-3 py-1 text-xs text-secondary"
              : `rounded-xl border border-trans-10 bg-surface-primary px-4 py-8 text-center text-xs ${state.error ? "text-negative" : "text-secondary"}`
          }
        >
          {state.status || WAITING_STATUS}
        </p>
      </div>
    );
  return (
    <div className={frame} style={style}>
      <CrystalBoxCard key={state.delivery} payload={state.payload} host={cardHost(state)} />
    </div>
  );
}

connectCrystalHost();
const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Widget root element #root not found");
createRoot(rootElement).render(
  <StrictMode>
    <HostedCrystalWidget />
  </StrictMode>,
);
