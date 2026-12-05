import { monthLabel, monthRangeLabel } from "@pa/result-view";
import {
  type BoardDto,
  type CalendarGrain,
  type CatalogDto,
  type OrgSelection,
  type TimeSpec,
  timeSpec,
  type Wave,
} from "@pa/semantic";

export type BoardListTab = "all" | "mine" | "archived";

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

const CALENDAR_GRAIN_LABELS: Record<CalendarGrain, string> = {
  month: "按月",
  quarter: "按季",
  year: "按年",
  total: "合计",
};

export function grainLabel(grain: CalendarGrain): string {
  return CALENDAR_GRAIN_LABELS[grain];
}

export function validateBoardListTab(raw: unknown): BoardListTab | undefined {
  if (raw === "all" || raw === "mine" || raw === "archived") return raw;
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

type CalendarCompare = Extract<TimeSpec, { kind: "month" }>["compare"];

function serializeCompare(compare: CalendarCompare): string {
  if (!compare) return "";
  if (typeof compare === "string") return `|cmp:${compare}`;
  return `|cmp:custom:${compare.from}..${compare.to}`;
}

function parseCompare(raw: string | undefined): CalendarCompare | "invalid" {
  if (!raw) return undefined;
  if (raw === "previous_period" || raw === "previous_year") return raw;
  if (raw.startsWith("custom:")) {
    const [from, to] = raw.slice("custom:".length).split("..");
    if (from && to) return { kind: "custom", from, to };
  }
  return "invalid";
}

function encodePart(value: string): string {
  return encodeURIComponent(value);
}

function decodePart(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export function serializeTimeParam(spec: TimeSpec): string {
  switch (spec.kind) {
    case "latest_month":
      return "latest_month";
    case "month":
      return `month:${spec.month}${serializeCompare(spec.compare)}`;
    case "quarter":
      return `quarter:${spec.year}:${spec.quarter}:${spec.grain ?? "total"}${serializeCompare(spec.compare)}`;
    case "year":
      return `year:${spec.year}:${spec.grain}${serializeCompare(spec.compare)}`;
    case "ytd":
      return `ytd:${spec.grain}${serializeCompare(spec.compare)}`;
    case "trailing":
      return `trailing:${spec.count}:${spec.unit}:${spec.grain}${serializeCompare(spec.compare)}`;
    case "range":
      return `range:${spec.from}..${spec.to}:${spec.grain}${serializeCompare(spec.compare)}`;
    case "observation": {
      const sel = spec.selection;
      switch (sel.kind) {
        case "latest":
          return "obs:latest";
        case "last_n":
          return `obs:last_n:${sel.count}`;
        case "occurrence":
          return sel.compare_id
            ? `obs:occurrence:${encodePart(sel.id)}~${encodePart(sel.compare_id)}`
            : `obs:occurrence:${encodePart(sel.id)}`;
        case "occurrences":
          return `obs:occurrences:${sel.ids.map(encodePart).join(",")}`;
        case "as_of":
          return `obs:as_of:${sel.date}`;
        case "trend":
          return `obs:trend:${sel.from ?? ""}..${sel.to ?? ""}`;
      }
    }
  }
}

export function parseTimeParam(raw: string | undefined): TimeSpec | null | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed === CLEAR_TIME_SENTINEL) return null;

  if (trimmed === "latest_month") {
    return { kind: "latest_month" };
  }

  if (trimmed.startsWith("obs:")) {
    const rest = trimmed.slice("obs:".length);
    if (rest === "latest") {
      return { kind: "observation", selection: { kind: "latest" } };
    }
    if (rest.startsWith("last_n:")) {
      const count = Number(rest.slice("last_n:".length));
      const parsed = timeSpec.safeParse({
        kind: "observation",
        selection: { kind: "last_n", count },
      });
      return parsed.success ? parsed.data : undefined;
    }
    if (rest.startsWith("occurrence:")) {
      const body = rest.slice("occurrence:".length);
      const tilde = body.indexOf("~");
      const rawId = tilde >= 0 ? body.slice(0, tilde) : body;
      const rawCompare = tilde >= 0 ? body.slice(tilde + 1) : undefined;
      const id = decodePart(rawId);
      const compareId = rawCompare !== undefined ? decodePart(rawCompare) : undefined;
      if (!id || (rawCompare !== undefined && !compareId)) return undefined;
      const parsed = timeSpec.safeParse({
        kind: "observation",
        selection: {
          kind: "occurrence",
          id,
          ...(compareId ? { compare_id: compareId } : {}),
        },
      });
      return parsed.success ? parsed.data : undefined;
    }
    if (rest.startsWith("occurrences:")) {
      const parts = rest.slice("occurrences:".length).split(",").filter(Boolean).map(decodePart);
      if (parts.length === 0 || parts.some((item) => item === null)) return undefined;
      const parsed = timeSpec.safeParse({
        kind: "observation",
        selection: { kind: "occurrences", ids: parts as string[] },
      });
      return parsed.success ? parsed.data : undefined;
    }
    if (rest.startsWith("as_of:")) {
      const date = rest.slice("as_of:".length);
      const parsed = timeSpec.safeParse({
        kind: "observation",
        selection: { kind: "as_of", date },
      });
      return parsed.success ? parsed.data : undefined;
    }
    if (rest.startsWith("trend:")) {
      const [from, to] = rest.slice("trend:".length).split("..");
      const parsed = timeSpec.safeParse({
        kind: "observation",
        selection: {
          kind: "trend",
          ...(from ? { from } : {}),
          ...(to ? { to } : {}),
        },
      });
      return parsed.success ? parsed.data : undefined;
    }
    return undefined;
  }

  const [main, ...extras] = trimmed.split("|");
  let compareRaw: string | undefined;
  for (const extra of extras) {
    if (extra.startsWith("cmp:")) {
      compareRaw = extra.slice("cmp:".length);
    }
  }
  const compare = parseCompare(compareRaw);
  if (compare === "invalid") return undefined;

  const withCompare = compare !== undefined ? { compare } : {};
  const tokens = main.split(":");
  const kind = tokens[0];

  let candidate: unknown;
  if (kind === "month" && tokens.length === 2) {
    candidate = { kind: "month", month: tokens[1], ...withCompare };
  } else if (kind === "quarter" && (tokens.length === 3 || tokens.length === 4)) {
    candidate = {
      kind: "quarter",
      year: Number(tokens[1]),
      quarter: Number(tokens[2]),
      ...(tokens[3] ? { grain: tokens[3] } : {}),
      ...withCompare,
    };
  } else if (kind === "year" && tokens.length === 3) {
    candidate = { kind: "year", year: Number(tokens[1]), grain: tokens[2], ...withCompare };
  } else if (kind === "ytd" && tokens.length === 2) {
    candidate = { kind: "ytd", grain: tokens[1], ...withCompare };
  } else if (kind === "trailing" && tokens.length === 4) {
    candidate = {
      kind: "trailing",
      count: Number(tokens[1]),
      unit: tokens[2],
      grain: tokens[3],
      ...withCompare,
    };
  } else if (kind === "range" && tokens.length === 3) {
    const [from, to] = tokens[1].split("..");
    candidate = { kind: "range", from, to, grain: tokens[2], ...withCompare };
  } else {
    return undefined;
  }

  const parsed = timeSpec.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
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

export function toEffectiveOrgFilter(filters: BoardFilterState): OrgSelection | null {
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

export function collectCatalogWaves(catalog: CatalogDto | undefined): Wave[] {
  if (!catalog) return [];
  const byId = new Map<string, Wave>();
  for (const ctx of Object.values(catalog.time_context)) {
    for (const wave of ctx.occurrences ?? []) {
      if (!byId.has(wave.id)) {
        byId.set(wave.id, wave);
      }
    }
  }
  return [...byId.values()].sort(
    (a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id),
  );
}

export function allowedGrainsForTimeSpec(spec: TimeSpec | null): CalendarGrain[] {
  if (!spec) return [];
  switch (spec.kind) {
    case "quarter":
      return ["month", "total"];
    case "year":
    case "ytd":
      return ["month", "quarter", "total"];
    case "range":
    case "trailing":
      return ["month", "quarter", "year", "total"];
    default:
      return [];
  }
}

export function timeSpecGrain(spec: TimeSpec | null): CalendarGrain | undefined {
  if (!spec) return undefined;
  if ("grain" in spec) return spec.grain ?? "total";
  return undefined;
}

export function timeSpecWithGrain(spec: TimeSpec, grain: CalendarGrain): TimeSpec {
  switch (spec.kind) {
    case "quarter":
      return {
        ...spec,
        grain: grain === "month" ? "month" : "total",
      };
    case "year":
    case "ytd":
      return {
        ...spec,
        grain: grain === "year" ? "month" : grain,
      };
    case "range":
    case "trailing":
      return { ...spec, grain };
    default:
      return spec;
  }
}

export function timeSpecCompare(spec: TimeSpec | null): CalendarCompare {
  if (!spec || !("compare" in spec)) return undefined;
  return spec.compare;
}

export function timeSpecWithCompare(
  spec: TimeSpec,
  compare: "previous_period" | "previous_year" | undefined,
  anchorMonth: string,
): TimeSpec {
  if (spec.kind === "observation") return spec;
  if (spec.kind === "latest_month") {
    if (!compare) return spec;
    return { kind: "month", month: anchorMonth, compare };
  }
  if (spec.kind === "ytd") {
    if (!compare) {
      const { compare: _removed, ...rest } = spec;
      return rest;
    }
    return { ...spec, compare: "previous_year" };
  }
  if (!compare) {
    const { compare: _removed, ...rest } = spec;
    return rest;
  }
  return { ...spec, compare };
}

export function formatTimeSpecSummary(spec: TimeSpec | null, waves?: readonly Wave[]): string {
  if (!spec) return "保持报告默认";
  switch (spec.kind) {
    case "latest_month":
      return "最新月份";
    case "month":
      return monthLabel(spec.month);
    case "quarter":
      return `${spec.year}年 Q${spec.quarter}`;
    case "year":
      return `${spec.year}年`;
    case "ytd":
      return "年初至今";
    case "trailing": {
      const unitText = spec.unit === "month" ? "个月" : spec.unit === "quarter" ? "个季度" : "年";
      return `最近 ${spec.count} ${unitText}`;
    }
    case "range":
      return monthRangeLabel(spec.from, spec.to);
    case "observation": {
      const sel = spec.selection;
      switch (sel.kind) {
        case "latest":
          return "最新观测期次";
        case "last_n":
          return `最近 ${sel.count} 次观测`;
        case "occurrence": {
          const match = waves?.find((w) => w.id === sel.id);
          return match ? `期次：${match.title}` : `期次：${sel.id}`;
        }
        case "occurrences":
          return `已选 ${sel.ids.length} 个期次`;
        case "as_of":
          return `截至 ${sel.date}`;
        case "trend":
          return sel.from && sel.to
            ? `观测 ${sel.from} – ${sel.to}`
            : sel.from
              ? `观测 ${sel.from} 起`
              : sel.to
                ? `观测截至 ${sel.to}`
                : "全部观测趋势";
      }
    }
  }
}

export function formatCompareSummary(spec: TimeSpec | null): string {
  const cmp = timeSpecCompare(spec);
  if (!cmp) return "不比较";
  if (cmp === "previous_period") {
    return spec?.kind === "month" ? "与上月比较" : "与上一期比较";
  }
  if (cmp === "previous_year") {
    return spec?.kind === "month" ? "与去年同月比较" : "与去年同期比较";
  }
  return `对比 ${monthRangeLabel(cmp.from, cmp.to)}`;
}

export function formatOrgFilterSummary(
  filters: Pick<BoardFilterState, "organizations" | "department_ids">,
  directory?: CatalogDto["org_directory"] | null,
): string {
  const total = filters.organizations.length + filters.department_ids.length;
  if (total === 0) return "全部可见组织";
  if (total === 1) {
    if (filters.organizations.length === 1) return filters.organizations[0];
    const deptId = filters.department_ids[0];
    const name = directory?.departments.find((d) => d.department_id === deptId)?.department_name;
    return name ?? deptId;
  }
  return `已选 ${total} 项组织范围`;
}
