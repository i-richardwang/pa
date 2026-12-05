import type { RecordsPage } from "@pa/semantic";
import {
  ArrowLeft,
  ArrowUpDown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleAlertIcon,
  Download,
  Maximize2,
  Minimize2,
  Search,
  X,
} from "lucide-react";
import { type CSSProperties, useMemo, useState } from "react";
import { extractErrorMessage, type RecordSort } from "../result_delivery.ts";
import { WidgetActionButton, WidgetLoadingMark } from "./primitives.tsx";

export type RecordCardProps = {
  payload: RecordsPage | null;
  status: string;
  error?: string | null;
  loading: boolean;
  fullscreen: boolean;
  canFullscreen: boolean;
  safeAreaStyle?: CSSProperties;
  canRemoteQuery: boolean;
  search: string;
  sort?: RecordSort;
  contextLabel?: string;
  onSearchChange: (value: string) => void;
  onSortChange: (sort: RecordSort | undefined) => void;
  onPage: (offset: number) => Promise<void> | void;
  onFullscreen?: () => Promise<void>;
  onExitFullscreen?: () => Promise<void>;
  onExport?: () => Promise<void>;
  exportLabel?: string;
  onBack?: () => void;
};

type KeyedRow = {
  key: string;
  row: RecordsPage["rows"][number];
};

function formatRecordCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

function nextSort(current: RecordSort | undefined, member: string): RecordSort | undefined {
  if (current?.member !== member) return { member, direction: "asc" };
  if (current.direction === "asc") return { member, direction: "desc" };
  return undefined;
}

function attachRowKeys(
  rows: RecordsPage["rows"],
  fields: RecordsPage["fields"],
  offset: number,
): KeyedRow[] {
  const counts = new Map<string, number>();
  return rows.map((row) => {
    const fingerprint = fields.map((field) => String(row[field.member] ?? "")).join("\u001f");
    const seen = counts.get(fingerprint) ?? 0;
    counts.set(fingerprint, seen + 1);
    return { key: `${offset}:${fingerprint}:${seen}`, row };
  });
}

function filterAndSortRows(
  rows: RecordsPage["rows"],
  fields: RecordsPage["fields"],
  search: string,
  sort: RecordSort | undefined,
): RecordsPage["rows"] {
  const query = search.trim().toLowerCase();
  const filtered = query
    ? rows.filter((row) =>
        fields.some((field) =>
          String(row[field.member] ?? "")
            .toLowerCase()
            .includes(query),
        ),
      )
    : rows;
  if (!sort) return filtered;
  const factor = sort.direction === "asc" ? 1 : -1;
  return [...filtered].sort((left, right) => {
    const a = left[sort.member];
    const b = right[sort.member];
    if (a === b) return 0;
    if (a === null || a === undefined) return 1;
    if (b === null || b === undefined) return -1;
    if (typeof a === "number" && typeof b === "number") return (a - b) * factor;
    return String(a).localeCompare(String(b), undefined, { numeric: true }) * factor;
  });
}

