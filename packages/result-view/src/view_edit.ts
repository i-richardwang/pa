import {
  type CrystalBoxPayload,
  type CrystalDimensionOption,
  describeFilter,
  type FilterValue,
  isSyntheticMetricId,
  isValidIsoDate,
  type KernelOrgDirectoryView,
  type OutputColumn,
  type Scalar,
  type ScalarType,
  type ScopedOrgScope,
  type ViewFilter,
  type ViewMetricRef,
} from "@pa/kernel/protocol";
import type { CardHost, ViewEditPatch } from "./card_host.ts";

type Dimensions = readonly CrystalDimensionOption[] | undefined;

/** Grouping columns a card ran with: its view's, or a certified metric's dimensions parameter. */
export function activeGroupBy(payload: CrystalBoxPayload): string[] {
  if (payload.view_spec.group_by !== undefined) return [...payload.view_spec.group_by];
  const param = payload.param_defs.find((p) => p.type === "dimensions");
  const raw = param && (payload.params[param.name] ?? param.default);
  if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === "string");
  return payload.columns.filter((c) => c.role === "dimension").map((c) => c.key);
}

/**
 * Whether the card's grouping can be edited. A single metric takes another grouping only through
 * its dimensions parameter; without one its grouping is part of its definition.
 */
export function regroupable(payload: CrystalBoxPayload): boolean {
  return (
    payload.view_spec.metrics.length > 1 || payload.param_defs.some((p) => p.type === "dimensions")
  );
}

export function columnTitle(
  key: string,
  dimensions: Dimensions,
  columns: readonly OutputColumn[],
): string {
  return (
    dimensions?.find((d) => d.key === key)?.title ??
    columns.find((c) => c.key === key)?.title ??
    key
  );
}

/**
 * Name of a metric of the view: the catalog's, else what the card itself calls it. Its caliber keys
 * a metric by output column, and a card of one metric carries that metric's title. A recipe nobody
 * named has no name to show beside other metrics.
 */
export function metricTitle(
  ref: ViewMetricRef,
  payload: CrystalBoxPayload,
  available: NonNullable<CardHost["availableMetrics"]> = [],
): string {
  const column = ref.as ?? ref.unit_id;
  const { metrics } = payload.view_spec;
  return (
    available.find((m) => m.id === ref.unit_id)?.title ??
    payload.narrative.caliber.metrics.find((m) => m.key === column)?.title ??
    (metrics.length === 1 && metrics[0]?.unit_id === ref.unit_id
      ? payload.title
      : isSyntheticMetricId(ref.unit_id)
        ? "临时配方"
        : ref.unit_id)
  );
}

