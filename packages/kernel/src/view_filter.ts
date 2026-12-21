import { z } from "zod";
import { USER_IDENT_RE, type Expr } from "./ir.ts";
import { ScalarSchema } from "./schema_primitives.ts";
import type { Scalar } from "./types.ts";

const column = z.string().regex(USER_IDENT_RE);
export const ViewFilterSchema = z.discriminatedUnion("op", [
  z.strictObject({ column, op: z.enum(["eq", "neq"]), value: ScalarSchema }),
  z.strictObject({
    column,
    op: z.enum(["gt", "gte", "lt", "lte"]),
    value: z.union([z.number(), z.string()]),
  }),
  z.strictObject({ column, op: z.enum(["in", "not_in"]), values: z.array(ScalarSchema).min(1) }),
  z.strictObject({ column, op: z.enum(["is_null", "is_not_null"]) }),
]);
export type ViewFilter = z.infer<typeof ViewFilterSchema>;

export function filterExpression(filter: ViewFilter): Expr {
  const arg: Expr = { kind: "col", name: filter.column };
  const lit = (value: Scalar): Expr => ({ kind: "lit", value });
  if ("value" in filter)
    return { kind: "binary", op: filter.op, left: arg, right: lit(filter.value) };
  if (!("values" in filter)) return { kind: "unary", op: filter.op, arg };
  const set: Expr = { kind: "in_set", arg, values: filter.values.map(lit) };
  return filter.op === "in" ? set : { kind: "unary", op: "not", arg: set };
}

const symbols = {
  eq: "=",
  neq: "≠",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  in: "∈",
  not_in: "∉",
  is_null: "为空",
  is_not_null: "非空",
};
export function describeFilter(
  filter: ViewFilter,
  title: string,
  format: (v: Scalar) => string = String,
) {
  const symbol = symbols[filter.op];
  if ("values" in filter) return `${title} ${symbol} ${filter.values.map(format).join("、")}`;
  return title + symbol + ("value" in filter ? format(filter.value) : "");
}
