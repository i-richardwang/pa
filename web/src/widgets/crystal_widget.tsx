import { WidgetControls } from "./WidgetControls.tsx";
import "./widget.css";
import {
  type CrystalAgentHandoff,
  type BaselineComparison,
  type CrystalBoxPayload,
  CrystalBoxPayloadSchema,
} from "@pa/kernel/protocol";
import { applyDocumentTheme, CrystalBoxCard } from "@pa/result-view";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  type CardEdit,
  widgetDimensions,
  crystalToolError,
  deliverBaseline,
  deliverCard,
  deliverCsv,
  handOffToAgent,
  rerunArguments,
  saveCsv,
  sliceControls,
  widgetTokenFrom,
} from "./crystal_actions.ts";
import {
  connectHostShell,
  createHostApp,
  createHostStore,
  toggleFullscreen,
  HOST_SHELL_INITIAL,
  type HostShellState,
  safeAreaPaddingStyle,
} from "./host_shell.ts";
import { createRequestCoordinator, isAbortError } from "./request_coordinator.ts";
import { extractErrorMessage } from "./result_delivery.ts";

const SILENT_STATUS = "中间查询已完成（静默模式，未展开卡片）";
const WAITING_STATUS = "等待分析结果…";
const EXPORTING_NOTICE = "正在导出 CSV…";
const NOTICE_MS = 4000;

type BaselineState = {
  runId: string;
  open: boolean;
  data: BaselineComparison | null;
  loading: boolean;
  error: string | null;
};

type CrystalWidgetState = HostShellState & {
  payload: CrystalBoxPayload | null;
  knownDimensions: ReturnType<typeof widgetDimensions>;
  widgetToken: string | null;
  status: string;
  error: string | null;
  busy: boolean;
  actionError: string | null;
  actionNotice: string | null;
  baseline: BaselineState | null;
};

const CARD_RESET = {
  knownDimensions: undefined,
  widgetToken: null,
  busy: false,
  actionError: null,
  actionNotice: null,
  baseline: null,
} satisfies Partial<CrystalWidgetState>;

const store = createHostStore<CrystalWidgetState>({
  ...HOST_SHELL_INITIAL,
  payload: null,
  status: WAITING_STATUS,
  error: null,
  ...CARD_RESET,
});
const app = createHostApp("PA 分析结果");
const rerunRequests = createRequestCoordinator();
const baselineRequests = createRequestCoordinator();
const exportRequests = createRequestCoordinator();
const cardRequests = [rerunRequests, baselineRequests, exportRequests];

/** Drops every in-flight request bound to the card on screen, before it is replaced. */
function invalidateCardRequests(): void {
  for (const requests of cardRequests) requests.invalidate();
}

async function rerunCard(edit: CardEdit): Promise<void> {
  const { payload, widgetToken } = store.get();
  if (!payload) return;
  const handle = rerunRequests.begin();
  if (!handle) return;
  store.set({ busy: true, actionError: null, actionNotice: null });
  try {
    const result = await app.callServerTool(
      {
        name: "rerun_card",
        arguments: rerunArguments(payload.run_id, edit, widgetToken, payload.comparison),
      },
      { signal: handle.signal },
    );
    if (!rerunRequests.isCurrent(handle)) return;
    const card = deliverCard(result);
    if (!card.ok) {
      store.set({ busy: false, actionError: card.error });
      return;
    }
    baselineRequests.invalidate();
    exportRequests.invalidate();
    store.set({
      ...CARD_RESET,
      knownDimensions: widgetDimensions(result),
      payload: card.value,
      widgetToken: widgetTokenFrom(result),
    });
  } catch (error) {
    if (isAbortError(error, handle.signal) || !rerunRequests.isCurrent(handle)) return;
    store.set({ busy: false, actionError: extractErrorMessage(error, "无法按新条件重算卡片。") });
  }
}

