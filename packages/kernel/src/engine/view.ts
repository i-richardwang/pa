import { z } from "zod";
import { ViewSpecSchema, type ViewMetricRef, type ViewSpec } from "../protocol/view_spec.ts";
import type { Catalog } from "./catalog.ts";
import {
  instantiateCall,
  literal,
  nodeInputs,
  renameNodeRefs,
  parseUnit,
  RegressionAssertionSchema,
  UnitInvariantSchema,
  type AnalysisUnit,
  type Expr,
  type GraphNode,
  type SelectItem,
  type UnitResolver,
} from "./ir.ts";
import type { ParamDef } from "../protocol/schema_primitives.ts";
import { derivedDiff } from "./diff.ts";
import { unfold } from "./lifecycle.ts";
import { reachableNodes, resolveParams } from "./linker.ts";
import { buildDefinition, buildViewDefinition, type ViewMetricPart } from "./definition.ts";
import { extractPolicy, policyMeet } from "./policy.ts";
import type { GovernancePolicy } from "./policy_validate.ts";
import { observesOutcome, originsOf } from "./population.ts";
import { typeCheck } from "./type_checker.ts";
import type { CheckedGraph, CheckedNode, CheckInput } from "./check_context.ts";
import {
  diagnostic,
  KernelError,
  own,
  type DiagnosticCode,
  type KernelDiagnostic,
} from "../protocol/types.ts";
import type { MetricChange } from "../protocol/diff.ts";
import type { Definition } from "../protocol/reading.ts";
import type { ViewFilter } from "../protocol/view_filter.ts";
import type { Scalar, ScalarType } from "../protocol/types.ts";

/** A view as a semantic package declares it, with the checks its certification runs. */
export const ViewDefinitionSchema = ViewSpecSchema.extend({
  assertions: z.array(RegressionAssertionSchema).optional(),
  invariants: z.array(UnitInvariantSchema).optional(),
});
export type ViewDefinition = z.infer<typeof ViewDefinitionSchema>;

interface ComposeInput extends Partial<Pick<CheckInput, "viewer" | "policy" | "manifest">> {
  view: ViewDefinition;
  registry: UnitResolver;
  catalog: Catalog;
}
export interface ComposedView {
  unit: AnalysisUnit;
  params: Record<string, unknown>;
  trust_badge: AnalysisUnit["status"];
  view_spec: ViewSpec;
  /** What the metrics compute, before the view's filters reach into them. */
  reading: Definition;
  /** Values of the parameters `reading` names. */
  bound_params: Record<string, unknown>;
  view_filters: readonly ViewFilter[];
  /** Each derived metric against its official parent, where the viewer may read both. */
  diffs?: MetricChange[];
  /** The one metric a view shows whole, with the arguments the view calls it with. */
  metric?: { unit: AnalysisUnit; params: Record<string, unknown> };
}

function reject(code: DiagnosticCode, message: string, hint: string): never {
  throw new KernelError([diagnostic(code, "", message, hint)]);
}

function metricParams(unit: AnalysisUnit, ref: ViewMetricRef, groupBy?: string[]) {
  const dims = unit.params.filter((p) => p.type === "dimensions");
  const params = { ...ref.params };
  if (
    dims.length > 1 ||
    dims.some((d) => Object.hasOwn(params, d.name)) ||
    Object.hasOwn(params, "group_by")
  )
    reject(
      "PARAM_INVALID",
      `「${unit.title}」的分组参数不明确`,
      "指标只声明一个 dimensions 参数，分组统一在视图 group_by 中指定",
    );
  if (groupBy && dims[0]) params[dims[0].name] = groupBy;
  const diags: KernelDiagnostic[] = [];
  const { values } = resolveParams(unit.params, params, diags);
  if (diags.length) throw new KernelError(diags);
  return { params, values, dimension: dims[0] };
}

function and(expressions: Expr[]): Expr {
  return expressions.reduce((left, right) => ({ kind: "binary", op: "and", left, right }));
}

/** A condition that must hold on the rows leaving `node`. */
interface Condition {
  node: string;
  where: Expr;
}
/** A unit node as one of its consumers needs it: with the conditions that hold at or above it. */
interface NodeVersion {
  node: GraphNode;
  inputs: NodeVersion[];
  where: Expr[];
  id: string;
}

