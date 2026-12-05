import { createRoot } from "react-dom/client";
import { useState, useEffect, useSyncExternalStore, lazy, Suspense } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Search,
  LayoutDashboard,
  FileChartColumn,
  BookOpen,
  Settings,
  ChevronDown,
} from "lucide-react";
import { api, useResource, navigate, type Principal, type Board, type Report } from "./api.ts";
import { Login, Consent } from "./auth.tsx";
import { Modal, ErrorText } from "./ui.tsx";
import { Assets } from "./assets.tsx";
const Workbench = lazy(async () => ({ default: (await import("./workbench.tsx")).Workbench }));
const BoardPage = lazy(async () => ({ default: (await import("./board.tsx")).BoardPage }));
const CatalogPage = lazy(() => import("./catalog.tsx"));
const AdminPage = lazy(() => import("./admin.tsx"));
import "./styles.css";
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 30000, refetchOnWindowFocus: false } },
});
const subscribe = (fn: () => void) => {
  addEventListener("popstate", fn);
  return () => removeEventListener("popstate", fn);
};
const current = () => location.pathname + location.search;
function Keys({ close }: { close: () => void }) {
  const keys = useResource<{ id: string; name: string; start: string }[]>("/api/keys");
  const [label, setLabel] = useState(""),
    [raw, setRaw] = useState(""),
    [error, setError] = useState<unknown>(),
    [copied, setCopied] = useState(false);
  return (
    <Modal title="API Keys" onClose={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const k = await api<{ key: string }>("/api/keys", { name: label });
            setRaw(k.key);
            setCopied(false);
            setLabel("");
            await keys.refetch();
          } catch (e) {
            setError(e);
          }
        }}
      >
        <label>
          密钥名称
          <input required value={label} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <button type="submit">创建密钥</button>
      </form>
      {raw && (
        <div>
          <p>请复制此密钥，关闭后将无法再次查看。</p>
          <code className="break">{raw}</code>
          <button
            type="button"
            onClick={() =>
              navigator.clipboard
                .writeText(raw)
                .then(() => setCopied(true))
                .catch(setError)
            }
          >
            {copied ? "已复制" : "复制"}
          </button>
        </div>
      )}
      <ErrorText error={error ?? keys.error} />
      {keys.data?.map((k) => (
        <div className="row" key={k.id}>
          <span>
            {k.name} · {k.start}
          </span>
          <button
            type="button"
            onClick={async () => {
              try {
                await api(`/api/keys/${k.id}`, undefined, "DELETE");
                await keys.refetch();
              } catch (e) {
                setError(e);
              }
            }}
          >
            撤销
          </button>
        </div>
      ))}
    </Modal>
  );
}
function Shell({ route, p }: { route: string; p: Principal }) {
  const [palette, setPalette] = useState(false),
    [search, setSearch] = useState(""),
    [profile, setProfile] = useState(false),
    [keys, setKeys] = useState(false),
    [error, setError] = useState<unknown>();
  const boards = useResource<Board[]>("/api/boards"),
    reports = useResource<Report[]>("/api/reports");
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearch("");
        setPalette((open) => !open);
      }
    };
    addEventListener("keydown", handler);
    return () => removeEventListener("keydown", handler);
  }, []);
  const path = route.split("?")[0],
    section = path.split("/")[1],
    id = path.split("/")[2];
  const nav = [
    { href: "/boards", text: "看板", Icon: LayoutDashboard },
    { href: "/reports", text: "报告与探索", Icon: FileChartColumn },
    { href: "/catalog", text: "数据字典", Icon: BookOpen },
    ...(p.role === "admin" ? [{ href: "/admin", text: "管理", Icon: Settings }] : []),
  ];
  const actions = [
    { href: "/explore", text: "新建探索" },
    ...nav,
    ...(boards.data ?? []).slice(0, 6).map((b) => ({ href: `/boards/${b.id}`, text: b.name })),
    ...(reports.data ?? []).slice(0, 6).map((r) => ({ href: `/reports/${r.id}`, text: r.name })),
  ];
  if (path === "/consent") return <Consent />;
  return (
    <div className="shell">
      <aside className="sidebar">
        <a className="brand" href="/boards">
          <span className="brandmark">PA</span>人员分析
        </a>
        <button
          type="button"
          className="cmd"
          onClick={() => {
            setSearch("");
            setPalette(true);
          }}
        >
          <Search size={15} />
          搜索工作区<kbd>⌘ K</kbd>
        </button>
        <nav>
          {nav.map(({ href, text, Icon }) => (
            <a
              key={href}
              aria-current={
                path.startsWith(href) || (section === "explore" && href === "/reports")
                  ? "page"
                  : undefined
              }
              href={href}
            >
              <Icon size={17} />
              {text}
            </a>
          ))}
        </nav>
        <div className="profile">
          {profile && (
            <div className="profilemenu">
              <button
                type="button"
                onClick={() => {
                  setProfile(false);
                  setKeys(true);
                }}
              >
                API Keys 管理
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await api("/api/auth/sign-out", {});
                    location.replace("/login");
                  } catch (e) {
                    setError(e);
                  }
                }}
              >
                退出登录
              </button>
            </div>
          )}
          <button type="button" onClick={() => setProfile(!profile)}>
            <b>{p.name.slice(0, 1)}</b>
            {p.name}
            <ChevronDown size={14} />
          </button>
          <ErrorText error={error} />
        </div>
      </aside>
      <div className="content">
        <Suspense fallback={<p className="page">正在打开…</p>}>
          {section === "explore" || (section === "reports" && id) ? (
            <Workbench key={route} id={id} principal={p} />
          ) : section === "boards" && id ? (
            <BoardPage key={id} id={id} principal={p} />
          ) : section === "boards" || section === "reports" || !section ? (
            <Assets
              key={section}
              kind={section === "reports" ? "reports" : "boards"}
              principal={p}
            />
          ) : path === "/catalog" ? (
            <CatalogPage key={route} admin={p.role === "admin"} />
          ) : path === "/admin" && p.role === "admin" ? (
            <AdminPage principal={p} />
          ) : (
            <main className="page">
              <h1>{path === "/admin" ? "无权访问管理页面" : "页面不可用"}</h1>
              <a href="/boards">返回看板</a>
            </main>
          )}
        </Suspense>
      </div>
      {keys && <Keys close={() => setKeys(false)} />}{" "}
      {palette && (
        <Modal title="搜索工作区" onClose={() => setPalette(false)}>
          <input
            placeholder="搜索看板、报告或操作"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="commands">
            {actions
              .filter((a) => a.text.toLowerCase().includes(search.trim().toLowerCase()))
              .map((a) => (
                <a key={a.href} href={a.href} onClick={() => setPalette(false)}>
                  {a.text}
                </a>
              ))}
          </div>
        </Modal>
      )}
    </div>
  );
}
function App() {
  const route = useSyncExternalStore(subscribe, current);
  const login = route.split("?")[0] === "/login";
  const me = useResource<Principal>("/api/me", !login);
  useEffect(() => {
    const handle = (e: MouseEvent) => {
      const a = e.target instanceof Element ? e.target.closest("a") : null;
      if (
        e.defaultPrevented ||
        e.button ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.altKey ||
        !a ||
        a.target ||
        a.hasAttribute("download") ||
        a.origin !== location.origin ||
        !/^\/(boards|reports|explore|catalog|admin)(\/|$)/.test(a.pathname)
      )
        return;
      e.preventDefault();
      navigate(a.pathname + a.search);
    };
    document.addEventListener("click", handle);
    return () => document.removeEventListener("click", handle);
  }, []);
  if (login) return <Login />;
  return me.data ? (
    <Shell route={route} p={me.data} />
  ) : (
    <main className="page">
      <ErrorText error={me.error} />
      {!me.error && "正在载入工作区…"}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}>
    <App />
  </QueryClientProvider>,
);
