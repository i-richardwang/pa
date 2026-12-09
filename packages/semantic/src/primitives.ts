import { z } from "zod";
export const TIME_BUCKET_KEY = "bucket_idx";
export const id = z.string().regex(/^[a-z][a-z0-9_]*$/);
export const calcOperand = z.union([id, z.strictObject({ literal: z.number() })]);
export const label = z.string().trim().min(1);
export const name = label.max(300);
export const names = z.array(name).max(500);
export const orgSelection = z.strictObject({
  organizations: names.optional(),
  department_ids: z
    .array(name.refine((v) => !v.includes("/"), "部门 ID 不能包含「/」，请传入单个部门 ID"))
    .max(500)
    .optional(),
});
export const orgScope = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("all") }),
  orgSelection.extend({ kind: z.literal("scoped") }),
]);
export type OrgSelection = z.infer<typeof orgSelection>;
export type OrgScope = z.infer<typeof orgScope>;
export const valueFormat = z.enum([
  "integer",
  "decimal",
  "percent",
  "percentage_point",
  "currency",
]);
export type ValueFormat = z.infer<typeof valueFormat>;

export function resolveDecimals(format: ValueFormat, decimals?: number): number {
  return format === "integer" ? 0 : (decimals ?? 1);
}

const numberFormats = new Map<string, Intl.NumberFormat>();

export function formatRoundedNumber(
  value: number,
  format: ValueFormat,
  decimals?: number,
  useGrouping = false,
): string {
  const digits = resolveDecimals(format, decimals);
  const percent = format === "percent" || format === "percentage_point";
  const style = percent ? "percent" : "decimal";
  const key = `${style}:${digits}:${useGrouping}`;
  let formatter = numberFormats.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat("en-US", {
      style,
      useGrouping,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
      roundingMode: "halfExpand",
      signDisplay: "negative",
    });
    numberFormats.set(key, formatter);
  }
  const number = formatter.format(value);
  return percent ? number.slice(0, -1) : number;
}

export const decimals = z.int().min(0).max(20);
export const nonNullScalar = z.union([z.string(), z.number(), z.boolean()]);
export function predicates<K extends string>(key: K, maxValues?: number) {
  const field = { [key]: id } as Record<K, typeof id>;
  const values = z.array(nonNullScalar).min(1);
  return [
    z.strictObject({
      ...field,
      op: z.enum(["one_of", "none_of"]),
      value: maxValues === undefined ? values : values.max(maxValues),
    }),
    z.strictObject({ ...field, op: z.enum(["gt", "gte", "lt", "lte"]), value: z.number() }),
    z.strictObject({
      ...field,
      op: z.literal("between"),
      value: z
        .tuple([z.number(), z.number()])
        .refine(([a, b]) => a <= b, "数值区间下界不能大于上界，请按 [最小值, 最大值] 顺序填写"),
    }),
  ] as const;
}
