import {
  type AnalysisUnit,
  buildDefinition,
  type CanonicalHybridUnit,
  type ComposedView,
  type Definition,
  type DefinitionDiff,
  diffDefinitions,
  formatHybridUnit,
  type MetricChange,
  type MetricRef,
  type CheckedGraph,
  type DefinedGraph,
  type CrystalBoxPayload,
  pointToDate,
  renderMetricSql,
  resolveUnitClock,
} from "@pa/kernel";
import {
  admitMetric,
  type MetricReader,
  readable,
  type ReadableUnit,
  usableMetric,
} from "./discovery.ts";

import type { RequestContext } from "./request_context.ts";

function groupingContext(graph: DefinedGraph | CheckedGraph) {
  const { unique_keys } = graph.output.type;
  if (unique_keys.some((key) => !key.length)) return "整体";
  const axes = new Set([
    ...graph.fixed_dimensions,
    ...graph.group_by,
    ...graph.required_dimensions,
  ]);
  const groups = graph.output_columns.filter((c) => axes.has(c.key));
  if (unique_keys.some((key) => key.every((k) => groups.some((c) => c.key === k))))
    return `按${groups.map((c) => c.title).join(" × ")}分组`;
  // A projection can discard a grouping key without collapsing the groups.
  const byId = new Map(graph.nodes.map((c) => [c.node.id, c]));
  let step = graph.output;
  for (;;) {
    const n = step.node;
    if (n.op === "aggregate" || n.op === "survey_summarize") {
      const titles = n.group_by.flatMap((k) => step.type.columns[k]?.title ?? []);
      return titles.length ? `按${titles.join(" × ")}分组` : undefined;
    }
    const input =
      step.alias_of ??
      (n.op === "select" ||
      n.op === "filter" ||
      n.op === "derive" ||
      n.op === "window" ||
      n.op === "sort_limit"
        ? n.input
        : undefined);
    if (!input) return;
    step = byId.get(input)!;
  }
}

/** A card contributes its actual clock, even when this metric by itself would anchor elsewhere. */
export function referenceSql(
  ctx: RequestContext,
  graph: DefinedGraph | CheckedGraph,
  run?: { payload: CrystalBoxPayload; scoped: boolean },
) {
  const card = run?.payload;
  const labels = card?.meta.clock_points;
  const last = labels?.at(-1);
  const point = last
    ? { label: last, date: pointToDate(last) }
    : resolveUnitClock(graph.unit, ctx.registry, ctx.pkg.manifest, { kind: "latest" })[0]!;
  const view = card?.view_spec;
  const scoped =
    run?.scoped ||
    view?.org_scope?.length ||
    graph.nodes.some((c) => c.scan?.rls.kind === "scoped");
  const omitted = [
    view?.filters?.length && "视图筛选",
    scoped && "组织范围",
    (card?.comparison || view?.compare_to) && "对比",
    view?.sort?.length && "视图排序",
    view?.limit && "视图排名限制",
  ].filter(Boolean);
  const context = [groupingContext(graph), omitted.length && `未包含${omitted.join("、")}`]
    .filter(Boolean)
    .join(" · ");
  return renderMetricSql(graph, {
    point,
    clockContext: `${card ? (labels && labels.length > 1 ? "仅最近一期" : "观察时点") : "最新发布时点"} ${point.label}`,
    context,
    watermarks: card?.effective_watermarks,
    canOpenMetric: (id, version) => !!usableMetric(ctx, id, version),
  });
}

/** What `unit` computes. */
export const definitionOf = (ctx: MetricReader, unit: ReadableUnit): Definition =>
  buildDefinition(admitMetric(ctx, unit).graph);

/** How `head` departs from `base`. */
export const diffOf = (ctx: MetricReader, base: ReadableUnit, head: ReadableUnit): DefinitionDiff =>
  diffDefinitions(admitMetric(ctx, base).graph, admitMetric(ctx, head).graph, ctx.registry);

export const refOf = ({ id, version, title, status }: ReadableUnit): MetricRef => ({
  id,
  version,
  title,
  status,
});

/** The official metric `unit` was derived from, where the caller may read it. */
export function parentOf(
  ctx: MetricReader,
  { lineage }: Pick<AnalysisUnit, "lineage">,
): ReadableUnit | undefined {
  const parent = lineage && ctx.registry.resolve(lineage.parent_id, lineage.parent_version);
  return parent?.status === "certified" && readable(ctx, parent) ? parent : undefined;
}

/** `unit` as its author wrote it; a parent the caller may not read is not named. */
export function authoredRecipe(ctx: MetricReader, unit: ReadableUnit): CanonicalHybridUnit {
  const { lineage, ...recipe } = formatHybridUnit(unit, { include_assertions: false });
  return { ...recipe, ...(lineage && parentOf(ctx, unit) && { lineage }) };
}

/**
 * Each metric of one view that `head` shows at another version than `base` does, where the caller
 * may read both.
 */
export function versionChanges(
  ctx: MetricReader,
  base: Pick<ComposedView, "parts">,
  head: Pick<ComposedView, "parts">,
): MetricChange[] {
  return head.parts.flatMap(({ id, unit: is }, i) => {
    const was = base.parts[i]?.unit;
    if (!was || (was.id === is.id && was.version === is.version)) return [];
    if (!readable(ctx, was) || !readable(ctx, is)) return [];
    return [{ use_id: id, unit_id: is.id, title: is.title, diff: diffOf(ctx, was, is) }];
  });
}
