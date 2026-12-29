import { z } from "zod";
import { IDENT_RE } from "./schema_primitives.ts";
import type { Scalar } from "./types.ts";

const column = z.string().regex(IDENT_RE);
/** `= NULL` and `IN (NULL)` match no row under SQL three-valued logic. */
export const NULL_FILTER_HINT =
  "空值不能用等于、不等于或集合条件比较，请改用 is_null / is_not_null";
const comparable = z.union([z.string(), z.number(), z.boolean()], NULL_FILTER_HINT);
export type FilterValue = z.infer<typeof comparable>;
export const ViewFilterSchema = z.discriminatedUnion("op", [
  z.strictObject({ column, op: z.enum(["eq", "neq"]), value: comparable }),
  z.strictObject({
    column,
    op: z.enum(["gt", "gte", "lt", "lte"]),
    value: z.union([z.number(), z.string()]),
  }),
  z.strictObject({ column, op: z.enum(["in", "not_in"]), values: z.array(comparable).min(1) }),
  z.strictObject({ column, op: z.enum(["is_null", "is_not_null"]) }),
]);
export type ViewFilter = z.infer<typeof ViewFilterSchema>;

export function scalarLabel(value: Scalar): string {
  if (value === null) return "空";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

const symbols = {
  eq: "：",
  neq: " 排除 ",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  in: "：",
  not_in: " 排除 ",
  is_null: "为空",
  is_not_null: "非空",
};
export function describeFilter(
  filter: ViewFilter,
  title: string,
  format: (v: Scalar) => string = scalarLabel,
) {
  const symbol = symbols[filter.op];
  if ("values" in filter) return title + symbol + filter.values.map(format).join("、");
  return title + symbol + ("value" in filter ? format(filter.value) : "");
}

const TIMESTAMP_LIKE = /^\d{4}-\d{2}-\d{2}[T ]/;
const isTimestampLike = (value: FilterValue): boolean =>
  typeof value === "string" && TIMESTAMP_LIKE.test(value);

export function sameViewFilter(a: ViewFilter, b: ViewFilter): boolean {
  if (a.column !== b.column || a.op !== b.op) return false;
  if ("value" in a && "value" in b) return a.value === b.value;
  if ("values" in a && "values" in b) {
    const left = new Set(a.values);
    const right = new Set(b.values);
    return left.size === right.size && [...left].every((v) => right.has(v));
  }
  return true;
}

/**
 * Sound per-column satisfiability check under SQL 3VL. Only flags provable contradictions
 * (nullability, numeric bounds, discrete candidate sets); skips string ordering (ordered_values
 * rank is catalog-defined) and timestamp string equality (ISO `T` vs space).
 */
function columnContradicts(filters: readonly ViewFilter[]): boolean {
  if (filters.length < 2) return false;
  if (filters.some((f) => f.op === "is_null")) {
    return filters.some((f) => f.op !== "is_null");
  }
  let lower: { value: number; inclusive: boolean } | undefined;
  let upper: { value: number; inclusive: boolean } | undefined;
  let allowed: Set<FilterValue> | undefined;
  const excluded = new Set<FilterValue>();
  let hasTimestamp = false;
  for (const f of filters) {
    if ((f.op === "gt" || f.op === "gte") && typeof f.value === "number") {
      const inclusive = f.op === "gte";
      if (!lower || f.value > lower.value || (f.value === lower.value && !inclusive)) {
        lower = { value: f.value, inclusive };
      }
    } else if ((f.op === "lt" || f.op === "lte") && typeof f.value === "number") {
      const inclusive = f.op === "lte";
      if (!upper || f.value < upper.value || (f.value === upper.value && !inclusive)) {
        upper = { value: f.value, inclusive };
      }
    } else if (f.op === "eq") {
      if (isTimestampLike(f.value)) hasTimestamp = true;
      allowed = allowed ? new Set([...allowed].filter((v) => v === f.value)) : new Set([f.value]);
    } else if (f.op === "in") {
      if (f.values.some(isTimestampLike)) hasTimestamp = true;
      const next = new Set(f.values);
      allowed = allowed ? new Set([...allowed].filter((v) => next.has(v))) : next;
    } else if (f.op === "neq") {
      if (isTimestampLike(f.value)) hasTimestamp = true;
      excluded.add(f.value);
    } else if (f.op === "not_in") {
      if (f.values.some(isTimestampLike)) hasTimestamp = true;
      for (const v of f.values) excluded.add(v);
    }
  }
  if (lower && upper) {
    if (lower.value > upper.value) return true;
    if (lower.value === upper.value && (!lower.inclusive || !upper.inclusive)) return true;
    if (lower.value === upper.value && excluded.has(lower.value)) return true;
  }
  const inNumericRange = (n: number) =>
    (!lower || (lower.inclusive ? n >= lower.value : n > lower.value)) &&
    (!upper || (upper.inclusive ? n <= upper.value : n < upper.value));
  if (!hasTimestamp && allowed !== undefined) {
    for (const v of [...allowed]) {
      if (excluded.has(v) || (typeof v === "number" && !inNumericRange(v))) {
        allowed.delete(v);
      }
    }
    if (allowed.size === 0) return true;
  }
  return false;
}

export type ViewFilterPatchResult =
  | { ok: true; filters: ViewFilter[] }
  | { ok: false; kind: "missing_remove"; missing: string[]; existing_columns: string[] }
  | { ok: false; kind: "conflict"; column: string; added: ViewFilter };

/** Applies column removals and conjunctive additions to an existing filter list, rejecting unknown removals and provable contradictions. */
export function applyViewFilterPatch(
  base: readonly ViewFilter[],
  patch: { remove?: readonly string[]; add?: readonly ViewFilter[] },
): ViewFilterPatchResult {
  const existing_columns = [...new Set(base.map((f) => f.column))];
  const drop = new Set(patch.remove ?? []);
  const missing = [...drop].filter((c) => !existing_columns.includes(c));
  if (missing.length) {
    return { ok: false, kind: "missing_remove", missing, existing_columns };
  }
  const next = drop.size ? base.filter((f) => !drop.has(f.column)) : [...base];
  for (const added of patch.add ?? []) {
    if (next.some((f) => sameViewFilter(f, added))) continue;
    next.push(added);
    const onColumn = next.filter((f) => f.column === added.column);
    if (columnContradicts(onColumn)) {
      return { ok: false, kind: "conflict", column: added.column, added };
    }
  }
  return { ok: true, filters: next };
}
