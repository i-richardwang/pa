import {
  activeGroupBy,
  type AnalysisUnit,
  type ClockSpec,
  type ComposedView,
  formatHybridUnit,
  KernelError,
  resolveUnitClock,
  resolveUnitsClock,
  type ViewSpec,
} from "@pa/kernel";
import type { AuditedView, AuditRequest } from "../protocol/audit.ts";
import type { KernelRunRecord } from "./records.ts";
import { localUnitsOf, type RequestContext } from "./request_context.ts";

type ViewRequest = Extract<AuditRequest, { kind: "view" }>;

interface AskedLogic {
  local_units?: readonly AnalysisUnit[];
  logic_digest?: string;
}

function auditedView(
  view: ViewSpec,
  clock_points: string[],
  { local_units, logic_digest }: AskedLogic,
): AuditedView {
  return {
    metrics: view.metrics,
    ...(view.group_by?.length && { group_by: view.group_by }),
    ...(view.filters?.length && { filters: view.filters }),
    ...(view.org_scope && { org_scope: view.org_scope }),
    ...(view.sort?.length && { sort: view.sort }),
    ...(view.limit !== undefined && { limit: view.limit }),
    clock_points,
    ...(local_units?.length && {
      local_units: local_units.map((unit) => formatHybridUnit(unit, { include_assertions: false })),
    }),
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
 * clock resolved symmetrically across every resolved metric. This is what a view refused in
 * composition leaves.
 */
export function askedRequest(ctx: RequestContext, view: ViewSpec): AuditedView {
  const units = view.metrics.map((ref) => ctx.registry.resolve(ref.unit_id, ref.version));
  const metrics = view.metrics.map((ref, i) => ({ ...ref, version: units[i]?.version }));
  const resolved = units.filter((u): u is AnalysisUnit => u !== undefined);
  let points: string[] = [];
  if (resolved.length > 0) {
    try {
      points = resolveUnitsClock(
        resolved,
        ctx.registry,
        ctx.pkg.manifest,
        view.clock ?? { kind: "latest" },
      ).map((p) => p.label);
    } catch (error) {
      if (!(error instanceof KernelError)) throw error;
    }
  }
  return auditedView({ ...view, metrics }, points, { local_units: localUnitsOf(ctx, view) });
}

/** A composed view as its audit entry keeps it. */
export function composedRequest(
  ctx: RequestContext,
  composed: ComposedView,
  logic_digest: string,
): AuditedView {
  const { unit, view_spec } = composed;
  const points = pointsOf(ctx, unit, view_spec.clock ?? { kind: "latest" });
  return auditedView({ ...view_spec, group_by: activeGroupBy(composed) }, points, {
    local_units: localUnitsOf(ctx, view_spec),
    logic_digest,
  });
}

/** The view an audit entry's request is about, when it is about one view's run. */
export const requestedView = (request?: AuditRequest): AuditedView | undefined =>
  request?.kind === "view" ? request.view : undefined;

/** A stored run as an audit entry keeps it. */
export function runRequest(run: KernelRunRecord): AuditedView {
  const { view_spec, values, local_units, governance } = run;
  const { logic_digest } = governance;
  const group_by = activeGroupBy({ view_spec, columns: values.columns });
  return auditedView({ ...view_spec, group_by }, values.meta.clock_points, {
    local_units,
    logic_digest,
  });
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
