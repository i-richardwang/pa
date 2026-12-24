import {
  type AlignedComparison,
  type CheckedGraph,
  type ComposedView,
  type CrystalBoxPayload,
  pinUnitCalls,
  type QueryComparison,
} from "@pa/kernel";
import { admitMetric } from "./discovery.ts";
import { authoredRecipe, versionChanges } from "./metric_reading.ts";
import type { KernelRunRecord, StoredComparison } from "./records.ts";
import type { RequestContext } from "./request_context.ts";
import { prepareView } from "./views.ts";

/** A run its reader may still see, and what admitting it established. */
export interface Admission {
  run: KernelRunRecord;
  /** The publication and units the run was admitted on, for the caller. */
  ctx: RequestContext;
  /** The run's graph as `ctx` admits it now. */
  checked: CheckedGraph;
}

/** What a card takes from the record of its run. */
type Recorded = Pick<
  KernelRunRecord,
  "id" | "view_spec" | "clock" | "publication_version" | "values"
>;

/**
 * The card of a run: the values it computed, and what they mean as `ctx` tells it now. A run stores
 * values alone, so this is the only place that names a metric, its parent, its recipe or how they
 * differ, and it names nothing the caller may not read at this moment. A view of one whole metric is
 * described by that metric: its identity, recipe and parameters under their own names. `composed` is
 * the run's own view as composed in `ctx`, for a caller that already has it.
 */
export function projectCard(
  { run, ctx, checked }: Omit<Admission, "run"> & { run: Recorded },
  composed: ComposedView = prepareView(ctx, run.view_spec, run.clock),
): CrystalBoxPayload {
  const { values, view_spec, clock, publication_version } = run;
  const { metric, reading, diffs, trust_badge } = composed;
  // The recipe shows the versions a floating `call` resolved to when the run executed.
  const { unit: shown } = admitMetric(
    ctx,
    !metric
      ? composed.unit
      : metric.unit.status === "certified"
        ? metric.unit
        : pinUnitCalls(metric.unit, ctx.registry),
  );
  const { primary_measure } = shown;
  const description = view_spec.description ?? shown.description;
  return {
    run_id: run.id,
    trust_badge,
    view_spec,
    ...(primary_measure && { primary_measure }),
    unit_id: shown.id,
    unit_version: shown.version,
    title: view_spec.title,
    ...(description !== undefined && { description }),
    clock,
    publication_version,
    ...values,
    reading,
    ...(diffs?.length && { diffs }),
    hybrid_unit: authoredRecipe(ctx, shown),
    params: metric?.params ?? checked.params,
    param_defs: shown.params,
  };
}

/** What a comparison found, without the definitions it was told in terms of. */
export function comparisonValues({ diffs: _, ...found }: AlignedComparison): StoredComparison {
  return found;
}

/**
 * A stored comparison of `base` against `reference`, told as the caller may read it now: a derived
 * metric against its baseline by what the card itself reports, a pinned view against the latest one
 * by the versions its metrics moved between.
 */
export function projectComparison(
  comparison: StoredComparison,
  base: Pick<CrystalBoxPayload, "view_spec" | "diffs">,
  reference: Admission,
): QueryComparison {
  const { kind } = comparison;
  const diffs =
    kind === "baseline"
      ? base.diffs
      : kind === "latest"
        ? versionChanges(reference.ctx, reference.run.view_spec, base.view_spec)
        : undefined;
  return { ...comparison, ...(diffs?.length && { diffs }) };
}
