import { z } from "zod";
import {
  DomainSchema,
  OrderSpecSchema,
  RegressionAssertionSchema,
  UnitInvariantSchema,
  USER_IDENT_RE,
} from "./ir.ts";
import { ClockSpecSchema } from "./temporal.ts";
import { ViewFilterSchema } from "./view_filter.ts";
const ident = z.string().regex(USER_IDENT_RE);
export const ViewMetricRefSchema = z.strictObject({
  unit_id: ident,
  version: z.string().min(1).optional(),
  as: ident.optional(),
  params: z.record(ident, z.unknown()).optional(),
});
export type ViewMetricRef = z.infer<typeof ViewMetricRefSchema>;
/** Display hints are advisory: one this build does not know is dropped, never rejected. */
export const ViewPresentationSchema = z.object({
  default_view: z.enum(["auto", "chart", "table", "kpi"]).optional(),
});
export type ViewPresentation = z.infer<typeof ViewPresentationSchema>;
export const ViewSpecSchema = z.strictObject({
  id: ident,
  title: z.string().trim().min(1),
  description: z.string().optional(),
  domain: DomainSchema.optional(),
  space: z.enum(["personal", "shared", "official"]),
  metrics: z.array(ViewMetricRefSchema).min(1),
  group_by: z
    .array(ident)
    .refine((v) => new Set(v).size === v.length, "分组维度不能重复")
    .optional(),
  filters: z.array(ViewFilterSchema).optional(),
  clock: ClockSpecSchema.optional(),
  sort: z.array(OrderSpecSchema).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  presentation: ViewPresentationSchema.optional(),
  assertions: z.array(RegressionAssertionSchema).optional(),
  invariants: z.array(UnitInvariantSchema).optional(),
});
export type ViewSpec = z.infer<typeof ViewSpecSchema>;
