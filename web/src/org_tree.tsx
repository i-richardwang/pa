import type { OrgSelection } from "@pa/semantic";
import { useMemo, useState } from "react";
import { type Catalog, useResource } from "./api.ts";
import { ErrorText } from "./ui.tsx";

type Directory = Catalog["org_directory"];
type Department = Directory["departments"][number];
type Children = Map<string | null, Department[]>;
const pageSize = 200;

function searchTree(departments: Map<string, Department>, query: string) {
  const visible = new Map<string, Department>();
  let truncated = false;
  for (const dept of departments.values()) {
    if (![dept.department_name, dept.department_id].some((s) => s.toLowerCase().includes(query)))
      continue;
    const branch: Department[] = [];
    for (
      let node: Department | undefined = dept;
      node && !visible.has(node.department_id);
      node = node.parent_id === null ? undefined : departments.get(node.parent_id)
    )
      branch.push(node);
    if (visible.size + branch.length > pageSize) {
      truncated = true;
      break;
    }
    for (const item of branch.reverse()) visible.set(item.department_id, item);
  }
  return { children: Map.groupBy(visible.values(), (d) => d.parent_id), truncated };
}

function* visibleRows(
  children: Children,
  expanded?: Set<string>,
  parent: string | null = null,
  depth = 0,
): Generator<{ dept: Department; depth: number }> {
  for (const dept of children.get(parent) ?? []) {
    yield { dept, depth };
    if (!expanded || expanded.has(dept.department_id))
      yield* visibleRows(children, expanded, dept.department_id, depth + 1);
  }
}

export function OrgTree({
  value,
  onChange,
}: {
  value: OrgSelection;
  onChange: (v: OrgSelection) => void;
}) {
  const directory = useResource<Directory>("/api/catalog/org-directory");
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const [limit, setLimit] = useState(pageSize);
  const { byId, children } = useMemo(() => {
    const departments = directory.data?.departments ?? [];
    return {
      byId: new Map(departments.map((dept) => [dept.department_id, dept])),
      children: Map.groupBy(departments, (dept) => dept.parent_id),
    };
  }, [directory.data]);
  const query = search.trim().toLowerCase();
  const matches = useMemo(() => (query ? searchTree(byId, query) : undefined), [byId, query]);
  const rows = [];
  for (const item of visibleRows(matches?.children ?? children, matches ? undefined : expanded)) {
    rows.push(item);
    if (rows.length === (matches ? pageSize : limit)) break;
  }
  let visibleCount = children.get(null)?.length ?? 0;
  if (!matches)
    for (const id of expanded) {
      let parent = byId.get(id)?.parent_id;
      while (parent != null && expanded.has(parent)) parent = byId.get(parent)?.parent_id;
      if (parent === null) visibleCount += children.get(id)?.length ?? 0;
    }
  const selectedDepts = new Set(value.department_ids);
  const selected = { organizations: new Set(value.organizations), department_ids: selectedDepts };
  function toggle(field: keyof OrgSelection, id: string) {
    const ids = new Set(selected[field]);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    onChange({ ...value, [field]: [...ids] });
  }
  function checkbox(field: keyof OrgSelection, id: string, title: string) {
    return (
      <label key={id} className="check">
        <input
          type="checkbox"
          checked={selected[field].has(id)}
          onChange={() => toggle(field, id)}
        />
        {title}
      </label>
    );
  }
  const orgs =
    directory.data?.organizations.filter((org) => org.toLowerCase().includes(query)) ?? [];
  const hasDirectory = !!(directory.data?.organizations.length || byId.size);
  return (
    <div className="orgtree">
      {(!!value.organizations?.length || !!value.department_ids?.length) && (
        <section className="org-selected" aria-label="已选范围">
          {(["organizations", "department_ids"] as const).flatMap((field) =>
            (value[field] ?? []).map((id) => {
              const name = field === "organizations" ? id : (byId.get(id)?.department_name ?? id);
              return (
                <button
                  type="button"
                  key={`${field}:${id}`}
                  aria-label={`移除${field === "organizations" ? "组织" : "部门"}${name}`}
                  onClick={() => toggle(field, id)}
                >
                  {name} ×
                </button>
              );
            }),
          )}
          <button type="button" onClick={() => onChange({ organizations: [], department_ids: [] })}>
            清除选择
          </button>
        </section>
      )}
      {directory.isLoading && <p role="status">正在加载组织目录…</p>}
      <ErrorText error={directory.error} />
      {directory.data && !hasDirectory && <p>暂无可选组织或部门</p>}
      {hasDirectory && (
        <input
          type="search"
          aria-label="搜索组织或部门"
          placeholder="搜索组织或部门"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      {!!directory.data?.organizations.length && (
        <section aria-label="组织归属">
          <strong>组织归属</strong>
          <div className="choice-list">
            {orgs.map((org) => checkbox("organizations", org, org))}
            {!orgs.length && <small>未找到匹配的组织</small>}
          </div>
        </section>
      )}
      {!!byId.size && (
        <section aria-label="部门树">
          <strong>部门树</strong>
          <div className="choice-list">
            <ul>
              {rows.map(({ dept, depth }) => {
                const { department_id: id, department_name: name } = dept;
                const open = matches ? matches.children.has(id) : expanded.has(id);
                const covered = dept.covered_by.some((ancestor) => selectedDepts.has(ancestor));
                return (
                  <li key={id} className="dept-row" style={{ paddingInlineStart: `${depth}rem` }}>
                    {!matches && children.has(id) ? (
                      <button
                        className="dept-toggle"
                        type="button"
                        aria-label={`${open ? "收起" : "展开"}${name}`}
                        aria-expanded={open}
                        onClick={() =>
                          setExpanded((prev) => {
                            const next = new Set(prev);
                            if (next.has(id)) next.delete(id);
                            else next.add(id);
                            return next;
                          })
                        }
                      >
                        {open ? "▾" : "▸"}
                      </button>
                    ) : (
                      <span className="dept-toggle" aria-hidden="true">
                        {open ? "▾" : ""}
                      </span>
                    )}
                    {checkbox("department_ids", id, name)}
                    {covered && <small>已含于上级</small>}
                  </li>
                );
              })}
            </ul>
            {matches && !rows.length && <small>未找到匹配的部门</small>}
            {!matches && visibleCount > limit && (
              <button type="button" onClick={() => setLimit((count) => count + pageSize)}>
                显示更多（还有 {visibleCount - limit} 个部门）
              </button>
            )}
          </div>
          {matches?.truncated && <small>最多显示 {pageSize} 个部门，请细化搜索。</small>}
        </section>
      )}
    </div>
  );
}
