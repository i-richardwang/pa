import { useMemo, useState } from "react";
import { Clock, ChevronUp, ChevronDown, X, Plus } from "lucide-react";
import { validateQueryFeasibility, type SemanticQuery } from "@pa/semantic";
import { useResource, type Catalog } from "./api.ts";
import { TimeBar, wavesFor } from "./time_bar.tsx";
import { ErrorText, useDebounced } from "./ui.tsx";
type Column = SemanticQuery["columns"][number];
type Filter = NonNullable<SemanticQuery["filters"]>[number];
export function feasibilityCatalog(c: Catalog) {
  return {
    metrics: new Map(c.measures.map((m) => [m.id, m])),
    dimensions: new Map(c.dimensions.map((d) => [d.id, d])),
  };
}
function nextKey(q: SemanticQuery, id: string) {
  let key = id;
  for (let i = 2; q.columns.some((c) => c.key === key); i++) key = `${id}_${i}`;
  return key;
}
function Filters({
  catalog,
  query,
  onChange,
}: {
  catalog: Catalog;
  query: SemanticQuery;
  onChange: (q: SemanticQuery) => void;
}) {
  const [id, setId] = useState(""),
    [op, setOp] = useState<Filter["op"]>("one_of"),
    [search, setSearch] = useState(""),
    [selected, setSelected] = useState<(number | string | boolean)[]>([]),
    [low, setLow] = useState(""),
    [high, setHigh] = useState("");
  const dim = catalog.dimensions.find((d) => d.id === id),
    enumerated = op === "one_of" || op === "none_of";
  const values = useResource<{
    values: (string | number | boolean | { id: string; date: string; title: string })[];
    truncated: boolean;
    wave_field?: "date" | "id" | "title";
  }>(
    `/api/catalog/values?${new URLSearchParams({ dimension: id, contains: useDebounced(search) })}`,
    !!dim && enumerated,
  );
  const filters = query.filters ?? [];
  function add() {
    if (!id) return;
    const filter: Filter = enumerated
      ? { dimension: id, op, value: selected }
      : op === "between"
        ? { dimension: id, op, value: [Number(low), Number(high)] }
        : { dimension: id, op, value: Number(low) };
    onChange({ ...query, filters: [...filters, filter] });
    setId("");
    setSelected([]);
    setSearch("");
  }
  return (
    <fieldset>
      <legend>维度筛选</legend>
      {filters.map((f, i) => (
        <div className="row" key={JSON.stringify([f, i])}>
          <span>
            {catalog.dimensions.find((d) => d.id === f.dimension)?.title} {f.op} {String(f.value)}
          </span>
          <button
            type="button"
            aria-label="删除筛选"
            onClick={() => onChange({ ...query, filters: filters.filter((_, j) => j !== i) })}
          >
            <X size={14} />
          </button>
        </div>
      ))}
      <select
        aria-label="添加筛选维度"
        value={id}
        onChange={(e) => {
          setId(e.target.value);
          setOp("one_of");
          setSelected([]);
          setSearch("");
        }}
      >
        <option value="">选择筛选维度</option>
        {catalog.dimensions.map((d) => (
          <option key={d.id} value={d.id}>
            {d.title}
          </option>
        ))}
      </select>
      {dim && (
        <>
          <select
            aria-label="筛选运算"
            value={op}
            onChange={(e) => setOp(e.target.value as typeof op)}
          >
            {Object.entries({
              one_of: "属于",
              none_of: "不属于",
              between: "介于",
              gt: ">",
              gte: "≥",
              lt: "<",
              lte: "≤",
            })
              .filter(([v]) => dim.numeric_filterable || v.endsWith("_of"))
              .map(([v, n]) => (
                <option key={v} value={v}>
                  {n}
                </option>
              ))}
          </select>
          {enumerated ? (
            <>
              <input
                aria-label="搜索筛选值"
                placeholder="搜索维度值"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <div className="choices">
                {values.data?.values.map((v) => {
                  const value = typeof v === "object" ? v[values.data?.wave_field ?? "id"] : v;
                  return (
                    <label className="check" key={JSON.stringify(v)}>
                      <input
                        type="checkbox"
                        checked={selected.includes(value)}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked
                              ? [...selected, value]
                              : selected.filter((x) => x !== value),
                          )
                        }
                      />
                      {typeof v === "object" ? v.title : String(v)}
                    </label>
                  );
                })}
              </div>
              <ErrorText error={values.error} />
            </>
          ) : (
            <>
              <input
                aria-label="筛选数值"
                type="number"
                value={low}
                onChange={(e) => setLow(e.target.value)}
              />
              {op === "between" && (
                <input
                  aria-label="上界"
                  type="number"
                  value={high}
                  onChange={(e) => setHigh(e.target.value)}
                />
              )}
            </>
          )}
          <button
            type="button"
            disabled={
              enumerated
                ? !selected.length
                : !low || (op === "between" && (!high || Number(high) < Number(low)))
            }
            onClick={add}
          >
            应用筛选
          </button>
        </>
      )}
    </fieldset>
  );
}
function Derived({
  query,
  catalog,
  onChange,
}: {
  query: SemanticQuery;
  catalog: Catalog;
  onChange: (q: SemanticQuery) => void;
}) {
  const [kind, setKind] = useState("diff"),
    [lhs, setLhs] = useState(""),
    [rhs, setRhs] = useState("");
  const dims = query.dimensions ?? [],
    cols = query.columns;
  const candidates =
    kind === "share"
      ? cols.filter(
          (c) =>
            c.kind === "metric" &&
            catalog.measures.find((m) => m.id === c.metric)?.capabilities.percent_of_total,
        )
      : cols;
  const left = candidates.find((c) => c.key === lhs) ?? candidates[0];
  const rightOptions = kind === "share" ? dims : cols.map((c) => c.key);
  const right = rightOptions.includes(rhs)
    ? rhs
    : (rightOptions.find((k) => k !== left?.key) ?? rightOptions[0]);
  const labels: Record<string, string> = {
    diff: "差值",
    pct_diff: "变化率",
    ratio: "比率",
    sum: "求和",
    share: "分组占比",
  };
  const title = (key: string) => {
    const c = cols.find((c) => c.key === key);
    return (
      c?.title ??
      (c && "metric" in c
        ? catalog.measures.find((m) => m.id === c.metric)?.title
        : catalog.dimensions.find((d) => d.id === key)?.title) ??
      key
    );
  };
  function add() {
    if (!left || !right) return;
    const key = nextKey(query, kind);
    const operations = { diff: "-", sum: "+", ratio: "/", pct_diff: "pct_diff" } as const;
    let column: Column;
    if (kind === "share") {
      if (left.kind !== "metric") return;
      column = {
        kind: "percent_of_total",
        key,
        metric: left.metric,
        over_dimension: right,
        title: `${title(left.key)}占比`,
      };
    } else {
      column = {
        kind: "calc",
        key,
        title: `${labels[kind]}（${title(left.key)}、${title(right)}）`,
        expr: { op: operations[kind as keyof typeof operations], left: left.key, right },
        format: kind === "pct_diff" || kind === "ratio" ? "percent" : "decimal",
      };
    }
    onChange({ ...query, columns: [...cols, column] });
  }
  return (
    <details>
      <summary>添加计算列</summary>
      <label>
        计算方式
        <select aria-label="计算方式" value={kind} onChange={(e) => setKind(e.target.value)}>
          {Object.entries(labels).map(([v, n]) => (
            <option key={v} value={v}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <label>
        左项
        <select aria-label="左项" value={left?.key ?? ""} onChange={(e) => setLhs(e.target.value)}>
          {candidates.map((c) => (
            <option key={c.key} value={c.key}>
              {title(c.key)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {kind === "share" ? "分母维度" : "右项"}
        <select value={right ?? ""} onChange={(e) => setRhs(e.target.value)}>
          {rightOptions.map((k) => (
            <option key={k} value={k}>
              {title(k)}
            </option>
          ))}
        </select>
      </label>
      <button type="button" onClick={add} disabled={!left || !right}>
        <Plus size={14} />
        添加计算列
      </button>
    </details>
  );
}
export function DataPanel({
  catalog,
  query,
  onChange,
}: {
  catalog: Catalog;
  query: SemanticQuery;
  onChange: (q: SemanticQuery) => void;
}) {
  const schema = useMemo(() => feasibilityCatalog(catalog), [catalog]);
  const dims = query.dimensions ?? [],
    cols = query.columns;
  const issues = (q: SemanticQuery) =>
    validateQueryFeasibility(schema, q).find(
      (d) => d.code === "dimension_unavailable" || d.code === "incompatible_dimension",
    )?.message;
  const metricColumn = (id: string): Column => ({
    kind: "metric",
    metric: id,
    key: nextKey(query, id),
  });
  function changeColumn(i: number, c: Column) {
    onChange({ ...query, columns: cols.map((old, j) => (j === i ? c : old)) });
  }
  function reorder(i: number, offset: number) {
    const next = [...cols];
    next.splice(i + offset, 0, ...next.splice(i, 1));
    onChange({ ...query, columns: next });
  }
  function remove(i: number) {
    const gone = new Set([cols[i].key]);
    let size = 0;
    while (size !== gone.size) {
      size = gone.size;
      for (const c of cols)
        if (c.kind === "calc" && (gone.has(c.expr.left) || gone.has(c.expr.right))) gone.add(c.key);
    }
    onChange({
      ...query,
      columns: cols.filter((c) => !gone.has(c.key)),
      having: query.having?.filter((h) => !gone.has(h.column)),
      sort: query.sort && gone.has(query.sort.by) ? undefined : query.sort,
    });
  }
  const names = Object.fromEntries(catalog.measures.map((m) => [m.id, m.title]));
  return (
    <div className="panelbody">
      <fieldset>
        <legend>指标与计算列</legend>
        {cols.map((c, i) => (
          <div key={c.key} className="columnrow">
            <div className="row">
              <span>{c.title ?? ("metric" in c ? names[c.metric] : c.key)}</span>
              <div className="iconbar">
                {c.kind === "metric" && (
                  <button
                    type="button"
                    title="列时间覆盖"
                    aria-label={`列时间覆盖 ${c.key}`}
                    aria-pressed={!!c.time}
                    onClick={() =>
                      changeColumn(i, {
                        ...c,
                        time: c.time
                          ? undefined
                          : wavesFor(catalog, [c.metric])?.length
                            ? { kind: "observation", selection: { kind: "latest" } }
                            : { kind: "month", month: catalog.as_of_month },
                      })
                    }
                  >
                    <Clock size={14} />
                  </button>
                )}
                <button
                  type="button"
                  disabled={!i}
                  aria-label="上移"
                  onClick={() => reorder(i, -1)}
                >
                  <ChevronUp size={14} />
                </button>
                <button
                  type="button"
                  disabled={i === cols.length - 1}
                  aria-label="下移"
                  onClick={() => reorder(i, 1)}
                >
                  <ChevronDown size={14} />
                </button>
                <button type="button" aria-label="移除列" onClick={() => remove(i)}>
                  <X size={14} />
                </button>
              </div>
            </div>
            {c.kind === "metric" && c.time && (
              <TimeBar
                single
                anchor={catalog.as_of_month}
                value={c.time}
                waves={wavesFor(catalog, [c.metric])}
                onChange={(time) => changeColumn(i, { ...c, time })}
              />
            )}
          </div>
        ))}
        <select
          aria-label="添加指标"
          value=""
          onChange={(e) => onChange({ ...query, columns: [...cols, metricColumn(e.target.value)] })}
        >
          <option value="">＋ 添加指标</option>
          {catalog.domains.map((d) => (
            <optgroup key={d.id} label={d.title}>
              {catalog.measures
                .filter((m) => m.domain === d.id)
                .map((m) => {
                  const reason = issues({ ...query, columns: [...cols, metricColumn(m.id)] });
                  return (
                    <option key={m.id} value={m.id} disabled={!!reason} title={reason}>
                      {m.title}
                      {reason ? ` · ${reason}` : ""}
                    </option>
                  );
                })}
            </optgroup>
          ))}
        </select>
        <Derived query={query} catalog={catalog} onChange={onChange} />
      </fieldset>
      <fieldset>
        <legend>分组维度</legend>
        {catalog.dimension_groups.map((g) => (
          <details key={g.id}>
            <summary>{g.title}</summary>
            {catalog.dimensions
              .filter((d) => d.dimension_group === g.id)
              .map((d) => {
                const checked = dims.includes(d.id),
                  next = checked ? dims.filter((id) => id !== d.id) : [...dims, d.id],
                  reason = !checked && issues({ ...query, dimensions: next });
                return (
                  <label key={d.id} className="check" title={reason || d.description}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!!reason}
                      onChange={() => onChange({ ...query, dimensions: next })}
                    />
                    {d.title}
                  </label>
                );
              })}
          </details>
        ))}
      </fieldset>
      <Filters catalog={catalog} query={query} onChange={onChange} />
      <fieldset>
        <legend>结果条件</legend>
        {(query.having ?? []).map((h, i) => {
          const edit = (v: Partial<typeof h>) =>
            onChange({
              ...query,
              having: query.having?.map((x, j) => (i === j ? { ...x, ...v } : x)),
            });
          return (
            <div className="row" key={JSON.stringify([i, h.column, h.op])}>
              <select
                aria-label="条件列"
                value={h.column}
                onChange={(e) => edit({ column: e.target.value })}
              >
                {cols.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.title ?? names["metric" in c ? c.metric : c.key]}
                  </option>
                ))}
              </select>
              <select
                aria-label="条件运算"
                value={h.op}
                onChange={(e) => edit({ op: e.target.value as typeof h.op })}
              >
                {Object.entries({ gt: ">", gte: "≥", lt: "<", lte: "≤", eq: "=" }).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
              <input
                aria-label="条件值"
                type="number"
                value={h.value}
                onChange={(e) => edit({ value: Number(e.target.value) })}
              />
              <button
                type="button"
                aria-label="删除条件"
                onClick={() =>
                  onChange({ ...query, having: query.having?.filter((_, j) => j !== i) })
                }
              >
                ×
              </button>
            </div>
          );
        })}
        <button
          type="button"
          disabled={!cols.length}
          onClick={() =>
            onChange({
              ...query,
              having: [...(query.having ?? []), { column: cols[0].key, op: "gt", value: 0 }],
            })
          }
        >
          添加结果条件
        </button>
        <label>
          排序
          <select
            aria-label="排序"
            value={query.sort?.dimension ? `dim:${query.sort.dimension}` : (query.sort?.by ?? "")}
            onChange={(e) => {
              const v = e.target.value;
              onChange({
                ...query,
                sort: v
                  ? {
                      ...query.sort,
                      by: v.startsWith("dim:") ? "dimension" : v,
                      dimension: v.startsWith("dim:") ? v.slice(4) : undefined,
                      direction: query.sort?.direction ?? "desc",
                    }
                  : undefined,
              });
            }}
          >
            <option value="">默认顺序</option>
            {cols.map((c) => (
              <option key={c.key} value={c.key}>
                {c.title ?? names["metric" in c ? c.metric : c.key]}
              </option>
            ))}
            {dims.map((d) => (
              <option key={d} value={`dim:${d}`}>
                {catalog.dimensions.find((x) => x.id === d)?.title}
              </option>
            ))}
          </select>
        </label>
        {query.sort && (
          <>
            <select
              aria-label="排序方向"
              value={query.sort.direction}
              onChange={(e) =>
                query.sort &&
                onChange({
                  ...query,
                  sort: { ...query.sort, direction: e.target.value as "asc" | "desc" },
                })
              }
            >
              <option value="desc">降序</option>
              <option value="asc">升序</option>
            </select>
            <label>
              Top N
              <input
                type="number"
                min={1}
                value={query.sort.limit ?? ""}
                onChange={(e) =>
                  query.sort &&
                  onChange({
                    ...query,
                    sort: { ...query.sort, limit: Number(e.target.value) || undefined },
                  })
                }
              />
            </label>
          </>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={!!query.summary}
            onChange={(e) =>
              onChange({ ...query, summary: e.target.checked ? "grand_total" : undefined })
            }
          />
          显示总计
        </label>
      </fieldset>
    </div>
  );
}