export function scalarLabel(value: Scalar): string {
  if (value === null) return "空";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

export function filterLabel(filter: ViewFilter, title: string): string {
  if (filter.op === "eq") return `${title}：${scalarLabel(filter.value)}`;
  if (filter.op === "in") return `${title}：${filter.values.map(scalarLabel).join("、")}`;
  return describeFilter(filter, title, scalarLabel);
}

/** Replaces the membership filter of a column, keeping every other filter. */
export function upsertViewFilter(
  existing: readonly ViewFilter[],
  column: string,
  values: readonly FilterValue[],
): ViewFilter[] {
  const rest = existing.filter((f) => f.column !== column || (f.op !== "eq" && f.op !== "in"));
  if (values.length === 0) return rest;
  if (values.length === 1) return [...rest, { column, op: "eq", value: values[0]! }];
  return [...rest, { column, op: "in", values: [...values] }];
}

export type OrgDrill = { column: string; next: { key: string; title: string } };

/** The finer organization level a card grouped by an organization level can drill into. */
export function orgDrill(
  payload: CrystalBoxPayload,
  host: Pick<CardHost, "edit" | "orgHierarchy" | "dimensions">,
): OrgDrill | undefined {
  const hierarchy = host.orgHierarchy ?? [];
  if (!host.edit || hierarchy.length < 2 || !regroupable(payload)) return undefined;
  const groupBy = activeGroupBy(payload);
  const deepest = Math.max(...groupBy.map((key) => hierarchy.indexOf(key)));
  if (deepest < 0) return undefined;
  for (const key of hierarchy.slice(deepest + 1)) {
    if (groupBy.includes(key)) continue;
    const next = host.dimensions?.find((d) => d.key === key && d.groupable);
    if (next) return { column: hierarchy[deepest]!, next: { key, title: next.title } };
  }
  return undefined;
}

/** The unit an organization cell names; an unclassified or hidden group leads nowhere. */
export function drillUnit(cell: { raw: Scalar; suppressed?: boolean }): string | undefined {
  return typeof cell.raw === "string" && cell.raw && !cell.suppressed ? cell.raw : undefined;
}

export function drillPatch(payload: CrystalBoxPayload, drill: OrgDrill, value: string) {
  return {
    group_by: activeGroupBy(payload).map((key) => (key === drill.column ? drill.next.key : key)),
    filters: upsertViewFilter(payload.view_spec.filters ?? [], drill.column, [value]),
  } satisfies ViewEditPatch;
}

/**
 * The way back up from a drilled card, read from the view itself: it is grouped by an organization
 * level and pinned to one value of a coarser level.
 */
export function orgDrillBack(
  payload: CrystalBoxPayload,
  host: Pick<CardHost, "edit" | "orgHierarchy" | "dimensions">,
): { value: string; level: string; parent: string; patch: ViewEditPatch } | undefined {
  const hierarchy = host.orgHierarchy ?? [];
  if (!host.edit || !regroupable(payload)) return undefined;
  const groupBy = activeGroupBy(payload);
  const filters = payload.view_spec.filters ?? [];
  const level = groupBy.findLast((key) => hierarchy.indexOf(key) > 0);
  if (!level) return undefined;
  for (const parent of hierarchy.slice(0, hierarchy.indexOf(level)).toReversed()) {
    const pinned = filters.find((f) => f.column === parent && f.op === "eq");
    if (pinned?.op !== "eq" || groupBy.includes(parent)) continue;
    return {
      value: scalarLabel(pinned.value),
      level: columnTitle(level, host.dimensions, payload.columns),
      parent: columnTitle(parent, host.dimensions, payload.columns),
      patch: {
        group_by: groupBy.map((key) => (key === level ? parent : key)),
        filters: filters.filter((f) => f !== pinned),
      },
    };
  }
  return undefined;
}

/**
 * Names a view's organization scope. One clause is named by its one unit or the count of them;
 * several, such as a tile's own scope under a board viewport, read as their intersection.
 * `departments` lends the names a clause carries only as ids.
 */
export function orgScopeLabel(
  scope: readonly ScopedOrgScope[] | undefined,
  departments: KernelOrgDirectoryView["departments"] = [],
): string {
  if (!scope?.length) return "全部可见组织";
  return scope
    .map(({ organizations: orgs = [], department_ids: ids = [] }) => {
      const total = orgs.length + ids.length;
      if (total === 0) return "空范围";
      const only = orgs[0] ?? departments.find((d) => d.department_id === ids[0])?.department_name;
      return total === 1 && only ? only : `已选 ${total} 个组织范围`;
    })
    .join(" ∩ ");
}

/** How a filter is edited: membership collapses `eq`/`in` and `neq`/`not_in` by value count. */
export type FilterMode =
  | "include"
  | "exclude"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "is_null"
  | "is_not_null";

const RANGE_MODES = ["gt", "gte", "lt", "lte"] as const;
type Order = "number" | "temporal" | "declared";
const MODE_LABELS: Record<Order | "common", Partial<Record<FilterMode, string>>> = {
  common: { include: "包含", exclude: "排除", is_null: "为空", is_not_null: "非空" },
  number: { gt: "大于", gte: "大于等于", lt: "小于", lte: "小于等于" },
  temporal: { gt: "晚于", gte: "不早于", lt: "早于", lte: "不晚于" },
  declared: { gt: "高于", gte: "不低于", lt: "低于", lte: "不高于" },
};

export const isRangeMode = (mode: FilterMode): mode is (typeof RANGE_MODES)[number] =>
  (RANGE_MODES as readonly string[]).includes(mode);
export const isMembershipMode = (mode: FilterMode) => mode === "include" || mode === "exclude";

/**
 * Filter modes a column takes, in menu order. A range needs an order: a number's, a date's, or the
 * one its values are declared in.
 */
export function filterModes(
  { scalar, ordered_values }: Pick<CrystalDimensionOption, "scalar" | "ordered_values">,
  membershipOnly: boolean,
): { mode: FilterMode; label: string }[] {
  const order: Order | undefined =
    scalar === "number"
      ? "number"
      : scalar === "date" || scalar === "timestamp"
        ? "temporal"
        : ordered_values?.length
          ? "declared"
          : undefined;
  const label = (mode: FilterMode) =>
    MODE_LABELS.common[mode] ?? (order && MODE_LABELS[order][mode]) ?? mode;
  const modes: FilterMode[] = membershipOnly
    ? ["include"]
    : ["include", "exclude", ...(order ? RANGE_MODES : []), "is_null", "is_not_null"];
  return modes.map((mode) => ({ mode, label: label(mode) }));
}

export function filterMode(filter: ViewFilter): FilterMode {
  if (filter.op === "eq" || filter.op === "in") return "include";
  if (filter.op === "neq" || filter.op === "not_in") return "exclude";
  return filter.op;
}

export function filterValues(filter: ViewFilter): FilterValue[] {
  if ("values" in filter) return [...filter.values];
  return "value" in filter ? [filter.value] : [];
}

const MINUTE_PRECISION_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;

/** One typed value of a column as a filter value; `undefined` when the text is not one. */
export function parseFilterValue(scalar: ScalarType, raw: string): FilterValue | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  if (scalar === "string") return text;
  if (scalar === "boolean")
    return text === "是" || text === "true"
      ? true
      : text === "否" || text === "false"
        ? false
        : undefined;
  if (scalar === "number") return Number.isFinite(Number(text)) ? Number(text) : undefined;
  const spaced = text.replace("T", " ");
  const value = MINUTE_PRECISION_RE.test(spaced) ? `${spaced}:00` : spaced;
  if (!isValidIsoDate(value) || (scalar === "date" && value.length > 10)) return undefined;
  return value;
}

