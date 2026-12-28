import {
  analysisControls,
  attributionPlan,
  type SupportedAttributionPlan,
  cardGrouping,
  columnSource,
  activeGroupBy,
  pinnedDimensions,
  isCategorical,
  comparisonPair,
  type CrystalDimensionOption,
  KernelError,
  checkDrillPlan,
  compareTableValues,
  ordersComparison,
  deltasByRow,
  type KernelRow,
  type OrderSpec,
  type Scalar,
  alignComparison,
  clockRangeLabel,
  projectRunFacts,
  sameValueUnit,
  shiftComparisonClock,
  resolveClock,
} from "@pa/kernel";
import type {
  AlignedComparison,
  CheckedGraph,
  CheckedDrillPlan,
  DrilldownViewer,
  ComposedView,
  CrystalBoxPayload,
  QueryComparison,
} from "@pa/kernel";
import { admitMetric, visibleSources } from "./discovery.ts";
import { versionChanges } from "./metric_reading.ts";
import type { KernelRunRecord, StoredComparison } from "./records.ts";
import type { RequestContext } from "./request_context.ts";
import { checkOverall, overallViewSpec } from "./overall.ts";
import { frozenClock, prepareView } from "./views.ts";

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
> &
  Partial<Pick<KernelRunRecord, "viewer">>;

/** The view of a stored run as it composes in `ctx`. */
export function composedRun(
  ctx: RequestContext,
  { view_spec, clock }: Pick<KernelRunRecord, "view_spec" | "clock">,
): ComposedView {
  return prepareView(ctx, view_spec, clock);
}

type Projection = Pick<Admission, "ctx" | "checked" | "composed"> & { run: Recorded };

interface AttributionTarget {
  plan: SupportedAttributionPlan;
  disclosed: number;
  source: NonNullable<ReturnType<typeof columnSource>>;
  reuse: boolean;
  dimensions: CrystalDimensionOption[];
}
export interface ProjectedCard {
  payload: CrystalBoxPayload;
  targets: Map<string, AttributionTarget>;
  refusal?: string;
}

/** Only an already disclosed whole can be explained. One ranked row proves nothing about fixed axes. */
function attributionTargets(
  { ctx, checked, composed, run: { values, clock } }: Projection,
  sources: ReturnType<typeof visibleSources>,
): Omit<ProjectedCard, "payload"> {
  const targets = new Map<string, AttributionTarget>();
  const unavailable = { targets, refusal: "原卡未披露可拆解的整体，或该指标不支持归因" };
  if (values.meta.clock_points.length !== 1 || !values.rows.length) return unavailable;
  const { fixed, extra } = cardGrouping(composed);
  const pinned = pinnedDimensions(composed.view_spec);
  let whole = composed;
  let row: KernelRow | undefined;
  if (extra.length) {
    row = values.overall_row;
    if (!row) return unavailable;
    const spec = overallViewSpec(composed, { ...values, checked });
    if (!spec) return unavailable;
    try {
      whole = prepareView(ctx, spec, clock);
    } catch (error) {
      if (error instanceof KernelError) return unavailable;
      throw error;
    }
  } else {
    if (fixed.some((key) => !pinned.has(key)) || values.rows.length !== 1)
      return {
        targets,
        refusal: composed.parts.every((p) => !p.checked.supports_group_by)
          ? "分组固定在指标定义里，没有可供拆解的维度"
          : "原卡按固有分组维度分别计算，不是单一总量",
      };
    row = values.rows[0]!;
  }
  const shown = activeGroupBy(composed);
  const byGraph = new Map<CheckedGraph, CrystalDimensionOption[]>();
  function candidates(graph: CheckedGraph) {
    const known = byGraph.get(graph);
    if (known) return known;
    const controls = analysisControls([graph], sources, [], ctx.pkg.catalog.hierarchies);
    const allowed = controls.dimensions.filter((d) => d.groupable && !pinned.has(d.key));
    const keys = new Set(allowed.map((d) => d.key));
    const first = new Set(controls.hierarchies?.map((h) => h.levels.find((k) => keys.has(k))));
    const rank = (d: CrystalDimensionOption) => {
      const i = shown.indexOf(d.key);
      return i >= 0 ? i : shown.length + (!isCategorical(d.scalar) ? 2 : first.has(d.key) ? 0 : 1);
    };
    allowed.sort((a, b) => rank(a) - rank(b));
    byGraph.set(graph, allowed);
    return allowed;
  }
  for (const { key, role, scalar } of values.columns) {
    const cell = row[key];
    if (
      role !== "measure" ||
      scalar !== "number" ||
      typeof cell?.value !== "number" ||
      !Number.isFinite(cell.value) ||
      cell.suppressed
    )
      continue;
    const source = columnSource(whole, key);
    if (!source?.checked.supports_group_by || source.checked.required_dimensions.size) continue;
    const plan = attributionPlan(source.checked, source.measure, whole.reading.uses[key]?.reading);
    if (plan.kind === "unsupported") continue;
    const dimensions = candidates(source.checked);
    if (dimensions.length)
      targets.set(key, {
        plan,
        disclosed: cell.value,
        source,
        dimensions,
        reuse:
          whole === composed &&
          plan.kind === "additive" &&
          whole.parts.length === 1 &&
          key === source.measure,
      });
  }
  return targets.size ? { targets } : unavailable;
}

