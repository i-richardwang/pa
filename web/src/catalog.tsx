import { dimensionTypeLabels, formatLabels, valueBasisLabels } from "@pa/result-view";
import { useState } from "react";
import { api, navigate, type Catalog, useResource } from "./api.ts";
import { memberLink, type Term, TermModal } from "./terms.tsx";
import { ErrorText, useDebounced } from "./ui.tsx";

type Measure = Catalog["measures"][number];
type Dimension = Catalog["dimensions"][number];
type Tab = "指标" | "维度" | "业务术语";
function DimensionProfile({ dimension: d, cat }: { dimension: Dimension; cat: Catalog }) {
  const [search, setSearch] = useState("");
  const values = useResource<{
    values: (string | number | boolean | { id: string; title: string; date: string })[];
    truncated: boolean;
  }>(
    "/api/catalog/values?" +
      new URLSearchParams({ dimension: d.id, contains: useDebounced(search) }),
  );
  return (
    <>
      <dl className="facts">
        <dt>类型</dt>
        <dd>{dimensionTypeLabels[d.type]}</dd>
        <dt>实体标签</dt>
        <dd>{cat.dimensions.find((dim) => dim.id === d.entity_label)?.title ?? "—"}</dd>
        <dt>数值筛选</dt>
        <dd>{d.numeric_filterable ? "支持" : "不支持"}</dd>
        <dt>值顺序</dt>
        <dd>{d.value_order?.map(String).join("、") ?? "默认"}</dd>
        {d.user_note && (
          <>
            <dt>使用说明</dt>
            <dd>{d.user_note}</dd>
          </>
        )}
      </dl>
      <h2>维度值预览</h2>
      <input
        type="search"
        aria-label="搜索维度值"
        placeholder="搜索维度值"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <ErrorText error={values.error} />
      <ul className="value-list">
        {values.data?.values.map((v) => (
          <li key={typeof v === "object" ? v.id : String(v)}>
            {typeof v === "object" ? `${v.title} · ${v.id} · ${v.date}` : String(v)}
          </li>
        ))}
      </ul>
      {values.isLoading && <small>正在加载…</small>}
      {values.data && !values.data.values.length && <small>未找到维度值</small>}
      {values.data?.truncated && <small>仅显示前 200 项，可搜索更多值。</small>}
    </>
  );
}
function MeasureProfile({ m, cat, terms }: { m: Measure; cat: Catalog; terms: Term[] }) {
  const observation = m.time_constraints?.observation_dimension;
  const linked = terms.filter((t) => !t.archived_at && t.members.includes(m.id));
  return (
    <>
      <dl className="facts">
        <dt>指标域</dt>
        <dd>{cat.domains.find((d) => d.id === m.domain)?.title ?? m.domain}</dd>
        <dt>敏感级别</dt>
        <dd>
          <span className="badge">{m.sensitivity === "public" ? "公开" : "受限"}</span>
        </dd>
        <dt>格式 / 小数位</dt>
        <dd>
          {formatLabels[m.format]} / {m.decimals}
        </dd>
        <dt>取值口径</dt>
        <dd>{m.value_basis ? valueBasisLabels[m.value_basis] : "—"}</dd>
        <dt>时间限制</dt>
        <dd>
          {[
            m.feasibility.monthly && "按月",
            m.feasibility.year_scoped && "限同一年度",
            m.feasibility.explicit && "显式比较期间",
            cat.dimensions.find((d) => d.id === observation)?.title ?? observation,
          ]
            .filter(Boolean)
            .join("、") || "无额外限制"}
        </dd>
        <dt>结构占比</dt>
        <dd>{m.capabilities.percent_of_total ? "支持" : "不支持"}</dd>
        <dt>记录下钻</dt>
        <dd>{m.drilldown_available ? "可用" : "不可用"}</dd>
        <dt>不兼容维度</dt>
        <dd>
          {m.feasibility.incompatible_dimensions.length
            ? m.feasibility.incompatible_dimensions.map((d) => (
                <p key={d.dimension}>
                  {cat.dimensions.find((v) => v.id === d.dimension)?.title ?? d.dimension} ·{" "}
                  {d.reason}
                </p>
              ))
            : "无"}
        </dd>
        {m.ai_context && (
          <>
            <dt>分析说明</dt>
            <dd>{m.ai_context}</dd>
          </>
        )}
        <dt>关联术语</dt>
        <dd>
          {linked.length
            ? linked.map((t) => (
                <a className="badge" key={t.id} href={`/catalog?term=${encodeURIComponent(t.id)}`}>
                  {t.name}
                </a>
              ))
            : "无"}
        </dd>
      </dl>
      <a className="primary-link" href={`/explore?metric=${encodeURIComponent(m.id)}`}>
        用此指标新建探索
      </a>
    </>
  );
}
function Dictionary({ cat, admin }: { cat: Catalog; admin: boolean }) {
  const params = new URLSearchParams(location.search);
  const member = params.get("member");
  const tab: Tab =
    params.has("term") || params.get("tab") === "terms"
      ? "业务术语"
      : params.get("tab") === "dimensions" || cat.dimensions.some((d) => d.id === member)
        ? "维度"
        : "指标";
  const [group, setGroup] = useState(params.get("domain") ?? ""),
    [search, setSearch] = useState("");
  const [selected, setSelected] = useState(member ?? params.get("term")),
    [archived, setArchived] = useState(false);
  const terms = useResource<Term[]>(admin ? "/api/terms?scope=admin" : "/api/terms");
  const [editor, setEditor] = useState<Term | "new">(),
    [error, setError] = useState<unknown>();
  const matches = (...fields: (string | null | undefined)[]) =>
    fields.join(" ").toLowerCase().includes(search.trim().toLowerCase());
  const groups = tab === "维度" ? cat.dimension_groups : cat.domains;
  const items = (tab === "维度" ? cat.dimensions : cat.measures).filter(
    (m) =>
      (!group || group === ("domain" in m ? m.domain : m.dimension_group)) &&
      matches(m.title, m.id, m.description),
  );
  const profile = items.find((m) => m.id === selected) ?? items[0];
  const termList =
    terms.data?.filter(
      (t) =>
        !!t.archived_at === archived &&
        matches(t.name, t.definition, t.context, ...t.aliases, ...t.members),
    ) ?? [];
  const term = termList.find((t) => t.id === selected) ?? termList[0];
  return (
    <main className="page dictionary">
      <header className="pagehead">
        <h1>数据字典</h1>
        {admin && tab === "业务术语" && (
          <button className="primary" type="button" onClick={() => setEditor("new")}>
            新建业务术语
          </button>
        )}
      </header>
      <div className="listbar">
        <div className="tabs">
          {(["指标", "维度", "业务术语"] as const).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={tab === t}
              onClick={() =>
                navigate(
                  t === "指标"
                    ? "/catalog"
                    : t === "维度"
                      ? "/catalog?tab=dimensions"
                      : "/catalog?tab=terms",
                )
              }
            >
              {t}
            </button>
          ))}
        </div>
        <div className="actions">
          <input
            type="search"
            aria-label="搜索目录"
            placeholder="搜索名称、说明或 ID"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {tab !== "业务术语" ? (
            <select aria-label="筛选分组" value={group} onChange={(e) => setGroup(e.target.value)}>
              <option value="">全部{tab === "维度" ? "维度组" : "指标域"}</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title}
                </option>
              ))}
            </select>
          ) : (
            admin && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={archived}
                  onChange={(e) => setArchived(e.target.checked)}
                />
                已归档
              </label>
            )
          )}
        </div>
      </div>
      <ErrorText error={error ?? terms.error} />
      <div className="master-detail">
        <aside className="member-list" aria-label="目录成员">
          {tab === "业务术语"
            ? termList.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={t.id === term?.id}
                  onClick={() => setSelected(t.id)}
                >
                  {t.name}
                </button>
              ))
            : groups.map((g) => {
                const rows = items.filter(
                  (m) => ("domain" in m ? m.domain : m.dimension_group) === g.id,
                );
                return (
                  rows.length > 0 && (
                    <section key={g.id}>
                      <h2>{g.title}</h2>
                      {rows.map((m) => (
                        <button
                          type="button"
                          key={m.id}
                          aria-pressed={m.id === profile?.id}
                          onClick={() => setSelected(m.id)}
                        >
                          {m.title}
                        </button>
                      ))}
                    </section>
                  )
                );
              })}
        </aside>
        <article className="profile-panel">
          {tab === "业务术语" ? (
            term ? (
              <>
                <h2>{term.name}</h2>
                <p>{term.definition}</p>
                <dl className="facts">
                  <dt>业务背景</dt>
                  <dd>{term.context || "—"}</dd>
                  <dt>别名</dt>
                  <dd>{term.aliases.join("、") || "—"}</dd>
                  <dt>关联成员</dt>
                  <dd className="actions">
                    {term.members.map((id) => (
                      <a className="badge" key={id} href={memberLink(cat, id)}>
                        {[...cat.measures, ...cat.dimensions, ...cat.domains].find(
                          (m) => m.id === id,
                        )?.title ?? id}
                      </a>
                    ))}
                  </dd>
                </dl>
                {admin && (
                  <div className="actions">
                    <button type="button" onClick={() => setEditor(term)}>
                      编辑术语
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api(
                            `/api/terms/${term.id}/${archived ? "restore" : "archive"}`,
                            {},
                          );
                          await terms.refetch();
                        } catch (e) {
                          setError(e);
                        }
                      }}
                    >
                      {archived ? "恢复术语" : "归档术语"}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <p>未找到业务术语</p>
            )
          ) : profile ? (
            <>
              <header>
                <small>{profile.id}</small>
                <h2>{profile.title}</h2>
              </header>
              <p>{profile.description}</p>
              {"domain" in profile ? (
                <MeasureProfile m={profile} cat={cat} terms={terms.data ?? []} />
              ) : (
                <DimensionProfile key={profile.id} dimension={profile} cat={cat} />
              )}
            </>
          ) : (
            <p>未找到匹配的成员</p>
          )}
        </article>
      </div>
      {editor && (
        <TermModal
          cat={cat}
          term={editor === "new" ? undefined : editor}
          close={() => setEditor(undefined)}
        />
      )}
    </main>
  );
}
export default function CatalogPage({ admin }: { admin: boolean }) {
  const catalog = useResource<Catalog>("/api/catalog");
  return catalog.data ? (
    <Dictionary cat={catalog.data} admin={admin} />
  ) : (
    <main className="page">
      <ErrorText error={catalog.error} />
      {catalog.isLoading && "正在加载数据字典…"}
    </main>
  );
}
