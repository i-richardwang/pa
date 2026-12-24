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
} from "@pa/kernel";
import { admitMetric, type MetricReader, readable, type ReadableUnit } from "./discovery.ts";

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
