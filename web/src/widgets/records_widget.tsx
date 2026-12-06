import "./widget.css";
import type { RecordsPage } from "@pa/semantic";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RecordCard } from "./components/record_card.tsx";
import { createCsvExporter, inspectRecords, snapshotHostTransports } from "./host_actions.ts";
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
import {
  buildInspectRecordsArgs,
  deliverRecordsPage,
  extractErrorMessage,
  extractRecordQueryBase,
  extractRecordQueryBaseFromToolResult,
  extractRecordQueryInitialOptions,
  type RecordQueryBase,
  type RecordSort,
} from "./result_delivery.ts";

const RECORDS_WAITING_STATUS = "正在加载构成记录…";
const DEFAULT_PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 250;

type RecordsWidgetState = HostShellState & {
  queryBase: RecordQueryBase | null;
  initialAsOf: string | undefined;
  payload: RecordsPage | null;
  search: string;
  sort: RecordSort | undefined;
  status: string;
  error: string | null;
  loading: boolean;
};

const store = createHostStore<RecordsWidgetState>({
  ...HOST_SHELL_INITIAL,
  queryBase: null,
  initialAsOf: undefined,
  payload: null,
  search: "",
  sort: undefined,
  status: RECORDS_WAITING_STATUS,
  error: null,
  loading: true,
});

const app = createHostApp("PA 构成记录");
const csvExporter = createCsvExporter(app);
const requests = createRequestCoordinator();
let searchTimer: ReturnType<typeof setTimeout> | null = null;

function clearSearchTimer(): void {
  if (searchTimer !== null) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
}

async function fetchRecordsPage(options: {
  offset: number;
  limit: number;
  search?: string;
  sort?: RecordSort;
}): Promise<void> {
  const { queryBase, initialAsOf } = store.get();
  if (!queryBase) return;

  const handle = requests.begin();
  if (!handle) return;

  store.set({ loading: true, error: null });

  try {
    const args = buildInspectRecordsArgs(queryBase, {
      offset: options.offset,
      limit: options.limit,
      search: options.search,
      sort: options.sort,
      expectedAsOf: initialAsOf,
    });
    const page = await inspectRecords(app, args, handle.signal);
    if (!requests.isCurrent(handle)) return;
    store.set({
      payload: page,
      loading: false,
      error: null,
      status: "",
    });
  } catch (err) {
    if (isAbortError(err, handle.signal) || !requests.isCurrent(handle)) return;
    store.set({
      loading: false,
      error: extractErrorMessage(err, "名单加载失败。"),
    });
  }
}

function handleSearchChange(nextSearch: string): void {
  store.set({ search: nextSearch });
  const { queryBase, payload, sort } = store.get();
  if (!queryBase) return;
  clearSearchTimer();
  const execute = () => {
    const latest = store.get();
    if (!latest.queryBase) return;
    void fetchRecordsPage({
      offset: 0,
      limit: latest.payload?.limit ?? payload?.limit ?? DEFAULT_PAGE_SIZE,
      search: nextSearch,
      sort: latest.sort ?? sort,
    });
  };
  if (!nextSearch.trim()) {
    execute();
  } else {
    searchTimer = setTimeout(execute, SEARCH_DEBOUNCE_MS);
  }
}

function handleSortChange(nextSort: RecordSort | undefined): void {
  store.set({ sort: nextSort });
  const { queryBase, payload, search } = store.get();
  if (!queryBase) return;
  clearSearchTimer();
  void fetchRecordsPage({
    offset: 0,
    limit: payload?.limit ?? DEFAULT_PAGE_SIZE,
    search,
    sort: nextSort,
  });
}

function handlePageChange(offset: number): void {
  const { queryBase, payload, search, sort } = store.get();
  if (!queryBase) return;
  clearSearchTimer();
  void fetchRecordsPage({
    offset,
    limit: payload?.limit ?? DEFAULT_PAGE_SIZE,
    search,
    sort,
  });
}

function connectRecordsHost(): void {
  void connectHostShell(app, store, {
    onTeardown: () => {
      clearSearchTimer();
      requests.close();
      csvExporter.close();
    },
    onToolInput: (params) => {
      const current = store.get();
      const base = extractRecordQueryBase(params.arguments);
      const initial = extractRecordQueryInitialOptions(params.arguments);
      // 部分宿主在 toolresult 之后才派发 toolinput，此时仅写入翻页参数并保留已展示记录
      if (current.payload && !current.queryBase && base) {
        store.set({
          queryBase: base,
          search: initial.search ?? current.search,
          sort: initial.sort ?? current.sort,
        });
        return;
      }
      csvExporter.invalidate();
      clearSearchTimer();
      requests.invalidate();
      store.set({
        queryBase: base ?? current.queryBase,
        search: initial.search ?? "",
        sort: initial.sort,
        status: RECORDS_WAITING_STATUS,
        error: null,
        loading: true,
      });
    },
    onToolResult: (params) => {
      const result = params;
      const delivered = deliverRecordsPage(result);
      const extracted = extractRecordQueryBaseFromToolResult(
        result,
        app.getHostContext() as Record<string, unknown> | undefined,
      );
      const current = store.get();
      const queryBase = extracted ?? current.queryBase;
      if (!delivered.ok) {
        store.set({
          queryBase,
          loading: false,
          error: delivered.error,
          status: delivered.error,
        });
        return;
      }
      const initialAsOf = delivered.payload.expected_as_of ?? delivered.payload.data_as_of;
      store.set({
        queryBase,
        initialAsOf,
        payload: delivered.payload,
        loading: false,
        error: null,
        status: "",
      });
    },
    onToolCancelled: () => {
      csvExporter.invalidate();
      if (!store.get().payload) {
        store.set({ loading: false, error: null, status: "名单查询已取消。" });
      } else {
        store.set({ loading: false });
      }
    },
    onConnectError: (message) => {
      store.set({
        payload: null,
        loading: false,
        error: message,
        status: message,
      });
    },
  });
}

function HostedRecordsWidget() {
  const state = store.use();
  const safeAreaStyle = safeAreaPaddingStyle(state.safeAreaInsets);
  const fullscreen = state.displayMode === "fullscreen";
  const { downloadFile, openLink } = snapshotHostTransports(app, state.capabilities);
  const exportRunId = downloadFile || openLink ? state.queryBase?.run_id : undefined;

  return (
    <RecordCard
      payload={state.payload}
      status={state.status}
      error={state.error}
      loading={state.loading}
      fullscreen={fullscreen}
      canFullscreen={state.canFullscreen}
      safeAreaStyle={safeAreaStyle}
      canRemoteQuery={Boolean(state.queryBase)}
      search={state.search}
      sort={state.sort}
      onSearchChange={handleSearchChange}
      onSortChange={handleSortChange}
      onPage={handlePageChange}
      onExport={exportRunId ? () => csvExporter.run(exportRunId) : undefined}
      onFullscreen={() => requestFullscreen(app, store)}
      onExitFullscreen={() => exitFullscreen(app, store)}
    />
  );
}

connectRecordsHost();
const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Widget root element #root not found");
}
createRoot(rootElement).render(
  <StrictMode>
    <HostedRecordsWidget />
  </StrictMode>,
);
