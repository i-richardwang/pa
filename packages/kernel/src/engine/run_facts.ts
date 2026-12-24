import { argumentLabels, type GovernanceGate, type RunFacts } from "../protocol/reading.ts";
import { canonical } from "../protocol/schema_primitives.ts";
import { own, type ExecutionMeta } from "../protocol/types.ts";
import type { ViewFilter } from "../protocol/view_filter.ts";
import type { CheckedGraph } from "./check_context.ts";
import { boundArguments } from "./definition.ts";
import type { ExecutionTrace, SuppressionGate } from "./types.ts";
import { exprColumns, measureColumns } from "./ir.ts";
import { reachableNodes, type ExpandedNode } from "./linker.ts";

type Exclusion = Extract<GovernanceGate, { kind: "censored" }>;
type Scope = Pick<Exclusion, "subject" | "columns" | "selection">;
type RecordedGate =
  | Exclude<GovernanceGate, Exclusion>
  | (Omit<Exclusion, keyof Scope> & { node_id: string });

/** Storage keys exclusions by the probe that produced them. Output names belong to the admitted view. */
export interface ExecutionFacts extends Omit<RunFacts, "gates"> {
  gates: RecordedGate[];
}

const excludes = ({ node }: ExpandedNode) =>
  (node.op === "join" || node.op === "attach_survival") &&
  node.horizon_guard?.policy === "exclude_immature";

/** Resolve the authored call before filter injection replaces its nodes with a plain graph. */
export function censorSubjects(graph: CheckedGraph, nodes: ExpandedNode[] = graph.nodes) {
  const subjects = new Map<string, string>();
  for (const { node, origin } of nodes.filter(excludes)) {
    const title = origin?.callee.title ?? graph.unit.title;
    const labels = argumentLabels(boundArguments(graph, origin?.callee));
    subjects.set(node.id, labels.length ? `${title}（${labels.join("、")}）` : title);
  }
  return subjects;
}

type Dependency = "value" | "selection" | "aggregate";

/** A selection limits which groups appear. Only a subsequent reduction uses that selection in a value. */
export function censorScopes(graph: CheckedGraph, subjects = censorSubjects(graph)) {
  const scopes = new Map<string, Scope>();
  for (const { node } of graph.nodes.filter(excludes)) {
    const subject = subjects.get(node.id);
    scopes.set(node.id, { columns: [], ...(subject && { subject }) });
  }
  if (!scopes.size) return scopes;

  const nodes = new Map(graph.nodes.map((c) => [c.node.id, c]));
  const populations = new Map<string, Set<string>>();
  for (const { key, role } of graph.output_columns) {
    if (role !== "measure") continue;
    const seen = new Set<string>();
    const values = new Set<string>();
    const selections = new Set<string>();
    /** With no column, follow just the presence of rows (e.g. the right side of a semi join). */
    function visit(id: string, column: string | undefined, mode: Dependency): void {
      const step = JSON.stringify([id, column, mode]);
      if (seen.has(step)) return;
      seen.add(step);
      const found = mode === "selection" ? selections : values;
      const { node, alias_of, join, type } = nodes.get(id)!;
      if (type.layer !== "cohort") {
        const population = populations.get(id) ?? reachableNodes(graph.nodes, id);
        populations.set(id, population);
        for (const guard of scopes.keys()) if (population.has(guard)) found.add(guard);
        return;
      }
      if (scopes.has(id)) found.add(id);
      const follow = (input: string, name?: string) => visit(input, name, mode);
      const reduce = (input: string, name?: string) =>
        visit(input, name, mode === "selection" ? "selection" : "aggregate");
      const select = (input: string, name?: string) => {
        visit(input, name, "selection");
        if (mode === "aggregate") reduce(input, name);
      };
      if (alias_of) {
        follow(alias_of, column);
        return;
      }
      switch (node.op) {
        case "select":
          follow(
            node.input,
            node.columns.find((c) => (c.as ?? c.column) === column)?.column ?? column,
          );
          break;
        case "join": {
          const right = join?.right_columns.find((c) => c.to === column);
          if (right) follow(node.right, right.from);
          else follow(node.left, column);
          // A full join aligns separate measures. A left join preserves all rows on its left.
          if (node.join_type === "full" && column !== undefined) {
            const key = node.on.find((k) => k.left === column);
            if (key) follow(node.right, key.right);
            break;
          }
          if (node.join_type === "left" && !right) break;
          const other = right ? "left" : "right";
          select(node[other]);
          for (const pair of node.on) select(node[other], pair[other]);
          break;
        }
        case "derive": {
          const def = column && own(node.columns, column);
          const names = def ? exprColumns(def.expr) : [column];
          for (const name of names.length ? names : [undefined]) follow(node.input, name);
          break;
        }
        case "aggregate": {
          const measure = column && own(node.measures, column);
          const names = measure ? measureColumns(measure) : [];
          for (const name of names.length ? names : [undefined]) reduce(node.input, name);
          for (const group of node.group_by) reduce(node.input, group);
          break;
        }
        case "window": {
          const fn = column && own(node.functions, column);
          if (!fn) follow(node.input, column);
          else {
            reduce(node.input, fn.column);
            for (const name of node.partition_by) reduce(node.input, name);
            for (const order of node.order_by) reduce(node.input, order.column);
          }
          break;
        }
        case "union":
          for (const input of node.inputs) follow(input, column);
          break;
        case "filter":
          follow(node.input, column);
          for (const name of exprColumns(node.predicate)) select(node.input, name);
          break;
        case "sort_limit":
        case "dedupe":
          follow(node.input, column);
          if (node.op === "dedupe") for (const name of node.partition_by) select(node.input, name);
          if (node.op === "dedupe" || node.limit !== undefined)
            for (const order of node.order_by) select(node.input, order.column);
          break;
      }
    }
    visit(graph.output.node.id, key, "value");
    for (const guard of values) scopes.get(guard)!.columns.push(key);
    for (const guard of selections) {
      const scope = scopes.get(guard)!;
      scope.selection ??= [];
      scope.selection.push(key);
    }
  }
  return scopes;
}

export function projectRunFacts(
  {
    meta: { censored_counts: _, ...meta },
    run_facts: facts,
  }: { meta: ExecutionTrace; run_facts: ExecutionFacts },
  scopes: ReadonlyMap<string, Scope>,
  bound_params = facts.bound_params,
): { meta: ExecutionMeta; run_facts: RunFacts } {
  const gates: GovernanceGate[] = [];
  for (const gate of facts.gates) {
    if (gate.kind !== "censored") {
      gates.push(gate);
      continue;
    }
    const { node_id, ...detail } = gate;
    const scoped = { ...detail, ...(scopes.get(node_id) ?? { columns: [] }) };
    if (!gates.some((g) => g.kind === "censored" && canonical(g) === canonical(scoped)))
      gates.push(scoped);
  }
  return { meta, run_facts: { ...facts, bound_params, gates } };
}

const thresholds = (gates: SuppressionGate[]) =>
  [...new Set(gates.map((gate) => gate.k))].toSorted((a, b) => a - b);

/**
 * What one run met: the values `bound` to the parameters its definition names, the times and data
 * it read, the view's own filters, and what it withheld.
 */
export function buildRunFacts(
  g: CheckedGraph,
  meta?: ExecutionTrace,
  viewFilters: readonly ViewFilter[] = [],
  bound: Record<string, unknown> = g.params,
): ExecutionFacts {
  const gates: RecordedGate[] = [];
  const add = (gate: RecordedGate) => {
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
