import { canonicalGroupKey } from "./check_rows.ts";
import { isPercent } from "../protocol/format.ts";
import { z } from "zod";
import {
  presentationMeasures,
  projectedMeasures,
  viewMeasures,
  ViewSpecSchema,
  type ViewMetricRef,
  type ViewSpec,
} from "../protocol/view_spec.ts";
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
import {
  canonical,
  metricParameters,
  ordersComparison,
  type ParamDef,
  sameValueUnit,
} from "../protocol/schema_primitives.ts";
import { derivedDiff } from "./diff.ts";
import { additionalGroups } from "./grouping.ts";
import { reachableNodes } from "./linker.ts";
import { censorScopes, censorSubjects } from "./run_facts.ts";
import { buildViewDefinition, type ViewMetricPart } from "./definition.ts";
import { frameOfView } from "./frame.ts";
import { extractPolicy, policyMeet } from "./policy.ts";
import type { GovernancePolicy } from "./policy_validate.ts";
import { observesOutcome, filterPlacement } from "./population.ts";
import { typeCheckAnalysis } from "./type_checker.ts";
import type { AnalysisCheckInput, CheckedGraph, CheckedNode } from "./check_context.ts";
import {
  diagnostic,
  KernelError,
  own,
  type DiagnosticCode,
  type Scalar,
} from "../protocol/types.ts";
import type { MetricChange } from "../protocol/diff.ts";
import { sameMeasureSource, type Definition, type RunFacts } from "../protocol/reading.ts";
import type { ViewFilter } from "../protocol/view_filter.ts";
import type { ColumnType } from "./types.ts";

/** A view as a semantic package declares it, with the checks its certification runs. */
export const ViewDefinitionSchema = ViewSpecSchema.extend({
  assertions: z.array(RegressionAssertionSchema).optional(),
  invariants: z.array(UnitInvariantSchema).optional(),
});
export type ViewDefinition = z.infer<typeof ViewDefinitionSchema>;

interface ComposeInput extends Partial<Pick<AnalysisCheckInput, "viewer" | "policy" | "manifest">> {
  view: ViewDefinition;
  registry: UnitResolver;
  catalog: Catalog;
  /** What came from an earlier composition, rather than a fresh choice by the caller. */
  inherit?: { source: ComposedView; origin?: ComposedView; sort: boolean; focus: boolean };
}
export interface ComposedView {
  unit: AnalysisUnit;
  params: Record<string, unknown>;
  trust_badge: AnalysisUnit["status"];
  view_spec: ViewSpec;
  columns: CheckedGraph["output_columns"];
  /** The metrics of `view_spec`, one part each in its order. */
  parts: ViewMetricPart[];
  /** The column that answers for the view of a single metric: that metric's primary measure. */
  primary_measure?: string;
  /** What the metrics compute, before the view's filters reach into them. */
  reading: Definition;
  censor_scopes: ReturnType<typeof censorScopes>;
  view_filters: RunFacts["view_filters"];
  /** Each derived metric against its official parent, where the viewer may read both. */
  diffs?: MetricChange[];
}

/**
 * Where the measure column `key` of a view comes from: the metric that yields it, at `index` among
 * the view's, and the `measure` it is there.
 */
export function columnSource({ parts }: Pick<ComposedView, "parts">, key: string) {
  for (const [index, part] of parts.entries()) {
    const column = part.measures.find((m) => m.key === key);
    if (column) return { ...part, index, measure: column.from };
  }
  return undefined;
}

function reject(code: DiagnosticCode, message: string, hint: string): never {
  throw new KernelError([diagnostic(code, "", message, hint)]);
}

function metricDimParam(unit: AnalysisUnit, ref: ViewMetricRef): string | undefined {
  const { dimensions: dims } = metricParameters(unit.params);
  const params = ref.params ?? {};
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
  return dims[0]?.name;
}

