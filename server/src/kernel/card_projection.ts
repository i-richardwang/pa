import {
  analysisControls,
  metricParameters,
  alignComparison,
  clockRangeLabel,
  projectRunFacts,
  sameValueUnit,
} from "@pa/kernel";
import type {
  AlignedComparison,
  CheckedGraph,
  ComposedView,
  CrystalBoxPayload,
  QueryComparison,
} from "@pa/kernel";
import { admitMetric, visibleSources } from "./discovery.ts";
import { versionChanges } from "./metric_reading.ts";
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
  /** The run's view as it composes in `ctx`. */
  composed: ComposedView;
}

/** What a card takes from the record of its run. */
type Recorded = Pick<
  KernelRunRecord,
  "id" | "view_spec" | "clock" | "publication_version" | "values"
>;

/** The view of a stored run as it composes in `ctx`. */
export function composedRun(
  ctx: RequestContext,
  { view_spec, clock, values }: Pick<KernelRunRecord, "view_spec" | "clock" | "values">,
): ComposedView {
  // Legacy records can omit the grouping. Recover it from the recorded output, never from current defaults.
  if (
    view_spec.group_by === undefined &&
    view_spec.metrics.some(({ unit_id, version }) => {
      const unit = ctx.registry.resolve(unit_id, version);
      return unit && metricParameters(unit.params).grouping;
    })
  ) {
    const group_by = values.columns.filter((c) => c.role === "dimension").map((c) => c.key);
    return prepareView(ctx, { ...view_spec, group_by }, clock);
  }
  return prepareView(ctx, view_spec, clock);
}

/**
 * The card of a run: the values it computed, and what they mean as `ctx` tells it now. A run stores
 * values alone, so this is the only place that names a metric, its parent or how they differ, and
 * it names nothing the caller may not read at this moment.
 */
export function projectCard({
  run,
  ctx,
  checked,
  composed,
}: Pick<Admission, "ctx" | "checked" | "composed"> & { run: Recorded }): CrystalBoxPayload {
  const { values, clock, publication_version } = run;
  const { drillable_dimensions, ...restValues } = values;
  const { view_spec, parts, primary_measure, reading, diffs, trust_badge } = composed;
  for (const { unit } of parts) admitMetric(ctx, unit);
  // Persisted values may carry execution parameter names and labels from a different projection.
  // Only the admitted uses name the measures and their arguments on a card.
  const measures = new Map(reading.measures.map((m) => [m.key, m]));
  const { description, org_scope } = view_spec;
  const selected = new Set(org_scope?.flatMap((clause) => clause.department_ids ?? []));
  const department_labels = selected.size ? ctx.departmentLabels(selected) : undefined;
  const can_drilldown =
    !ctx.historical && ctx.canDrilldownGraph(checked) && drillable_dimensions !== undefined;
  return {
    run_id: run.id,
    trust_badge,
    view_spec,
    ...(department_labels && { department_labels }),
    ...(primary_measure && { primary_measure }),
    title: view_spec.title,
    ...(description && { description }),
    clock,
    publication_version,
    ...restValues,
    can_drilldown,
    ...(can_drilldown && { drilldown_dimensions: drillable_dimensions }),
    controls: analysisControls(
      parts.map((p) => p.checked),
      visibleSources(ctx),
      values.columns,
      ctx.pkg.catalog.hierarchies,
    ),
    columns: values.columns.map((column) => {
      const measure = column.role === "measure" && measures.get(column.key);
      if (!measure) return column;
      // Unlabelled historical values acquire the admitted definition's base unit. Never
      // reinterpret an explicit base unit, or apply a new display scale to an unknown one.
      const unit = measure.value_unit;
      const compatible = column.value_unit
        ? sameValueUnit(unit, column.value_unit)
        : typeof unit !== "object" || !unit.scale;
      return {
        ...column,
        title: measure.title,
        ...(unit && compatible && { value_unit: unit }),
      };
    }),
    ...projectRunFacts(values, composed.censor_scopes, {}),
    reading,
    ...(diffs?.length && { diffs }),
  };
}

/** The two cards have each passed admission, including when a comparison is reopened. */
export function compareRuns(
  current: CrystalBoxPayload,
  reference: CrystalBoxPayload,
  kind: "peer" | "run",
  slice?: QueryComparison["slice"],
): AlignedComparison {
  return {
    ...alignComparison(current, reference, { kind }),
    ...(slice && { slice }),
  };
}

/** A single view compared across periods, versions, or against its official baseline. */
export function compareView(
  current: CrystalBoxPayload,
  reference: CrystalBoxPayload,
  kind: Exclude<QueryComparison["kind"], "peer" | "run">,
  changes?: QueryComparison["diffs"],
): AlignedComparison {
  const diffs = kind === "baseline" ? current.diffs : changes;
  const [current_label, reference_label] =
    kind === "baseline"
      ? [`${current.title}（当前）`, `${reference.title}（官方指标）`]
      : kind === "latest"
        ? ["最新口径与数据", "锁定版本"]
        : [
            clockRangeLabel(current.meta.clock_points) || current.title,
            clockRangeLabel(reference.meta.clock_points) || reference.title,
          ];
  return alignComparison(current, reference, {
    kind,
    current_label,
    reference_label,
    ...(diffs?.length && { diffs }),
  });
}

/** Reopen from the admitted sides. Old records can contain labels and deltas from a prior projection. */
export function projectComparison(
  { kind, slice }: StoredComparison,
  current: CrystalBoxPayload,
  base: ComposedView,
  reference: Admission,
) {
  const other = projectCard(reference);
  if (kind === "run" || kind === "peer") return compareRuns(current, other, kind, slice);
  const changes =
    kind === "latest" ? versionChanges(reference.ctx, reference.composed, base) : undefined;
  return compareView(current, other, kind, changes);
}