/** A comma-separated list of values; `undefined` unless every item is a value of the scalar. */
export function parseFilterValues(scalar: ScalarType, raw: string): FilterValue[] | undefined {
  const values = raw.split(/[,，、]/).map((item) => parseFilterValue(scalar, item));
  return values.every((v) => v !== undefined) ? [...new Set(values)] : undefined;
}

export const FILTER_VALUE_HINT: Record<ScalarType, string> = {
  string: "输入取值，多项用逗号分隔",
  boolean: "是 / 否",
  number: "输入数值，多项用逗号分隔",
  date: "YYYY-MM-DD，多项用逗号分隔",
  timestamp: "YYYY-MM-DD HH:MM:SS，多项用逗号分隔",
};

export const FILTER_BOUND_HINT: Record<ScalarType, string> = {
  string: "",
  boolean: "",
  number: "输入数值",
  date: "YYYY-MM-DD",
  timestamp: "YYYY-MM-DD 或 YYYY-MM-DD HH:MM:SS",
};

/** The filter a finished edit stands for; `undefined` while it is incomplete. */
export function buildFilter(
  column: string,
  mode: FilterMode,
  values: readonly FilterValue[],
): ViewFilter | undefined {
  if (mode === "is_null" || mode === "is_not_null") return { column, op: mode };
  if (isRangeMode(mode)) {
    const bound = values[0];
    return values.length === 1 && typeof bound !== "boolean" && bound !== undefined
      ? { column, op: mode, value: bound }
      : undefined;
  }
  if (values.length === 0) return undefined;
  if (values.length === 1)
    return { column, op: mode === "include" ? "eq" : "neq", value: values[0]! };
  return { column, op: mode === "include" ? "in" : "not_in", values: [...values] };
}

/** Sorting and Top N apply to rows of groups, not to a single value or a pure time series. */
export function sortable(payload: CrystalBoxPayload): boolean {
  const view = payload.view_spec;
  return (
    payload.columns.some((c) => c.role === "dimension") &&
    (payload.rows.length > 1 || view.limit !== undefined || Boolean(view.sort?.length))
  );
}

export const LIMIT_MAX = 200;

/** Top N text as a limit: `null` for all rows, `undefined` when it is not a valid count. */
export function parseLimit(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  return Number.isInteger(value) && value >= 1 && value <= LIMIT_MAX ? value : undefined;
}