function checkMetric(
  context: ReturnType<typeof projectionContext>,
  unit: AnalysisUnit,
  ref: ViewMetricRef,
  dimension: string | undefined,
  groupBy?: string[],
) {
  const params = { ...ref.params };
  if (dimension) params[dimension] = groupBy ?? [];
  const result = typeCheckAnalysis(
    { ...context, unit, params },
    !!dimension && groupBy === undefined,
  );
  if (!result.ok) throw new KernelError(result.diagnostics);
  return result.checked;
}

const outputDimensions = (checked: CheckedGraph) =>
  checked.output_columns.filter((c) => c.role === "dimension").map((c) => c.key);

const sameDimensionSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((k) => b.includes(k));

/** Preserves a shared declared order; falls back to lexical order so result axes never depend on metric order. */
function canonicalAxes(lists: readonly (readonly string[])[]): string[] {
  const first = lists[0] ?? [];
  const aligned = lists.every(
    (list) => list.length === first.length && list.every((k, i) => k === first[i]),
  );
  return aligned ? [...first] : [...first].toSorted();
}

function isGroupingCompatible(
  checked: CheckedGraph,
  keys: readonly string[],
  whole: boolean,
): boolean {
  const type = checked.output.type;
  const dimensions = outputDimensions(checked);
  return (
    keys.every((k) => own(type.columns, k)?.role === "dimension") &&
    (dimensions.every((k) => keys.includes(k)) ||
      (!whole && type.unique_keys.some((key) => key.every((k) => keys.includes(k)))))
  );
}

