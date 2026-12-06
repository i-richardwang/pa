import "./widget.css";
import {
  applyDocumentTheme,
  compileView,
  type DrilldownTarget,
  toDrillCell,
} from "@pa/result-view";
import type { RecordsPage } from "@pa/semantic";
import { StrictMode, useEffect, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { RecordCard } from "./components/record_card.tsx";
import { ResultCard } from "./components/result_card.tsx";
import {
  createCsvExporter,
  inspectRecords,
  openExploreUrl,
  parseHttpUrl,
  snapshotHostTransports,
} from "./host_actions.ts";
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
  deliverResultCard,
  extractErrorMessage,
  type RecordQueryBase,
  type RecordSort,
  type ResultCardPayload,
  runIdFrom,
} from "./result_delivery.ts";

const WAITING_STATUS = "等待查询结果…";
const DRILLDOWN_PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 250;

type DrilldownState = {
  base: RecordQueryBase;
  contextLabel: string;
  payload: RecordsPage | null;
  search: string;
  sort: RecordSort | undefined;
  loading: boolean;
  error: string | null;
};

type ResultWidgetState = HostShellState & {
  run: ResultCardPayload | null;
  status: string;
  error: string | null;
  waiting: boolean;
  drilldown: DrilldownState | null;
};

const store = createHostStore<ResultWidgetState>({
  ...HOST_SHELL_INITIAL,
  run: null,
  status: WAITING_STATUS,
  error: null,
  waiting: true,
  drilldown: null,
});

const app = createHostApp("PA 分析结果");
const csvExporter = createCsvExporter(app);
const drillRequests = createRequestCoordinator();
let searchTimer: ReturnType<typeof setTimeout> | null = null;

function clearSearchTimer(): void {
  if (searchTimer !== null) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
}

function buildDrilldownContext(run: ResultCardPayload, target: DrilldownTarget): string {
  const parts: string[] = [];
  const column = run.result.columns.find((col) => col.key === target.columnKey);
  if (column) parts.push(column.title);

  if (target.summary) {
    parts.push("合计");
  } else {
    const row = target.rowIndex >= 0 ? run.result.rows[target.rowIndex] : undefined;
    for (const [dimKey, value] of Object.entries(target.dimensions)) {
      const labelCol = run.result.columns.find((col) => col.label_for === dimKey);
      const display = labelCol && row ? row[labelCol.key] : value;
      parts.push(display === null || display === undefined ? "未分类" : String(display));
    }
  }
  return parts.join(" · ");
}

async function fetchDrilldownPage(
  base: RecordQueryBase,
  options: { offset: number; limit: number; search?: string; sort?: RecordSort },
): Promise<void> {
  const handle = drillRequests.begin();
  if (!handle) return;

  store.set((current) =>
    current.drilldown ? { drilldown: { ...current.drilldown, loading: true, error: null } } : {},
  );

  try {
    const args = buildInspectRecordsArgs(base, {
      offset: options.offset,
      limit: options.limit,
      search: options.search,
      sort: options.sort,
      expectedAsOf: base.expected_as_of,
    });
    const page = await inspectRecords(app, args, handle.signal);
    if (!drillRequests.isCurrent(handle)) return;
    store.set((current) =>
      current.drilldown
        ? {
            drilldown: {
              ...current.drilldown,
              payload: page,
              loading: false,
              error: null,
            },
          }
        : {},
    );
  } catch (err) {
    if (isAbortError(err, handle.signal) || !drillRequests.isCurrent(handle)) return;
    const message = extractErrorMessage(err, "无法读取此单元格的构成记录。");
    store.set((current) =>
      current.drilldown
        ? { drilldown: { ...current.drilldown, loading: false, error: message } }
        : {},
    );
  }
}

function openDrilldown(target: DrilldownTarget): void {
  const { run } = store.get();
  if (!run) return;
  clearSearchTimer();
  const cell = toDrillCell(target);
  const base: RecordQueryBase = {
    run_id: run.run_id,
    column: cell.column,
    ...(cell.metric !== undefined ? { metric: cell.metric } : {}),
    cell_coordinates: cell.cell_coordinates,
    bucket_idx: cell.bucket_idx,
    ...(cell.summary ? { summary: true } : {}),
    expected_as_of: run.result.metadata.as_of_month,
  };
  store.set({
    drilldown: {
      base,
      contextLabel: buildDrilldownContext(run, target),
      payload: null,
      search: "",
      sort: undefined,
      loading: true,
      error: null,
    },
  });
  void fetchDrilldownPage(base, { offset: 0, limit: DRILLDOWN_PAGE_SIZE });
}

function closeDrilldown(): void {
  clearSearchTimer();
  drillRequests.invalidate();
  store.set({ drilldown: null });
}

function handleDrilldownSearch(nextSearch: string): void {
  const { drilldown } = store.get();
  if (!drilldown) return;
  store.set({ drilldown: { ...drilldown, search: nextSearch } });
  clearSearchTimer();
  const runSearch = () => {
    const latest = store.get().drilldown;
    if (!latest) return;
    void fetchDrilldownPage(latest.base, {
      offset: 0,
      limit: latest.payload?.limit ?? DRILLDOWN_PAGE_SIZE,
      search: nextSearch,
      sort: latest.sort,
    });
  };
  if (!nextSearch.trim()) {
    runSearch();
  } else {
    searchTimer = setTimeout(runSearch, SEARCH_DEBOUNCE_MS);
  }
}