async function fetchBaseline(runId: string): Promise<void> {
  const { widgetToken } = store.get();
  const handle = baselineRequests.begin();
  if (!handle) return;
  store.set({ baseline: { runId, open: true, data: null, loading: true, error: null } });
  const settle = (patch: Pick<BaselineState, "data" | "error">) =>
    store.set((current) =>
      current.baseline?.runId === runId
        ? { baseline: { ...current.baseline, ...patch, loading: false } }
        : {},
    );
  try {
    const result = await app.callServerTool(
      {
        name: "compare_baseline",
        arguments: { run_id: runId, ...(widgetToken && { widget_token: widgetToken }) },
      },
      { signal: handle.signal },
    );
    if (!baselineRequests.isCurrent(handle)) return;
    const delivered = deliverBaseline(result);
    settle(
      delivered.ok
        ? { data: delivered.value, error: null }
        : { data: null, error: delivered.error },
    );
  } catch (error) {
    if (isAbortError(error, handle.signal) || !baselineRequests.isCurrent(handle)) return;
    settle({ data: null, error: extractErrorMessage(error, "无法运行官方基线。") });
  }
}

function toggleBaseline(): void {
  const { payload, baseline } = store.get();
  if (!payload) return;
  if (baseline?.open) {
    baselineRequests.invalidate();
    store.set({ baseline: { ...baseline, open: false, loading: false } });
  } else if (baseline?.runId === payload.run_id && baseline.data) {
    store.set({ baseline: { ...baseline, open: true } });
  } else {
    void fetchBaseline(payload.run_id);
  }
}

async function exportCsv(): Promise<void> {
  const { payload, widgetToken } = store.get();
  if (!payload) return;
  const handle = exportRequests.begin();
  if (!handle) return;
  store.set({ actionError: null, actionNotice: EXPORTING_NOTICE });
  try {
    const result = await app.callServerTool(
      {
        name: "export_csv",
        arguments: { run_id: payload.run_id, ...(widgetToken && { widget_token: widgetToken }) },
      },
      { signal: handle.signal },
    );
    if (!exportRequests.isCurrent(handle)) return;
    const csv = deliverCsv(result);
    if (!csv.ok) throw new Error(csv.error);
    const delivery = await saveCsv(app, csv.value, { document, url: URL });
    if (exportRequests.isCurrent(handle))
      store.set({
        actionNotice:
          delivery === "host"
            ? `已导出 ${csv.value.filename}`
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
    store.set({ actionError: extractErrorMessage(error, "无法交给 Agent 调整。") });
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
        baseline: null,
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
      store.set({
        ...CARD_RESET,
        knownDimensions: widgetDimensions(params),
        payload: parsed.data,
        widgetToken: widgetTokenFrom(params),
        error: null,
        status: "",
      });
    },
    onToolCancelled: () => {
      store.set({ busy: false, error: null, status: "分析已取消。" });
    },
    onConnectError: (message) => {
      store.set({ ...CARD_RESET, payload: null, error: message, status: message });
    },
  });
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
  const baseline = state.baseline?.open ? state.baseline : null;

  const frame = fullscreen ? "mx-auto w-full max-w-5xl p-4" : "";
  const dims = state.containerDimensions;
  const style = {
    ...safeAreaPaddingStyle(state.safeAreaInsets),
    maxWidth: dims && ("width" in dims ? dims.width : dims.maxWidth),
    maxHeight: dims && ("height" in dims ? dims.height : dims.maxHeight),
    overflow: dims ? "auto" : undefined,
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
      {/* Real-name drilldown belongs strictly to the Web Console; omit onDrilldown in the MCP widget. */}
      <CrystalBoxCard
        key={state.payload.run_id}
        payload={state.payload}
        {...sliceControls(state.payload, rerunCard, state.knownDimensions)}
        fullscreen={fullscreen}
        onToggleFullscreen={
          state.canFullscreen ? () => void toggleFullscreen(app, store) : undefined
        }
        clockControl={
          <WidgetControls payload={state.payload} busy={state.busy} rerun={rerunCard} />
        }
        onEditParam={(name, value) => void rerunCard({ params: { [name]: value } })}
        busy={state.busy}
        actionError={state.actionError}
        onDismissActionError={() => store.set({ actionError: null })}
        actionNotice={state.actionNotice}
        baseline={baseline?.data}
        baselineLoading={baseline?.loading}
        baselineError={baseline?.error}
        onCompareBaseline={toggleBaseline}
        onExportCsv={() => void exportCsv()}
        onAskAgent={(handoff) => void askAgent(handoff)}
      />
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
