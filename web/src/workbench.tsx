import { useState, useMemo, useRef } from "react";
import { flushSync } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Play, Download, History, Plus, Clock, SlidersHorizontal } from "lucide-react";
import { ViewRenderer, type DrillCell, type Presentation } from "@pa/result-view";
import { validateQueryFeasibility, type SemanticQuery } from "@pa/semantic";
import {
  api,
  ApiError,
  navigate,
  useUnsavedGuard,
  canEdit,
  useResource,
  downloadCsv,
  type Board,
  type Catalog,
  type Report,
  type Run,
  type Principal,
} from "./api.ts";
import { ErrorText, Modal, Visibility } from "./ui.tsx";
import { TimeBar, wavesFor } from "./time_bar.tsx";
import { DataPanel, feasibilityCatalog } from "./data_panel.tsx";
import { StylePanel } from "./style_panel.tsx";
import { DrillDialog } from "./records.tsx";
type Draft = {
  name: string;
  query: SemanticQuery;
  presentation: Presentation;
  visibility: "private" | "shared";
  is_official: boolean;
};
const fromReport = (r: Report): Draft => ({
  name: r.name,
  query: r.query_ir,
  presentation: r.presentation,
  visibility: r.visibility,
  is_official: r.is_official,
});
type OrgFilter = Omit<NonNullable<Principal["orgFilter"]>, "kind">;
type Initial = { orgFilter?: OrgFilter; draft: Draft; report?: Report; run?: Run; error?: unknown };
async function initialize(
  id: string | undefined,
  from: string | null,
  metric: string | null,
  signal: AbortSignal,
): Promise<Initial> {
  const draft: Draft = {
    name: "未命名探索",
    query: { time: { kind: "latest_month" }, columns: [] },
    presentation: { type: "table" },
    visibility: "private",
    is_official: false,
  };
  if (id) {
    const r = await api<Report>(`/api/reports/${id}`, undefined, "GET", signal);
    const state = { report: r, draft: fromReport(r) };
    if (r.archived_at) return state;
    try {
      return { ...state, run: await api<Run>(`/api/reports/${id}/run`, {}, "POST", signal) };
    } catch (error) {
      return { ...state, error };
    }
  }
  if (from) {
    const r = await api<
      Pick<Run, "query" | "presentation"> & { metadata: { org_filter?: OrgFilter } }
    >(`/api/query/runs/${encodeURIComponent(from)}`, undefined, "GET", signal);
    Object.assign(draft, { query: r.query, presentation: r.presentation });
    return {
      draft,
      orgFilter: r.metadata.org_filter,
      run: await api(`/api/query/runs/${encodeURIComponent(from)}/replay`, {}, "POST", signal),
    };
  }
  if (metric) {
    draft.query.columns = [{ kind: "metric", key: metric, metric }];
    try {
      return {
        draft,
        run: await api(
          "/api/query/run",
          { query: draft.query, presentation: draft.presentation },
          "POST",
          signal,
        ),
      };
    } catch (error) {
      return { draft, error };
    }
  }
  return { draft };
}
export function Workbench({ id, principal }: { id?: string; principal: Principal }) {
  const catalog = useResource<Catalog>("/api/catalog"),
    params = new URLSearchParams(location.search),
    from = params.get("from_run"),
    metric = params.get("metric");
  const init = useQuery({
    queryKey: ["workbench", id, from, metric],
    queryFn: ({ signal }) => initialize(id, from, metric, signal),
    staleTime: 0,
    gcTime: 0,
    refetchOnReconnect: false,
  });
  if (init.error || catalog.error) return <ErrorText error={init.error ?? catalog.error} />;
  return catalog.data && init.data ? (
    <Editor catalog={catalog.data} initial={init.data} principal={principal} />
  ) : (
    <p className="page">正在打开探索…</p>
  );
}
function Editor({
  catalog,
  initial,
  principal,
}: {
  catalog: Catalog;
  initial: Initial;
  principal: Principal;
}) {
  const [draft, setDraft] = useState(initial.draft),
    [baseline, setBaseline] = useState(initial.draft),
    [report, setReport] = useState(initial.report),
    [run, setRun] = useState(initial.run),
    [orgFilter, setOrgFilter] = useState(initial.orgFilter),
    [runOrgFilter, setRunOrgFilter] = useState(initial.orgFilter),
    [boardError, setBoardError] = useState<unknown>(),
    [tab, setTab] = useState("data"),
    [modal, setModal] = useState(""),
    [cell, setCell] = useState<DrillCell>(),
    [error, setError] = useState<unknown>(initial.error),
    [toast, setToast] = useState(""),
    [busy, setBusy] = useState(false);
  const client = useQueryClient(),
    t = report ? `/api/reports/${report.id}` : "/api/reports",
    dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  useUnsavedGuard(dirty);
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const query = draft.query,
    view = draft.presentation,
    editable = report ? canEdit(report, principal) : principal.role !== "viewer";
  const catalogMap = useMemo(() => feasibilityCatalog(catalog), [catalog]);
  const diagnostics = useMemo(
    () => validateQueryFeasibility(catalogMap, query),
    [catalogMap, query],
  );
  const boards = useResource<Board[]>("/api/boards", modal === "board"),
    history = useResource<{ revision: number; name: string; created_at: string }[]>(
      `${t}/revisions`,
      modal === "history",
    );
  const edit = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setToast("");
  };
  const accept = (r: Report) => {
    setReport(r);
    const d = fromReport(r);
    setDraft(d);
    setBaseline(d);
  };
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    setToast("");
    try {
      await fn();
    } catch (e) {
      setError(e);
      if (e instanceof ApiError && e.status === 409) setModal("");
    } finally {
      setBusy(false);
    }
  }
  async function refreshRun(r: Report) {
    setRun(undefined);
    if (!r.archived_at) {
      setRun(await api<Run>(`/api/reports/${r.id}/run`, { org_filter: orgFilter }));
      setRunOrgFilter(orgFilter);
    }
  }
  function updateLists() {
    void client.invalidateQueries({
      predicate: (q) =>
        typeof q.queryKey[0] === "string" && /^\/api\/(boards|reports)(\?|$)/.test(q.queryKey[0]),
    });
  }
  async function save() {
    const { is_official, ...fields } = draft;
    const r = await api<Report>(
      t,
      {
        ...fields,
        ...(principal.role === "admin" && { is_official }),
        ...(report && { if_revision: report.revision }),
      },
      report ? "PATCH" : "POST",
    );
    const unchanged = JSON.stringify(latestDraft.current) === JSON.stringify(draft);
    flushSync(() => {
      setReport(r);
      const next = fromReport(r);
      setBaseline(next);
      if (unchanged) setDraft(next);
    });
    updateLists();
    if (!report && unchanged && !orgFilter) navigate(`/reports/${r.id}`, true);
    else setToast("报告已保存");
  }
  const measures = query.columns.filter((c) => c.kind !== "calc");
  const shared = measures.filter((c) => c.kind !== "metric" || !c.time);
  const waves = wavesFor(
    catalog,
    (shared.length ? shared : measures).map((c) => c.metric),
  );
  const stale =
    run &&
    (JSON.stringify(run.query) !== JSON.stringify(query) ||
      JSON.stringify(runOrgFilter) !== JSON.stringify(orgFilter));
  return (
    <main className="workpage">
      <header className="workhead">
        <div className="crumb">
          <a href="/reports">报告与探索</a> / {report ? "报告" : "新建探索"}
        </div>
        <div className="toolbar">
          <input
            aria-label="报告标题"
            className="titleinput"
            readOnly={!editable}
            value={draft.name}
            onChange={(e) => editable && edit({ name: e.target.value })}
          />
          <span className="muted">
            {dirty ? "有未保存更改" : report ? `v${report.revision}` : "草稿"}
          </span>
          {editable && (
            <>
              <Visibility
                value={draft.visibility}
                onChange={(visibility) => edit({ visibility })}
              />
              {principal.role === "admin" && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={draft.is_official}
                    onChange={(e) => edit({ is_official: e.target.checked })}
                  />
                  官方推荐
                </label>
              )}
              <button
                type="button"
                className="primary"
                disabled={
                  busy || !draft.name.trim() || !!diagnostics.length || (!!report && !dirty)
                }
                onClick={() => act(save)}
              >
                保存报告
              </button>
            </>
          )}
        </div>
        <div className="actions">
          <button
            type="button"
            disabled={!run || busy}
            onClick={() => run && act(() => downloadCsv(run.run_id))}
          >
            <Download size={14} />
            导出 CSV
          </button>
          {report && (
            <>
              {editable && (
                <button type="button" onClick={() => setModal("history")}>
                  <History size={14} />
                  版本历史
                </button>
              )}
              {principal.role !== "viewer" && !report.archived_at && (
                <button
                  type="button"
                  onClick={() => {
                    setBoardError(undefined);
                    setModal("board");
                  }}
                >
                  <Plus size={14} />
                  加入看板
                </button>
              )}
              {editable && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      const r = await api<Report>(
                        t + (report.archived_at ? "/unarchive" : "/archive"),
                        { if_revision: report.revision },
                      );
                      accept(r);
                      await refreshRun(r);
                      updateLists();
                    })
                  }
                >
                  {report.archived_at ? "取消归档" : "归档"}
                </button>
              )}
            </>
          )}
        </div>
      </header>
      {orgFilter && (
        <div className="actions">
          <button type="button" onClick={() => setOrgFilter(undefined)}>
            移除临时组织范围 ·{" "}
            {[...(orgFilter.organizations ?? []), ...(orgFilter.department_ids ?? [])].join("、")}
          </button>
          <small>保存报告时不会保存此临时组织范围。</small>
        </div>
      )}
      <ErrorText error={error} />
      {error instanceof ApiError && error.status === 409 && (
        <button
          type="button"
          onClick={() =>
            act(async () => {
              const r = await api<Report>(t);
              accept(r);
              await refreshRun(r);
              setModal("");
            })
          }
        >
          重新载入最新版本
        </button>
      )}
      {toast && (
        <p className="toast" role="status">
          {toast}
        </p>
      )}
      <div className="workgrid">
        <section className="stage">
          <div className="stagetitle">
            <h2>查询结果</h2>
            {run && (
              <small>
                {run.result.rows.length} 行 · {Math.round(run.result.metadata.duration_ms)} ms
              </small>
            )}
          </div>
          {stale && <p className="muted">条件已更改，运行后更新结果。</p>}
          {run ? (
            <ViewRenderer
              result={run.result}
              presentation={view}
              scene="page"
              onDrilldown={setCell}
            />
          ) : (
            <div className="empty">
              <SlidersHorizontal size={25} />
              <p>{report?.archived_at ? "此报告已归档" : "选择指标后运行查询"}</p>
            </div>
          )}
        </section>
        <aside className="inspector">
          <div className="tabs">
            {[
              ["data", "数据"],
              ["style", "样式"],
            ].map(([v, n]) => (
              <button type="button" key={v} aria-pressed={tab === v} onClick={() => setTab(v)}>
                {n}
              </button>
            ))}
          </div>
          {tab === "data" ? (
            <DataPanel catalog={catalog} query={query} onChange={(q) => edit({ query: q })} />
          ) : (
            <StylePanel
              view={view}
              setView={(presentation) => edit({ presentation })}
              result={run?.result}
            />
          )}
        </aside>
      </div>
      <footer className="timebar">
        <Clock size={16} />
        <TimeBar
          value={query.time}
          anchor={catalog.as_of_month}
          waves={waves}
          onChange={(time) => edit({ query: { ...query, time } })}
        />
        <button
          type="button"
          className="primary"
          title={diagnostics[0]?.message}
          disabled={busy || !!diagnostics.length}
          onClick={() =>
            act(async () => {
              setRun(
                await api<Run>("/api/query/run", {
                  query,
                  presentation: view,
                  org_filter: orgFilter,
                }),
              );
              setRunOrgFilter(orgFilter);
            })
          }
        >
          <Play size={14} />
          运行查询
        </button>
        {query.columns.length > 0 && diagnostics[0] && <small>{diagnostics[0].message}</small>}
      </footer>
      {cell && run && (
        <DrillDialog source={{ ...cell, run_id: run.run_id }} onClose={() => setCell(undefined)} />
      )}
      {modal === "history" && report && (
        <Modal title="版本历史" onClose={() => setModal("")}>
          <ErrorText error={history.error ?? error} />
          {history.data?.map((v) => (
            <div className="row" key={v.revision}>
              <span>
                v{v.revision} · {v.name} · {v.created_at}
              </span>
              <button
                type="button"
                disabled={busy || v.revision === report.revision}
                onClick={() =>
                  act(async () => {
                    const r = await api<Report>(`${t}/revisions/${v.revision}/restore`, {
                      if_revision: report.revision,
                    });
                    accept(r);
                    setModal("");
                    void history.refetch();
                    await refreshRun(r);
                    updateLists();
                    setToast("已恢复所选版本");
                  })
                }
              >
                恢复
              </button>
            </div>
          ))}
        </Modal>
      )}
      {modal === "board" && report && (
        <Modal title="加入看板" onClose={() => setModal("")}>
          <ErrorText error={boardError ?? boards.error} />
          {boards.data
            ?.filter((b) => canEdit(b, principal))
            .map((b) => (
              <button
                type="button"
                disabled={busy}
                key={b.id}
                onClick={() =>
                  act(async () => {
                    setBoardError(undefined);
                    try {
                      await api(`/api/boards/${b.id}/reports`, {
                        report_id: report.id,
                        if_revision: b.revision,
                      });
                    } catch (e) {
                      setBoardError(e);
                      if (e instanceof ApiError && e.status === 409) await boards.refetch();
                      return;
                    }
                    setModal("");
                    updateLists();
                    setToast(`已加入${b.name}`);
                  })
                }
              >
                {b.name}
              </button>
            ))}
        </Modal>
      )}
    </main>
  );
}
