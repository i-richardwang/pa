import type { KernelOrgDepartment } from "@pa/kernel/protocol";
import { Building2, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { orgScopeLabel } from "../../view_edit.ts";
import {
  CheckRow,
  ControlPopup,
  PopupFooter,
  primaryButton,
  quietButton,
  SearchField,
} from "../control_kit.tsx";
import type { EditControlProps } from "./control_props.ts";

const ORG_PAGE = 200;

export function OrgControl({ payload, host, edit }: EditControlProps) {
  const scope = payload.view_spec.org_scope;
  // One clause is what this control writes and can edit; several start a new choice.
  const chosen = scope?.length === 1 ? scope[0] : undefined;
  const directory = host.orgDirectory ?? { organizations: [], departments: [] };
  const [open, setOpen] = useState(false);
  const [orgs, setOrgs] = useState<string[]>([]);
  const [depts, setDepts] = useState<string[]>([]);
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
  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((v) => v !== id) : [...list, id];
  const apply = (organizations: string[], department_ids: string[]) => {
    setOpen(false);
    edit({
      org_scope:
        organizations.length + department_ids.length > 0
          ? [{ kind: "scoped", organizations, department_ids }]
          : null,
    });
  };
  return (
    <ControlPopup
      icon={<Building2 />}
      label={orgScopeLabel(scope, directory.departments)}
      popupLabel="选择组织范围"
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setOrgs(chosen?.organizations ?? []);
          setDepts(chosen?.department_ids ?? []);
          setNeedle("");
        }
        setOpen(next);
      }}
      disabled={host.busy}
      wide
    >
      <SearchField label="搜索组织或部门" value={needle} onChange={setNeedle} />
      <div className="mt-1 max-h-72 space-y-0.5 overflow-y-auto">
        {directory.organizations
          .filter((org) => !query || org.toLowerCase().includes(query))
          .map((org) => (
            <CheckRow
              key={`org:${org}`}
              checked={orgs.includes(org)}
              onToggle={() => setOrgs(toggle(orgs, org))}
            >
              {org}
            </CheckRow>
          ))}
        {rows.slice(0, ORG_PAGE).map(({ dept, depth }) => {
          const branch = !query && children.has(dept.department_id);
          const openBranch = expanded.has(dept.department_id);
          return (
            <div
              key={dept.department_id}
              className="flex items-center"
              style={{ paddingInlineStart: depth * 14 }}
            >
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
              <CheckRow
                checked={depts.includes(dept.department_id)}
                onToggle={() => setDepts(toggle(depts, dept.department_id))}
              >
                {dept.department_name}
              </CheckRow>
            </div>
          );
        })}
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
    </ControlPopup>
  );
}
