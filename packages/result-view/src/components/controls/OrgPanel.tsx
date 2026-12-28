import { type KernelOrgDepartment, orgScopeIssue } from "@pa/kernel/protocol";
import { ChevronRight, X } from "lucide-react";
import { useMemo, useState } from "react";
import {
  buildOrgDirectoryModel,
  countVisibleOrgRows,
  hasSelectedAncestor,
  isNodeExplicitlySelected,
  ORG_HISTORY_ATTRIBUTION_NOTE,
  representedOrgOf,
  searchOrgTree,
  visibleOrgRows,
} from "../../org_directory_model.ts";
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

function ListHeading({ children }: { children: string }) {
  return <p className="px-2 pt-2 pb-1 font-book text-2xs text-secondary">{children}</p>;
}

export function orgSummary({ payload }: ControlProps): string | undefined {
  const scope = payload.view_spec.org_scope;
  return scope && orgScopeLabel(scope, payload.department_labels);
}

export function OrgPanel({ payload, host, edit, close }: PanelProps) {
  const scope = payload.view_spec.org_scope;
  // One clause is what this control writes and can edit; several start a new choice.
  const chosen = scope?.length === 1 ? scope[0] : undefined;
  const directory = host.orgDirectory ?? { organizations: [], departments: [] };
  const [orgs, setOrgs] = useState<string[]>(chosen?.organizations ?? []);
  const [depts, setDepts] = useState<string[]>(chosen?.department_ids ?? []);
  const [showHistory, setShowHistory] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [needle, setNeedle] = useState("");
  const [extraLimit, setExtraLimit] = useState(0);
  const [searchExtraLimit, setSearchExtraLimit] = useState(0);

  const sources = payload.controls?.org_sources;
  const model = useMemo(() => buildOrgDirectoryModel(directory, sources), [directory, sources]);
  const { byId, children, orgSet, standaloneGroups, hasUnifiedOrgNodes, supportsDepartments } =
    model;
  const issue =
    sources && orgScopeIssue({ organizations: orgs, department_ids: depts }, sources, directory);
  const query = needle.trim().toLowerCase();
  const limit = ORG_PAGE + extraLimit;
  const searchLimit = ORG_PAGE + searchExtraLimit;

  const searched = useMemo(
    () => (query ? searchOrgTree(byId, query, searchLimit) : undefined),
    [byId, query, searchLimit],
  );
  const displayedRows: { dept: KernelOrgDepartment; depth: number }[] = [];
  if (searched) {
    for (const item of visibleOrgRows(searched.children)) {
      displayedRows.push(item);
    }
  } else {
    for (const item of visibleOrgRows(children, expanded)) {
      displayedRows.push(item);
      if (displayedRows.length === limit) break;
    }
  }
  const totalVisible = searched ? 0 : countVisibleOrgRows(children, byId, expanded);
  const remainingCount = searched
    ? searched.truncated
      ? searched.totalMatches - searched.matchedCount
      : 0
    : Math.max(0, totalVisible - limit);

  const visibleGroups = standaloneGroups.flatMap(({ label, names }) => {
    const matches = names.filter((org) => org.toLowerCase().includes(query));
    return matches.length > 0 ? [{ label, names: matches }] : [];
  });
  const selectedOrgs = useMemo(() => new Set(orgs), [orgs]);
  const selectedDepts = useMemo(() => new Set(depts), [depts]);

  const unavailableItems = (["organizations", "department_ids"] as const).flatMap((field) => {
    const ids = field === "organizations" ? orgs : depts;
    return ids.flatMap((id) => {
      const { label, note } = model.selectedItem(field, id, payload.department_labels);
      return note ? [{ field, id, label, note }] : [];
    });
  });

  // Without a branch to open there is no arrow, and nothing to leave room for.
  const branches = !query && displayedRows.some(({ dept }) => children.has(dept.department_id));
  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((v) => v !== id) : [...list, id];
  const toggleNode = (dept: KernelOrgDepartment, inherited: boolean) => {
    if (inherited) return;
    const rep = representedOrgOf(dept, orgSet);
    if (rep !== undefined) setOrgs((prev) => toggle(prev, rep));
    else setDepts((prev) => toggle(prev, dept.department_id));
  };
  const apply = (organizations: string[], department_ids: string[]) => {
    close();
    edit({
      org_scope:
        organizations.length + department_ids.length > 0
          ? [{ kind: "scoped", organizations, department_ids }]
          : null,
    });
  };

  const hasDirectory = orgSet.size + byId.size > 0;
  const scopeLabel = supportsDepartments ? "组织或部门" : "组织";
  const showTreeHeading = hasUnifiedOrgNodes
    ? visibleGroups.length > 0 && displayedRows.length > 0
    : displayedRows.length > 0;

  const standaloneList = visibleGroups.map(({ label, names }) => (
    <section key={label} aria-label={label}>
      <ListHeading>{label}</ListHeading>
      {names.map((org) => (
        <CheckRow
          key={org}
          checked={selectedOrgs.has(org)}
          onToggle={() => setOrgs((prev) => toggle(prev, org))}
        >
          {org}
        </CheckRow>
      ))}
    </section>
  ));

  const treeList = displayedRows.length > 0 && (
    <>
      {showTreeHeading && <ListHeading>{hasUnifiedOrgNodes ? "组织架构" : "部门"}</ListHeading>}
      {displayedRows.map(({ dept, depth }) => {
        const branch = !query && children.has(dept.department_id);
        const openBranch = expanded.has(dept.department_id);
        const explicitlySelected = isNodeExplicitlySelected(
          dept,
          selectedOrgs,
          selectedDepts,
          orgSet,
        );
        const inherited =
          !explicitlySelected &&
          hasSelectedAncestor(dept, byId, selectedOrgs, selectedDepts, orgSet);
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
              checked={explicitlySelected || inherited}
              disabled={inherited}
              note={dept.tier_label}
              onToggle={() => toggleNode(dept, inherited)}
            >
              {dept.department_name}
            </CheckRow>
          </div>
        );
      })}
    </>
  );

  return (
    <>
      <SearchField
        label={`搜索${scopeLabel}`}
        value={needle}
        onChange={(next) => {
          setNeedle(next);
          setSearchExtraLimit(0);
        }}
      />
      {!supportsDepartments && !issue && <ListNote>当前指标仅支持按组织筛选。</ListNote>}
      {issue && <ListNote>{issue}</ListNote>}
      {unavailableItems.length > 0 && (
        <section
          aria-label="无法重新选择的范围"
          data-slot="org-unavailable"
          className="mt-2 rounded-md border border-trans-10 bg-trans-2 p-1.5"
        >
          <p className="mb-1 px-0.5 text-2xs text-secondary">请先移除不可用范围，再应用新选择</p>
          <div className="flex flex-wrap gap-1">
            {unavailableItems.map((item) => (
              <button
                key={`${item.field}:${item.id}`}
                type="button"
                aria-label={`移除${item.field === "organizations" ? "组织" : "部门"} ${item.label}`}
                onClick={() =>
                  item.field === "organizations"
                    ? setOrgs((prev) => prev.filter((v) => v !== item.id))
                    : setDepts((prev) => prev.filter((v) => v !== item.id))
                }
                className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-sm border border-trans-10 bg-surface-primary px-1.5 py-0.5 text-2xs text-primary hover:bg-trans-5 pa-focus"
              >
                <span className="min-w-0 truncate">{item.label}</span>
                <span className="shrink-0 text-tertiary">{item.note}</span>
                <X aria-hidden="true" className="size-3 shrink-0 text-secondary" />
              </button>
            ))}
          </div>
        </section>
      )}
      <div className="mt-1 pa-fade-y max-h-72 space-y-0.5 overflow-y-auto">
        {hasUnifiedOrgNodes ? (
          <>
            {treeList}
            {standaloneList}
          </>
        ) : (
          <>
            {standaloneList}
            {treeList}
          </>
        )}
        {visibleGroups.length + displayedRows.length === 0 && (
          <ListNote>
            {query ? "没有匹配的" : "没有可选的"}
            {scopeLabel}
          </ListNote>
        )}
        {remainingCount > 0 && (
          <div className="px-2 py-1">
            <button
              type="button"
              className={quietButton}
              onClick={() =>
                searched
                  ? setSearchExtraLimit((c) => c + ORG_PAGE)
                  : setExtraLimit((c) => c + ORG_PAGE)
              }
            >
              {searched
                ? `显示更多（还有 ${remainingCount} 个匹配）`
                : `显示更多（还有 ${remainingCount} 个${supportsDepartments ? "部门" : "组织"}）`}
            </button>
          </div>
        )}
      </div>
      {hasDirectory && supportsDepartments && orgs.length + depts.length > 0 ? (
        <div className="mt-2 text-2xs text-secondary">
          <button
            type="button"
            className={quietButton}
            aria-expanded={showHistory}
            onClick={() => setShowHistory((open) => !open)}
          >
            <span className="flex items-center gap-1">
              历史数据按当时归属计算
              <ChevronRight aria-hidden className={showHistory ? "size-3 rotate-90" : "size-3"} />
            </span>
          </button>
          {showHistory ? <p className="mt-1 px-2">{ORG_HISTORY_ATTRIBUTION_NOTE}</p> : null}
        </div>
      ) : null}
      <PopupFooter
        note={
          orgs.length + depts.length
            ? `已选 ${orgs.length + depts.length} 项`
            : orgScopeLabel(undefined)
        }
      >
        {scope && (
          <button type="button" className={quietButton} onClick={() => apply([], [])}>
            清除组织范围
          </button>
        )}
        <button
          type="button"
          className={primaryButton}
          disabled={unavailableItems.length > 0}
          onClick={() => apply(orgs, depts)}
        >
          应用范围
        </button>
      </PopupFooter>
    </>
  );
}
