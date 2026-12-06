import { orgSelectionLabels } from "#/lib/org_labels";
import type { BoardOrgOverride } from "#/lib/board_org_override";
import {
  type BoardDto,
  type CatalogDto,
  type OrgSelection,
  type TimeSpec,
  parseTimeParam,
  serializeTimeParam,
} from "@pa/semantic";

export type BoardListTab = "all" | "mine" | "official" | "archived";

export type BoardSearchParams = {
  time?: string;
  org?: string;
  dept?: string;
};

export type BoardFilterState = {
  time: TimeSpec | null;
  organizations: string[];
  department_ids: string[];
};

const CLEAR_TIME_SENTINEL = "none";
const CLEAR_LIST_SENTINEL = "*";

export function validateBoardListTab(raw: unknown): BoardListTab | undefined {
  if (raw === "all" || raw === "mine" || raw === "official" || raw === "archived") return raw;
  return undefined;
}

export function validateBoardSearch(search: Record<string, unknown>): BoardSearchParams {
  const next: BoardSearchParams = {};
  if (typeof search.time === "string" && search.time.trim().length > 0) {
    next.time = search.time.trim();
  }
  if (typeof search.org === "string" && search.org.trim().length > 0) {
    next.org = search.org.trim();
  }
  if (typeof search.dept === "string" && search.dept.trim().length > 0) {
    next.dept = search.dept.trim();
  }
  return next;
}

function escapeListItem(value: string): string {
  const escaped = value.replaceAll("%", "%25").replaceAll(",", "%2C");
  return escaped === CLEAR_LIST_SENTINEL ? "%2A" : escaped;
}

function unescapeListItem(value: string): string {
  return value.replaceAll("%2A", "*").replaceAll("%2C", ",").replaceAll("%25", "%");
}

export function serializeListParam(values: readonly string[]): string {
  return values.map(escapeListItem).join(",");
}

export function parseListParam(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed === CLEAR_LIST_SENTINEL) return [];
  const items = trimmed
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map(unescapeListItem);
  return [...new Set(items)];
}

export function defaultBoardFilters(defaults: BoardDto["default_filters"]): BoardFilterState {
  const useDefaultOrg = defaults.org_filter_enabled !== false;
  return {
    time: defaults.time ?? null,
    organizations: useDefaultOrg ? [...(defaults.organizations ?? [])] : [],
    department_ids: useDefaultOrg ? [...(defaults.department_ids ?? [])] : [],
  };
}

export function resolveBoardFilters(
  defaults: BoardDto["default_filters"],
  search: BoardSearchParams,
): BoardFilterState {
  const base = defaultBoardFilters(defaults);
  const parsedTime = parseTimeParam(search.time);
  const parsedOrgs = parseListParam(search.org);
  const parsedDepts = parseListParam(search.dept);

  return {
    time: parsedTime !== undefined ? parsedTime : base.time,
    organizations: parsedOrgs !== undefined ? parsedOrgs : base.organizations,
    department_ids: parsedDepts !== undefined ? parsedDepts : base.department_ids,
  };
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((item, idx) => item === right[idx]);
}

function sameTimeSpec(a: TimeSpec | null, b: TimeSpec | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return serializeTimeParam(a) === serializeTimeParam(b);
}

export function isFiltersMatchingDefault(
  filters: BoardFilterState,
  defaults: BoardDto["default_filters"],
): boolean {
  const base = defaultBoardFilters(defaults);
  return (
    sameTimeSpec(filters.time, base.time) &&
    sameStringList(filters.organizations, base.organizations) &&
    sameStringList(filters.department_ids, base.department_ids)
  );
}

export function boardFiltersToSearch(
  filters: BoardFilterState,
  defaults: BoardDto["default_filters"],
): BoardSearchParams {
  const base = defaultBoardFilters(defaults);
  const next: BoardSearchParams = {};

  if (!sameTimeSpec(filters.time, base.time)) {
    next.time = filters.time === null ? CLEAR_TIME_SENTINEL : serializeTimeParam(filters.time);
  }
  if (!sameStringList(filters.organizations, base.organizations)) {
    next.org =
      filters.organizations.length === 0
        ? CLEAR_LIST_SENTINEL
        : serializeListParam(filters.organizations);
  }
  if (!sameStringList(filters.department_ids, base.department_ids)) {
    next.dept =
      filters.department_ids.length === 0
        ? CLEAR_LIST_SENTINEL
        : serializeListParam(filters.department_ids);
  }
  return next;
}

export function normalizeBoardDefaults(defaults: BoardDto["default_filters"]) {
  return {
    time: defaults.time ?? null,
    organizations: [...(defaults.organizations ?? [])],
    department_ids: [...(defaults.department_ids ?? [])],
    org_filter_enabled: defaults.org_filter_enabled !== false,
  };
}

export function boardOrgOverride(
  filters: BoardFilterState,
  defaults: BoardDto["default_filters"] | undefined,
  { editing, explicitlyCleared }: { editing: boolean; explicitlyCleared: boolean },
): BoardOrgOverride {
  const base = defaults && defaultBoardFilters(defaults);
  const org = toEffectiveOrgFilter(filters);
  if (!org) {
    return explicitlyCleared || (base && toEffectiveOrgFilter(base))
      ? { kind: "clear" }
      : { kind: "inherit" };
  }
  if (
    !editing &&
    base &&
    sameStringList(filters.organizations, base.organizations) &&
    sameStringList(filters.department_ids, base.department_ids)
  ) {
    return { kind: "inherit" };
  }
  return { kind: "apply", org };
}

function toEffectiveOrgFilter(filters: BoardFilterState): OrgSelection | null {
  if (filters.organizations.length === 0 && filters.department_ids.length === 0) {
    return null;
  }
  return {
    ...(filters.organizations.length ? { organizations: filters.organizations } : {}),
    ...(filters.department_ids.length ? { department_ids: filters.department_ids } : {}),
  };
}

export function buildBoardHref(boardId: string, search: BoardSearchParams): string {
  const params = new URLSearchParams();
  if (search.time) params.set("time", search.time);
  if (search.org) params.set("org", search.org);
  if (search.dept) params.set("dept", search.dept);
  const query = params.toString();
  const base = `/boards/${encodeURIComponent(boardId)}`;
  return query ? `${base}?${query}` : base;
}

export function formatOrgFilterSummary(
  filters: Pick<BoardFilterState, "organizations" | "department_ids">,
  directory?: CatalogDto["org_directory"] | null,
): string {
  const total = filters.organizations.length + filters.department_ids.length;
  if (total === 0) return "全部可见组织";
  if (total === 1) return orgSelectionLabels(filters, directory)[0];
  return `已选 ${total} 项组织范围`;
}