export function capabilities(
  card: CrystalBoxPayload,
  targets: ProjectedCard["targets"],
): CrystalBoxPayload {
  const columns = card.columns.map(({ attribution: _old, ...column }) => {
    const target = targets.get(column.key);
    if (!target) return column;
    const { plan, dimensions } = target;
    const kind = plan.kind === "additive" && plan.signed ? ("additive_signed" as const) : plan.kind;
    return { ...column, attribution: { kind, default_dimension: dimensions[0]!.key } };
  });
  return { ...card, columns };
}

function recordPlan(viewer: DrilldownViewer, graph: CheckedGraph, key: string) {
  const lineage = graph.output.type.columns[key]?.drill_source;
  if (!lineage) return "unsupported";
  const plan = checkDrillPlan(graph, viewer, lineage.agg_node_id, lineage.measure_key);
  return plan.ok ? { lineage, checked: plan.checked } : plan.reason;
}

/** A person count is a list only if each participating row identifies a different person. */
function isPeopleList(ctx: RequestContext, checked: CheckedDrillPlan) {
  const relation = checked.pre.type;
  const primary = relation.layer === "entity" && relation.primary_key;
  const identifiable = [...checked.fields].some(
    ([name, { column }]) =>
      name === primary ||
      column.origins?.some(
        ({ source, column }) => ctx.policy.sources[source]?.columns[column]?.pii,
      ),
  );
  return !!(
    primary &&
    identifiable &&
    checked.unique_entity &&
    relation.columns[primary]?.identity?.person &&
    (checked.measure.op === "count" ||
      (checked.measure.op === "count_distinct" && checked.measure.column === primary))
  );
}

/**
 * The card of a run: the values it computed, and what they mean as `ctx` tells it now. A run stores
 * values alone, so this is the only place that names a metric, its parent or how they differ, and
 * it names nothing the caller may not read at this moment.
 */