/**
 * Rewrites `unit` so that each output population meets its own conditions. A node reached under
 * different conditions, such as a lookup sharing its prefix with the population it describes, is
 * copied once per set, and the unconditioned version keeps its name.
 */
function conditioned(
  unit: AnalysisUnit,
  checked: CheckedGraph,
  conditions: Condition[][],
  fresh: (base: string) => string,
): AnalysisUnit {
  const byId = new Map(checked.nodes.map((c) => [c.node.id, c]));
  const source = new Map(unit.nodes.map((n) => [n.id, n]));
  const graph = unit.nodes.map((node) => ({ node }));
  const versions = new Map(unit.nodes.map((n) => [n.id, new Map<string, NodeVersion>()]));
  /** `required` lists the conditions of each population of node `id`, in its own order. */
  function version(id: string, required: Condition[][]): NodeVersion {
    const upstream = reachableNodes(graph, id);
    const relevant = required.map((list) => list.filter((r) => upstream.has(r.node)));
    const key = relevant.some((list) => list.length) ? JSON.stringify(relevant) : "";
    const known = versions.get(id)!.get(key);
    if (known) return known;
    const c = byId.get(id)!;
    const node = source.get(id)!;
    // Cohort joins and unions list their inputs' populations side by side; others share one.
    const sideBySide = c.type.layer === "cohort" && (node.op === "join" || node.op === "union");
    let offset = 0;
    const inputs = nodeInputs(node).map((input, i) => {
      const populations = byId.get(input)!.population.length;
      if (observesOutcome(c) && i === 1) return version(input, []);
      if (!sideBySide) return version(input, relevant);
      offset += populations;
      return version(input, relevant.slice(offset - populations, offset));
    });
    const here = relevant.flat().filter((r) => r.node === id);
    const where = [...new Map(here.map((r) => [JSON.stringify(r.where), r.where])).values()];
    const built: NodeVersion = { node, inputs, where, id };
    versions.get(id)!.set(key, built);
    return built;
  }
  const output = version(unit.output, conditions);
  for (const [id, copies] of versions) {
    const named = copies.get("") ?? copies.values().next().value;
    for (const copy of copies.values()) if (copy !== named) copy.id = fresh(`${id}__population`);
  }
  const nodes = [...versions.values()].flatMap((copies) =>
    [...copies.values()].flatMap(({ node, inputs, where, id }): GraphNode[] => {
      const next = inputs.map((v) => v.id);
      // `renameNodeRefs` visits references in `nodeInputs` order.
      const body = { ...renameNodeRefs(node, () => next.shift()!, false), id };
      if (!where.length) return [body];
      if (body.op === "survey_summarize")
        return [{ ...body, where: and(body.where ? [body.where, ...where] : where) }];
      const input = fresh(`${id}__unfiltered`);
      return [
        { ...body, id: input },
        { id, op: "filter", input, predicate: and(where) },
      ];
    }),
  );
  return { ...unit, nodes, output: output.id };
}

/**
 * Restricts a metric to the view's filters. `checked` is the check of `unit` itself, fully
 * unfolded: its population anchor says who is counted and where a condition on each column must
 * hold. A filter reaches every counted population, or slices the published rows of an output
 * dimension, or is refused: it never narrows one fact source and not another.
 */
