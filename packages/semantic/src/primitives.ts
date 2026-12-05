import { z } from "zod";
export const id = z.string().regex(/^[a-z][a-z0-9_]*$/);
export const label = z.string().trim().min(1);
export const valueFormat = z.enum([
  "integer",
  "decimal",
  "percent",
  "percentage_point",
  "currency",
]);
export const decimals = z.int().min(0).max(20);
export const scalar = z.union([z.string(), z.number(), z.boolean()]);
export function predicates<K extends string>(key: K) {
  const field = { [key]: id } as Record<K, typeof id>;
  return [
    z.strictObject({
      ...field,
      op: z.enum(["one_of", "none_of"]),
      value: key === "dimension" ? z.array(scalar).min(1).max(500) : z.array(scalar).min(1),
    }),
    z.strictObject({ ...field, op: z.enum(["gt", "gte", "lt", "lte"]), value: z.number() }),
    z.strictObject({
      ...field,
      op: z.literal("between"),
      value: z.tuple([z.number(), z.number()]).refine(([a, b]) => a <= b, "Reversed numeric range"),
    }),
  ] as const;
}
