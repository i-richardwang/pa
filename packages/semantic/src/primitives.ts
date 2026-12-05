import { z } from "zod";
export const id = z.string().regex(/^[a-z][a-z0-9_]*$/);
export const label = z.string().trim().min(1);
export const name = label.max(300);
export const names = z.array(name).max(500);
export const orgSelection = z.strictObject({
  organizations: names.optional(),
  department_ids: z
    .array(name.refine((v) => !v.includes("/")))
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
      value: z.tuple([z.number(), z.number()]).refine(([a, b]) => a <= b, "Reversed numeric range"),
    }),
  ] as const;
}
