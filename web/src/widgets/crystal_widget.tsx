import "./widget.css";
import {
  type BaselineComparison,
  CrystalBoxPayloadSchema,
  type CrystalBoxPayload,
} from "@pa/kernel/protocol";
import {
  applyDocumentTheme,
  type CrystalAgentHandoff,
  CrystalBoxCard,
  type CrystalDrillCell,
} from "@pa/result-view";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  type CrystalRecordsPage,
  CrystalRecords,
  crystalRecordsPageSchema,
} from "./components/crystal_records.tsx";
import {
  type CardEdit,
  deliverBaseline,
  deliverCard,
  deliverCsv,
  handOffToAgent,
  rerunArguments,
  saveCsv,
} from "./crystal_actions.ts";
import {
  connectHostShell,
  createHostApp,
  createHostStore,
  exitFullscreen,
  HOST_SHELL_INITIAL,
  type HostShellState,
  requestFullscreen,
  safeAreaPaddingStyle,
} from "./host_shell.ts";
import { createRequestCoordinator, isAbortError } from "./request_coordinator.ts";
import { extractErrorMessage, extractToolError, runIdFrom } from "./result_delivery.ts";

const WAITING_STATUS = "等待分析结果…";
const DRILLDOWN_PAGE_SIZE = 25;
const EXPORTING_NOTICE = "正在导出 CSV…";
const NOTICE_MS = 4000;

type DrilldownState = {
  cell: CrystalDrillCell;
  contextLabel: string;
  page: CrystalRecordsPage | null;
  loading: boolean;
  error: string | null;
};

type BaselineState = {
  runId: string;
  open: boolean;
  data: BaselineComparison | null;
  loading: boolean;
  error: string | null;
};

type CrystalWidgetState = HostShellState & {
  payload: CrystalBoxPayload | null;
  status: string;
  error: string | null;
  drilldown: DrilldownState | null;
  busy: boolean;
  actionError: string | null;
  actionNotice: string | null;
  baseline: BaselineState | null;
};

