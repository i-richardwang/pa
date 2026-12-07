import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import type {
  CatalogDto,
  PrincipalDto,
  QueryRunResponseDto,
  ReportDto,
  TimeSpec,
} from "@pa/semantic";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type AnyRouter, RouterContextProvider } from "@tanstack/react-router";
import { Window } from "happy-dom";
import * as React from "react";
import { createEmptyDraft, draftFromReport, setDraftTime, type WorkbenchDraft } from "./draft";

const DOM_GLOBALS = [
  "window",
  "self",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Text",
  "DocumentFragment",
  "Document",
  "Event",
  "CustomEvent",
  "MutationObserver",
  "getComputedStyle",
] as const;

function installHappyDom(): () => Promise<void> {
  const win = new Window({ url: "http://localhost:8788/" });
  const globalRecord = globalThis as Record<string, unknown>;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ["IS_REACT_ACT_ENVIRONMENT", ...DOM_GLOBALS]) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value =
      key === "IS_REACT_ACT_ENVIRONMENT"
        ? true
        : key === "window" || key === "self"
          ? win
          : (win as unknown as Record<string, unknown>)[key];
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: key === "getComputedStyle" ? win.getComputedStyle.bind(win) : value,
    });
  }
  return async () => {
    await win.happyDOM.close();
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalRecord[key];
    }
  };
}

const CATALOG: CatalogDto = {
  domains: [{ id: "org", title: "组织人力", description: "组织人力域", time_source: "cal" }],
  measures: [
    {
      id: "headcount",
      title: "在职人数",
      description: "月末在职人数",
      domain: "org",
      format: "integer",
      decimals: 0,
      value_basis: "bucket_end",
      capabilities: {},
      drilldown_available: true,
      feasibility: {
        monthly: true,
        year_scoped: false,
        explicit: true,
        calendar: true,
        dimensions: [],
        incompatible_dimensions: [],
      },
      formula: "count(distinct emp_id)",
      guards: [],
      incompatible_dimensions: [],
      sensitivity: "public",
    },
  ],
  dimensions: [],
  dimension_groups: [],
  hierarchies: [],
  org_scope: { primary: { dimension: "org_name", title: "组织归属" } },
  org_directory: { organizations: [], departments: [] },
  as_of_month: "2026-11",
  time_context: { cal: { actualThrough: "2026-11", availableThrough: "2026-11" } },
  business_terms: [],
};

const PRINCIPAL: PrincipalDto = {
  userId: "analyst",
  email: "analyst@example.com",
  name: "Analyst",
  role: "analyst",
  orgScope: { kind: "all" },
  sensitiveScopes: [],
};

type Call = {
  fn: "query" | "report";
  data: Record<string, unknown>;
  signal: AbortSignal | undefined;
  resolve: (value: QueryRunResponseDto) => void;
  reject: (reason: Error) => void;
};

function response(runId: string, draft: WorkbenchDraft): QueryRunResponseDto {
  return {
    run_id: runId,
    query: draft.query,
    presentation: draft.presentation,
    structure_title: draft.name,
    explore_url: `http://localhost/explore?from_run=${runId}`,
    result: {
      structure_title: draft.name,
      columns: [],
      rows: [],
      summary_rows: [],
      metadata: {
        as_of_month: "2026-11",
        time_context: {},
        observation_scopes: [],
        org_scope_summary: { kind: "all" },
        suppressed_count: 0,
        duration_ms: 1,
        snapshot_fingerprint: "snap",
        buckets: [],
      },
    },
  } as unknown as QueryRunResponseDto;
}

const LATEST: TimeSpec = { kind: "latest_month" };
const QUARTER: TimeSpec = { kind: "trailing", count: 3, unit: "month", grain: "month" };
const HALF: TimeSpec = { kind: "trailing", count: 6, unit: "month", grain: "month" };

