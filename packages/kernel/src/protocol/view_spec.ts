import { BusinessComparisonSchema } from "./business_comparison.ts";
export * from "./business_comparison.ts";
import { z } from "zod";
import {
  canonical,
  GroupBySchema,
  ColumnNameSchema,
  DomainSchema,
  IDENT_RE,
  OrderSpecSchema,
} from "./schema_primitives.ts";
import { ClockSpecSchema } from "./clock.ts";
import { type OrgScope, ScopedOrgScopeSchema } from "./org.ts";
import { ViewFilterSchema } from "./view_filter.ts";
import {
  openingView,
  PresentationInputSchema,
  presentationMeasures,
  samePresentation,
  ViewPresentationSchema,
  type PresentationInput,
  type ViewPresentation,
} from "./presentation.ts";
export {
  openingView,
  PresentationInputSchema,
  presentationMeasures,
  samePresentation,
  ViewPresentationSchema,
  type PresentationInput,
  type ViewPresentation,
};
const ident = z.string().regex(IDENT_RE);
export const ViewMetricRefSchema = z.strictObject({
  unit_id: ident,
  version: z.string().min(1).optional(),
  local: z.literal(true).optional(),
  as: ColumnNameSchema.optional(),
  params: z.record(ident, z.unknown()).optional(),
  /**
   * Which of the metric's measures the view shows. Left out, a lone metric under its own name shows
   * all of them, and a composed or renamed one its primary measure.
   */
  measures: z.enum(["primary", "all"]).optional(),
});
export type ViewMetricRef = z.infer<typeof ViewMetricRefSchema>;

/** Whether a metric reference resolves against run-local definitions rather than the metric store. */
export const isLocalMetricRef = (ref: Pick<ViewMetricRef, "local">): boolean => ref.local === true;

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

/** Whether `id` is the generated id of a view nobody named, such as an ad-hoc query's. */
export const isSyntheticViewId = (id: string) => /^view_[0-9a-f]{8}$/.test(id);
/** Reserved prefix for run-local metric ids; registered metrics must not claim it. */
export const LOCAL_UNIT_ID_PREFIX = "local_";
/** Prefix check for id reservation only; local membership is decided by `isLocalMetricRef`. */
export const isLocalUnitId = (id: string) => id.startsWith(LOCAL_UNIT_ID_PREFIX);
export function isReservedMetricId(id: string): boolean {
  return id === "local" || isLocalUnitId(id) || isSyntheticViewId(id);
}
/** A metric's version as readers see it; a run-local metric has none to show. */
export const versionLabel = ({ local, version }: { local?: boolean; version: string }) =>
  local === true ? "临时版" : `v${version}`;

/** Ordinary references omit a confirmed current version. Explicit comparisons still use versionLabel. */
export function referenceVersion(version: string | undefined, current: string | undefined) {
  return version && version !== current ? versionLabel({ version }) : "";
}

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
  group_by: GroupBySchema.optional(),
  filters: z.array(ViewFilterSchema).optional(),
  /**
   * Organization narrowing in conjunctive normal form: a row is read only when every clause admits
   * it and the viewer's own grant does. Left out, the view covers the whole grant.
   */
  org_scope: z.array(ScopedOrgScopeSchema).min(1).optional(),
  clock: ClockSpecSchema.optional(),
  compare_to: BusinessComparisonSchema.optional(),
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
  const key = canonical(scope);
  const narrow = (clauses: ViewSpec["org_scope"] | null) =>
    clauses?.some((clause) => canonical(clause) === key) ? clauses : [...(clauses ?? []), scope];
  const peer = view.compare_to;
  const org_scope = narrow(view.org_scope);
  // An omitted peer scope inherits the narrowed main selection. Explicit null
  // starts at the viewer's full grant and still receives the viewport clause.
  if (typeof peer === "object" && "org_scope" in peer && peer.org_scope !== undefined) {
    const other = narrow(peer.org_scope);
    if (other !== peer.org_scope)
      return { ...view, org_scope, compare_to: { ...peer, org_scope: other } };
  }
  return org_scope === view.org_scope ? view : { ...view, org_scope };
}