// 对应 MCP 资源声明了 prefersBorder: false，卡片外框由本组件自行绘制
export function RecordCard({
  payload,
  status,
  error,
  loading,
  fullscreen,
  canFullscreen,
  safeAreaStyle,
  canRemoteQuery,
  search,
  sort,
  contextLabel,
  onSearchChange,
  onSortChange,
  onPage,
  onFullscreen,
  onExitFullscreen,
  onExport,
  exportLabel = "导出结果 CSV",
  onBack,
}: RecordCardProps) {
  const frame = fullscreen ? "mx-auto w-full max-w-7xl" : "";
  const [pendingAction, setPendingAction] = useState<"export" | "fullscreen" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const pageKey = payload
    ? `${payload.record_set_id}:${payload.offset}:${payload.limit}:${payload.data_as_of}:${payload.rows.length}:${payload.total_matched}`
    : "";
  const [detailState, setDetailState] = useState<{
    pageKey: string;
    rowKey: string;
    row: RecordsPage["rows"][number];
  } | null>(null);
  const activeDetail = detailState?.pageKey === pageKey ? detailState : null;

  const visibleRows = useMemo(() => {
    if (!payload) return [];
    const list = canRemoteQuery
      ? payload.rows
      : filterAndSortRows(payload.rows, payload.fields, search, sort);
    return attachRowKeys(list, payload.fields, payload.offset);
  }, [payload, canRemoteQuery, search, sort]);

  const runAction = async (kind: "export" | "fullscreen", fn: () => Promise<void>) => {
    setPendingAction(kind);
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      setActionError(extractErrorMessage(err, "当前环境无法完成此操作。"));
    } finally {
      setPendingAction(null);
    }
  };

  if (!payload) {
    return (
      <div className={frame} style={safeAreaStyle}>
        <div className="overflow-hidden rounded-md border border-pa-line bg-pa-bg">
          {onBack ? (
            <header className="flex flex-wrap items-center justify-between gap-2 border-pa-line border-b px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <WidgetActionButton onClick={onBack}>
                  <ArrowLeft />
                  返回分析结果
                </WidgetActionButton>
                {contextLabel ? (
                  <span className="truncate text-pa-muted text-xs">{contextLabel}</span>
                ) : null}
              </div>
            </header>
          ) : null}
          <div className="flex h-44 items-center justify-center px-4">
            {loading ? (
              <WidgetLoadingMark label={status || "正在加载构成记录…"} />
            ) : error ? (
              <div
                role="alert"
                className="flex max-w-md items-start gap-2 rounded-lg border border-pa-line bg-pa-wash px-3 py-2.5 text-sm"
              >
                <CircleAlertIcon
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-pa-danger-fg"
                />
                <p className="min-w-0 text-pa-fg-soft">{error}</p>
              </div>
            ) : (
              <p className="text-center text-pa-muted text-sm">{status || "等待构成记录…"}</p>
            )}
          </div>
        </div>
      </div>
    );
  }

  const first = visibleRows.length ? payload.offset + 1 : 0;
  const last = payload.offset + visibleRows.length;
  const previous = Math.max(0, payload.offset - payload.limit);
  const currentPage = Math.floor(payload.offset / payload.limit) + 1;
  const totalPages = Math.max(1, Math.ceil(payload.total_matched / payload.limit));

  return (
    <div className={frame} style={safeAreaStyle}>
      <div className="overflow-hidden rounded-md border border-pa-line bg-pa-bg">
        <header className="flex flex-wrap items-start justify-between gap-3 border-pa-line border-b px-4 py-3">
          <div className="min-w-0 flex-1">
            {onBack ? (
              <div className="mb-2">
                <WidgetActionButton onClick={onBack}>
                  <ArrowLeft />
                  返回分析结果
                </WidgetActionButton>
              </div>
            ) : null}
            <div className="flex flex-wrap items-baseline gap-2">
              <h2 className="font-medium text-base text-pa-fg">{payload.title}</h2>
              <span className="text-pa-muted text-xs">{payload.period_label}</span>
              {contextLabel ? (
                <span className="text-pa-muted text-xs">· {contextLabel}</span>
              ) : null}
            </div>
            <p className="mt-1 text-pa-muted text-xs">
              {payload.description ? `${payload.description} · ` : ""}共 {payload.total_matched} 条
              · 数据截至 {payload.data_as_of}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {onExport ? (
              <WidgetActionButton
                disabled={pendingAction === "export"}
                onClick={() => void runAction("export", onExport)}
              >
                <Download />
                {exportLabel}
              </WidgetActionButton>
            ) : null}
            {fullscreen && onExitFullscreen ? (
              <WidgetActionButton
                disabled={pendingAction === "fullscreen"}
                onClick={() => void runAction("fullscreen", onExitFullscreen)}
              >
                <Minimize2 />
                退出全屏
              </WidgetActionButton>
            ) : canFullscreen && !fullscreen && onFullscreen ? (
              <WidgetActionButton
                disabled={pendingAction === "fullscreen"}
                onClick={() => void runAction("fullscreen", onFullscreen)}
              >
                <Maximize2 />
                全屏
              </WidgetActionButton>
            ) : null}
          </div>
        </header>

        {actionError ? (
          <div
            role="alert"
            className="border-pa-line-subtle border-b bg-pa-wash px-4 py-2 text-pa-danger-fg text-xs"
          >
            {actionError}
          </div>
        ) : null}

        {payload.data_changed ? (
          <div
            role="status"
            data-slot="data-changed-notice"
            className="border-pa-line-subtle border-b bg-pa-surface px-4 py-2 text-pa-warning-fg text-xs"
          >
            数据版本已更新，当前结果基于最新快照（截至 {payload.data_as_of}
            {payload.expected_as_of ? `，原查询为 ${payload.expected_as_of}` : ""}）。
          </div>
        ) : null}

        {payload.truncated ? (
          <div
            role="status"
            data-slot="truncated-notice"
            className="border-pa-line-subtle border-b bg-pa-surface px-4 py-2 text-pa-muted text-xs"
          >
            构成记录超出浏览上限，仅展示部分结果，请缩小筛选或搜索范围。
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-pa-line-subtle border-b px-4 py-2">
          <div className="flex min-w-44 max-w-xs flex-1 items-center rounded-md border border-pa-line-strong bg-pa-bg px-2 py-1 pa-focus-within">
            <Search aria-hidden="true" className="mr-1.5 size-3.5 shrink-0 text-pa-faint" />
            <input
              type="search"
              aria-label="搜索记录"
              placeholder="搜索记录…"
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              className="w-full bg-transparent text-pa-fg text-xs placeholder:text-pa-placeholder focus:outline-none"
            />
            {search ? (
              <button
                type="button"
                aria-label="清除搜索"
                onClick={() => onSearchChange("")}
                className="ml-1 cursor-pointer rounded-sm p-0.5 text-pa-faint hover:text-pa-fg pa-focus"
              >
                <X aria-hidden="true" className="size-3" />
              </button>
            ) : null}
          </div>
          {loading ? (
            <div className="flex items-center gap-1.5 text-pa-muted text-xs" role="status">
              <WidgetLoadingMark size="small" decorative className="w-auto" />
              <span>正在更新…</span>
            </div>
          ) : null}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                {payload.fields.map((field) => {
                  const active = sort?.member === field.member;
                  return (
                    <th
                      className="whitespace-nowrap bg-pa-bg p-2 text-left align-middle font-normal text-pa-faint"
                      key={field.member}
                    >
                      <button
                        type="button"
                        onClick={() => onSortChange(nextSort(sort, field.member))}
                        className={`inline-flex cursor-pointer items-center gap-1 rounded-sm px-1 py-0.5 font-normal hover:bg-pa-surface hover:text-pa-fg pa-focus ${
                          active ? "text-pa-fg" : "text-pa-faint"
                        }`}
                      >
                        <span>{field.title}</span>
                        {active ? (
                          sort.direction === "asc" ? (
                            <ChevronUp aria-hidden="true" className="size-3 shrink-0" />
                          ) : (
                            <ChevronDown aria-hidden="true" className="size-3 shrink-0" />
                          )
                        ) : (
                          <ArrowUpDown aria-hidden="true" className="size-3 shrink-0 opacity-50" />
                        )}
                      </button>
                    </th>
                  );
                })}
                <th className="whitespace-nowrap bg-pa-bg p-2 text-left align-middle font-normal text-pa-faint">
                  详情
                </th>
              </tr>
            </thead>
            <tbody className={loading ? "opacity-60 transition-opacity" : undefined}>
              {visibleRows.map(({ key, row }) => {
                const selected = activeDetail?.rowKey === key;
                return (
                  <tr
                    className={`border-pa-line border-t hover:bg-pa-wash ${
                      selected ? "bg-pa-wash" : ""
                    }`}
                    key={key}
                  >
                    {payload.fields.map((field) => (
                      <td className="whitespace-nowrap px-2 py-3 text-pa-fg" key={field.member}>
                        {formatRecordCell(row[field.member])}
                      </td>
                    ))}
                    <td className="whitespace-nowrap px-2 py-3 text-pa-fg">
                      <button
                        type="button"
                        onClick={() =>
                          setDetailState(selected ? null : { pageKey, rowKey: key, row })
                        }
                        className="cursor-pointer rounded-sm px-1.5 py-0.5 text-pa-accent text-xs hover:bg-pa-surface pa-focus"
                      >
                        {selected ? "收起" : "查看"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!visibleRows.length ? (
            <div className="px-4 py-12 text-center text-pa-muted">当前条件下没有构成记录。</div>
          ) : null}
        </div>

        {activeDetail ? (
          <aside
            aria-label="记录详情"
            data-slot="record-detail"
            className="border-pa-line border-t bg-pa-surface px-4 py-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-medium text-pa-fg text-sm">记录详情</h3>
              <WidgetActionButton onClick={() => setDetailState(null)}>收起</WidgetActionButton>
            </div>
            <dl className="mt-2.5 grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
              {payload.fields.map((field) => (
                <div key={field.member} className="min-w-0">
                  <dt className="text-pa-muted text-xs">{field.title}</dt>
                  <dd className="mt-0.5 break-words text-pa-fg text-sm">
                    {formatRecordCell(activeDetail.row[field.member])}
                  </dd>
                </div>
              ))}
            </dl>
          </aside>
        ) : null}

        <footer className="flex flex-wrap items-center justify-between gap-3 border-pa-line border-t px-3 py-2 text-pa-muted text-xs">
          <div className="min-w-0">
            {!canRemoteQuery && search.trim()
              ? `本页匹配 ${visibleRows.length} / ${payload.rows.length} 条（总计 ${payload.total_matched} 条）`
              : first
                ? `显示第 ${first}–${last} 条 / 共 ${payload.total_matched} 条`
                : "0 条记录"}
            {payload.truncated ? " · 已达到浏览上限，请缩小筛选范围" : ""}
            {!canRemoteQuery && payload.has_more ? " · 缺少翻页上下文，仅展示当前页" : ""}
            {error ? (
              <span role="alert" className="ml-2 text-pa-danger-fg">
                {error}
              </span>
            ) : status && !loading ? (
              ` · ${status}`
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <span className="tabular-nums">
              第 {currentPage} / {totalPages} 页
            </span>
            <WidgetActionButton
              disabled={loading || !canRemoteQuery || payload.offset === 0}
              onClick={() => void onPage(previous)}
            >
              <ChevronLeft />
              上一页
            </WidgetActionButton>
            <WidgetActionButton
              disabled={loading || !canRemoteQuery || !payload.has_more}
              onClick={() => void onPage(payload.offset + payload.limit)}
            >
              下一页
              <ChevronRight />
            </WidgetActionButton>
          </div>
        </footer>
      </div>
    </div>
  );
}
