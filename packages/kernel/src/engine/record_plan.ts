// A cell is a projection of a checked execution. Keep its clock, grouping, joins, row order
// and support proofs intact. Only values unrelated to this cell or its display may be removed.
import { own } from "../protocol/types.ts";
import type { SourceSpec } from "./catalog.ts";
import { measureRowFilter } from "./check_aggregate.ts";
import type { CheckedGraph, CheckedNode, DrillPlanResult } from "./check_context.ts";
import { isClock, mergeAccessed } from "./expr_check.ts";
import {
  exprChildren,
  exprColumns,
  leafColumns,
  measureLeaves,
  primaryInput,
  type Expr,
  type MeasureSpec,
} from "./ir.ts";
import type { SourcePolicy } from "./policy_validate.ts";
import { columnFromSpec, implicitScanColumns, orgClauseIssues, rlsFor } from "./source_read.ts";
import type { ColumnType, DrilldownViewer, RelationType, SourceColumnRef } from "./types.ts";

export function isDrillableSource(
  source: Pick<SourceSpec, "role">,
  policy: Pick<SourcePolicy, "privacy_tier">,
): boolean {
  return (
    (source.role === "entity_state" ||
      source.role === "entity_event" ||
      source.role === "process_event") &&
    policy.privacy_tier !== "strict_anonymous"
  );
}

function canShow(
  graph: CheckedGraph,
  viewer: DrilldownViewer,
  { source, column }: SourceColumnRef,
) {
  const field = own(graph.catalog.sources[source]!.columns, column);
  const rule = own(graph.policy.sources[source]!.columns, column);
  if (!rule || !field || field.hidden) return false;
  if (viewer.sources === "all") return true;
  const grant = own(viewer.sources, source);
  return !!grant && (rule.pii ? grant.pii_columns : grant.columns).includes(column);
}

/** Only the original subject row can supply omitted fields. Never fetch by id, widen a
 * union, or carry right-hand fields across a join. Private aliases cannot shadow a derive. */
function display(
  graph: CheckedGraph,
  viewer: DrilldownViewer,
  pre: CheckedNode,
  byId: Map<string, CheckedNode>,
) {
  const fields = new Map<string, { from: string; column: ColumnType }>();
  const carried = new Map<string, string>();
  const spine = new Set<string>();
  for (const [key, column] of Object.entries(pre.type.columns)) {
    if (
      !key.startsWith("__") &&
      column.scope_tag !== "unreadable" &&
      (column.origins ?? []).every((ref) => canShow(graph, viewer, ref))
    )
      fields.set(key, { from: key, column });
  }
  const result = { fields, carried, spine };
  if (pre.type.layer !== "entity" || !pre.type.primary_key) return result;
  let retained = new Set(fields.keys());
  let base = pre;
  while (base.node.op !== "scan") {
    const node = base.node;
    if (node.op === "union" || node.op === "aggregate") return result;
    if (node.op === "select") {
      spine.add(node.id);
      retained = new Set(
        node.columns.filter((c) => retained.has(c.as ?? c.column)).map((c) => c.column),
      );
    }
    base = byId.get(base.alias_of ?? primaryInput(node)!)!;
  }
  const source = base.scan!.source;
  spine.add(base.node.id);
  for (const [name, spec] of Object.entries(source.columns)) {
    if (
      retained.has(name) ||
      own(pre.type.columns, name) ||
      !canShow(graph, viewer, { source: source.id, column: name })
    )
      continue;
    const rule = graph.policy.sources[source.id]!.columns[name]!;
    const field = own(base.type.columns, name);
    if (!field && !rule.pii) continue;
    const from = `__pa_rec_${carried.size}`;
    carried.set(name, from);
    fields.set(name, { from, column: field ?? columnFromSpec(spec, rule, source.id, name) });
  }
  return result;
}

// A department comparison may use the stable id behind a granted department label. If any
// consumer asks for the value itself, the normal field grant wins over this narrower use.
type Demand = Map<string, "value" | "department">;
function need(fields: Demand, key: string, use: "value" | "department" = "value") {
  if (!isClock(key) && fields.get(key) !== "value") fields.set(key, use);
}

function departmentId(graph: CheckedGraph, rel: RelationType, name: string) {
  const refs = own(rel.columns, name)?.origins;
  return (
    !!refs?.length &&
    refs.every(
      ({ source, column }) => graph.catalog.sources[source]!.org_scope?.dept_id_column === column,
    )
  );
}

