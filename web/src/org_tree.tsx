import { useState } from "react";
import { type Catalog, useResource } from "./api.ts";
import { ErrorText } from "./ui.tsx";

type Selection = { organizations?: string[]; department_ids?: string[] };
export function OrgTree({
  value,
  onChange,
}: {
  value: Selection;
  onChange: (v: Selection) => void;
}) {
  const directory = useResource<Catalog["org_directory"]>("/api/catalog/org-directory");
  const [search, setSearch] = useState("");
  const matches = (text: unknown) =>
    String(text).toLowerCase().includes(search.trim().toLowerCase());
  function choice(field: keyof Selection, id: string, title: string, depth = 0) {
    const selected = value[field] ?? [];
    return (
      <label key={id} className="check" style={{ paddingInlineStart: depth * 12 }}>
        <input
          type="checkbox"
          checked={selected.includes(id)}
          onChange={(e) =>
            onChange({
              organizations: value.organizations ?? [],
              department_ids: value.department_ids ?? [],
              [field]: e.target.checked ? [...selected, id] : selected.filter((v) => v !== id),
            })
          }
        />
        {title}
      </label>
    );
  }
  return (
    <div className="orgtree">
      <input
        type="search"
        aria-label="搜索组织或部门"
        placeholder="搜索组织或部门"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <button type="button" onClick={() => onChange({ organizations: [], department_ids: [] })}>
        清除选择
      </button>
      <ErrorText error={directory.error} />
      <div className="choice-list">
        {directory.data?.organizations.map((org) => {
          const departments = directory.data.departments
            .filter(
              (d) =>
                d.organization === org &&
                (matches(org) || matches(d.department_name) || matches(d.department_id)),
            )
            .sort((a, b) =>
              String(a.department_id_path).localeCompare(String(b.department_id_path)),
            );
          if (!matches(org) && !departments.length) return null;
          return (
            <div key={org}>
              {choice("organizations", org, org)}
              {departments.map((d) =>
                choice(
                  "department_ids",
                  String(d.department_id),
                  String(d.department_name ?? d.department_id),
                  Math.max(1, String(d.department_id_path).split("/").filter(Boolean).length),
                ),
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