describe("useWorkbenchActions", () => {
  const calls: Call[] = [];
  const queryFnPath = resolve(import.meta.dir, "../../functions/query.ts");
  const reportsFnPath = resolve(import.meta.dir, "../../functions/reports.ts");
  let originalQueryExports: Record<string, unknown>;
  let originalReportsExports: Record<string, unknown>;
  let teardownDom: () => Promise<void>;
  let rtl: typeof import("@testing-library/react/pure");
  let actionsMod: typeof import("./use_workbench_actions");
  let toastMod: typeof import("#/ui/primitives/toast");

  const record =
    (fn: Call["fn"]) =>
    ({ data, signal }: { data: Record<string, unknown>; signal?: AbortSignal }) =>
      new Promise<QueryRunResponseDto>((resolvePromise, rejectPromise) => {
        calls.push({ fn, data, signal, resolve: resolvePromise, reject: rejectPromise });
      });

  beforeAll(async () => {
    originalQueryExports = { ...(await import(queryFnPath)) };
    originalReportsExports = { ...(await import(reportsFnPath)) };
    mock.module(queryFnPath, () => ({ ...originalQueryExports, runQueryFn: record("query") }));
    mock.module(reportsFnPath, () => ({
      ...originalReportsExports,
      runReportFn: record("report"),
    }));
    teardownDom = installHappyDom();
    rtl = await import("@testing-library/react/pure");
    actionsMod = await import("./use_workbench_actions");
    toastMod = await import("#/ui/primitives/toast");
  });

  afterEach(() => {
    rtl.cleanup();
    calls.length = 0;
  });

  afterAll(async () => {
    mock.module(queryFnPath, () => originalQueryExports);
    mock.module(reportsFnPath, () => originalReportsExports);
    await teardownDom();
  });

  function renderActions(initialDraft: WorkbenchDraft, initialReport?: ReportDto) {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const router = { options: {} } as AnyRouter;
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <RouterContextProvider router={router}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </RouterContextProvider>
    );
    return rtl.renderHook(
      () => {
        const [draft, setDraft] = React.useState(initialDraft);
        const actions = actionsMod.useWorkbenchActions({
          catalog: CATALOG,
          principal: PRINCIPAL,
          draft,
          baseline: initialDraft,
          report: initialReport,
          initialDraft,
          initialReport,
          canEdit: true,
          runnable: true,
          diagnostics: [],
          bypassBlockerRef: { current: false },
          setDraft,
          setBaseline: () => {},
          setReport: () => {},
          setConflictActive: () => {},
          setSaveDialogMode: () => {},
        });
        const setTime = (time: TimeSpec) => setDraft((prev) => setDraftTime(prev, time));
        return { draft, setTime, ...actions };
      },
      { wrapper },
    );
  }

  async function nextCall(count: number): Promise<Call> {
    await rtl.waitFor(() => expect(calls).toHaveLength(count));
    const call = calls[count - 1];
    if (!call) throw new Error("missing call");
    return call;
  }

  test("returning to a failed query restores its error instead of the last result", async () => {
    const draft = setDraftTime(createEmptyDraft({ metric: "headcount", catalog: CATALOG }), LATEST);
    const { result } = renderActions(draft);

    const first = await nextCall(1);
    await rtl.act(async () => first.resolve(response("run_a", result.current.draft)));
    expect(result.current.run?.run_id).toBe("run_a");
    expect(result.current.stale).toBe(false);

    rtl.act(() => result.current.setTime(QUARTER));
    expect(result.current.stale).toBe(true);
    const failing = await nextCall(2);
    await rtl.act(async () => failing.reject(new Error("查询超时")));
    expect(result.current.runError).toBe("查询超时");
    expect(result.current.run).toBeUndefined();

    rtl.act(() => result.current.setTime(HALF));
    const pending = await nextCall(3);
    expect(result.current.runError).toBeNull();
    expect(result.current.run?.run_id).toBe("run_a");
    expect(result.current.stale).toBe(true);

    rtl.act(() => result.current.setTime(QUARTER));
    expect(pending.signal?.aborted).toBe(true);
    expect(result.current.runError).toBe("查询超时");
    expect(result.current.run).toBeUndefined();
    expect(result.current.isRunning).toBe(false);
    await new Promise((done) => setTimeout(done, 400));
    expect(calls).toHaveLength(3);

    const sessions = new Set(calls.map((call) => call.data.workbench_session_id));
    expect(sessions.size).toBe(1);
    expect(String([...sessions][0])).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("retrying a failed report run reruns the report", async () => {
    const report = {
      id: "report_1",
      name: "在职人数",
      query_ir: setDraftTime(createEmptyDraft({ metric: "headcount", catalog: CATALOG }), LATEST)
        .query,
      presentation: { type: "kpi" },
      visibility: "private",
      is_official: false,
      archived_at: null,
      revision: 1,
    } as unknown as ReportDto;
    const { result } = renderActions(draftFromReport(report), report);

    const first = await nextCall(1);
    expect(first.fn).toBe("report");
    await rtl.act(async () => first.reject(new Error("运行失败")));
    expect(result.current.runError).toBe("运行失败");

    rtl.act(() => result.current.handleRetryRun());
    const retried = await nextCall(2);
    expect(retried.fn).toBe("report");
    expect(retried.data.id).toBe("report_1");
  });

  test("discarding changes can be undone from the toast", async () => {
    const draft = setDraftTime(createEmptyDraft({ metric: "headcount", catalog: CATALOG }), LATEST);
    const { result } = renderActions(draft);
    await nextCall(1);
    rtl.act(() => result.current.setTime(QUARTER));
    const add = spyOn(toastMod.toastManager, "add");
    try {
      rtl.act(() => result.current.handleDiscard());
      expect(result.current.draft.query.time).toEqual(LATEST);
      const toast = add.mock.calls.at(-1)?.[0];
      expect(toast?.title).toBe("已放弃未保存改动");
      const undo = toast?.actionProps?.onClick as (() => void) | undefined;
      expect(typeof undo).toBe("function");
      await rtl.act(async () => undo?.());
      expect(result.current.draft.query.time).toEqual(QUARTER);
    } finally {
      add.mockRestore();
    }
  });

  test("unmounting aborts the request in flight", async () => {
    const draft = setDraftTime(createEmptyDraft({ metric: "headcount", catalog: CATALOG }), LATEST);
    const { unmount } = renderActions(draft);
    const pending = await nextCall(1);
    unmount();
    expect(pending.signal?.aborted).toBe(true);
  });
});
