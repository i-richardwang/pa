import { z } from "zod";
import { ClockSpecSchema } from "./clock.ts";
import { ScopedOrgScopeSchema } from "./org.ts";
import { ViewFilterSchema } from "./view_filter.ts";

const offset = z.number().int().negative();
export const ComparisonShiftSchema = z.strictObject({
  shift: z.union([
    z.strictObject({ years: offset.min(-9999) }),
    z.strictObject({ months: offset.min(-119988) }),
  ]),
});
export type TimeComparison = "yoy" | "mom" | z.infer<typeof ComparisonShiftSchema>;

export function normalizeTimeComparison(value: TimeComparison): TimeComparison {
  if (typeof value === "string") return value;
  const { shift } = value;
  if ("years" in shift && shift.years === -1) return "yoy";
  if ("months" in shift && shift.months === -1) return "mom";
  return value;
}

export const BusinessComparisonSchema = z
  .union([
    z.enum(["yoy", "mom"]),
    ComparisonShiftSchema,
    z
      .strictObject({
        clock: ClockSpecSchema.refine((c) => c.kind !== "latest").optional(),
        filters: z.array(ViewFilterSchema).optional(),
        org_scope: z.array(ScopedOrgScopeSchema).min(1).nullable().optional(),
      })
      .refine((v) => !!v.clock || !!v.filters || v.org_scope !== undefined),
  ])
  .overwrite((value) =>
    typeof value === "object" && "shift" in value ? normalizeTimeComparison(value) : value,
  );
export type BusinessComparison = z.infer<typeof BusinessComparisonSchema>;
