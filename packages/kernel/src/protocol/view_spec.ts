import { z } from "zod";
import { DomainSchema, IDENT_RE, OrderSpecSchema } from "./schema_primitives.ts";
import { ClockSpecSchema } from "./clock.ts";
import { ViewFilterSchema } from "./view_filter.ts";
const ident = z.string().regex(IDENT_RE);
export const ViewMetricRefSchema = z.strictObject({
  unit_id: ident,
  version: z.string().min(1).optional(),
  as: ident.optional(),
  params: z.record(ident, z.unknown()).optional(),
  /**
   * Which of the metric's measures the view shows. Left out, a lone metric under its own name shows
   * all of them, and a composed or renamed one its primary measure.
   */
  measures: z.enum(["primary", "all"]).optional(),
});
export type ViewMetricRef = z.infer<typeof ViewMetricRefSchema>;
/** Display hints are advisory: one this build does not know is dropped, never rejected. */
const ViewPresentationSchema = z.object({
  default_view: z.enum(["auto", "chart", "table", "kpi"]).optional(),
});
/** A saved or running view as it crosses the wire. */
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
});
export type ViewSpec = z.infer<typeof ViewSpecSchema>;