const CARD_RESET = {
  drilldown: null,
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
const drillRequests = createRequestCoordinator();
const rerunRequests = createRequestCoordinator();
const baselineRequests = createRequestCoordinator();
const exportRequests = createRequestCoordinator();
const cardRequests = [drillRequests, rerunRequests, baselineRequests, exportRequests];

/** Drops every in-flight request bound to the card on screen, before it is replaced. */
function invalidateCardRequests(): void {
  for (const requests of cardRequests) requests.invalidate();
}

function contextLabel(payload: CrystalBoxPayload, cell: CrystalDrillCell): string {
  const parts = Object.entries(cell.coordinates).map(([key, value]) => {
    const title = payload.columns.find((c) => c.key === key)?.title ?? key;
    return `${title} ${value === null ? "未分类" : String(value)}`;
  });
  if (cell.clockLabel) parts.unshift(cell.clockLabel);
  return [payload.title, ...parts].join(" · ");
}

async function fetchPage(offset: number): Promise<void> {
  const { payload, drilldown } = store.get();
  if (!payload || !drilldown) return;
  const handle = drillRequests.begin();
  if (!handle) return;
  store.set({ drilldown: { ...drilldown, loading: true, error: null } });
  try {
    const result = await app.callServerTool(
      {
        name: "inspect_records",
        arguments: {
          run_id: payload.run_id,
          cell_coordinates: drilldown.cell.coordinates,
          ...(drilldown.cell.clockLabel && { clock_label: drilldown.cell.clockLabel }),
          offset,
          limit: DRILLDOWN_PAGE_SIZE,
        },
      },
      { signal: handle.signal },
    );
    if (!drillRequests.isCurrent(handle)) return;
    if (result.isError) throw new Error(extractToolError(result, "无法读取此单元格的构成记录。"));
    // 逐人记录只从私有 _meta.payload 读取，不回退到 structuredContent 或 content
    const page = crystalRecordsPageSchema.safeParse(result._meta?.payload);
    if (!page.success) throw new Error("构成记录的数据格式无效。");
    store.set((current) =>
      current.drilldown
        ? { drilldown: { ...current.drilldown, page: page.data, loading: false, error: null } }
        : {},
    );
  } catch (error) {
    if (isAbortError(error, handle.signal) || !drillRequests.isCurrent(handle)) return;
    const message = extractErrorMessage(error, "无法读取此单元格的构成记录。");
    store.set((current) =>
      current.drilldown
        ? { drilldown: { ...current.drilldown, loading: false, error: message } }
        : {},
    );
  }
}

function openDrilldown(cell: CrystalDrillCell): void {
  const { payload } = store.get();
  if (!payload) return;
  store.set({
    drilldown: {
      cell,
      contextLabel: contextLabel(payload, cell),
      page: null,
      loading: true,
      error: null,
    },
  });
  void fetchPage(0);
}

function closeDrilldown(): void {
  drillRequests.invalidate();
  store.set({ drilldown: null });
}

async function rerunCard(edit: CardEdit): Promise<void> {
  const { payload } = store.get();
  if (!payload) return;
  const handle = rerunRequests.begin();
  if (!handle) return;
  store.set({ busy: true, actionError: null, actionNotice: null });
  try {
    const result = await app.callServerTool(
      { name: "rerun_card", arguments: rerunArguments(payload.run_id, edit) },
      { signal: handle.signal },
    );
    if (!rerunRequests.isCurrent(handle)) return;
    const card = deliverCard(result);
    if (!card.ok) {
      store.set({ busy: false, actionError: card.error });
      return;
    }
    drillRequests.invalidate();
    baselineRequests.invalidate();
    exportRequests.invalidate();
    store.set({ ...CARD_RESET, payload: card.value });
  } catch (error) {
    if (isAbortError(error, handle.signal) || !rerunRequests.isCurrent(handle)) return;
    store.set({ busy: false, actionError: extractErrorMessage(error, "无法按新条件重算卡片。") });
  }
}

async function fetchBaseline(runId: string): Promise<void> {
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
      { name: "compare_baseline", arguments: { run_id: runId } },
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
  const { payload } = store.get();
  if (!payload) return;
  const handle = exportRequests.begin();
  if (!handle) return;
  store.set({ actionError: null, actionNotice: EXPORTING_NOTICE });
  try {
    const result = await app.callServerTool(
      { name: "export_csv", arguments: { run_id: payload.run_id } },
      { signal: handle.signal },
    );
    if (!exportRequests.isCurrent(handle)) return;
    const csv = deliverCsv(result);
    if (!csv.ok) throw new Error(csv.error);
    await saveCsv(app, csv.value, { document, url: URL });
    if (exportRequests.isCurrent(handle))
      store.set({ actionNotice: `已导出 ${csv.value.filename}` });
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
    onToolInput: (params) => {
      const current = store.get().payload;
      const incoming = runIdFrom(params.arguments);
      if (!current || (incoming && incoming !== current.run_id)) {
        invalidateCardRequests();
        store.set({ ...CARD_RESET, payload: null, error: null, status: "正在加载分析结果…" });
      }
    },
    onToolResult: (params) => {
      invalidateCardRequests();
      if (params.isError) {
        const message = extractToolError(params, "无法读取分析结果。");
        store.set({ ...CARD_RESET, payload: null, error: message, status: message });
        return;
      }
      const parsed = CrystalBoxPayloadSchema.safeParse(params._meta?.payload);
      if (!parsed.success) {
        const message = "分析结果的数据格式无效。";
        store.set({ ...CARD_RESET, payload: null, error: message, status: message });
        return;
      }
      store.set({ ...CARD_RESET, payload: parsed.data, error: null, status: "" });
    },
    onToolCancelled: () => {
      if (!store.get().payload) store.set({ error: null, status: "分析已取消。" });
    },
    onConnectError: (message) => {
      store.set({ ...CARD_RESET, payload: null, error: message, status: message });
    },
  });
}

function HostedCrystalWidget() {
  const state = store.use();
  const fullscreen = state.displayMode === "fullscreen";
  const drilldownOpen = state.drilldown !== null;
  const notice = state.actionNotice;
  useEffect(() => {
    if (!drilldownOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeDrilldown();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drilldownOpen]);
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
  const style = safeAreaPaddingStyle(state.safeAreaInsets);
  if (!state.payload)
    return (
      <div className={frame} style={style}>
        <p
          role={state.error ? "alert" : "status"}
          className={`rounded-xl border border-trans-10 bg-surface-primary px-4 py-8 text-center text-xs ${state.error ? "text-negative" : "text-secondary"}`}
        >
          {state.status || WAITING_STATUS}
        </p>
      </div>
    );
  return (
    <div className={frame} style={style}>
      {state.drilldown ? (
        <CrystalRecords
          contextLabel={state.drilldown.contextLabel}
          page={state.drilldown.page}
          loading={state.drilldown.loading}
          error={state.drilldown.error}
          onBack={closeDrilldown}
          onPage={(offset) => void fetchPage(offset)}
        />
      ) : (
        <CrystalBoxCard
          payload={state.payload}
          fullscreen={fullscreen}
          onToggleFullscreen={
            state.canFullscreen
              ? () => void (fullscreen ? exitFullscreen(app, store) : requestFullscreen(app, store))
              : undefined
          }
          onDrilldown={openDrilldown}
          onEditClock={(clock) => void rerunCard({ clock })}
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
      )}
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
