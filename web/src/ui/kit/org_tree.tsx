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
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";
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
  sources?: readonly OrgScopeSource[];
  isLoading?: boolean;
  error?: unknown;
  /** Loads the directory again after it failed. */
  onRetry?: () => void;
  pageSize?: number;
  maxHeightClassName?: string;
  /** Places standalone organizations beside the tree when both sections exist. */
  layout?: "stack" | "split";
  emptySelection?: React.ReactNode;
  className?: string;
};

export function OrgTree({
  value,
  onChange,
  directory,
  departmentLabels,
  sources,
  isLoading = false,
  error,
  onRetry,
  pageSize = DEFAULT_PAGE_SIZE,
  maxHeightClassName,
  layout = "stack",
  emptySelection,
  className,
}: OrgTreeProps): React.ReactElement {
  const baseId = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [unsearchedHeight, setUnsearchedHeight] = useState<number>();
  const departmentList = useRef<HTMLDivElement>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const [extraLimit, setExtraLimit] = useState(0);
  const [searchExtraLimit, setSearchExtraLimit] = useState(0);
  const limit = pageSize + extraLimit;
  const searchLimit = pageSize + searchExtraLimit;

  const model = useMemo(() => buildOrgDirectoryModel(directory, sources), [directory, sources]);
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
            <TreeHeading count={matches.length}>{label}</TreeHeading>
            <ScrollArea className="max-h-48" scrollFade>
              <div className="flex flex-col gap-0.5 pr-1">
                {matches.map((org, idx) => {
                  const inputId = `${baseId}-org-${index}-${idx}`;
                  return (
                    <label
                      className="flex min-h-8 cursor-pointer items-center gap-2 rounded-lg px-1 text-caption text-ink transition-colors hover:bg-hover pointer-coarse:min-h-10"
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
        <TreeHeading
          count={
            matches?.totalMatches ??
            (hasUnifiedOrgNodes ? (children.get(null)?.length ?? 0) : byId.size)
          }
        >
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
                  className="flex min-h-8 items-center gap-1 rounded-lg pr-1 transition-colors hover:bg-hover pointer-coarse:min-h-10"
                  data-depth={depth}
                  key={id}
                  style={{ paddingInlineStart: `min(${depth * 1.5}rem, 40%)` }}
                >
                  <label
                    className={cn(
                      "flex min-h-8 min-w-0 flex-1 items-center gap-2 py-1 pl-1 text-caption pointer-coarse:min-h-10",
                      inherited ? "cursor-default text-secondary" : "cursor-pointer text-primary",
                    )}
                    htmlFor={inputId}
                  >
                    <Checkbox
                      checked={explicitlySelected || inherited}
                      disabled={inherited}
                      id={inputId}
                      onCheckedChange={() => toggleNode(dept, inherited)}
                    />
                    <span className="min-w-0 truncate" title={name}>
                      {name}
                    </span>
                    {dept.tier_label && !name.endsWith(dept.tier_label) ? (
                      <span className="shrink-0 text-2xs text-tertiary">{dept.tier_label}</span>
                    ) : null}
                  </label>
                  {unfolds ? (
                    <Button
                      aria-expanded={open}
                      aria-label={`${open ? "收起" : "展开"}${name}`}
                      className="shrink-0 pointer-coarse:min-h-9 pointer-coarse:min-w-9"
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
      {isLoading && !directory ? (
        <div className="flex items-center gap-2 py-4 text-secondary text-xs" role="status">
          <LoadingMark decorative size="small" />
          <span>正在加载组织目录…</span>
        </div>
      ) : null}

      {errMsg ? (
        <Magpie.Alert tone="danger" title={errMsg} role="alert">
          {onRetry ? (
            <Button onClick={onRetry} size="xs" variant="tertiary">
              重试
            </Button>
          ) : null}
        </Magpie.Alert>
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
          ref={searchInput}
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

      {hasSelected ? (
        <section
          aria-label="已选范围"
          className="flex max-h-24 flex-wrap items-center gap-1.5 overflow-y-auto overscroll-contain p-0.5"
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
                <Magpie.Button
                  size="sm"
                  aria-label={`移除${field === "organizations" ? "组织" : "部门"}${name}`}
                  className="max-w-full gap-1"
                  data-remove-scope=""
                  icon={<XIcon aria-hidden />}
                  iconPosition="end"
                  key={`${field}:${id}`}
                  onClick={(event) => {
                    if (event.detail === 0) {
                      const key = event.currentTarget;
                      const next = key.nextElementSibling?.matches("[data-remove-scope]")
                        ? key.nextElementSibling
                        : key.previousElementSibling;
                      if (next instanceof HTMLElement) next.focus();
                      else searchInput.current?.focus();
                    }
                    toggle(field, id);
                  }}
                  type="button"
                >
                  <span className="min-w-0 truncate" title={name}>
                    {name}
                  </span>
                  {legacyNote ? (
                    <span className="shrink-0 text-2xs text-secondary">{legacyNote}</span>
                  ) : null}
                </Magpie.Button>
              );
            }),
          )}
          <Button
            onClick={(event) => {
              if (event.detail === 0) searchInput.current?.focus();
              onChange({ organizations: [], department_ids: [] });
            }}
            size="xs"
            variant="tertiary"
          >
            清除选择
          </Button>
        </section>
      ) : (
        emptySelection
      )}

      {hasDirectory && supportsDepartments && hasSelected ? (
        <div className="mt-2 text-2xs text-secondary">
          <Button
            size="xs"
            variant="tertiary-subtle"
            aria-expanded={showHistory}
            onClick={() => setShowHistory((open) => !open)}
          >
            <span className="flex items-center gap-1">
              历史数据按当时归属计算
              <ChevronRightIcon
                aria-hidden
                className={showHistory ? "size-3 rotate-90" : "size-3"}
              />
            </span>
          </Button>
          {showHistory ? <p className="mt-1 px-2">{ORG_HISTORY_ATTRIBUTION_NOTE}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
