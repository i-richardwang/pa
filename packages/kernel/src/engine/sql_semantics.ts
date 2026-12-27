import { own } from "../protocol/types.ts";
import type { OrderSpec } from "../protocol/schema_primitives.ts";
import { isClock, CLOCK_POINT, CLOCK_LABEL } from "./expr_check.ts";
import type { CheckedNode } from "./check_context.ts";
import type { ColumnType, RelationType } from "./types.ts";
import type { DedupeNode, JoinKeyPair, JoinNode, WindowExpr } from "./ir.ts";

const OPPOSITE = { asc: "desc", desc: "asc" } as const;

type Bind = (value: string) => string;

/**
 * Position of a value in its column's declared order, the only order such a column has. Published
 * data is verified against the declared values, so every non-NULL value has a position.
 */
export function rank(sql: string, values: string[], bind: Bind): string {
  return `CASE ${sql} ${values.map((v, i) => `WHEN ${bind(v)} THEN ${i}`).join(" ")} END`;
}

/** The declared value at a position: the inverse of `rank`. */
export function unrank(sql: string, values: string[], bind: Bind): string {
  return `CASE ${sql} ${values.map((v, i) => `WHEN ${i} THEN ${bind(v)}`).join(" ")} END`;
}

export type Declared = (name: string) => string[] | undefined;
export const declaredOrder =
  (columns: Record<string, { ordered_values?: string[] }>): Declared =>
  (name) =>
    own(columns, name)?.ordered_values;

/** One sort key: a column with declared values follows their order; NULL is last in both directions. */
export function orderColumnSql(
  col: string,
  type: Pick<ColumnType, "ordered_values"> | undefined,
  direction: OrderSpec["direction"],
  bind: Bind,
): string {
  const values = type?.ordered_values;
  return `${values ? rank(col, values, bind) : col} ${direction === "asc" ? "ASC" : "DESC"} NULLS LAST`;
}

/** Window functions whose value is one other row's. */
export const COPIES_ONE_ROW = new Set(["lag", "lead", "first_value", "last_value"]);
export const quoteIdent = (name: string) => `"${name.replaceAll('"', '""')}"`;
/** Every `__k_sup_*` column a relation's SQL carries; only the cohort layer has any. */
export const flagsOf = (rel: RelationType | undefined) =>
  rel?.layer === "cohort" ? rel.suppression_flags : [];

/** An unmatched join has NULL support, so its value cannot be shown as a supported one. */
export const lacksSupport = (flags: string[], col: (name: string) => string) =>
  flags.map((f) => `${col(f)} IS DISTINCT FROM FALSE`).join(" OR ");

/**
 * `order` made total over the final output columns of `rel`: its other columns break ties,
 * dimensions first, measures next, and pseudonyms last.
 */
export function totalOrder(order: OrderSpec[], rel: RelationType): OrderSpec[] {
  const placed = new Set(order.map((o) => o.column));
  const rank = ({ role, identity }: ColumnType) =>
    identity?.class === "join_only_pseudonym" ? 2 : role === "dimension" ? 0 : 1;
  return [
    ...order,
    ...Object.entries(rel.columns)
      .filter(([column]) => !placed.has(column))
      .toSorted(([, a], [, b]) => rank(a) - rank(b))
      .map(([column]): OrderSpec => ({ column, direction: "asc" })),
  ];
}

/** The nearest `sort_limit` order that reaches the output unbroken, in output column names. */
export function publishedOrder(
  out: CheckedNode,
  byId: Map<string, CheckedNode>,
  resolve = (id: string) => id,
): OrderSpec[] | undefined {
  const rel = out.type;
  const outputId = out.node.id;
  const nearest = (): OrderSpec[] | undefined => {
    let rename = (column: string): string | undefined => column;
    for (let c = byId.get(resolve(outputId)); c; ) {
      const node = c.node;
      let upstream: string;
      if (c.alias_of) upstream = c.alias_of;
      else if (node.op === "sort_limit") {
        const order = node.order_by.map((o) => ({ ...o, column: rename(o.column) }));
        const kept = (o: { column?: string }): o is OrderSpec =>
          !!o.column && (isClock(o.column) || !!own(rel.columns, o.column));
        return order.every(kept) ? order : undefined;
      } else if (node.op === "select") {
        const outer = rename;
        rename = (column) => {
          const item = node.columns.find((x) => x.column === column);
          const name = item ? (item.as ?? item.column) : isClock(column) ? column : undefined;
          return name && outer(name);
        };
        upstream = node.input;
      } else if (node.op === "derive" || node.op === "filter" || node.op === "window")
        upstream = node.input;
      else return undefined;
      c = byId.get(resolve(upstream));
    }
    return undefined;
  };
  const published = nearest();
  const columns = Object.entries(rel.columns);
  if (!published && !columns.some(([, c]) => c.ordered_values?.length)) return undefined;
  const order = published ?? columns.map(([column]): OrderSpec => ({ column, direction: "asc" }));
  // Rows read by observation point first unless the author placed the clock themselves.
  const clock: OrderSpec[] =
    rel.clocked && !order.some((o) => isClock(o.column))
      ? [{ column: CLOCK_POINT, direction: "asc" }]
      : [];
  return totalOrder([...clock, ...order], rel);
}

export function joinEquality(c: CheckedNode, type: JoinNode["join_type"]) {
  // Aggregated rows hold NULL as one group of its own; in entity rows it is an unknown key.
  const grouped = c.input_types[0]?.layer === "cohort" && c.input_types[1]?.layer === "cohort";
  const aligned = type === "full" || (grouped && (type === "left" || type === "inner"));
  return aligned ? "IS NOT DISTINCT FROM" : "=";
}
export function fullJoinKeys(keys: JoinKeyPair[], clock: boolean) {
  const pairs = new Map(keys.map((p) => [p.left, p.right]));
  if (clock) {
    pairs.set(CLOCK_POINT, CLOCK_POINT);
    pairs.set(CLOCK_LABEL, CLOCK_LABEL);
  }
  return pairs;
}
export function dedupeOrder(node: DedupeNode) {
  const last = node.keep === "last";
  return node.order_by.map((o) => (last ? { ...o, direction: OPPOSITE[o.direction] } : o));
}
export function windowFrame(w: WindowExpr) {
  const frameKind =
    w.frame ?? (w.fn === "first_value" || w.fn === "last_value" ? "partition" : undefined);
  return frameKind === "running"
    ? " ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW"
    : frameKind === "partition"
      ? " ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING"
      : "";
}
export function horizonEnd(
  clock: string,
  watermark: string | undefined,
  date: (value: string) => string,
  knownDate?: string,
) {
  return watermark && (!knownDate || knownDate > watermark)
    ? `LEAST(${clock}, ${date(watermark)})`
    : clock;
}

/** Removing the single clock grouping key must not create a global row for empty input. */
export const groupsByClock = (c: CheckedNode) => c.type.clocked;
export const limitOrder = (c: CheckedNode, order: OrderSpec[]) => [
  ...order,
  ...(c.tie_breakers ?? []),
];
