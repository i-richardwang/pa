import { z } from "zod";
import { USER_IDENT_RE, type Expr } from "./ir.ts";
import type { Scalar } from "./types.ts";

const column = z.string().regex(USER_IDENT_RE);
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const ViewFilterSchema = z.union([
  z.strictObject({ column, op: z.enum(["eq", "neq"]), value: scalar }),
  z.strictObject({ column, op: z.literal("in"), values: z.array(scalar).min(1) }),
]);
export type ViewFilter = z.infer<typeof ViewFilterSchema>;

export function filterExpression(filter: ViewFilter): Expr {
  const arg: Expr = { kind: "col", name: filter.column };
  const lit = (value: Scalar): Expr => ({ kind: "lit", value });
  return filter.op === "in"
    ? { kind: "in_set", arg, values: filter.values.map(lit) }
    : { kind: "binary", op: filter.op, left: arg, right: lit(filter.value) };
}