function injectFilters(
  unit: AnalysisUnit,
  checked: CheckedGraph,
  policy: GovernancePolicy,
  filters: ViewFilter[],
): AnalysisUnit {
  const byId = new Map(checked.nodes.map((c) => [c.node.id, c]));
  const ids = new Set(unit.nodes.map((n) => n.id));
  function fresh(base: string) {
    let id = base;
    while (ids.has(id)) id += "_";
    ids.add(id);
    return id;
  }
  const cohorts = checked.output.population;
  const dimensions = checked.output_columns.filter((c) => c.role === "dimension").map((c) => c.key);
  const sourceOf = (read: string) => byId.get(read)!.scan!.source;
  // A survey is filtered inside its summary, on the source's own columns.
  const scalarAt = (c: CheckedNode, column: string) =>
    c.node.op === "survey_summarize"
      ? own(c.scan!.source.columns, column)?.scalar
      : own(c.type.columns, column)?.scalar;
  const late: Expr[] = [];
  const conditions = cohorts.map((): Condition[] => []);
  for (const f of filters) {
    const slices = dimensions.includes(f.column);
    for (const read of cohorts.flatMap((c) => c.reads)) {
      const source = sourceOf(read);
      if (
        byId.get(read)!.node.op === "survey_summarize" &&
        (slices || own(source.columns, f.column)) &&
        ((f.op !== "eq" && f.op !== "in") ||
          !own(policy.sources, source.id)?.strict_slice_keys.includes(f.column))
      )
        reject(
          "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
          `强匿名问卷不支持按「${f.column}」进行该筛选`,
          "请使用安全切片维度的等值或枚举筛选",
        );
    }
    const targets = cohorts.map((cohort) => originsOf(cohort, f.column));
    const unreached = cohorts.filter((_, i) => !targets[i]?.length);
    if (!unreached.length)
      for (const [i, origins] of targets.entries())
        for (const { node, column } of origins!)
          conditions[i]!.push({
            node,
            where: filterExpression(f, column, scalarAt(byId.get(node)!, column)),
          });
    else if (slices) late.push(filterExpression(f, f.column, scalarAt(checked.output, f.column)));
    else if (unreached.length < cohorts.length) {
      const missing = unreached.flatMap((c) => c.reads.map((r) => `「${sourceOf(r).title}」`));
      reject(
        "REFERENCE_UNKNOWN",
        `指标「${unit.title}」由多个事实来源合成，其中${[...new Set(missing)].join("、")}无法按「${f.column}」筛选，只筛选其余来源会得到口径不一致的结果`,
        "请改用所有来源共有的字段，或把该字段设为分组维度后按输出切片",
      );
    } else if (targets.some((t) => t))
      reject(
        "REFERENCE_UNKNOWN",
        `「${f.column}」在指标「${unit.title}」中是关联补充或派生出的结果列，或在去重、窗口计算前已被舍弃，不能用于筛选人群`,
        "请把它设为分组维度后按输出切片，或改用主队列的来源字段",
      );
    else
      reject(
        "REFERENCE_UNKNOWN",
        `指标「${unit.title}」不支持按「${f.column}」筛选`,
        "请选用主队列字段或汇总输出维度",
      );
  }
  const narrowed = conditioned(unit, checked, conditions, fresh);
  if (!late.length) return narrowed;
  const output = fresh("view_slice");
  return {
    ...narrowed,
    nodes: [
      ...narrowed.nodes,
      { id: output, op: "filter", input: narrowed.output, predicate: and(late) },
    ],
    output,
  };
}

// A schema probe only supplies projection metadata. Execution always checks the resulting unit
// under the actual viewer, live policy, publication and clock.
function projectionContext(input: ComposeInput, view: ViewSpec) {
  const { catalog, registry, policy, viewer, manifest } = input;
  const sources = Object.values(catalog.sources);
  return {
    catalog,
    registry,
    policy,
    require_aggregated: true,
    viewer: viewer ?? {
      viewer_id: "view_schema",
      org_clauses: [{ orgs: [], dept_ids: [] }],
      capabilities: {
        pii_drilldown: false,
        sensitivities: sources.flatMap((s) => [
          ...(s.sensitivity ?? []),
          ...Object.values(s.columns).flatMap((c) => c.sensitivity ?? []),
        ]),
      },
    },
    manifest: manifest ?? {
      vintage: "schema",
      published_at: "",
      watermarks: Object.fromEntries(sources.map((s) => [s.id, "9999-12-31"])),
    },
    clock: manifest
      ? (view.clock ?? { kind: "latest" as const })
      : view.clock && view.clock.kind !== "latest"
        ? view.clock
        : { kind: "point" as const, at: "2000-01-01" },
  };
}