function expression(graph: CheckedGraph, rel: RelationType, fields: Demand, expr: Expr) {
  if (
    expr.kind === "binary" &&
    (expr.op === "eq" || expr.op === "neq") &&
    expr.left.kind === "col" &&
    expr.right.kind === "col" &&
    departmentId(graph, rel, expr.left.name) &&
    departmentId(graph, rel, expr.right.name)
  ) {
    need(fields, expr.left.name, "department");
    need(fields, expr.right.name, "department");
  } else if (expr.kind === "col" || expr.kind === "time_eval") {
    for (const key of exprColumns(expr)) need(fields, key);
  } else for (const child of exprChildren(expr)) expression(graph, rel, fields, child);
}

function measureInputs(
  graph: CheckedGraph,
  rel: RelationType,
  input: Demand,
  measure: MeasureSpec,
) {
  // Both sides of a ratio disclose facts about the denominator population.
  for (const leaf of measureLeaves(measure)) {
    for (const key of leafColumns(leaf)) {
      need(input, key);
      for (const dep of rel.columns[key]?.guard_taint?.non_null_deps ?? []) need(input, dep);
    }
    if (leaf.where) expression(graph, rel, input, leaf.where);
  }
}

export function checkDrillPlan(
  graph: CheckedGraph,
  viewer: DrilldownViewer,
  agg_node_id: string,
  measure_key: string,
): DrillPlanResult {
  const unsupported = { ok: false, reason: "unsupported" } as const;
  const denied = { ok: false, reason: "permission" } as const;
  if (orgClauseIssues(viewer).length) return denied;
  const byId = new Map(graph.nodes.map((c) => [c.node.id, c]));
  const agg = byId.get(agg_node_id);
  if (agg?.node.op !== "aggregate") return unsupported;
  const pre = byId.get(agg.node.input);
  const measure = own(agg.node.measures, measure_key);
  const lineage = own(agg.type.columns, measure_key)?.drill_source;
  if (pre?.type.layer !== "entity" || !measure || !lineage) return unsupported;
  const { catalog, policy, params, param_defs, clock } = graph;
  const rel = pre.type;
  if (rel.sources.some((id) => !isDrillableSource(catalog.sources[id]!, policy.sources[id]!)))
    return unsupported;
  const grants = viewer.sources;
  if (grants !== "all" && rel.sources.some((id) => !Object.hasOwn(grants, id))) return denied;
  const { fields, carried, spine } = display(graph, viewer, pre, byId);
  if (!fields.size) return denied;

  // Work backwards once in reverse topological order. Shared nodes receive the union of
  // consumers' demands. Only a leaf scan decides whether a physical value can be used.
  const pending = new Map<string, Demand>();
  const inputs = (id: string) => {
    const prior = pending.get(id);
    if (prior) return prior;
    const fields: Demand = new Map();
    pending.set(id, fields);
    return fields;
  };
  const target = inputs(pre.node.id);
  for (const key of fields.keys()) if (!carried.has(key)) need(target, key);
  const groups = lineage.group_bindings.map((b) => b.group_key);
  for (const key of groups) {
    if (
      rel.columns[key]?.origins?.some(
        ({ source, column }) => catalog.sources[source]!.columns[column]?.hidden,
      )
    )
      return unsupported;
    need(target, key);
  }
  measureInputs(graph, rel, target, measure);
  if (rel.k_guard) need(target, rel.k_guard.key);
  const nodes: CheckedNode[] = [];
  const reads: Record<string, string[]>[] = [];
  for (let i = graph.nodes.length - 1; i >= 0; i--) {
    const c = graph.nodes[i]!;
    const n = c.node;
    const out = pending.get(n.id);
    if (!out) continue;
    let planned = c;
    const copy = (to: Demand, key: string, as = key) => need(to, as, out.get(key));
    switch (n.op) {
      case "scan": {
        const scan = c.scan!;
        const source = scan.source;
        const rule = policy.sources[source.id]!;
        const rls = rlsFor(viewer, source);
        const projected = [];
        for (const [column, use] of out) {
          const identity = own(c.type.columns, column)?.identity;
          const label = source.org_scope?.dept_label_column;
          const department =
            use === "department" &&
            column === source.org_scope?.dept_id_column &&
            label &&
            canShow(graph, viewer, { source: source.id, column: label });
          if (
            !(identity?.subject && identity.person) &&
            !department &&
            !canShow(graph, viewer, { source: source.id, column })
          )
            return denied;
          projected.push({ name: column, pseudonym: false });
        }
        if (spine.has(n.id))
          for (const [name, as] of carried) projected.push({ name, as, pseudonym: false });
        const implicit = implicitScanColumns({ source, policy: rule }, n.time, rls);
        reads.push({ [source.id]: [...implicit, ...projected.map((p) => p.name)] });
        planned = { ...c, scan: { ...scan, projected, rls } };
        break;
      }
      case "select": {
        const input = inputs(n.input);
        const kept = n.columns.filter((item) => out.has(item.as ?? item.column));
        for (const item of kept) copy(input, item.as ?? item.column, item.column);
        if (spine.has(n.id)) for (const column of carried.values()) kept.push({ column });
        planned = { ...c, node: { ...n, columns: kept } };
        break;
      }
      case "join": {
        const left = inputs(n.left),
          right = inputs(n.right);
        for (const pair of n.on) {
          const use =
            departmentId(graph, c.input_types[0]!, pair.left) &&
            departmentId(graph, c.input_types[1]!, pair.right)
              ? "department"
              : "value";
          need(left, pair.left, use);
          need(right, pair.right, use);
        }
        if (n.horizon_guard) need(left, n.horizon_guard.anchor_col);
        const join = c.join!;
        const right_columns = join.right_columns.filter((f) => out.has(f.to));
        for (const { from, to } of right_columns) copy(right, to, from);
        for (const key of out.keys()) if (own(c.input_types[0]!.columns, key)) copy(left, key);
        planned = { ...c, join: { ...join, right_columns } };
        break;
      }
      case "union": {
        const keys = n.mode === "distinct" ? Object.keys(c.type.columns) : [...out.keys()];
        for (const id of n.inputs) for (const key of keys) copy(inputs(id), key);
        const columns = Object.fromEntries(keys.map((key) => [key, c.type.columns[key]!]));
        planned = { ...c, type: { ...c.type, columns } };
        break;
      }
      case "call":
      case "derive":
      case "window":
      case "dedupe":
      case "sort_limit":
      case "filter": {
        const input = inputs(n.op === "call" ? c.alias_of! : n.input);
        const before = c.input_types[0]!;
        for (const key of out.keys()) if (own(before.columns, key)) copy(input, key);
        if (n.op === "filter") expression(graph, before, input, n.predicate);
        if (n.op === "derive") {
          const columns = Object.fromEntries(
            Object.entries(n.columns).filter(([name]) => out.has(name)),
          );
          for (const [key, { expr }] of Object.entries(columns)) {
            if (expr.kind === "col") copy(input, key, expr.name);
            else expression(graph, before, input, expr);
          }
          planned = { ...c, node: { ...n, columns } };
        }
        if (n.op === "window") {
          const functions = Object.fromEntries(
            Object.entries(n.functions).filter(([name]) => out.has(name)),
          );
          for (const fn of Object.values(functions)) if (fn.column) need(input, fn.column);
          planned = { ...c, node: { ...n, functions } };
          if (!Object.keys(functions).length) break;
        }
        if (n.op === "window" || n.op === "dedupe")
          for (const key of n.partition_by) need(input, key);
        if (n.op === "window" || n.op === "dedupe" || n.op === "sort_limit")
          for (const o of n.order_by) need(input, o.column);
        break;
      }
      case "aggregate": {
        // A join may consume one row per entity on its right side. Its keys determine
        // membership even if no measure survives the join.
        if (c.type.layer !== "entity" || c.suppression) return unsupported;
        const input = inputs(n.input);
        for (const key of n.group_by) need(input, key);
        const measures = Object.fromEntries(
          Object.entries(n.measures).filter(([name]) => out.has(name)),
        );
        for (const m of Object.values(measures)) measureInputs(graph, c.input_types[0]!, input, m);
        planned = { ...c, node: { ...n, measures } };
        break;
      }
      case "survey_summarize":
      case "attach_survival":
        return unsupported;
    }
    nodes.push(planned);
  }
  nodes.reverse();
  const keys = new Set([...groups, rel.primary_key]);
  return {
    ok: true,
    checked: {
      nodes,
      agg,
      pre,
      measure,
      measure_key,
      param_defs,
      params,
      clock,
      fields,
      row_filter: measureRowFilter(measure, rel),
      unique_entity:
        !!rel.primary_key && rel.unique_keys.some((key) => key.every((k) => keys.has(k))),
      accessed_sources: mergeAccessed(...reads),
    },
  };
}