function handleDrilldownSort(nextSort: RecordSort | undefined): void {
  const { drilldown } = store.get();
  if (!drilldown) return;
  clearSearchTimer();
  store.set({ drilldown: { ...drilldown, sort: nextSort } });
  void fetchDrilldownPage(drilldown.base, {
    offset: 0,
    limit: drilldown.payload?.limit ?? DRILLDOWN_PAGE_SIZE,
    search: drilldown.search,
    sort: nextSort,
  });
}

function handleDrilldownPage(offset: number): void {
  const { drilldown } = store.get();
  if (!drilldown) return;
  clearSearchTimer();
  void fetchDrilldownPage(drilldown.base, {
    offset,
    limit: drilldown.payload?.limit ?? DRILLDOWN_PAGE_SIZE,
    search: drilldown.search,
    sort: drilldown.sort,
  });
}

function connectResultHost(): void {
  void connectHostShell(app, store, {
    onTheme: applyDocumentTheme,
    onTeardown: () => {
      clearSearchTimer();
      drillRequests.close();
      csvExporter.close();
    },
    onToolInput: (params) => {
      const current = store.get();
      const incomingRunId = runIdFrom(params.arguments);
      if (!current.run || (incomingRunId && incomingRunId !== current.run.run_id)) {
        clearSearchTimer();
        drillRequests.invalidate();
        store.set({
          run: null,
          drilldown: null,
          waiting: true,
          error: null,
          status: "正在加载分析结果…",
        });
      }
    },
    onToolResult: (params) => {
      csvExporter.invalidate();
      clearSearchTimer();
      drillRequests.invalidate();
      const delivered = deliverResultCard(params);
      if (!delivered.ok) {
        store.set({
          run: null,
          drilldown: null,
          waiting: false,
          error: delivered.error,
          status: delivered.error,
        });
        return;
      }
      store.set({
        run: delivered.payload,
        drilldown: null,
        waiting: false,
        error: null,
        status: "",
      });
    },
    onToolCancelled: () => {
      csvExporter.invalidate();
      if (!store.get().run) {
        store.set({ waiting: false, error: null, status: "查询已取消。" });
      }
    },
    onConnectError: (message) => {
      store.set({
        run: null,
        drilldown: null,
        waiting: false,
        error: message,
        status: message,
      });
    },
  });
}

function HostedResultWidget() {
  const state = store.use();
  const activeRun = state.run;
  const compiled = useMemo(
    () =>
      activeRun
        ? compileView(activeRun.result, activeRun.presentation, {
            title: activeRun.structure_title,
          })
        : null,
    [activeRun],
  );
  const safeAreaStyle = safeAreaPaddingStyle(state.safeAreaInsets);
  const fullscreen = state.displayMode === "fullscreen";
  const { downloadFile, openLink } = snapshotHostTransports(app, state.capabilities);
  const canExport = Boolean(downloadFile || openLink);
  const exploreUrl = activeRun ? parseHttpUrl(activeRun.explore_url) : null;
  const canOpenHostLinks = Boolean(openLink);

  const drilldownOpen = state.drilldown !== null;

  useEffect(() => {
    if (!drilldownOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeDrilldown();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drilldownOpen]);

  if (activeRun && state.drilldown) {
    return (
      <RecordCard
        payload={state.drilldown.payload}
        status="正在读取构成记录…"
        error={state.drilldown.error}
        loading={state.drilldown.loading}
        fullscreen={fullscreen}
        canFullscreen={state.canFullscreen}
        safeAreaStyle={safeAreaStyle}
        canRemoteQuery
        search={state.drilldown.search}
        sort={state.drilldown.sort}
        contextLabel={state.drilldown.contextLabel}
        onSearchChange={handleDrilldownSearch}
        onSortChange={handleDrilldownSort}
        onPage={handleDrilldownPage}
        onBack={closeDrilldown}
        onExport={canExport ? () => csvExporter.run(activeRun.run_id) : undefined}
        onFullscreen={() => requestFullscreen(app, store)}
        onExitFullscreen={() => exitFullscreen(app, store)}
      />
    );
  }

  return (
    <ResultCard
      compiled={compiled}
      fallbackReason={activeRun?.presentation_fallback?.reason}
      status={state.status}
      error={state.error}
      waiting={state.waiting}
      fullscreen={fullscreen}
      canFullscreen={state.canFullscreen}
      safeAreaStyle={safeAreaStyle}
      canExport={canExport}
      exploreHref={exploreUrl?.href}
      onExport={activeRun ? () => csvExporter.run(activeRun.run_id) : undefined}
      onOpenExplore={
        exploreUrl && canOpenHostLinks ? () => openExploreUrl(app, exploreUrl.href) : undefined
      }
      onFullscreen={() => requestFullscreen(app, store)}
      onExitFullscreen={() => exitFullscreen(app, store)}
      onDrilldown={openDrilldown}
    />
  );
}

connectResultHost();
const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Widget root element #root not found");
}
createRoot(rootElement).render(
  <StrictMode>
    <HostedResultWidget />
  </StrictMode>,
);
