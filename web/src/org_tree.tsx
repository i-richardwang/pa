import { useMemo, useState } from "react";
import type { OrgSelection } from "@pa/semantic";
import { type Catalog, useResource } from "./api.ts";
import { ErrorText } from "./ui.tsx";

type Department = Catalog["org_directory"]["departments"][number];
type Node = { dept: Department; parent?: Node; ancestors: string[]; children: Node[] };
const searchLimit = 200;

function buildTree(departments: Department[]) {
  const nodes = departments.map(
    (dept): Node => ({
      dept,
      ancestors: dept.department_id_path?.split("/").filter(Boolean).slice(0, -1).reverse() ?? [],
      children: [],
    }),
  );
  const byId = new Map(nodes.map((n) => [n.dept.department_id, n]));
  const roots: Node[] = [];
  for (const n of nodes) {
    for (const id of n.ancestors) {
      const parent = byId.get(id);
      if (!parent) continue;
      // Latest paths from different months can describe opposite moves.
      let ancestor: Node | undefined = parent;
      while (ancestor && ancestor !== n) ancestor = ancestor.parent;
      if (!ancestor) {
        n.parent = parent;
        break;
      }
    }
    (n.parent?.children ?? roots).push(n);
  }
  return { roots, byId };
}

function searchTree(nodes: Iterable<Node>, query: string) {
  const visible = new Set<Node>();
  for (const n of nodes) {
    if (
      ![n.dept.department_name, n.dept.department_id].some((s) => s.toLowerCase().includes(query))
    )
      continue;
    const branch: Node[] = [];
    for (let next: Node | undefined = n; next && !visible.has(next); next = next.parent)
      branch.push(next);
    if (visible.size + branch.length > searchLimit) return { visible, truncated: true };
    for (const item of branch) visible.add(item);
  }
  return { visible, truncated: false };
}

export function OrgTree({
  value,
  onChange,
}: {
  value: OrgSelection;
  onChange: (v: OrgSelection) => void;
}) {
  const directory = useResource<Catalog["org_directory"]>("/api/catalog/org-directory");
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState(new Set<string>());
  const tree = useMemo(() => buildTree(directory.data?.departments ?? []), [directory.data]);
  const query = search.trim().toLowerCase();
  const matches = useMemo(
    () => (query ? searchTree(tree.byId.values(), query) : undefined),
    [tree, query],
  );
  const selected = new Set(value.department_ids);
  function toggle(field: keyof OrgSelection, id: string) {
    const ids = value[field] ?? [];
    onChange({ ...value, [field]: ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id] });
  }
  function checkbox(field: keyof OrgSelection, id: string, title: string) {
    return (
      <label key={id} className="check">
        <input
          type="checkbox"
          checked={value[field]?.includes(id) ?? false}
          onChange={() => toggle(field, id)}
        />
        {title}
      </label>
    );
  }
  function branch(node: Node) {
    if (matches && !matches.visible.has(node)) return null;
    const { department_id: id, department_name: name } = node.dept;
    const covered = node.ancestors.some((ancestor) => selected.has(ancestor));
    const open = matches ? node.children.some((n) => matches.visible.has(n)) : expanded.has(id);
    return (
      <li key={id}>
        <div className="dept-row">
          {node.children.length > 0 && !matches ? (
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
        </div>
        {open && <ul>{node.children.map(branch)}</ul>}
      </li>
    );
  }
  const orgs =
    directory.data?.organizations.filter((org) => org.toLowerCase().includes(query)) ?? [];
  return (
    <div className="orgtree">
      {(!!value.organizations?.length || !!value.department_ids?.length) && (
        <section className="org-selected" aria-label="已选范围">
          {(["organizations", "department_ids"] as const).flatMap((field) =>
            (value[field] ?? []).map((id) => {
              const name =
                field === "organizations" ? id : (tree.byId.get(id)?.dept.department_name ?? id);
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
      <input
        type="search"
        aria-label="搜索组织或部门"
        placeholder="搜索组织或部门"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <ErrorText error={directory.error} />
      <section aria-label="组织归属">
        <strong>组织归属</strong>
        <div className="choice-list">
          {orgs.map((org) => checkbox("organizations", org, org))}
          {query && !orgs.length && <small>未找到匹配的组织</small>}
        </div>
      </section>
      {!!tree.roots.length && (
        <section aria-label="部门树">
          <strong>部门树</strong>
          <div className="choice-list">
            <ul>{tree.roots.map(branch)}</ul>
            {matches && !matches.visible.size && <small>未找到匹配的部门</small>}
          </div>
          {matches?.truncated && <small>最多显示 {searchLimit} 个部门，请细化搜索。</small>}
        </section>
      )}
    </div>
  );
}