/** The filter as a condition on `column`, whose values are of type `scalar`. */
function filterExpression(filter: ViewFilter, column: string, scalar?: ScalarType): Expr {
  const arg: Expr = { kind: "col", name: column };
  const lit = (value: Scalar) => literal(value, scalar);
  if ("value" in filter)
    return { kind: "binary", op: filter.op, left: arg, right: lit(filter.value) };
  if (!("values" in filter)) return { kind: "unary", op: filter.op, arg };
  const set: Expr = { kind: "in_set", arg, values: filter.values.map(lit) };
  return filter.op === "in" ? set : { kind: "unary", op: "not", arg: set };
}

export function composeView(input: ComposeInput): ComposedView {
  const parsed = ViewDefinitionSchema.safeParse(input.view);
  if (!parsed.success)
    reject(
      "PARAM_INVALID",
      `视图字段「${parsed.error.issues[0]?.path.join(".")}」不合法`,
      "请检查指标引用、分组和筛选条件",
    );
  const { assertions, invariants, ...view } = parsed.data;
  const { catalog, registry } = input;
  const filters = view.filters ?? [];
  const refs = view.metrics.map((ref) => {
    const unit = registry.resolve(ref.unit_id, ref.version);
    if (!unit) reject("REFERENCE_UNKNOWN", `找不到指标「${ref.unit_id}」`, "请核对指标标识和版本");
    return { ref, unit };
  });
  const sorted = !!view.sort?.length || view.limit !== undefined;
  // A lone metric under its own name is shown whole, with every dimension and measure it produces;
  // any other contributes the measures its reference asks for, aligned on the view's grouping.
  const [lone] = view.metrics;
  const whole = refs.length === 1 && !lone!.as && lone!.measures !== "primary";
  const status = refs.some((r) => r.unit.status === "draft")
    ? "draft"
    : refs.some((r) => r.unit.status === "derived")
      ? "derived"
      : "certified";
  const context = projectionContext(input, view);
  const inlinePolicy = extractPolicy(catalog);
  const effectivePolicy = input.policy ? policyMeet(inlinePolicy, input.policy) : inlinePolicy;
  const nodes: GraphNode[] = [];
  const defs: ParamDef[] = [];
  const params: Record<string, unknown> = {};
  const measures: string[] = [];
  const parts: ViewMetricPart[] = [];
  let groups = view.group_by;
  let output = "";
  let metric: ComposedView["metric"];
  for (const [i, { unit, ref }] of refs.entries()) {
    const { values, dimension } = metricParams(unit, ref, groups);
    const check = typeCheck({ ...context, unit, params: values });
    if (!check.ok) throw new KernelError(check.diagnostics);
    const checked = check.checked;
    const type = checked.output.type;
    const dimensions = checked.output_columns
      .filter((c) => c.role === "dimension")
      .map((c) => c.key);
    groups ??= dimension ? (own(values, dimension.name) as string[]) : dimensions;
    const requested = groups;
    if (whole) metric = { unit, params: values };
    const keys = whole && dimension ? dimensions : requested;
    const extraDimensions = dimensions.some((k) => !keys.includes(k));
    if (
      keys.some((k) => own(type.columns, k)?.role !== "dimension") ||
      (extraDimensions &&
        (whole || !type.unique_keys.some((key) => key.every((k) => keys.includes(k)))))
    )
      reject(
        "PARAM_INVALID",
        dimension
          ? `「${unit.title}」的输出分组与视图不一致`
          : `「${unit.title}」固定分组维度为 ${JSON.stringify(dimensions)}`,
        dimension ? "请为全部指标选择相同的分组维度" : "请移除 group_by 或使用指标的固定分组维度",
      );
    const projected = checked.output_columns.filter(
      (c) =>
        c.role === "measure" &&
        (whole ||
          ref.measures === "all" ||
          !unit.primary_measure ||
          unit.primary_measure === c.key),
    );
    if (!projected.length && !whole)
      reject("GRAPH_INVALID", `「${unit.title}」没有可展示的度量列`, "请保留至少一个汇总指标");
    if (ref.as && projected.length !== 1)
      reject(
        "PARAM_INVALID",
        `「${unit.title}」没有唯一可重命名的主指标`,
        "请指定 primary_measure 或移除 as",
      );
    const id = `m_${i}`;
    const columns: SelectItem[] = keys.map((column) => ({ column }));
    for (const m of projected) {
      const key = ref.as ?? m.key;
      if (keys.includes(key) || measures.includes(key))
        reject("COLUMN_CONFLICT", `输出指标列「${key}」重名`, "请用 as 为每个指标设置不同的列名");
      measures.push(key);
      columns.push({
        column: m.key,
        ...(ref.as && { as: ref.as }),
        ...(m.title !== own(type.columns, m.key)?.title && { title: m.title }),
      });
    }
    parts.push({
      step: id,
      checked,
      measures: projected.map((m) => ({ key: ref.as ?? m.key, from: m.key, title: m.title })),
    });
    const args = Object.fromEntries(
      unit.params.map((p) => {
        if (p.type === "dimensions")
          return [p.name, { kind: "dimensions", columns: requested } as const];
        const name = `${id}_${p.name}`;
        params[name] = own(values, p.name);
        defs.push({ ...p, name });
        return [p.name, { kind: "param", name } as const];
      }),
    );
    if (!filters.length) {
      const callId = `${id}_call`;
      nodes.push(
        { id: callId, op: "call", unit_id: unit.id, version: unit.version, args },
        { id, op: "select", input: callId, columns },
      );
    } else {
      const flat = unfold(unit, registry);
      const anchored = typeCheck({ ...context, unit: flat, params: values });
      if (!anchored.ok) throw new KernelError(anchored.diagnostics);
      const branch = injectFilters(flat, anchored.checked, effectivePolicy, filters);
      const expanded = instantiateCall(
        { id, op: "call", unit_id: unit.id, args },
        branch,
        `${id}__${branch.output}`,
      );
      if (expanded.diagnostics.length) throw new KernelError(expanded.diagnostics);
      nodes.push(...expanded.nodes, {
        id,
        op: "select",
        input: `${id}__${branch.output}`,
        columns,
      });
    }
    if (!i) {
      output = id;
      groups = keys;
    } else {
      const joined = `aligned_${i}`;
      nodes.push({
        id: joined,
        op: "join",
        left: output,
        right: id,
        join_type: "full",
        on: groups.map((left) => ({ left, right: left })),
        org_attribution: { mode: "left" },
      });
      output = joined;
    }
  }
  const columns = [...(groups ?? []), ...measures];
  nodes.push({
    id: "result",
    op: "select",
    input: output,
    columns: columns.map((column) => ({ column })),
  });
  if (sorted) {
    const lead = measures.find((m) => m === metric?.unit.primary_measure) ?? measures[0];
    for (const { column } of view.sort ?? [])
      if (!columns.includes(column))
        reject(
          "REFERENCE_UNKNOWN",
          `排序列「${column}」不在视图输出中`,
          "请使用输出的分组列或指标列名（含别名）",
        );
    nodes.push({
      id: "sorted",
      op: "sort_limit",
      input: "result",
      order_by: view.sort?.length
        ? view.sort
        : [{ column: lead ?? columns[0]!, direction: lead ? "desc" : "asc" }],
      ...(view.limit !== undefined && { limit: view.limit }),
    });
  }
  const unit = parseUnit({
    id: view.id,
    title: view.title,
    ...(view.domain && { domain: view.domain }),
    ...(view.description !== undefined && { description: view.description }),
    version: "1",
    status,
    space: status === "certified" ? "certified" : view.space === "shared" ? "project" : "personal",
    nodes,
    params: defs,
    output: sorted ? "sorted" : "result",
    ...(assertions && { assertions }),
    ...(invariants && { invariants }),
  });
  const check = typeCheck({ ...context, unit, params });
  if (!check.ok) throw new KernelError(check.diagnostics);
  const diffs = refs.flatMap(({ unit }, i): MetricChange[] => {
    const diff = derivedDiff(unit, context);
    return diff ? [{ use_id: parts[i]!.step, unit_id: unit.id, title: unit.title, diff }] : [];
  });
  return {
    unit,
    params,
    trust_badge: status,
    view_spec: view,
    reading: metric ? buildDefinition(parts[0]!.checked) : buildViewDefinition(parts),
    bound_params: metric ? metric.params : params,
    view_filters: filters,
    ...(diffs.length && { diffs }),
    ...(metric && { metric }),
  };
}