export function projectRun({ run, ctx, checked, composed }: Projection) {
  const { values, clock, publication_version } = run;

  const { view_spec, parts, primary_measure, reading, diffs, trust_badge } = composed;
  for (const { unit } of parts) admitMetric(ctx, unit);
  // Persisted values may carry execution parameter names and labels from a different projection.
  // Only the admitted uses name the measures and their arguments on a card.
  const measures = new Map(reading.measures.map((m) => [m.key, m]));
  const { description, org_scope } = view_spec;
  const selected = new Set(org_scope?.flatMap((clause) => clause.department_ids ?? []));
  const department_labels = selected.size ? ctx.departmentLabels(selected) : undefined;
  const live = !ctx.historical && publication_version === ctx.pkg.manifest.vintage;
  const overall = live ? checkOverall(ctx, composed, checked, values) : undefined;
  const viewer = ctx.access.drilldownViewerForClauses(
    run.viewer?.org_clauses ?? checked.viewer.org_clauses,
    view_spec,
  );
  const spec = frozenClock(clock, values.meta.clock_points);
  const main =
    clock.kind === "latest"
      ? { ...checked, clock: { ...checked.clock, spec, points: resolveClock(spec, undefined) } }
      : checked;
  // Only this request retains a plan. The wire card carries the action, never the plan or its rows.
  const recordPlans = {
    cell: new Map<string, CheckedDrillPlan>(),
    overall: new Map<string, CheckedDrillPlan>(),
  };
  const sources = visibleSources(ctx);
  const { targets, refusal } = attributionTargets({ ctx, checked, composed, run }, sources);
  const payload: CrystalBoxPayload = {
    run_id: run.id,
    trust_badge,
    view_spec,
    ...(department_labels && { department_labels }),
    ...(primary_measure && { primary_measure }),
    title: view_spec.title,
    ...(description && { description }),
    clock,
    publication_version,
    ...values,
    ...(!live && { stale: true }),
    controls: analysisControls(
      parts.map((p) => p.checked),
      sources,
      values.columns,
      ctx.pkg.catalog.hierarchies,
    ),
    columns: values.columns.map((column) => {
      const measure = column.role === "measure" && measures.get(column.key);
      if (!measure) return column;
      const plan = recordPlan(viewer, main, column.key);
      const action = !live && typeof plan !== "string" ? "stale" : plan;
      if (typeof action !== "string") recordPlans.cell.set(column.key, action.checked);
      const cell = values.overall_row?.[column.key];
      if (typeof action !== "string" && overall && cell?.value != null && !cell.suppressed) {
        const total = recordPlan(viewer, overall, column.key);
        if (typeof total !== "string") recordPlans.overall.set(column.key, total.checked);
      }
      // Never reinterpret an explicit base unit or apply a new scale to an unknown one.
      const unit = measure.value_unit;
      const compatible = column.value_unit
        ? sameValueUnit(unit, column.value_unit)
        : typeof unit !== "object" || !unit.scale;
      return {
        ...column,
        title: measure.title,
        ...(typeof action === "string"
          ? { records_unavailable: action }
          : {
              drilldown: {
                kind: action.lineage.kind,
                ...(isPeopleList(ctx, action.checked) && { people: true }),
                dimensions: action.lineage.group_bindings.map((b) => b.output_key),
                ...(recordPlans.overall.has(column.key) && { overall: true }),
              },
            }),
        ...(unit && compatible && { value_unit: unit }),
      };
    }),
    ...projectRunFacts(values, composed.censor_scopes, {}),
    reading,
    ...(diffs?.length && { diffs }),
  };
  return {
    payload: capabilities(payload, targets),
    overallChecked: overall,
    recordPlans,
    targets,
    refusal,
  };
}

/** Series are paired in declaration order, before the executor orders rows by date. */
function declaredPoints({ clock, meta }: CrystalBoxPayload) {
  if (clock.kind === "series") return clock.points;
  if (clock.kind === "range") return resolveClock(clock, undefined).map((p) => p.label);
  return meta.clock_points;
}
function declaredPairs(current: CrystalBoxPayload, reference: CrystalBoxPayload) {
  const labels = declaredPoints(reference);
  return declaredPoints(current).flatMap((current_label, i) =>
    labels[i] ? [{ current_label, reference_label: labels[i]! }] : [],
  );
}

/** The two cards have each passed admission, including when a comparison is reopened. */
export function compareRuns(
  current: CrystalBoxPayload,
  reference: CrystalBoxPayload,
  kind: "peer" | "run",
  slice?: QueryComparison["slice"],
  point_pairs = declaredPairs(current, reference),
): AlignedComparison {
  return {
    ...alignComparison(current, reference, { kind, point_pairs }),
    ...(slice && { slice }),
  };
}

/** A single view compared across periods, versions, or against its official baseline. */
export function compareView(
  current: CrystalBoxPayload,
  reference: CrystalBoxPayload,
  kind: Exclude<QueryComparison["kind"], "peer" | "run">,
  changes?: QueryComparison["diffs"],
  point_pairs?: QueryComparison["point_pairs"],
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
    point_pairs:
      point_pairs ??
      (kind === "mom" || kind === "yoy"
        ? shiftComparisonClock(current.meta.clock_points, kind, current.clock).point_pairs
        : declaredPairs(current, reference)),
    ...(diffs?.length && { diffs }),
  });
}

