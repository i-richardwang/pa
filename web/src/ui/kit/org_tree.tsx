import { LoadingMark } from "@pa/result-view";
import type {
  KernelOrgDepartment,
  KernelOrgDirectoryView,
  OrgSelection,
} from "@pa/kernel/protocol";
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

type DepartmentChildren = Map<string | null, OrgDepartment[]>;

const DEFAULT_PAGE_SIZE = 200;

function searchTree(
  departments: Map<string, OrgDepartment>,
  query: string,
  pageSize: number,
): { children: DepartmentChildren; truncated: boolean } {
  const visible = new Map<string, OrgDepartment>();
  let truncated = false;
  for (const dept of departments.values()) {
    if (![dept.department_name, dept.department_id].some((s) => s.toLowerCase().includes(query))) {
      continue;
    }
    const branch: OrgDepartment[] = [];
    for (
      let node: OrgDepartment | undefined = dept;
      node && !visible.has(node.department_id);
      node = node.parent_id === null ? undefined : departments.get(node.parent_id)
    ) {
      branch.push(node);
    }
    if (visible.size + branch.length > pageSize) {
      truncated = true;
      break;
    }
    for (const item of branch.reverse()) {
      visible.set(item.department_id, item);
    }
  }
  return { children: Map.groupBy(visible.values(), (d) => d.parent_id), truncated };
}

function* visibleRows(
  children: DepartmentChildren,
  expanded?: Set<string>,
  parent: string | null = null,
  depth = 0,
): Generator<{ dept: OrgDepartment; depth: number }> {
  for (const dept of children.get(parent) ?? []) {
    yield { dept, depth };
    if (!expanded || expanded.has(dept.department_id)) {
      yield* visibleRows(children, expanded, dept.department_id, depth + 1);
    }
  }
}

/** Counts the whole directory, which the scrolling list below shows only in part. */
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
  isLoading?: boolean;
  error?: unknown;
  /** Loads the directory again after it failed. */
  onRetry?: () => void;
  pageSize?: number;
  maxHeightClassName?: string;
  className?: string;
};

export function OrgTree({
  value,
  onChange,
  directory,
  isLoading = false,
  error,
  onRetry,
  pageSize = DEFAULT_PAGE_SIZE,
  maxHeightClassName,
  className,
}: OrgTreeProps): React.ReactElement {
  const baseId = useId();
  const [search, setSearch] = useState("");
  const [unsearchedHeight, setUnsearchedHeight] = useState<number>();
  const departmentList = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const [extraLimit, setExtraLimit] = useState(0);
  const limit = pageSize + extraLimit;

  const { byId, children } = useMemo(() => {
    const departments = directory?.departments ?? [];
    return {
      byId: new Map(departments.map((dept) => [dept.department_id, dept])),
      children: Map.groupBy(departments, (dept) => dept.parent_id),
    };
  }, [directory]);

  const query = search.trim().toLowerCase();
  const matches = useMemo(
    () => (query ? searchTree(byId, query, pageSize) : undefined),
    [byId, query, pageSize],
  );

  const rows: Array<{ dept: OrgDepartment; depth: number }> = [];
  for (const item of visibleRows(matches?.children ?? children, matches ? undefined : expanded)) {
    rows.push(item);
    if (rows.length === (matches ? pageSize : limit)) break;
  }

  let visibleCount = children.get(null)?.length ?? 0;
  if (!matches) {
    for (const id of expanded) {
      let parent = byId.get(id)?.parent_id;
      while (parent != null && expanded.has(parent)) {
        parent = byId.get(parent)?.parent_id;
      }
      if (parent === null) visibleCount += children.get(id)?.length ?? 0;
    }
  }

  const selectedOrgs = new Set(value.organizations);
  const selectedDepts = new Set(value.department_ids);
  const selected = { organizations: selectedOrgs, department_ids: selectedDepts };

  function toggle(field: keyof OrgSelection, id: string): void {
    const ids = new Set(selected[field]);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    onChange({ ...value, [field]: [...ids] });
  }

  function toggleExpanded(id: string): void {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const orgs = directory?.organizations.filter((org) => org.toLowerCase().includes(query)) ?? [];
  const hasDirectory = Boolean(directory?.organizations.length || byId.size);
  const hasSelected = Boolean(value.organizations?.length || value.department_ids?.length);
  const errMsg = errorText(error);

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
              const name = field === "organizations" ? id : (byId.get(id)?.department_name ?? id);
              return (
                <Badge
                  aria-label={`移除${field === "organizations" ? "组织" : "部门"}${name}`}
                  className="h-6 max-w-full gap-1 px-2 text-primary"
                  key={`${field}:${id}`}
                  onClick={() => toggle(field, id)}
                  render={<button type="button" />}
                >
                  <span className="min-w-0 truncate">{name}</span>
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
              暂无可选组织或部门
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : null}

      {hasDirectory ? (
        <SearchInput
          aria-label="搜索组织或部门"
          onChange={(e) => {
            if (!search) setUnsearchedHeight(departmentList.current?.offsetHeight);
            setSearch(e.target.value);
          }}
          placeholder="搜索组织或部门"
          value={search}
        />
      ) : null}

      {directory?.organizations.length ? (
        <section aria-label="组织" className="flex flex-col gap-1.5">
          <TreeHeading count={directory.organizations.length}>组织</TreeHeading>
          <ScrollArea className="max-h-48" scrollFade>
            <div className="flex flex-col gap-0.5 pr-1">
              {orgs.map((org, idx) => {
                const inputId = `${baseId}-org-${idx}`;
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
              {orgs.length === 0 ? (
                <Empty className="py-3 md:py-3">
                  <EmptyHeader>
                    <EmptyDescription>未找到匹配的组织</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : null}
            </div>
          </ScrollArea>
        </section>
      ) : null}

      {byId.size > 0 ? (
        <section aria-label="部门" className="flex min-h-0 flex-col gap-1.5">
          <TreeHeading count={byId.size}>部门</TreeHeading>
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
                // A selected ancestor already grants this department through its id path.
                const covered = dept.department_id_path
                  .split("/")
                  .some((ancestor) => ancestor !== id && selectedDepts.has(ancestor));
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
                        "flex min-w-0 cursor-pointer items-center gap-2 py-1 text-primary text-xs",
                        !unfolds && "flex-1",
                      )}
                      htmlFor={inputId}
                    >
                      <Checkbox
                        checked={selectedDepts.has(id)}
                        id={inputId}
                        onCheckedChange={() => toggle("department_ids", id)}
                      />
                      <span className="min-w-0 truncate">{name}</span>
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
                    {covered ? <Badge className="ml-auto shrink-0">已含于上级</Badge> : null}
                  </li>
                );
              })}
            </ul>
            {matches && rows.length === 0 ? (
              <Empty className="py-4 md:py-4">
                <EmptyHeader>
                  <EmptyDescription>未找到匹配的部门</EmptyDescription>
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
                  显示更多（还有 {visibleCount - limit} 个部门）
                </Button>
              </div>
            ) : null}
          </ScrollArea>
          {matches?.truncated ? (
            <p className="text-secondary text-2xs">最多显示 {pageSize} 个部门，请细化搜索。</p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
