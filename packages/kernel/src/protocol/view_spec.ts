import { z } from "zod";
import { DomainSchema, IDENT_RE, OrderSpecSchema } from "./schema_primitives.ts";
import { ClockSpecSchema } from "./clock.ts";
import { type OrgScope, ScopedOrgScopeSchema } from "./org.ts";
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

export function viewMeasures(ref: ViewMetricRef, only: boolean) {
  return ref.measures ?? (only && !ref.as ? "all" : "primary");
}

/** A metric without a distinguished primary measure contributes all its outputs. */
export function projectedMeasures<T extends { key: string }>(
  outputs: readonly T[],
  measures: NonNullable<ViewMetricRef["measures"]>,
  primary?: string,
) {
  return measures === "primary" && primary ? outputs.filter(({ key }) => key === primary) : outputs;
}

/**
 * How a view asks to be shown; what it leaves out, the result decides. Display hints are advisory:
 * one this build does not know is dropped, never rejected.
 */
export const ViewPresentationSchema = z.object({
  default_view: z.enum(["auto", "chart", "table", "kpi"]).optional(),
  /** Key of the one output measure a drawing is about; left out, it is about all of them. */
  measure: ident.optional(),
});
export type ViewPresentation = z.infer<typeof ViewPresentationSchema>;
/** What a view asks to open in; nothing where it leaves that to the result. */
export const openingView = ({ default_view = "auto", measure }: ViewPresentation = {}) =>
  default_view !== "auto" ? default_view : measure ? "chart" : undefined;
/** Whether `id` is the generated id of a view nobody named, such as an ad-hoc query's. */
export const isSyntheticViewId = (id: string) => /^view_[0-9a-f]{8}$/.test(id);
/** Whether `id` is the content-derived id of a recipe nobody named, such as an ad-hoc query's. */
export const isSyntheticMetricId = (id: string) => /^metric_[0-9a-f]{8}$/.test(id);
/** A metric's version as readers see it; a recipe nobody named has none to show. */
export const versionLabel = ({ unit_id, version }: { unit_id: string; version: string }) =>
  isSyntheticMetricId(unit_id) ? "临时版" : `v${version}`;

/** Most rows a result may hold. A query with more is refused, never cut. */
export const MAX_RESULT_ROWS = 10_000;

/** A saved or running view as it crosses the wire. */
export const ViewSpecSchema = z.strictObject({
  id: ident,
  title: z.string().trim().min(1),
  description: z.string().optional(),
  domain: DomainSchema.optional(),
  space: z.enum(["personal", "shared", "official"]),
  metrics: z.array(ViewMetricRefSchema).min(1),
  /** The dimensions argument shared by configurable calls. Fixed metrics determine their own grain. */
  group_by: z
    .array(ident)
    .refine((v) => new Set(v).size === v.length, "分组维度不能重复")
    .optional(),
  filters: z.array(ViewFilterSchema).optional(),
  /**
   * Organization narrowing in conjunctive normal form: a row is read only when every clause admits
   * it and the viewer's own grant does. Left out, the view covers the whole grant.
   */
  org_scope: z.array(ScopedOrgScopeSchema).min(1).optional(),
  clock: ClockSpecSchema.optional(),
  sort: z.array(OrderSpecSchema).optional(),
  limit: z.number().int().min(1).max(MAX_RESULT_ROWS).optional(),
  presentation: ViewPresentationSchema.optional(),
});
export type ViewSpec = z.infer<typeof ViewSpecSchema>;

/**
 * `view` read through one more organization clause, as a board's viewport narrows its tiles. The
 * clause joins the conjunction as given: which rows it admits is decided row by row at execution,
 * never against today's organization tree.
 */
export function narrowViewOrg(view: ViewSpec, scope?: OrgScope): ViewSpec {
  if (scope?.kind !== "scoped") return view;
  const clauses = view.org_scope ?? [];
  const added = JSON.stringify(scope);
  if (clauses.some((clause) => JSON.stringify(clause) === added)) return view;
  return { ...view, org_scope: [...clauses, scope] };
}
