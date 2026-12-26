import {
  type ExecutionMeta,
  cardGrouping,
  pinnedDimensions,
  KernelError,
  typeCheckAnalysis,
  suppressionSubsumes,
  type CheckedGraph,
  type ComposedView,
} from "@pa/kernel";
import type { RunValues } from "./records.ts";
import type { RequestContext } from "./request_context.ts";
import { prepareView, frozenClock } from "./views.ts";

type Grouped = Pick<RunValues, "columns" | "rows"> & { meta: ExecutionMeta; checked: CheckedGraph };

export function overallViewSpec(composed: ComposedView, result: Grouped) {
  const limited = composed.view_spec.limit !== undefined;
  if (result.rows.length < (limited ? 1 : 2) || result.meta.suppressed_cell_count > 0)
    return undefined;
  const out = result.checked.output.type;
  if (out.layer !== "cohort" || out.from_anonymous || (limited && out.k_anonymity > 1))
    return undefined;
  const singleClock =
    result.columns.every((c) => c.role !== "clock") || result.meta.clock_points.length <= 1;
  if (!singleClock) return undefined;
  const { required, fixed, extra, axes } = cardGrouping(composed);
  const pinned = pinnedDimensions(composed.view_spec);
  if (!extra.length || fixed.some((key) => !pinned.has(key))) return undefined;
  if (out.k_anonymity > 1 && !axes.every((key) => out.columns[key]?.public_group_key))
    return undefined;
  return { ...composed.view_spec, group_by: required, sort: undefined, limit: undefined };
}

export function checkOverall(
  ctx: RequestContext,
  composed: ComposedView,
  checked: CheckedGraph,
  values: RunValues,
) {
  if (!values.overall_row || !ctx.access.drilldownSourceIds().length) return;
  const spec = overallViewSpec(composed, { ...values, checked });
  if (!spec) return;
  const clock = frozenClock(checked.clock.spec, values.meta.clock_points);
  try {
    const overall = prepareView(ctx, spec, clock);
    const result = typeCheckAnalysis({
      unit: overall.unit,
      catalog: ctx.pkg.catalog,
      policy: ctx.policy,
      registry: ctx.registry,
      viewer: ctx.analysisFor(overall.view_spec),
      clock,
      manifest: ctx.pkg.manifest,
      params: overall.params,
    });
    if (result.ok && suppressionSubsumes(result.checked.suppression, checked.suppression))
      return result.checked;
  } catch (error) {
    if (!(error instanceof KernelError)) throw error;
  }
}
