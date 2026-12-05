import { useEffect, useState } from "react";
import type { DrillCell } from "@pa/result-view";
import type { RecordsPage } from "@pa/semantic";
import { api } from "./api.ts";
import { Modal, ErrorText, useDebounced } from "./ui.tsx";
export type RecordOptions = {
  search?: string;
  sort?: { member: string; direction: "asc" | "desc" };
  offset: number;
  limit: number;
};
type FetchRecords = (options: RecordOptions, signal: AbortSignal) => Promise<RecordsPage>;
export function Records({ initial, load }: { initial?: RecordsPage; load?: FetchRecords }) {
  const [search, setSearch] = useState(""),
    text = useDebounced(search);
  const [order, setOrder] = useState<RecordOptions["sort"]>(),
    [offset, setOffset] = useState(initial?.offset ?? 0),
    [detail, setDetail] = useState<RecordsPage["rows"][number]>(),
    [page, setPage] = useState(initial),
    [error, setError] = useState<unknown>(),
    [loading, setLoading] = useState(false);
  const limit = initial?.limit ?? 25;
  useEffect(() => {
    if (!load || (initial && !text && !order && offset === initial.offset)) {
      setPage(initial);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setPage(undefined);
    setDetail(undefined);
    setError(undefined);
    load({ search: text || undefined, sort: order, offset, limit }, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setPage(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [load, text, order, offset, limit, initial]);
  const rows = page?.rows ?? [],
    fields = page?.fields ?? initial?.fields ?? [];
  const local = load
    ? rows
    : rows
        .filter((r) =>
          Object.values(r).some((v) =>
            String(v ?? "")
              .toLowerCase()
              .includes(text.toLowerCase()),
          ),
        )
        .sort((a, b) =>
          order
            ? String(a[order.member] ?? "").localeCompare(
                String(b[order.member] ?? ""),
                undefined,
                { numeric: true },
              ) * (order.direction === "asc" ? 1 : -1)
            : 0,
        );
  return (
    <div className="records">
      <label>
        搜索记录
        <input
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setOffset(0);
          }}
        />
      </label>
      <ErrorText error={error} />
      {loading && <p role="status">正在读取记录…</p>}
      {page && (
        <p className="muted">
          {page.title} · {page.period_label} · 共 {page.total_matched} 条 · 数据截至{" "}
          {page.data_as_of}
        </p>
      )}
      <div className="rv-scroll">
        <table>
          <thead>
            <tr>
              {fields.map((f) => (
                <th key={f.member}>
                  <button
                    type="button"
                    onClick={() => {
                      setOrder({
                        member: f.member,
                        direction:
                          order?.member === f.member && order.direction === "asc" ? "desc" : "asc",
                      });
                      setOffset(0);
                    }}
                  >
                    {f.title}{" "}
                    {order?.member === f.member ? (order.direction === "asc" ? "↑" : "↓") : "↕"}
                  </button>
                </th>
              ))}
              <th>详情</th>
            </tr>
          </thead>
          <tbody>
            {local.map((r, i) => (
              <tr key={JSON.stringify([i, r])}>
                {fields.map((f) => (
                  <td key={f.member}>{String(r[f.member] ?? "—")}</td>
                ))}
                <td>
                  <button type="button" onClick={() => setDetail(r)}>
                    查看
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {load && page && (
        <div className="actions">
          <button
            type="button"
            disabled={!offset}
            onClick={() => setOffset(Math.max(0, offset - limit))}
          >
            上一页
          </button>
          <span>
            {Math.floor(offset / limit) + 1} / {Math.max(1, Math.ceil(page.total_matched / limit))}
          </span>
          <button type="button" disabled={!page.has_more} onClick={() => setOffset(offset + limit)}>
            下一页
          </button>
        </div>
      )}
      {detail && (
        <aside className="recorddetail">
          <header>
            <strong>记录详情</strong>
            <button type="button" onClick={() => setDetail(undefined)}>
              收起
            </button>
          </header>
          <dl>
            {fields.map((f) => (
              <div key={f.member}>
                <dt>{f.title}</dt>
                <dd>{String(detail[f.member] ?? "—")}</dd>
              </div>
            ))}
          </dl>
        </aside>
      )}
    </div>
  );
}
export function DrillDialog({
  source,
  onClose,
}: {
  source: DrillCell & { run_id: string };
  onClose: () => void;
}) {
  const [load] = useState<FetchRecords>(
    () => (options: RecordOptions, signal: AbortSignal) =>
      api<RecordsPage>("/api/query/records", { ...source, ...options }, "POST", signal),
  );
  return (
    <Modal title="构成记录" onClose={onClose}>
      <Records load={load} />
    </Modal>
  );
}
