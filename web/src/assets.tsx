import { useState } from "react";
import { FileChartColumn, LayoutDashboard, Plus, Search, ArrowUpRight, Star } from "lucide-react";
import { api, navigate, useResource, type Board, type Principal, type Report } from "./api.ts";
import { Modal, Visibility, ErrorText, useDebounced } from "./ui.tsx";
export function Assets({ kind, principal }: { kind: "boards" | "reports"; principal: Principal }) {
  const boards = kind === "boards",
    title = boards ? "看板" : "报告与探索",
    Icon = boards ? LayoutDashboard : FileChartColumn;
  const [scope, setScope] = useState("all"),
    [search, setSearch] = useState(""),
    [create, setCreate] = useState(false),
    [name, setName] = useState(""),
    [visibility, setVisibility] = useState<"private" | "shared">("private"),
    [error, setError] = useState<unknown>(),
    [busy, setBusy] = useState(false);
  const items = useResource<(Report | Board)[]>(
    `/api/${kind}?${new URLSearchParams({ scope, search: useDebounced(search) })}`,
  );
  return (
    <main className="page">
      <header className="pagehead">
        <div>
          <div className="crumb">工作区 / {title}</div>
          <h1>{title}</h1>
        </div>
        {(!boards || principal.role !== "viewer") && (
          <button
            type="button"
            className="primary"
            onClick={() => (boards ? setCreate(true) : navigate("/explore"))}
          >
            <Plus size={16} />
            {boards ? "新建看板" : "新建探索"}
          </button>
        )}
      </header>
      <div className="listbar">
        <div className="tabs">
          {Object.entries({
            all: "全部可见",
            mine: "我创建的",
            official: "官方推荐",
            archived: "已归档",
          }).map(([id, label]) => (
            <button type="button" key={id} aria-pressed={scope === id} onClick={() => setScope(id)}>
              {label}
            </button>
          ))}
        </div>
        <label className="search">
          <Search size={15} />
          <input
            aria-label="搜索"
            placeholder={boards ? "搜索看板" : "搜索报告"}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>
      <ErrorText error={items.error} />
      <div className="assetgrid">
        {items.data?.map((a) => (
          <a key={a.id} className="asset" href={`/${kind}/${a.id}`}>
            <div className="asseticon">
              <Icon size={19} />
            </div>
            <div className="assetname">
              {a.name} <ArrowUpRight size={15} />
            </div>
            <div className="assetmeta">
              {a.is_official && (
                <span>
                  <Star size={12} /> 官方推荐
                </span>
              )}
              {a.visibility === "shared" ? "共享" : "仅自己"} · {a.updated_at.slice(0, 10)}
            </div>
          </a>
        ))}
      </div>
      {items.isLoading && <p>正在加载…</p>}
      {items.data?.length === 0 && (
        <div className="empty">没有符合条件的{boards ? "看板" : "报告"}</div>
      )}
      {create && (
        <Modal title="新建看板" onClose={() => setCreate(false)}>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                const b = await api<Board>("/api/boards", { name, visibility });
                navigate(`/boards/${b.id}`);
              } catch (e) {
                setError(e);
                setBusy(false);
              }
            }}
          >
            <label>
              看板名称
              <input required value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <Visibility value={visibility} onChange={setVisibility} />
            <ErrorText error={error} />
            <button type="submit" className="primary" disabled={busy}>
              创建
            </button>
          </form>
        </Modal>
      )}
    </main>
  );
}
