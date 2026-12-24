import type { GovernanceGate, RunFacts } from "../protocol/reading.ts";
import { canonical } from "../protocol/schema_primitives.ts";
import { own, type ExecutionMeta } from "../protocol/types.ts";
import type { ViewFilter } from "../protocol/view_filter.ts";
import type { CheckedGraph } from "./check_context.ts";
import type { SuppressionGate } from "./types.ts";

const thresholds = (gates: SuppressionGate[]) =>
  [...new Set(gates.map((gate) => gate.k))].toSorted((a, b) => a - b);

/**
 * What one run met: the values it bound, the times and data it read, the view's own filters, and
 * what it withheld. `bound` replaces the run's parameters where its definition names others.
 */
export function buildRunFacts(
  g: CheckedGraph,
  meta?: ExecutionMeta,
  viewFilters: readonly ViewFilter[] = [],
  bound: Record<string, unknown> = g.params,
): RunFacts {
  const gates: GovernanceGate[] = [];
  const add = (gate: GovernanceGate) => {
    if (!gates.some((x) => canonical(x) === canonical(gate))) gates.push(gate);
  };
  for (const { scan } of g.nodes)
    if (scan?.rls.kind === "scoped")
      add({
        kind: "viewer_scope",
        clauses: scan.rls.clauses.map(({ orgs, dept_ids }) => ({ orgs, dept_ids })),
      });
  for (const { node, scan } of g.nodes)
    if (node.op === "survey_summarize") add({ kind: "anonymous", k: scan!.k_anonymity });
  const enforced = g.suppression.gates;
  const dropping = thresholds(enforced.filter((gate) => gate.having_min_support));
  if (dropping.length) add({ kind: "min_support", thresholds: dropping });
  if (meta?.suppressed_cell_count)
    add({
      kind: "suppressed",
      thresholds: thresholds(enforced.filter((gate) => gate.masked_columns.length)),
      cells: meta.suppressed_cell_count,
    });
  for (const { node } of g.nodes) {
    if (node.op !== "join" && node.op !== "attach_survival") continue;
    if (node.horizon_guard?.policy !== "exclude_immature") continue;
    const excluded = (meta?.censored_counts ?? [])
      .filter((x) => x.node_id === node.id && x.count !== 0)
      .map(({ clock_label, count }) => ({ clock_label, count }));
    if (!excluded.length) continue;
    const { amount, unit } = node.horizon_guard;
    const k = enforced.find((gate) => gate.node_id === node.id)?.k ?? 0;
    add({ kind: "censored", node_id: node.id, amount, unit, k, excluded });
  }
  const read = g.nodes.flatMap(({ scan }) => scan?.source ?? []);
  const titleOf = (column: string) =>
    read.flatMap(({ columns }) => own(columns, column)?.title ?? [])[0] ?? column;
  return {
    bound_params: bound,
    clock_points: meta?.clock_points ?? g.clock.points.map((p) => p.label),
    watermarks: Object.entries(meta?.effective_watermarks ?? g.effective_watermarks).map(
      ([source_id, through]) => ({
        source_id,
        source_title: own(g.catalog.sources, source_id)?.title ?? source_id,
        through,
      }),
    ),
    view_filters: viewFilters.map((filter) => ({ title: titleOf(filter.column), filter })),
    gates,
  };
}