/** Order-independent common key set that every probed metric is compatible with, or `undefined` on conflict. */
function commonCompatibleAxes(
  probes: readonly { checked: CheckedGraph; dimensions: string[] }[],
): string[] | undefined {
  const first = probes[0]?.dimensions ?? [];
  const common = first.filter((key) => probes.every((p) => p.dimensions.includes(key)));
  const allEqual = probes.every((p) => sameDimensionSet(p.dimensions, common));
  const candidate = allEqual ? canonicalAxes(probes.map((p) => p.dimensions)) : common.toSorted();
  return probes.every((p) => isGroupingCompatible(p.checked, candidate, false))
    ? candidate
    : undefined;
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
  checked: CheckedGraph,
  conditions: Condition[][],
  fresh: (base: string) => string,
  subjects: Map<string, string>,
): AnalysisUnit {
  const byId = new Map(checked.nodes.map((c) => [c.node.id, c]));
  const versions = new Map(
    checked.nodes.map(({ node }) => [node.id, new Map<string, NodeVersion>()]),
  );
  /** `required` lists the conditions of each population of node `id`, in its own order. */
  function version(id: string, required: Condition[][]): NodeVersion {
    const c = byId.get(id)!;
    if (c.alias_of) return version(c.alias_of, required);
    const { node } = c;
    const upstream = reachableNodes(checked.nodes, id);
    const relevant = required.map((list) => list.filter((r) => upstream.has(r.node)));
    const key = relevant.some((list) => list.length) ? JSON.stringify(relevant) : "";
    const known = versions.get(id)!.get(key);
    if (known) return known;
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
  const output = version(checked.unit.output, conditions);
  for (const [id, copies] of versions) {
    const named = copies.get("") ?? copies.values().next().value;
    for (const copy of copies.values()) if (copy !== named) copy.id = fresh(`${id}__population`);
  }
  const nodes = [...versions.values()].flatMap((copies) =>
    [...copies.values()].flatMap(({ node, inputs, where, id }): GraphNode[] => {
      const next = inputs.map((v) => v.id);
      // `renameNodeRefs` visits references in `nodeInputs` order.
      const body = { ...renameNodeRefs(node, () => next.shift()!, false), id };
      // Checked columns are already bound at each call. The flat branch must not bind them again.
      if ("group_by_param" in body) delete body.group_by_param;
      if ("on_param" in body) delete body.on_param;
      if ("columns_param" in body) delete body.columns_param;
      const subject = subjects.get(node.id);
      if (subject) subjects.set(id, subject);
      if (!where.length) return [body];
      if (body.op === "survey_summarize")
        return [{ ...body, where: and(body.where ? [body.where, ...where] : where) }];
      const input = fresh(`${id}__unfiltered`);
      if (subject) subjects.set(input, subject);
      return [
        { ...body, id: input },
        { id, op: "filter", input, predicate: and(where) },
      ];
    }),
  );
  return { ...checked.unit, nodes, output: output.id };
}

/**
 * Restricts a metric to the view's filters. `checked` is the check of `unit` itself, fully
 * unfolded: its population anchor says who is counted and where a condition on each column must
 * hold. A filter reaches every counted population, or slices the published rows of an output
 * dimension, or is refused: it never narrows one fact source and not another.
 */
function injectFilters(
  checked: CheckedGraph,
  policy: GovernancePolicy,
  filters: FilterBinding[],
  subjects: Map<string, string>,
): AnalysisUnit {
  const byId = new Map(checked.nodes.map((c) => [c.node.id, c]));
  const { unit } = checked;
  const ids = new Set(byId.keys());
  function fresh(base: string) {
    let id = base;
    while (ids.has(id)) id += "_";
    ids.add(id);
    return id;
  }
  const cohorts = checked.output.population;
  const sourceOf = (read: string) => byId.get(read)!.scan!.source;
  const late: Expr[] = [];
  const conditions = cohorts.map((): Condition[] => []);
  for (const binding of filters) {
    const f = binding.filter;
    const { targets, unreached, slices } = filterPlacement(checked, f.column);
    for (const read of cohorts.flatMap((c) => c.reads)) {
      const readNode = byId.get(read)!;
      const source = sourceOf(read);
      const policyCol = own(own(policy.sources, source.id)?.columns ?? {}, f.column);
      const projected = readNode.scan!.projected.some((p) => p.name === f.column);
      if (policyCol && !projected) {
        if (policyCol.pii)
          reject(
            "PII_UNAUTHORIZED",
            `字段「${f.column}」为实名信息，当前查看者无实名下钻权限`,
            "请停止实名明细查询并向用户说明权限限制",
          );
        reject(
          "ACCESS_UNAUTHORIZED",
          `字段「${f.column}」未获当前查看者授权`,
          "请停止该受限部分查询并提示用户核对权限",
        );
      }
      if (
        readNode.node.op === "survey_summarize" &&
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
    if (!unreached.length)
      for (const [i, origins] of targets.entries())
        for (const { node, column } of origins!)
          conditions[i]!.push({
            node,
            where: filterExpression(binding, byId.get(node)!, column),
          });
    else if (slices) late.push(filterExpression(binding, checked.output, f.column));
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
        `指标「${unit.title}」无法根据「${f.column}」确定统计对象`,
        "请从该指标可用的筛选条件中选择其他字段",
      );
    else
      reject(
        "REFERENCE_UNKNOWN",
        `指标「${unit.title}」不支持按「${f.column}」筛选`,
        "请从该指标可用的筛选条件中选择其他字段",
      );
  }
  const narrowed = conditioned(checked, conditions, fresh, subjects);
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
      mode: "analysis" as const,
      viewer_id: "view_schema",
      org_clauses: [{ orgs: [], dept_ids: [] }],
      sources: "all" as const,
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

/** A literal shared by several populations or metrics must mean the same at every target. */
interface FilterBinding {
  filter: ViewFilter;
  field?: Pick<ColumnType, "scalar" | "title" | "value_unit">;
}

function filterExpression(binding: FilterBinding, c: CheckedNode, column: string): Expr {
  const { filter, field } = binding;
  // A survey is filtered inside its summary, on the source's own columns.
  const target =
    c.node.op === "survey_summarize"
      ? own(c.scan!.source.columns, column)!
      : own(c.type.columns, column)!;
  if (
    field &&
    (field.scalar !== target.scalar || !sameValueUnit(field.value_unit, target.value_unit))
  )
    reject(
      "TYPE_MISMATCH",
      `筛选字段「${field.title}」在不同来源中的类型或基本单位不一致`,
      "请分别筛选，或统一各来源的字段类型和基本单位",
    );
  binding.field ??= target;
  const arg: Expr = { kind: "col", name: column };
  const lit = (value: Scalar) => literal(value, target.scalar);
  if ("value" in filter)
    return { kind: "binary", op: filter.op, left: arg, right: lit(filter.value) };
  if (!("values" in filter)) return { kind: "unary", op: filter.op, arg };
  const set: Expr = { kind: "in_set", arg, values: filter.values.map(lit) };
  return filter.op === "in" ? set : { kind: "unary", op: "not", arg: set };
}

/** A reused alias alone cannot transfer a ranking or chart to another metric. */
function resolveReferences(
  view: ViewSpec,
  inherit: ComposeInput["inherit"],
  reading: Definition,
  columns: string[],
  lead?: string,
) {
  const retained = (base: Definition, key: string) => {
    const previous = own(base.uses, key);
    const current = own(reading.uses, key);
    return previous && current
      ? sameMeasureSource(previous, current)
      : !previous && !current && columns.includes(key);
  };
  const refs = presentationMeasures(view.presentation);
  if (
    refs.length > 0 &&
    inherit?.focus &&
    refs.some((key) => !retained(inherit.source.reading, key))
  )
    view.presentation = { default_view: "table" };

  const original = inherit?.sort && inherit.source.reading;
  const removed: string[] = [];
  const order = view.sort?.filter(({ column }) => {
    if (original && !retained(original, column)) {
      removed.push(column);
      return false;
    }
    if (!columns.includes(column))
      reject(
        "REFERENCE_UNKNOWN",
        `排序列「${column}」不在视图输出中`,
        "请使用输出的分组列或指标列名（含别名）",
      );
    return true;
  });
  // Omitting sort inherits it. Clearing it on a ranked view, or limiting a view without a unique
  // lead measure, cannot silently select the first column.
  if (
    view.limit !== undefined &&
    (removed.length ||
      (inherit?.source.view_spec.limit !== undefined && !order?.length) ||
      (!order?.length && !lead))
  ) {
    delete view.sort;
    return {
      limit: view.limit,
      removed,
      ambiguous: !removed.length && !order?.length && !lead,
    };
  }
  if (order?.length) view.sort = order;
  else if (view.limit !== undefined)
    view.sort = [{ column: lead!, direction: own(reading.uses, lead!) ? "desc" : "asc" }];
  else delete view.sort;
}

/** Compare what the calls actually bound. Moving columns or reordering a selection is immaterial. */
function frameKey({ view_spec, parts }: Pick<ComposedView, "view_spec" | "parts">) {
  const { metrics: _, org_scope, filters, ...conditions } = frameOfView(view_spec);
  const metrics = parts
    .map(({ ref, checked }) => canonical({ ...ref, params: checked.params }))
    .sort();
  const selection = (values: string[] = []) => [...new Set(values)].sort();
  const scope = selection(
    org_scope?.map(({ organizations, department_ids }) =>
      canonical([selection(organizations), selection(department_ids)]),
    ),
  );
  const predicates = selection(
    filters?.map((f) =>
      canonical("values" in f ? { ...f, values: selection(f.values.map((v) => canonical(v))) } : f),
    ),
  );
  return canonical({ ...conditions, metrics, scope, predicates });
}

/** Both sides have resolved versions, grouping, clock pins and references before a name can carry. */
function inheritIdentity(
  view: ViewSpec,
  parts: ViewMetricPart[],
  { source, origin }: NonNullable<ComposeInput["inherit"]>,
) {
  const key = frameKey({ view_spec: view, parts });
  const named = [origin, source].find(
    (candidate) => candidate && frameKey(candidate) === key,
  )?.view_spec;
  if (!named) return;
  view.id = named.id;
  view.title = named.title;
  if (named.domain !== undefined) view.domain = named.domain;
  if (named.description !== undefined) view.description = named.description;
  const { presentation: _viewPres, ...viewBody } = view;
  const { presentation: _namedPres, ...namedBody } = named;
  if (canonical({ ...viewBody, space: named.space }) === canonical(namedBody))
    view.space = named.space;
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
  const filters: FilterBinding[] = (view.filters ?? []).map((filter) => ({ filter }));
  const refs = view.metrics.map((ref) => {
    const unit = registry.resolve(ref.unit_id, ref.version);
    if (!unit) reject("REFERENCE_UNKNOWN", `找不到指标「${ref.unit_id}」`, "请核对指标标识和版本");
    return { ref, unit, dimension: metricDimParam(unit, ref) };
  });
  // A lone metric under its own name is shown whole, with every dimension and measure it produces;
  // any other contributes the measures its reference asks for, aligned on the view's grouping.
  const [lone] = view.metrics;
  const whole = refs.length === 1 && !lone!.as && viewMeasures(lone!, true) === "all";
  const status = refs.some((r) => r.unit.status === "draft")
    ? "draft"
    : refs.some((r) => r.unit.status === "derived")
      ? "derived"
      : "certified";
  const context = projectionContext(input, view);
  const inlinePolicy = extractPolicy(catalog);
  const effectivePolicy = input.policy ? policyMeet(inlinePolicy, input.policy) : inlinePolicy;
  const shown = new Set<string>();
  // Only a dimensions argument belongs to the view. With fixed metrics the caller can confirm
  // the grouping, but the metric version determines the keys and their order on every replay.
  const selectable = refs.some((r) => r.dimension !== undefined);
  const fixed = selectable ? undefined : view.group_by;

  const probes =
    view.group_by === undefined
      ? refs.map(({ unit, ref, dimension }) => {
          const checked = checkMetric(context, unit, ref, dimension);
          return { checked, dimensions: outputDimensions(checked), dimension };
        })
      : [];
  let requested = selectable ? view.group_by : undefined;
  if (selectable && !requested) {
    const pinned = probes.filter((probe) => !probe.dimension);
    if (pinned.length) {
      requested = commonCompatibleAxes(pinned);
      if (!requested)
        reject("PARAM_INVALID", "指标的固定分组维度无法对齐", "请移除固定分组冲突的指标");
    } else {
      const axes = probes.flatMap(({ checked, dimensions }) => [
        ...checked.required_dimensions,
        ...(refs.length > 1 ? dimensions : []),
      ]);
      requested = [...new Set(axes)].sort();
    }
  }

  const extraKeys = new Set<string>();
  const checkedCalls = refs.map(({ unit, ref, dimension }, index) => {
    const probe = probes[index];
    const reuse =
      probe &&
      (!dimension ||
        canonical(additionalGroups(requested!, probe.checked.fixed_dimensions)) ===
          canonical(probe.checked.params[dimension]));
    const checked = reuse ? probe.checked : checkMetric(context, unit, ref, dimension, requested);
    const values = checked.params;
    const dimensions = outputDimensions(checked);
    const group_by = dimension ? (own(values, dimension) as string[]) : (requested ?? dimensions);
    if (dimension) for (const key of group_by) extraKeys.add(key);
    return { ref, unit, dimension, checked, values, dimensions, group_by };
  });

  // Determine the shared alignment keys symmetrically across all checked metrics.
  // Axes not consumed by any metric's dimensions parameter are inherent; excluding them from the
  // requested prefix makes repeating an inherent axis in `group_by` strictly idempotent.
  let groups: string[];
  if (checkedCalls.length === 1) {
    const single = checkedCalls[0]!;
    groups =
      whole || !isGroupingCompatible(single.checked, single.group_by, whole)
        ? single.dimensions
        : single.group_by;
  } else if (requested !== undefined) {
    const active = requested.filter((key) => extraKeys.has(key));
    const incompatible = checkedCalls.filter(
      (c) => !isGroupingCompatible(c.checked, active, false),
    );
    if (!incompatible.length) {
      groups = active;
    } else {
      const extras = incompatible.map((c) => c.dimensions.filter((k) => !active.includes(k)));
      const merged = extras.every((list) => sameDimensionSet(list, extras[0]!))
        ? canonicalAxes(extras)
        : [...new Set(extras.flat())].toSorted();
      groups = [...active, ...merged];
    }
  } else {
    groups = commonCompatibleAxes(checkedCalls) ?? checkedCalls[0]!.dimensions;
  }

  const calls = checkedCalls.map(
    ({ ref, unit, dimension, checked, values, dimensions, group_by }) => {
      if (
        !isGroupingCompatible(checked, groups, whole) ||
        (!whole && group_by.some((key) => !groups.includes(key))) ||
        (fixed && (fixed.length !== groups.length || fixed.some((k) => !groups.includes(k))))
      )
        reject(
          "PARAM_INVALID",
          dimension
            ? `「${unit.title}」的输出分组与视图不一致`
            : `「${unit.title}」固定分组维度为 ${JSON.stringify(dimensions)}`,
          dimension ? "请为全部指标选择相同的分组维度" : "请移除 group_by 或使用指标的固定分组维度",
        );
      ref.measures = viewMeasures(ref, refs.length === 1);
      const projected = projectedMeasures(
        checked.output_columns.filter((c) => c.role === "measure"),
        ref.measures,
        unit.primary_measure,
      );
      if (!projected.length && !whole)
        reject("GRAPH_INVALID", `「${unit.title}」没有可展示的度量列`, "请保留至少一个汇总指标");
      if (ref.as && projected.length !== 1)
        reject(
          "PARAM_INVALID",
          `「${unit.title}」没有唯一可重命名的主指标`,
          "请指定 primary_measure 或移除 as",
        );
      const measures = projected.map((m) => ({ key: ref.as ?? m.key, from: m.key }));
      for (const { key } of measures) {
        if (groups.includes(key) || shown.has(key))
          reject("COLUMN_CONFLICT", `输出指标列「${key}」重名`, "请用 as 为每个指标设置不同的列名");
        shown.add(key);
      }
      const part = { id: measures[0]?.key ?? unit.id, ref, unit, checked, measures };
      return { part, values, group_by, keys: groups };
    },
  );
  const parts = calls.map((call) => call.part);
  const reading = buildViewDefinition(parts);
  const titles = new Map(reading.measures.map((m) => [m.key, m.title]));
  const measures = [...shown];
  const [only, ...others] = parts;
  const primary_measure = others.length
    ? undefined
    : only!.measures.find((m) => m.from === only!.unit.primary_measure)?.key;

  // The steps and parameters of one metric are kept apart from another's by its place in the view.
  const nodes: GraphNode[] = [];
  const filteredSubjects = new Map<string, string>();
  const defs: ParamDef[] = [];
  const params: Record<string, unknown> = {};
  let output = "";
  for (const [i, { part, values, group_by, keys }] of calls.entries()) {
    const { ref, unit, checked } = part;
    const id = `m_${i}`;
    const columns: SelectItem[] = [
      ...keys.map((column) => ({ column })),
      ...part.measures.map(({ key, from }) => {
        const title = titles.get(key)!;
        return {
          column: from,
          ...(ref.as && { as: ref.as }),
          ...(title !== own(checked.output.type.columns, from)?.title && { title }),
        };
      }),
    ];
    const args = Object.fromEntries(
      unit.params.map((p) => {
        if (p.type === "dimensions")
          return [p.name, { kind: "dimensions", columns: group_by } as const];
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
      const subjects = censorSubjects(checked);
      const branch = injectFilters(checked, effectivePolicy, filters, subjects);
      const expanded = instantiateCall(
        { id, op: "call", unit_id: unit.id, args },
        branch,
        `${id}__${branch.output}`,
      );
      if (expanded.diagnostics.length) throw new KernelError(expanded.diagnostics);
      // The expanded nodes follow the callee's order, even when the output takes another name.
      branch.nodes.forEach((node, at) => {
        const subject = subjects.get(node.id);
        if (subject) filteredSubjects.set(expanded.nodes[at]!.id, subject);
      });
      nodes.push(...expanded.nodes, {
        id,
        op: "select",
        input: `${id}__${branch.output}`,
        columns,
      });
    }
    if (!i) output = id;
    else {
      const joined = `aligned_${i}`;
      nodes.push({
        id: joined,
        op: "join",
        left: output,
        right: id,
        join_type: "full",
        on: keys.map((left) => ({ left, right: left })),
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
  if (selectable) view.group_by = requested!.filter((key) => extraKeys.has(key));
  else delete view.group_by;
  const lead =
    primary_measure ??
    (!others.length && measures.length === 1
      ? measures[0]
      : !measures.length && columns.length === 1
        ? columns[0]
        : undefined);
  const conflict = resolveReferences(view, input.inherit, reading, columns, lead);
  if (input.inherit) inheritIdentity(view, parts, input.inherit);
  if (view.sort) {
    const ranked = view.sort.some(ordersComparison);
    for (const order of view.sort) {
      if (ordersComparison(order) && (!view.compare_to || !measures.includes(order.column)))
        reject(
          "PARAM_INVALID",
          "差值排序需要业务对照和数值指标列",
          "请指定 compare_to 与指标列，或改用当前值排序",
        );
    }
    nodes.push({
      id: "sorted",
      op: "sort_limit",
      input: "result",
      order_by: view.sort.map(({ column, direction }) => ({ column, direction })),
      ...(!ranked && view.limit !== undefined && { limit: view.limit }),
    });
  }
  const unit = parseUnit({
    id: view.id,
    title: view.title,
    ...(view.domain && { domain: view.domain }),
    ...(view.description !== undefined && { description: view.description }),
    version: "1",
    status,
    space: status === "certified" ? "certified" : "personal",
    nodes,
    params: defs,
    output: view.sort ? "sorted" : "result",
    ...(assertions && { assertions }),
    ...(invariants && { invariants }),
  });
  const check = typeCheckAnalysis({ ...context, unit, params });
  if (!check.ok) throw new KernelError(check.diagnostics);
  if (conflict) {
    const options = check.checked.output_columns
      .filter(({ key }) => columns.includes(key))
      .map(({ key, title }) => ({ key, title }));
    const { ambiguous, ...ranking } = conflict;
    const message = ambiguous
      ? `视图包含多个指标列且未指定排序，请明确选择前 ${conflict.limit} 项的排序依据`
      : `原排序依据已移除或更换，请重新选择前 ${conflict.limit} 项的排序`;
    throw new KernelError([
      {
        ...diagnostic(
          "PARAM_INVALID",
          "",
          message,
          "请用户选择新排序后用 sort 指定，或经用户同意用 limit: null 取消条数限制",
          "ask_user",
        ),
        ranking: { ...ranking, options },
      },
    ]);
  }
  if (view.sort?.some(ordersComparison)) {
    for (const order of view.sort.filter(ordersComparison)) {
      const col = check.checked.output_columns.find((c) => c.key === order.column);
      if (col?.scalar !== "number" || (order.value === "pct_change" && isPercent(col)))
        reject(
          "PARAM_INVALID",
          "变化率排序仅用于非百分比数值，百分比请按百分点差值排序",
          "请使用数值指标与 value: delta",
        );
    }
    // A stable post-alignment sort preserves the same canonical tie order as SQL Top N.
    const out = check.checked.output.type;
    const keys = out.layer === "cohort" && canonicalGroupKey(out);
    if (!keys) reject("GRAPH_INVALID", "差值排序缺少唯一分组键", "请按明确维度汇总后再排序");
    const sorted = unit.nodes.at(-1);
    if (sorted?.op === "sort_limit" && keys.length)
      sorted.order_by = keys.map((column) => ({ column, direction: "asc" }));
  }
  const diffs = parts.flatMap(({ id, unit }): MetricChange[] => {
    const diff = derivedDiff(unit, context);
    return diff ? [{ use_id: id, unit_id: unit.id, title: unit.title, diff }] : [];
  });
  return {
    unit,
    params,
    trust_badge: status,
    view_spec: view,
    columns: check.checked.output_columns,
    parts,
    ...(primary_measure && { primary_measure }),
    reading,
    censor_scopes: censorScopes(check.checked, filters.length ? filteredSubjects : undefined),
    view_filters: filters.map(({ filter, field }) => ({
      filter,
      title: field!.title,
      ...(field!.value_unit && { value_unit: field!.value_unit }),
    })),
    ...(diffs.length && { diffs }),
  };
}
