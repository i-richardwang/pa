import { useState, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { GridLayout, useContainerWidth, type Layout } from "react-grid-layout";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { GripVertical, Download, ArrowUpRight, X, Plus } from "lucide-react";
import { ViewRenderer, type DrillCell } from "@pa/result-view";
import {
  api,
  ApiError,
  canEdit,
  useResource,
  downloadCsv,
  type Board,
  type Catalog,
  type Principal,
  type Report,
  type Run,
  type Tile,
} from "./api.ts";
import { TimeBar } from "./time_bar.tsx";
import { DrillDialog } from "./records.tsx";
import { ErrorText, Visibility } from "./ui.tsx";
import "react-grid-layout/css/styles.css";
type Filters = Board["default_filters"];
type ReportTile = Extract<Tile, { type: "report" }>;
function ReportContent({
  tile,
  board,
  filters,
  persisted,
}: {
  tile: ReportTile;
  board: Board;
  filters: Filters;
  persisted: boolean;
}) {
  const [cell, setCell] = useState<DrillCell>(),
    [error, setError] = useState<unknown>();
  const source = persisted
    ? `/api/boards/${board.id}/tiles/${tile.report_id}/run`
    : `/api/reports/${tile.report_id}/run`;
  const body = {
    time_override: filters.time ?? null,
    org_filter:
      filters.org_filter_enabled &&
      (filters.organizations?.length || filters.department_ids?.length)
        ? { organizations: filters.organizations, department_ids: filters.department_ids }
        : null,
  };
  const unavailable = "available" in tile && !tile.available;
  const run = useQuery({
    queryKey: ["tile", source, board.revision, body],
    queryFn: ({ signal }) => api<Run>(source, body, "POST", signal),
    enabled: !unavailable && !board.archived_at,
    staleTime: Infinity,
    gcTime: 0,
  });
  if (unavailable || (run.error instanceof ApiError && [403, 404].includes(run.error.status)))
    return <p className="muted">此报告已不可用或超出可见范围。</p>;
  return (
    <>
      <header>
        <strong>{"name" in tile ? tile.name : "报告"}</strong>
        {run.data?.time_override_status === "partial" && (
          <small title="具有独立时间的指标沿用原期间">部分指标沿用报告时间</small>
        )}
        <span className="iconbar">
          <button
            type="button"
            aria-label="导出 CSV"
            disabled={!run.data}
            onClick={() => run.data && downloadCsv(run.data.run_id).catch(setError)}
          >
            <Download size={14} />
          </button>
          <a aria-label="打开报告" href={`/reports/${tile.report_id}`}>
            <ArrowUpRight size={16} />
          </a>
        </span>
      </header>
      <ErrorText error={error ?? run.error} />
      <div className="tilebody">
        {run.data ? (
          <ViewRenderer
            result={run.data.result}
            presentation={run.data.presentation}
            scene="tile"
            onDrilldown={setCell}
          />
        ) : (
          run.isLoading && "正在加载…"
        )}
      </div>
      {cell && run.data && (
        <DrillDialog
          source={{ ...cell, run_id: run.data.run_id }}
          onClose={() => setCell(undefined)}
        />
      )}
    </>
  );
}
function OrgPicker({
  filters,
  setFilters,
}: {
  filters: Filters;
  setFilters: (f: Filters) => void;
}) {
  const data = useResource<Catalog["org_directory"]>("/api/catalog/org-directory");
  const choices = new Set([
    ...(filters.organizations ?? []).map((id) => `org:${id}`),
    ...(filters.department_ids ?? []).map((id) => `dept:${id}`),
  ]);
  const toggle = (key: string) => {
    if (choices.has(key)) choices.delete(key);
    else choices.add(key);
    setFilters({
      ...filters,
      organizations: [...choices].filter((k) => k.startsWith("org:")).map((k) => k.slice(4)),
      department_ids: [...choices].filter((k) => k.startsWith("dept:")).map((k) => k.slice(5)),
    });
  };
  return (
    <details className="orgpicker">
      <summary>组织范围 · {choices.size ? `${choices.size} 项` : "全部可见"}</summary>
      <div className="orglist">
        <button
          type="button"
          onClick={() => setFilters({ ...filters, organizations: [], department_ids: [] })}
        >
          清除选择
        </button>
        <ErrorText error={data.error} />
        {data.data?.organizations.map((org) => (
          <div key={org}>
            <label className="check">
              <input
                type="checkbox"
                checked={choices.has(`org:${org}`)}
                onChange={() => toggle(`org:${org}`)}
              />
              {org}
            </label>
            {data.data.departments
              .filter((d) => d.organization === org)
              .sort((a, b) =>
                String(a.department_id_path).localeCompare(String(b.department_id_path)),
              )
              .map((d) => (
                <label
                  className="check"
                  key={String(d.department_id_path) + String(d.department_id)}
                  style={{
                    paddingInlineStart:
                      Math.min(5, String(d.department_id_path).split("/").filter(Boolean).length) *
                      12,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={choices.has(`dept:${d.department_id}`)}
                    onChange={() => toggle(`dept:${d.department_id}`)}
                  />
                  {String(d.department_name ?? d.department_id)}
                </label>
              ))}
          </div>
        ))}
      </div>
    </details>
  );
}
const normalize = (b: Board): Board => ({
  ...b,
  tiles: b.tiles.map((t) => ({ ...t, id: t.id ?? crypto.randomUUID() })),
});
export function BoardPage({ id, principal }: { id: string; principal: Principal }) {
  const board = useResource<Board>(`/api/boards/${id}`),
    cat = useResource<Catalog>("/api/catalog");
  return board.data && cat.data ? (
    <BoardEditor initial={board.data} principal={principal} anchor={cat.data.as_of_month} />
  ) : (
    <main className="page">
      <ErrorText error={board.error ?? cat.error} />
    </main>
  );
}
function BoardEditor({
  initial,
  principal,
  anchor,
}: {
  initial: Board;
  principal: Principal;
  anchor: string;
}) {
  const [saved, setSaved] = useState(() => normalize(initial)),
    [draft, setDraft] = useState(saved),
    [filters, setFilters] = useState(saved.default_filters),
    [edit, setEdit] = useState(false),
    [error, setError] = useState<unknown>(),
    [busy, setBusy] = useState(false);
  const { width, containerRef, mounted } = useContainerWidth(),
    cache = useQueryClient(),
    reports = useResource<Report[]>("/api/reports", edit),
    url = `/api/boards/${saved.id}`;
  const layout = useMemo(
    () => draft.tiles.map((t) => ({ i: t.id!, x: t.x, y: t.y, w: t.w, h: t.h })),
    [draft.tiles],
  );
  function positions(l: Layout) {
    setDraft((b) => ({
      ...b,
      tiles: b.tiles.map((t) => {
        const pos = l.find((p) => p.i === t.id);
        return pos ? { ...t, x: pos.x, y: pos.y, w: pos.w, h: pos.h } : t;
      }),
    }));
  }
  async function accept(b: Board) {
    const next = normalize(b);
    setSaved(next);
    setDraft(next);
    setFilters(next.default_filters);
    setEdit(false);
    cache.setQueryData([url], next);
    await cache.invalidateQueries({
      predicate: (q) =>
        typeof q.queryKey[0] === "string" && /^\/api\/boards(\?|$)/.test(q.queryKey[0]),
    });
  }
  async function action(fn: () => Promise<Board>) {
    setBusy(true);
    setError(undefined);
    try {
      await accept(await fn());
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  const save = () =>
    action(() =>
      api(
        url,
        {
          name: draft.name,
          visibility: draft.visibility,
          ...(principal.role === "admin" && { is_official: draft.is_official }),
          if_revision: saved.revision,
          default_filters: filters,
          tiles: draft.tiles.map((t) => ({
            id: t.id,
            x: t.x,
            y: t.y,
            w: t.w,
            h: t.h,
            ...(t.type === "text"
              ? { type: t.type, text: t.text }
              : { type: t.type, report_id: t.report_id }),
          })),
        },
        "PATCH",
      ),
    );
  function add(report?: Report) {
    const pos = {
      id: crypto.randomUUID(),
      x: 0,
      y: Math.max(0, ...draft.tiles.map((t) => t.y + t.h)),
      w: 6,
      h: 4,
    };
    const tile: Tile = report
      ? {
          ...pos,
          type: "report",
          report_id: report.id,
          available: true,
          name: report.name,
          presentation_type: report.presentation.type,
        }
      : { ...pos, type: "text", text: "" };
    setDraft({ ...draft, tiles: [...draft.tiles, tile] });
  }
  return (
    <main className="page board">
      <div className="crumb">
        <a href="/boards">看板</a> / {saved.name}
      </div>
      <header className="pagehead">
        {edit ? (
          <input
            aria-label="看板名称"
            className="titleinput"
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        ) : (
          <h1>{saved.name}</h1>
        )}
        <div className="actions">
          {edit ? (
            <>
              <Visibility
                value={draft.visibility}
                onChange={(visibility) => setDraft({ ...draft, visibility })}
              />
              {principal.role === "admin" && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={draft.is_official}
                    onChange={(e) => setDraft({ ...draft, is_official: e.target.checked })}
                  />
                  官方推荐
                </label>
              )}
              <button
                type="button"
                onClick={() => {
                  setEdit(false);
                  setDraft(saved);
                  setFilters(saved.default_filters);
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy || !draft.name.trim()}
                onClick={save}
              >
                保存看板
              </button>
            </>
          ) : (
            canEdit(saved, principal) && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    action(() => api(url + (saved.archived_at ? "/restore" : "/archive"), {}))
                  }
                >
                  {saved.archived_at ? "恢复看板" : "归档"}
                </button>
                {!saved.archived_at && (
                  <button type="button" className="primary" onClick={() => setEdit(true)}>
                    编辑看板
                  </button>
                )}
              </>
            )
          )}
        </div>
      </header>
      <ErrorText error={error} />
      {error instanceof ApiError && error.status === 409 && (
        <button type="button" onClick={() => action(() => api(url))}>
          重新载入最新版本
        </button>
      )}
      <section className="globalfilters">
        <label className="check">
          <input
            type="checkbox"
            checked={!!filters.time}
            onChange={(e) =>
              setFilters({
                ...filters,
                time: e.target.checked ? { kind: "month", month: anchor } : null,
              })
            }
          />
          {filters.time ? "全局时间" : "保持报告默认"}
        </label>
        {filters.time && (
          <TimeBar
            value={filters.time}
            onChange={(time) => setFilters({ ...filters, time })}
            anchor={anchor}
          />
        )}
        {edit && (
          <label className="check">
            <input
              type="checkbox"
              checked={!!filters.org_filter_enabled}
              onChange={(e) => setFilters({ ...filters, org_filter_enabled: e.target.checked })}
            />
            启用组织筛选
          </label>
        )}
        {filters.org_filter_enabled && <OrgPicker filters={filters} setFilters={setFilters} />}
      </section>
      {edit && (
        <div className="actions">
          <button type="button" onClick={() => add()}>
            <Plus size={14} />
            文本卡片
          </button>
          <select
            aria-label="添加报告卡片"
            value=""
            onChange={(e) => {
              const r = reports.data?.find((r) => r.id === e.target.value);
              if (r) add(r);
            }}
          >
            <option value="">＋ 添加报告</option>
            {reports.data
              ?.filter((r) => r.visibility === "shared" || r.owner_id === principal.userId)
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
          </select>
        </div>
      )}
      <div ref={containerRef}>
        {mounted && (
          <GridLayout
            width={width}
            layout={layout}
            gridConfig={{ cols: 12, rowHeight: 64, margin: [14, 14], containerPadding: [0, 14] }}
            dragConfig={{ enabled: edit, handle: ".tilegrip" }}
            resizeConfig={{ enabled: edit }}
            onDragStop={positions}
            onResizeStop={positions}
          >
            {draft.tiles.map((t) => (
              <div key={t.id} className={`tile ${t.type} ${edit ? "editing" : ""}`}>
                {edit && (
                  <div className="tiletools">
                    <span className="tilegrip">
                      <GripVertical size={16} />
                      移动
                    </span>
                    <button
                      type="button"
                      aria-label="删除卡片"
                      onClick={() =>
                        setDraft({ ...draft, tiles: draft.tiles.filter((i) => i.id !== t.id) })
                      }
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}
                {t.type === "text" ? (
                  edit ? (
                    <textarea
                      aria-label="Markdown 文本"
                      value={t.text}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          tiles: draft.tiles.map((i) =>
                            i.id === t.id ? { ...t, text: e.target.value } : i,
                          ),
                        })
                      }
                    />
                  ) : (
                    <article className="markdown">
                      <Markdown remarkPlugins={[remarkGfm]}>{t.text}</Markdown>
                    </article>
                  )
                ) : (
                  <ReportContent
                    tile={t}
                    board={saved}
                    filters={filters}
                    persisted={saved.tiles.some(
                      (i) => i.type === "report" && i.report_id === t.report_id,
                    )}
                  />
                )}
              </div>
            ))}
          </GridLayout>
        )}
      </div>
      {!draft.tiles.length && <div className="empty">看板暂无卡片</div>}
    </main>
  );
}
