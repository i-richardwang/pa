import type { KernelOrgDepartment } from "@pa/kernel/protocol";
import { ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { orgScopeLabel } from "../../view_edit.ts";
import {
  CheckRow,
  ListNote,
  PopupFooter,
  primaryButton,
  quietButton,
  SearchField,
} from "../control_kit.tsx";
import type { ControlProps, PanelProps } from "./control_props.ts";

const ORG_PAGE = 200;

/** Organizations and departments are two lists, not one tree: each opens under its own name. */
function ListHeading({ children }: { children: string }) {
  return <p className="px-2 pt-2 pb-1 font-book text-2xs text-secondary">{children}</p>;
}

export function orgSummary({ payload, host }: ControlProps): string | undefined {
  const scope = payload.view_spec.org_scope;
  return scope && orgScopeLabel(scope, host.orgDirectory?.departments ?? []);
}

export function OrgPanel({ payload, host, edit, close }: PanelProps) {
  const scope = payload.view_spec.org_scope;
  // One clause is what this control writes and can edit; several start a new choice.
  const chosen = scope?.length === 1 ? scope[0] : undefined;
  const directory = host.orgDirectory ?? { organizations: [], departments: [] };
  const [orgs, setOrgs] = useState<string[]>(chosen?.organizations ?? []);
  const [depts, setDepts] = useState<string[]>(chosen?.department_ids ?? []);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [needle, setNeedle] = useState("");
  const children = useMemo(
    () => Map.groupBy(directory.departments, (d) => d.parent_id),
    [directory.departments],
  );
  const query = needle.trim().toLowerCase();
  const rows: { dept: KernelOrgDepartment; depth: number }[] = [];
  if (query) {
    for (const dept of directory.departments)
      if (`${dept.department_name} ${dept.department_id}`.toLowerCase().includes(query))
        rows.push({ dept, depth: 0 });
  } else {
    const walk = (parent: string | null, depth: number) => {
      for (const dept of children.get(parent) ?? []) {
        rows.push({ dept, depth });
        if (expanded.has(dept.department_id)) walk(dept.department_id, depth + 1);
      }
    };
    walk(null, 0);
  }
  const organizations = directory.organizations.filter(
    (org) => !query || org.toLowerCase().includes(query),
  );
  // Without a branch to open there is no arrow, and nothing to leave room for.
  const branches = !query && rows.some(({ dept }) => children.has(dept.department_id));
  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((v) => v !== id) : [...list, id];
  const apply = (organizations: string[], department_ids: string[]) => {
    close();
    edit({
      org_scope:
        organizations.length + department_ids.length > 0
          ? [{ kind: "scoped", organizations, department_ids }]
          : null,
    });
  };
  return (
    <>
      <SearchField label="搜索组织或部门" value={needle} onChange={setNeedle} />
      <div className="mt-1 pa-fade-y max-h-72 space-y-0.5 overflow-y-auto">
        {organizations.length > 0 && <ListHeading>组织</ListHeading>}
        {organizations.map((org) => (
          <CheckRow
            key={`org:${org}`}
            checked={orgs.includes(org)}
            onToggle={() => setOrgs(toggle(orgs, org))}
          >
            {org}
          </CheckRow>
        ))}
        {rows.length > 0 && <ListHeading>部门</ListHeading>}
        {rows.slice(0, ORG_PAGE).map(({ dept, depth }) => {
          const branch = !query && children.has(dept.department_id);
          const openBranch = expanded.has(dept.department_id);
          return (
            <div
              key={dept.department_id}
              className="flex items-center"
              style={{ paddingInlineStart: depth * 14 }}
            >
              {branches && (
                <button
                  type="button"
                  aria-label={`${openBranch ? "收起" : "展开"} ${dept.department_name}`}
                  aria-expanded={branch ? openBranch : undefined}
                  disabled={!branch}
                  onClick={() =>
                    setExpanded((prev) => {
                      const next = new Set(prev);
                      if (!next.delete(dept.department_id)) next.add(dept.department_id);
                      return next;
                    })
                  }
                  className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-sm text-tertiary hover:text-primary disabled:invisible pa-focus"
                >
                  <ChevronRight
                    className={`size-3 transition-transform ${openBranch ? "rotate-90" : ""}`}
                  />
                </button>
              )}
              <CheckRow
                checked={depts.includes(dept.department_id)}
                onToggle={() => setDepts(toggle(depts, dept.department_id))}
              >
                {dept.department_name}
              </CheckRow>
            </div>
          );
        })}
        {organizations.length + rows.length === 0 && (
          <ListNote>{query ? "没有匹配的组织或部门" : "没有可选的组织或部门"}</ListNote>
        )}
        {rows.length > ORG_PAGE && (
          <p className="px-2 py-1 text-2xs text-secondary">
            仅显示前 {ORG_PAGE} 个部门，请搜索以缩小范围
          </p>
        )}
      </div>
      <PopupFooter
        note={orgs.length + depts.length ? `已选 ${orgs.length + depts.length} 项` : "全部可见组织"}
      >
        {scope && (
          <button type="button" className={quietButton} onClick={() => apply([], [])}>
            清除组织范围
          </button>
        )}
        <button type="button" className={primaryButton} onClick={() => apply(orgs, depts)}>
          应用范围
        </button>
      </PopupFooter>
    </>
  );
}
