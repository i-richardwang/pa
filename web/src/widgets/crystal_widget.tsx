import "./widget.css";
import { CrystalBoxPayloadSchema, type CrystalBoxPayload } from "@pa/kernel/protocol";
import { applyDocumentTheme, CrystalBoxCard, type CrystalDrillCell } from "@pa/result-view";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  type CrystalRecordsPage,
  CrystalRecords,
  crystalRecordsPageSchema,
} from "./components/crystal_records.tsx";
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

type DrilldownState = {
  cell: CrystalDrillCell;
  contextLabel: string;
  page: CrystalRecordsPage | null;
  loading: boolean;
  error: string | null;
};

type CrystalWidgetState = HostShellState & {
  payload: CrystalBoxPayload | null;
  status: string;
  error: string | null;
  drilldown: DrilldownState | null;
};

const store = createHostStore<CrystalWidgetState>({
  ...HOST_SHELL_INITIAL,
  payload: null,
  status: WAITING_STATUS,
  error: null,
  drilldown: null,
});
const app = createHostApp("PA 分析结果");
const drillRequests = createRequestCoordinator();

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

function connectCrystalHost(): void {
  void connectHostShell(app, store, {
    onTheme: applyDocumentTheme,
    onTeardown: () => drillRequests.close(),
    onToolInput: (params) => {
      const current = store.get().payload;
      const incoming = runIdFrom(params.arguments);
      if (!current || (incoming && incoming !== current.run_id)) {
        drillRequests.invalidate();
        store.set({ payload: null, drilldown: null, error: null, status: "正在加载分析结果…" });
      }
    },
    onToolResult: (params) => {
      drillRequests.invalidate();
      if (params.isError) {
        const message = extractToolError(params, "无法读取分析结果。");
        store.set({ payload: null, drilldown: null, error: message, status: message });
        return;
      }
      const parsed = CrystalBoxPayloadSchema.safeParse(params._meta?.payload);
      if (!parsed.success) {
        const message = "分析结果的数据格式无效。";
        store.set({ payload: null, drilldown: null, error: message, status: message });
        return;
      }
      store.set({ payload: parsed.data, drilldown: null, error: null, status: "" });
    },
    onToolCancelled: () => {
      if (!store.get().payload) store.set({ error: null, status: "分析已取消。" });
    },
    onConnectError: (message) => {
      store.set({ payload: null, drilldown: null, error: message, status: message });
    },
  });
}

function HostedCrystalWidget() {
  const state = store.use();
  const fullscreen = state.displayMode === "fullscreen";
  const drilldownOpen = state.drilldown !== null;
  useEffect(() => {
    if (!drilldownOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeDrilldown();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drilldownOpen]);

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
