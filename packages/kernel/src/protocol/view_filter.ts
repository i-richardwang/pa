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
