import { useState } from "react";
import type { Governance } from "../../server/src/core/governance_service.ts";
import { api, type Catalog, type Principal, useResource } from "./api.ts";
import { Users } from "./admin_users.tsx";
import { CapabilityMap } from "./capability_map.tsx";
import { TermModal } from "./terms.tsx";
import { ErrorText } from "./ui.tsx";

type Group = ReturnType<Governance["feedback"]["listGrouped"]>[number];
const statuses: Record<string, string> = { open: "待处理", accepted: "已采纳", rejected: "已拒绝" };
function FeedbackGroup({
  group: g,
  refresh,
  convert,
}: {
  group: Group;
  refresh: () => Promise<unknown>;
  convert: () => void;
}) {
  const [note, setNote] = useState(""),
    [error, setError] = useState<unknown>(),
    [busy, setBusy] = useState(false);
  async function resolve(status: string) {
    setBusy(true);
    try {
      await api(`/api/feedback/${encodeURIComponent(g.topic_key)}/resolve`, { status, note });
      await refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="feedback-item">
      <header className="row">
        <h2>{g.topic_key}</h2>
        <span className="badge">{statuses[g.status]}</span>
      </header>
      <small>
        {g.count} 次提交 · 最近提交 {g.last_seen}
      </small>
      {g.note && <p>处理说明 · {g.note}</p>}
      <details>
        <summary>查看反馈内容</summary>
        {g.entries.map((entry) => (
          <blockquote key={entry.id}>
            <b>{entry.ask}</b>
            <p>{entry.detail}</p>
          </blockquote>
        ))}
      </details>
      {g.status === "open" ? (
        <div className="actions">
          <input
            aria-label="处理说明"
            placeholder="处理说明"
            value={note}
            maxLength={8000}
            onChange={(e) => setNote(e.target.value)}
          />
          <button type="button" disabled={busy} onClick={() => resolve("accepted")}>
            采纳
          </button>
          <button type="button" disabled={busy} onClick={() => resolve("rejected")}>
            拒绝
          </button>
          <button type="button" onClick={convert}>
            转为业务术语
          </button>
        </div>
      ) : (
        g.status === "accepted" && (
          <div className="actions">
            <button type="button" onClick={convert}>
              转为业务术语
            </button>
          </div>
        )
      )}
      <ErrorText error={error} />
    </article>
  );
}
function Feedback({ cat }: { cat: Catalog }) {
  const [status, setStatus] = useState("open"),
    [convert, setConvert] = useState<Group>(),
    [offset, setOffset] = useState(0);
  const query = new URLSearchParams({ limit: "50", offset: String(offset) });
  if (status) query.set("status", status);
  const groups = useResource<Group[]>(`/api/feedback?${query}`);
  return (
    <section className="governance-section">
      <header className="row">
        <h2>缺口反馈</h2>
        <select
          aria-label="反馈状态"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setOffset(0);
          }}
        >
          <option value="">全部</option>
          {Object.entries(statuses).map(([key, title]) => (
            <option key={key} value={key}>
              {title}
            </option>
          ))}
        </select>
      </header>
      <ErrorText error={groups.error} />
      {groups.data?.map((g) => (
        <FeedbackGroup
          key={`${g.topic_key}:${g.status}`}
          group={g}
          refresh={groups.refetch}
          convert={() => setConvert(g)}
        />
      ))}
      {groups.data?.length === 0 && <p className="muted">暂无反馈</p>}
      {(offset > 0 || groups.data?.length === 50) && (
        <div className="actions">
          <button type="button" disabled={!offset} onClick={() => setOffset(offset - 50)}>
            上一页
          </button>
          <button
            type="button"
            disabled={groups.data?.length !== 50}
            onClick={() => setOffset(offset + 50)}
          >
            下一页
          </button>
        </div>
      )}
      {convert && (
        <TermModal
          cat={cat}
          feedback={convert}
          close={() => setConvert(undefined)}
          saved={() => void groups.refetch()}
        />
      )}
    </section>
  );
}
function Usage() {
  const [days, setDays] = useState("7");
  const rows = useResource<
    { capability: string; outcome: string; count: number; avg_duration_ms: number }[]
  >(`/api/admin/usage?days=${days}`);
  return (
    <section className="governance-section">
      <header className="row">
        <h2>使用概览</h2>
        <select aria-label="统计周期" value={days} onChange={(e) => setDays(e.target.value)}>
          {[7, 30, 90].map((n) => (
            <option key={n} value={n}>
              {n} 天
            </option>
          ))}
        </select>
      </header>
      <ErrorText error={rows.error} />
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>能力</th>
              <th>结果</th>
              <th>调用次数</th>
              <th>平均耗时（ms）</th>
            </tr>
          </thead>
          <tbody>
            {rows.data?.map((r) => (
              <tr key={r.capability + r.outcome}>
                <td>{r.capability}</td>
                <td>{r.outcome}</td>
                <td>{r.count}</td>
                <td>{r.avg_duration_ms.toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.data?.length === 0 && <p className="muted">此期间暂无调用</p>}
    </section>
  );
}
const tabs = {
  users: "成员与权限",
  "capability-map": "数据能力地图",
  feedback: "缺口反馈",
  usage: "使用概览",
};
export default function AdminPage({ principal }: { principal: Principal }) {
  const [tab, setTab] = useState("users");
  const cat = useResource<Catalog>("/api/catalog");
  return (
    <main className="page">
      <header className="pagehead">
        <h1>管理</h1>
      </header>
      <div className="listbar">
        <div className="tabs">
          {Object.entries(tabs).map(([id, title]) => (
            <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>
              {title}
            </button>
          ))}
        </div>
      </div>
      <ErrorText error={cat.error} />
      {cat.data &&
        (tab === "users" ? (
          <Users cat={cat.data} principal={principal} />
        ) : tab === "capability-map" ? (
          <CapabilityMap cat={cat.data} />
        ) : tab === "feedback" ? (
          <Feedback cat={cat.data} />
        ) : (
          <Usage />
        ))}
    </main>
  );
}
