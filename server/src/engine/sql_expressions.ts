import type { Dataset, Metric, SemanticQuery, WhereClause } from "@pa/semantic";
import { ValidationError } from "./errors.ts";

export type Leaf = Extract<Metric, { dataset: string }>;
export type Scalar = string | number | boolean | null;
export type Params = Scalar[];
export const bind = (params: Params, value: Scalar) => `$${params.push(value)}`;
export const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;

export function dimensionSql(dataset: Dataset, id: string) {
  const d = dataset.dimensions.find((d) => d.id === id);
  if (!d) throw new ValidationError(`Unknown dimension on ${dataset.id}: ${id}`);
  const col = ident(d.column);
  if (d.transform)
    return `substr(CAST(${col} AS VARCHAR), ${d.transform.start}, ${d.transform.length})`;
  if (d.column === dataset.time_columns.year || d.column === dataset.time_columns.month)
    return `CAST(${col} AS INTEGER)`;
  if (d.type === "number") return `CAST(${col} AS DOUBLE)`;
  if (d.type === "string") return `CAST(${col} AS VARCHAR)`;
  if (d.type === "boolean") return `CAST(${col} AS BOOLEAN)`;
  return col;
}
export const comparisons = { gt: ">", gte: ">=", lt: "<", lte: "<=", eq: "=" } as const;
type Filter = NonNullable<SemanticQuery["filters"]>[number];
function predicate(col: string, f: Filter | Extract<WhereClause, { value: unknown }>, p: Params) {
  switch (f.op) {
    case "one_of":
      return `${col} IN (${f.value.map((v) => bind(p, v)).join(", ")})`;
    case "none_of":
      return `(${col} IS NULL OR ${col} NOT IN (${f.value.map((v) => bind(p, v)).join(", ")}))`;
    case "between":
      return `${col} BETWEEN ${bind(p, f.value[0])} AND ${bind(p, f.value[1])}`;
    default:
      return `${col} ${comparisons[f.op]} ${bind(p, f.value)}`;
  }
}
export function filterSql(dataset: Dataset, filters: Filter[], p: Params) {
  return filters.map((f) => predicate(dimensionSql(dataset, f.dimension), f, p));
}
function whereSql(f: WhereClause, p: Params): string {
  if ("and" in f || "or" in f) {
    const [children, op] = "and" in f ? [f.and, " AND "] : [f.or, " OR "];
    return `(${children.map((c) => whereSql(c, p)).join(op)})`;
  }
  const col = ident(f.column);
  if ("value" in f) return predicate(col, f, p);
  if (f.op === "is_not_null") return `${col} IS NOT NULL`;
  const other = ident(f.other_column);
  if (f.op === "lte_month_end_col") return `${col} <= LAST_DAY(${other})`;
  return `${col} ${{ gt_col: ">", gte_col: ">=", lt_col: "<", lte_col: "<=" }[f.op]} ${other}`;
}
export function leafConditions(m: Leaf, p: Params) {
  return [m.agg.where ?? [], m.agg.op === "period_average" ? (m.agg.value.where ?? []) : []]
    .flat()
    .map((f) => whereSql(f, p));
}
export function aggregateSql(m: Leaf, period: string, p: Params) {
  const agg = m.agg.op === "period_average" ? m.agg.value : m.agg;
  const conditions = leafConditions(m, p);
  const filter = conditions.length ? ` FILTER (WHERE ${conditions.join(" AND ")})` : "";
  let sql =
    agg.op === "count"
      ? `count(${period})`
      : agg.op === "count_distinct"
        ? `count(DISTINCT ${ident(agg.column)})`
        : `${agg.op}(${ident(agg.column)})`;
  sql += filter;
  if (m.agg.op === "period_average") {
    const outer = [m.agg.where ?? []].flat().map((f) => whereSql(f, p));
    const monthFilter = outer.length ? ` FILTER (WHERE ${outer.join(" AND ")})` : "";
    sql += ` / NULLIF(count(DISTINCT ${period})${monthFilter}, 0)`;
  }
  return `CAST(${sql} AS DOUBLE)`;
}