/** Reopen from the admitted sides. Old records can contain labels and deltas from a prior projection. */
export function projectComparison(
  { kind, slice, point_pairs, compare_to }: StoredComparison,
  current: CrystalBoxPayload,
  base: ComposedView,
  reference: Admission,
) {
  const projected = projectRun(reference);
  const other = projected.payload;
  const comparison =
    kind === "run" || kind === "peer"
      ? compareRuns(
          current,
          other,
          kind,
          typeof compare_to === "object" ? compare_to : slice,
          point_pairs,
        )
      : compareView(
          current,
          other,
          kind,
          kind === "latest" ? versionChanges(reference.ctx, reference.composed, base) : undefined,
          point_pairs,
        );
  return { comparison, reference: projected };
}

/** The immutable sides stay complete. Every card read, including drilldown, uses this selection. */
export function comparedCard(
  current: ProjectedCard,
  { comparison, reference }: { comparison: AlignedComparison; reference: ProjectedCard },
): ProjectedCard {
  const targets: ProjectedCard["targets"] = new Map();
  const { payload } = current;
  for (const [key, target] of current.targets) {
    const pair = comparisonPair(comparison, key);
    const peer = pair && reference.targets.get(pair.reference.key);
    if (!comparison.comparable || !peer || peer.plan.kind !== target.plan.kind) continue;
    const allowed = new Set(peer.dimensions.map((d) => d.key));
    const dimensions = target.dimensions.filter((d) => allowed.has(d.key));
    if (dimensions.length) targets.set(key, { ...target, dimensions });
  }
  const projected = capabilities({ ...payload, comparison }, targets);
  return {
    payload: rankedCard(projected, comparison),
    targets,
    refusal: current.refusal ?? reference.refusal,
  };
}

function rankedCard(card: CrystalBoxPayload, comparison: AlignedComparison): CrystalBoxPayload {
  const { sort, limit } = card.view_spec;
  if (!sort?.some(ordersComparison)) return card;
  const lookup = deltasByRow(card);
  const value = (row: KernelRow, order: OrderSpec): Scalar => {
    const cell = row[order.column];
    if (!ordersComparison(order)) {
      if (cell?.suppressed || cell?.value == null) return null;
      return cell.value;
    }
    const delta = lookup(row)?.get(order.column);
    if (!delta) return null;
    return order.value === "pct_change"
      ? delta.pct_change
      : order.value === "abs_delta"
        ? Math.abs(delta.diff)
        : delta.diff;
  };
  const groups = new Map<Scalar, number[]>();
  for (const [i, row] of card.rows.entries()) {
    const clock = row.__clock_label?.value ?? null;
    if (!groups.has(clock)) groups.set(clock, []);
    groups.get(clock)!.push(i);
  }
  const domains = sort.map(
    (order) => card.columns.find((c) => c.key === order.column)?.ordered_values,
  );
  const values = card.rows.map((row) => sort.map((order) => value(row, order)));
  const indices = [...groups.values()].flatMap((group) =>
    group
      .sort((i, j) => {
        for (const [pos, order] of sort.entries()) {
          const by = compareTableValues(
            values[i]![pos]!,
            values[j]![pos]!,
            order.direction,
            domains[pos],
          );
          if (by) return by;
        }
        return 0;
      })
      .slice(0, limit),
  );
  const rows = indices.map((i) => card.rows[i]!);
  const suppressed_cell_count = rows.reduce(
    (n, row) => n + Object.values(row).filter((c) => c.suppressed).length,
    0,
  );
  const selected = {
    ...comparison,
    reference_rows: indices.map((i) => comparison.reference_rows?.[i] ?? null),
    deltas: rows.flatMap((row) => [...(lookup(row)?.values() ?? [])]),
  };
  if (limit !== undefined) {
    delete selected.reference_only;
    delete selected.unmatched_limited_count;
    delete selected.unmatched_reference_count;
    delete selected.unmatched_current_count;
    delete selected.unpaired_value_count;
    let missing = 0,
      empty = 0,
      hidden = 0;
    for (const [i, row] of rows.entries()) {
      const ref = selected.reference_rows[i];
      if (!ref) {
        missing++;
        continue;
      }
      for (const {
        current: { key },
      } of selected.measure_pairs) {
        if (row[key]?.suppressed || ref[key]?.suppressed) hidden++;
        else if (row[key]?.value == null || ref[key]?.value == null) empty++;
      }
    }
    if (missing) selected.unmatched_current_count = missing;
    if (empty) selected.unpaired_value_count = empty;
    selected.suppressed_delta_count = hidden;
  }
  return { ...card, rows, meta: { ...card.meta, suppressed_cell_count }, comparison: selected };
}
