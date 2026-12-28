import type {
  KernelOrgDepartment,
  KernelOrgDirectoryView,
  OrgSelection,
  OrgScopeSource,
} from "@pa/kernel/protocol";
import {
  buildOrgDirectoryModel,
  countVisibleOrgRows,
  hasSelectedAncestor,
  isNodeExplicitlySelected,
  LoadingMark,
  ORG_HISTORY_ATTRIBUTION_NOTE,
  representedOrgOf,
  searchOrgTree,
  visibleOrgRows,
} from "@pa/result-view";
import { ChevronRightIcon, XIcon } from "lucide-react";
import type * as React from "react";
import { useId, useMemo, useRef, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { Alert, AlertTitle } from "#/ui/primitives/alert";
import { Badge } from "#/ui/primitives/badge";
import { Button } from "#/ui/primitives/button";
import { Checkbox } from "#/ui/primitives/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "#/ui/primitives/empty";
import { ScrollArea } from "#/ui/primitives/scroll-area";
import { SearchInput } from "./search_input.tsx";

export type OrgDirectory = KernelOrgDirectoryView;
export type OrgDepartment = KernelOrgDepartment;

const DEFAULT_PAGE_SIZE = 200;

function TreeHeading({ count, children }: { count: number; children: string }): React.ReactElement {
  return (
    <h4 className="font-book text-secondary text-2xs">
      {children}
      <span className="ml-1.5 font-normal text-tertiary tabular-nums">{count}</span>
    </h4>
  );
}

type OrgTreeProps = {
  value: OrgSelection;
  onChange: (value: OrgSelection) => void;
  directory?: OrgDirectory | null;
  departmentLabels?: Readonly<Record<string, string>>;
  sourceGroups?: readonly (readonly OrgScopeSource[])[];
  isLoading?: boolean;
  error?: unknown;
  /** Loads the directory again after it failed. */
  onRetry?: () => void;
  pageSize?: number;
  maxHeightClassName?: string;
  /** Places standalone organizations beside the tree when both sections exist. */
  layout?: "stack" | "split";
  className?: string;
};

export function OrgTree({
  value,
  onChange,
  directory,
  departmentLabels,
  sourceGroups,
  isLoading = false,
  error,
  onRetry,
  pageSize = DEFAULT_PAGE_SIZE,
  maxHeightClassName,
  layout = "stack",
  className,
}: OrgTreeProps): React.ReactElement {
  const baseId = useId();
  const [search, setSearch] = useState("");
  const [unsearchedHeight, setUnsearchedHeight] = useState<number>();
  const departmentList = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const [extraLimit, setExtraLimit] = useState(0);
  const [searchExtraLimit, setSearchExtraLimit] = useState(0);
  const limit = pageSize + extraLimit;
  const searchLimit = pageSize + searchExtraLimit;

  const model = useMemo(
    () => buildOrgDirectoryModel(directory, sourceGroups),
    [directory, sourceGroups],
  );
  const { byId, children, orgSet, standaloneGroups, hasUnifiedOrgNodes, supportsDepartments } =
    model;

  const query = search.trim().toLowerCase();
  const matches = useMemo(
    () => (query ? searchOrgTree(byId, query, searchLimit) : undefined),
    [byId, query, searchLimit],
  );

  const rows: Array<{ dept: OrgDepartment; depth: number }> = [];
  if (matches) {
    for (const item of visibleOrgRows(matches.children)) {
      rows.push(item);
    }
  } else {
    for (const item of visibleOrgRows(children, expanded)) {
      rows.push(item);
      if (rows.length === limit) break;
    }
  }

  const visibleCount = matches ? 0 : countVisibleOrgRows(children, byId, expanded);

  const selectedOrgs = new Set(value.organizations);
  const selectedDepts = new Set(value.department_ids);
  const selected = { organizations: selectedOrgs, department_ids: selectedDepts };

  function toggle(field: keyof OrgSelection, id: string): void {
    const ids = new Set(selected[field]);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    onChange({ ...value, [field]: [...ids] });
  }

  function toggleNode(dept: OrgDepartment, inherited: boolean): void {
    if (inherited) return;
    const rep = representedOrgOf(dept, orgSet);
    if (rep !== undefined) toggle("organizations", rep);
    else toggle("department_ids", dept.department_id);
  }

  function toggleExpanded(id: string): void {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const hasDirectory = orgSet.size + byId.size > 0;
  const hasSelected = Boolean(value.organizations?.length || value.department_ids?.length);
  const hasBothSections = standaloneGroups.length > 0 && byId.size > 0;
  const errMsg = errorText(error);
  const scopeLabel = supportsDepartments ? "组织或部门" : "组织";
  const searchLabel = `搜索${scopeLabel}`;
  const treeHeading = hasUnifiedOrgNodes ? "组织架构" : "部门";

  const standaloneSection = standaloneGroups.length > 0 && (
    <div className="flex min-w-0 flex-col gap-3">
      {standaloneGroups.map(({ label, names }, index) => {
        const matches = names.filter((name) => name.toLowerCase().includes(query));
        return (
          <section key={label} aria-label={label} className="flex min-w-0 flex-col gap-1.5">
            <TreeHeading count={names.length}>{label}</TreeHeading>
            <ScrollArea className="max-h-48" scrollFade>
              <div className="flex flex-col gap-0.5 pr-1">
                {matches.map((org, idx) => {
                  const inputId = `${baseId}-org-${index}-${idx}`;
                  return (
                    <label
                      className="flex min-h-7 cursor-pointer items-center gap-2 rounded-md pr-1.5 text-primary text-xs transition-colors hover:bg-trans-5"
                      htmlFor={inputId}
                      key={org}
                    >
                      <Checkbox
                        checked={selectedOrgs.has(org)}
                        id={inputId}
                        onCheckedChange={() => toggle("organizations", org)}
                      />
                      <span className="min-w-0 truncate">{org}</span>
                    </label>
                  );
                })}
                {matches.length === 0 && (
                  <Empty className="py-3 md:py-3">
                    <EmptyHeader>
                      <EmptyDescription>未找到匹配的{label}</EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                )}
              </div>
            </ScrollArea>
          </section>
        );
      })}
    </div>
  );

  const treeSection =
    byId.size > 0 ? (
      <section aria-label={treeHeading} className="flex min-h-0 min-w-0 flex-col gap-1.5">
        <TreeHeading count={hasUnifiedOrgNodes ? (children.get(null)?.length ?? 0) : byId.size}>
          {treeHeading}
        </TreeHeading>
        {/* Matches are fewer than departments: the list keeps its height, so what surrounds it stays put. */}
        <ScrollArea
          className={cn("max-h-72", maxHeightClassName)}
          ref={departmentList}
          scrollFade
          style={query ? { minHeight: unsearchedHeight } : undefined}
        >
          <ul className="flex flex-col gap-0.5 pr-1">
            {rows.map(({ dept, depth }) => {
              const { department_id: id, department_name: name } = dept;
              // Search results come already unfolded.
              const unfolds = !matches && children.has(id);
              const open = expanded.has(id);
              const explicitlySelected = isNodeExplicitlySelected(
                dept,
                selectedOrgs,
                selectedDepts,
                orgSet,
              );
              const inherited =
                !explicitlySelected &&
                hasSelectedAncestor(dept, byId, selectedOrgs, selectedDepts, orgSet);
              const inputId = `${baseId}-dept-${id}`;
              return (
                <li
                  className="flex min-h-7 items-center gap-1 rounded-md pr-2 transition-colors hover:bg-trans-5"
                  data-depth={depth}
                  key={id}
                  style={{ paddingInlineStart: `${depth * 1.5}rem` }}
                >
                  <label
                    className={cn(
                      "flex min-w-0 items-center gap-2 py-1 text-xs",
                      inherited ? "cursor-default text-secondary" : "cursor-pointer text-primary",
                      !unfolds && "flex-1",
                    )}
                    htmlFor={inputId}
                  >
                    <Checkbox
                      checked={explicitlySelected || inherited}
                      disabled={inherited}
                      id={inputId}
                      onCheckedChange={() => toggleNode(dept, inherited)}
                    />
                    <span className="min-w-0 truncate">{name}</span>
                    {dept.tier_label ? (
                      <span className="shrink-0 text-2xs text-tertiary">{dept.tier_label}</span>
                    ) : null}
                  </label>
                  {unfolds ? (
                    <Button
                      aria-expanded={open}
                      aria-label={`${open ? "收起" : "展开"}${name}`}
                      className="shrink-0"
                      onClick={() => toggleExpanded(id)}
                      size="icon-xs"
                      variant="tertiary-subtle"
                    >
                      <ChevronRightIcon
                        aria-hidden="true"
                        className={cn("transition-transform", open && "rotate-90")}
                      />
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {matches && rows.length === 0 ? (
            <Empty className="py-4 md:py-4">
              <EmptyHeader>
                <EmptyDescription>
                  未找到匹配的{hasUnifiedOrgNodes ? scopeLabel : "部门"}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : null}
          {!matches && visibleCount > limit ? (
            <div className="pt-2">
              <Button
                onClick={() => setExtraLimit((count) => count + pageSize)}
                size="xs"
                variant="secondary"
              >
                显示更多（还有 {visibleCount - limit} 个{supportsDepartments ? "部门" : "组织"}）
              </Button>
            </div>
          ) : null}
          {matches?.truncated ? (
            <div className="pt-2">
              <Button
                onClick={() => setSearchExtraLimit((count) => count + pageSize)}
                size="xs"
                variant="secondary"
              >
                显示更多（还有 {matches.totalMatches - matches.matchedCount} 个匹配）
              </Button>
            </div>
          ) : null}
        </ScrollArea>
      </section>
    ) : null;

  return (
    <div className={cn("flex min-w-0 flex-col gap-3", className)} data-slot="org-tree">
      {hasSelected ? (
        <section
          aria-label="已选范围"
          className="flex flex-wrap items-center gap-1.5"
          data-slot="org-tree-selected"
        >
          {(["organizations", "department_ids"] as const).flatMap((field) =>
            (value[field] ?? []).map((id) => {
              const { label: name, note: legacyNote } = model.selectedItem(
                field,
                id,
                departmentLabels,
              );
              return (
                <Badge
                  aria-label={`移除${field === "organizations" ? "组织" : "部门"}${name}`}
                  className="h-6 max-w-full gap-1 px-2 text-primary"
                  key={`${field}:${id}`}
                  onClick={() => toggle(field, id)}
                  render={<button type="button" />}
                >
                  <span className="min-w-0 truncate">{name}</span>
                  {legacyNote ? (
                    <span className="shrink-0 text-2xs text-secondary">{legacyNote}</span>
                  ) : null}
                  <XIcon aria-hidden="true" className="size-3 shrink-0 text-secondary" />
                </Badge>
              );
            }),
          )}
          <Button
            onClick={() => onChange({ organizations: [], department_ids: [] })}
            size="xs"
            variant="tertiary"
          >
            清除选择
          </Button>
        </section>
      ) : null}

      {isLoading && !directory ? (
        <div className="flex items-center gap-2 py-4 text-secondary text-xs" role="status">
          <LoadingMark decorative size="small" />
          <span>正在加载组织目录…</span>
        </div>
      ) : null}

      {errMsg ? (
        <Alert variant="error">
          <AlertTitle>{errMsg}</AlertTitle>
          {onRetry ? (
            <div className="-my-1 max-sm:col-start-2 max-sm:-ml-3" data-slot="alert-action">
              <Button onClick={onRetry} size="xs" variant="tertiary">
                重试
              </Button>
            </div>
          ) : null}
        </Alert>
      ) : null}

      {directory && !hasDirectory ? (
        <Empty className="py-6 md:py-8">
          <EmptyHeader>
            <EmptyTitle className="font-normal text-secondary text-xs">
              暂无可选{scopeLabel}
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : null}

      {hasDirectory ? (
        <SearchInput
          aria-label={searchLabel}
          onValueChange={(next) => {
            if (!search) setUnsearchedHeight(departmentList.current?.offsetHeight);
            setSearch(next);
            setSearchExtraLimit(0);
          }}
          placeholder={searchLabel}
          value={search}
        />
      ) : null}

      {standaloneSection || treeSection ? (
        <div
          className={cn(
            layout === "split" && hasBothSections
              ? hasUnifiedOrgNodes
                ? "grid min-w-0 items-start gap-x-6 gap-y-3 sm:grid-cols-[3fr_2fr]"
                : "grid min-w-0 items-start gap-x-6 gap-y-3 sm:grid-cols-[2fr_3fr]"
              : "flex min-w-0 flex-col gap-3",
          )}
          data-slot="org-tree-sections"
        >
          {hasUnifiedOrgNodes ? (
            <>
              {treeSection}
              {standaloneSection}
            </>
          ) : (
            <>
              {standaloneSection}
              {treeSection}
            </>
          )}
        </div>
      ) : null}

      {hasDirectory ? (
        <p className="text-2xs text-secondary">
          {supportsDepartments ? ORG_HISTORY_ATTRIBUTION_NOTE : "当前视图仅支持按组织筛选。"}
        </p>
      ) : null}
    </div>
  );
}
