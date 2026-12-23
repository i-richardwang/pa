import {
  type AnalysisUnit,
  type ClockSpec,
  type ComposedView,
  formatHybridUnit,
  KernelError,
  resolveUnitClock,
  type ViewSpec,
} from "@pa/kernel";
import type { AuditedView, AuditRequest } from "../protocol/audit.ts";
import type { KernelRunRecord } from "./records.ts";
import { recipeOf, type RequestContext } from "./request_context.ts";

type ViewRequest = Extract<AuditRequest, { kind: "view" }>;

interface AskedLogic {
  recipe?: AnalysisUnit;
  logic_digest?: string;
}

function auditedView(
  view: ViewSpec,
  clock_points: string[],
  params: Record<string, unknown>,
  { recipe, logic_digest }: AskedLogic,
): AuditedView {
  return {
    metrics: view.metrics.map(({ unit_id, version, as, measures }) => ({
      unit_id,
      ...(version && { version }),
      ...(as && { as }),
      ...(measures && { measures }),
    })),
    ...(view.group_by?.length && { group_by: view.group_by }),
    ...(view.filters?.length && { filters: view.filters }),
    ...(view.org_scope && { org_scope: view.org_scope }),
    ...(view.sort?.length && { sort: view.sort }),
    ...(view.limit !== undefined && { limit: view.limit }),
    clock_points,
    params,
    ...(recipe && { recipe: formatHybridUnit(recipe, { include_assertions: false }) }),
    ...(logic_digest && { logic_digest }),
  };
}

/** The points `clock` resolves to for `unit`; none when it cannot resolve, which the refusal says. */
function pointsOf(ctx: RequestContext, unit: AnalysisUnit | undefined, clock: ClockSpec): string[] {
  if (!unit) return [];
  try {
    return resolveUnitClock(unit, ctx.registry, ctx.pkg.manifest, clock).map((p) => p.label);
  } catch (error) {
    if (error instanceof KernelError) return [];
    throw error;
  }
}

/**
 * A view as it was asked for, before it composed: each metric at the version it would run, and the
 * clock resolved against the first of them. This is what a view refused in composition leaves.
 */
export function askedRequest(ctx: RequestContext, view: ViewSpec): AuditedView {
  const units = view.metrics.map((ref) => ctx.registry.resolve(ref.unit_id, ref.version));
  const metrics = view.metrics.map((ref, i) => ({ ...ref, version: units[i]?.version }));
  const points = pointsOf(ctx, units[0], view.clock ?? { kind: "latest" });
  return auditedView({ ...view, metrics }, points, {}, { recipe: recipeOf(ctx, view) });
}

/** A composed view as its audit entry keeps it, under the params it runs with. */
export function composedRequest(
  ctx: RequestContext,
  { unit, view_spec }: ComposedView,
  params: Record<string, unknown>,
  logic_digest: string,
): AuditedView {
  const points = pointsOf(ctx, unit, view_spec.clock ?? { kind: "latest" });
  return auditedView(view_spec, points, params, { recipe: recipeOf(ctx, view_spec), logic_digest });
}

/** The view an audit entry's request is about, when it is about one view's run. */
export const requestedView = (request?: AuditRequest): AuditedView | undefined =>
  request?.kind === "view" ? request.view : undefined;

/** A stored run as an audit entry keeps it. */
export function runRequest(run: KernelRunRecord): AuditedView {
  const { view_spec, payload, params, recipe, governance } = run;
  const { logic_digest } = governance;
  return auditedView(view_spec, payload.meta.clock_points, params, { recipe, logic_digest });
}

/** `view` measured against `reference`: the reference is kept as what differs from the view. */
export function comparedRequest(view: AuditedView, reference?: AuditedView): ViewRequest {
  if (!reference) return { kind: "view", view };
  const keys = new Set([...Object.keys(view), ...Object.keys(reference)]) as Set<keyof AuditedView>;
  const differing = [...keys].filter(
    (key) => JSON.stringify(view[key]) !== JSON.stringify(reference[key]),
  );
  return {
    kind: "view",
    view,
    reference: Object.fromEntries(differing.map((key) => [key, reference[key] ?? null])),
  };
}
