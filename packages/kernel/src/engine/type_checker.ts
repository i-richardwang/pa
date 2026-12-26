import type {
  AnalysisCheckInput,
  CheckedNode,
  CheckInput,
  CheckResult,
  DefinitionInput,
  DefinitionResult,
  DrilldownCheckInput,
  DrillPlanResult,
  NodeCheck,
  PopulationCohort,
} from "./check_context.ts";
export type * from "./check_context.ts";
// Static type and governance verification: source scans, the output gate and its two entry points.
// `checkDefinition` judges a unit as written, `typeCheck` one run of it, and only the graph of a run
// can execute. Operator checkers live in `check_rows`, `check_relations` and `check_aggregate`.

import { entityKey, implicitSourceGrain, orgColumns, type Publication } from "./catalog.ts";
import {
  checkAggregate,
  checkSurveySummarize,
  measureRowFilter,
  readableColumns,
  suppressionContract,
} from "./check_aggregate.ts";
import { checkAttachSurvival, checkJoin, checkUnion } from "./check_relations.ts";
import {
  checkDedupe,
  checkDerive,
  checkFilter,
  checkSelect,
  checkSortLimit,
  checkWindow,
} from "./check_rows.ts";
import {
  at,
  checkBinding,
  CLOCK_LABEL,
  cohortLayer,
  mergeAccessed,
  originsToMap,
  union,
  type Ctx,
} from "./expr_check.ts";
import {
  dedupeDiagnostics,
  nodeInputs,
  validateUnit,
  withLegacyUnit,
  type AnalysisUnit,
  type GraphNode,
  type GraphOp,
  type ScanNode,
  type UnitResolver,
} from "./ir.ts";
import {
  anchorSource,
  clockAnchorSources,
  latestWatermark,
  latestWatermarkFromSets,
  linkCalls,
  primaryMeasureOf,
  reachableNodes,
  reachableSources,
  resolveParams,
} from "./linker.ts";
import { GroupBySchema } from "../protocol/schema_primitives.ts";
import { additionalGroups, groupingOf, unitAcceptsGrouping } from "./grouping.ts";
import { uniqueKeys } from "./grain.ts";
import { outputTitle, unnamedMeasures } from "./naming.ts";
import { extractPolicy } from "./policy.ts";
import { populationOf } from "./population.ts";
import {
  bindingSpansPeriods,
  checkPublished,
  findSource,
  orgClauseIssues,
  readSource,
} from "./source_read.ts";
import { resolveClock, type ClockPoint } from "./temporal.ts";
import type { ClockSpec } from "../protocol/clock.ts";
import {
  diagnostic,
  KernelError,
  own,
  type KernelDiagnostic,
  type OutputColumn,
} from "../protocol/types.ts";
import type { RelationBase, RelationType } from "./types.ts";

export { suppressionSubsumes } from "./check_aggregate.ts";
export { CLOCK_LABEL, CLOCK_POINT } from "./expr_check.ts";
export {
  clauseOf,
  governs,
  implicitScanColumns,
  orgClauseAdmits,
  rlsFor,
} from "./source_read.ts";

function checkScan(ctx: Ctx, node: ScanNode): NodeCheck | undefined {
  const fail = at(ctx, node.id);
  const governed = findSource(ctx, fail, node.source);
  if (!governed) return undefined;
  const { source, policy } = governed;
  if (source.role === "entity_survival") {
    fail("SURVIVAL_REQUIRES_SCOPED_ANCHOR", `全局存续流「${source.title}」不能直接读取`);
    return undefined;
  }
  if (policy.privacy_tier === "strict_anonymous") {
    fail("STRICT_ANONYMOUS_FILTER_FORBIDDEN", `「${source.title}」是强匿名问卷，不能逐行读取`);
    return undefined;
  }
  const clocked = checkBinding(ctx, fail, node.time);
  checkPublished(ctx, fail, source, node.time);
  const spans = bindingSpansPeriods(ctx, source, node.time);
  const read = readSource(ctx, node.id, governed, node.time, clocked, spans);
  const key = entityKey(source);
  const k = policy.k_anonymity;
  if (read.piiImplicit.length) {
    fail(
      "PII_UNAUTHORIZED",
      `数据源「${source.title}」的默认规则或治理键引用了实名列「${read.piiImplicit.join("、")}」，当前查看者无实名下钻权限`,
    );
    return undefined;
  }
  if ((source.role !== "org_aggregate" || k > 0) && !key) {
    fail("CATALOG_INVALID", `数据源「${source.title}」缺少主体实体键，拒绝在降级状态下执行`);
    return undefined;
  }
  // Physical grain comes from the immutable source, never from revocable public group keys or
  // viewer grants so `unique_keys` stays strictly viewer-independent.
  const orgCols = orgColumns(source.org_scope);
  const grain = implicitSourceGrain(source);
  const implicitKeys = grain ? [spans ? [...grain, source.time_column] : grain] : [];
  const declaredKeys = (source.unique_keys ?? [])
    .filter((uk) =>
      uk.every((col) => Object.hasOwn(policy.columns, col) && !policy.columns[col]!.pii),
    )
    .map((uk) =>
      !spans &&
      source.role === "org_aggregate" &&
      source.time_grain !== "wave" &&
      uk.length > 1 &&
      uk.includes(source.time_column)
        ? uk.filter((c) => c !== source.time_column)
        : uk,
    );
  const base: RelationBase = {
    columns: read.columns,
    clocked,
    explicit_columns: false,
    org_context: node.alias_org_context ?? source.org_scope!.context_label,
    org_columns: orgCols,
    accessed_sources: read.accessed_sources,
    ...(read.withheldUnauthorized.length && { withheld_unauthorized: read.withheldUnauthorized }),
    ...(read.withheld.length && { withheld_pii: read.withheld }),
    ...(read.withheldNonNull.length && { withheld_non_null: read.withheldNonNull }),
    unique_keys: uniqueKeys([...implicitKeys, ...declaredKeys]),
    sources: [source.id],
  };
  const type: RelationType =
    source.role === "org_aggregate"
      ? { ...base, ...cohortLayer([], [], 0, false) }
      : {
          ...base,
          layer: "entity",
          row_entities: [source.entity!],
          primary_key: key,
          ...(key && k > 0 && { k_guard: { key, k } }),
          withheld_pii: read.withheld,
          drillable_base: true,
          ...(read.org_tainted && { org_tainted: true }),
        };
  return { node, type, input_types: [], scan: read.plan };
}

function outputColumns(rel: RelationType, vectorized: boolean, unit: AnalysisUnit): OutputColumn[] {
  const clock: OutputColumn = {
    key: CLOCK_LABEL,
    title: "观察时点",
    scalar: "string",
    role: "clock",
    suppressible: false,
  };
  const cols = Object.entries(rel.columns).map(([key, c]) => ({
    key,
    title: outputTitle(key, c, unit),
    scalar: c.scalar,
    role: c.role,
    quantity: c.quantity,
    // Never infer a percentage from additivity. A unitless quotient is a plain number on the wire.
    ...(c.quantity === "rate" || c.value_unit
      ? { value_unit: c.value_unit ?? ("number" as const) }
      : {}),
    ...(c.ordered_values && { ordered_values: c.ordered_values }),
    suppressible: !!c.suppression_flags?.length,
  }));
  return vectorized && rel.clocked ? [clock, ...cols] : cols;
}

function checkOutput(ctx: Ctx, out: CheckedNode) {
  const rel = out.type;
  const fail = at(ctx, out.node.id);
  for (const [name, c] of Object.entries(rel.columns))
    if (c.scope_tag === "unreadable")
      fail(
        "ORG_ATTRIBUTION_AMBIGUOUS",
        `当前账号的组织授权有限，左关联右侧快照缺少授权范围外的行，不能输出「${name}」`,
        "请改用更细粒度的部门列（如 now_department_id = department_id）判定留存，或使用全组织权限查看",
      );
    else if (c.identity?.class === "join_only_pseudonym")
      fail("IDENTITY_LEAK_FORBIDDEN", `输出结果包含个人假名键「${name}」，会泄露个体身份`);
  if (rel.layer === "entity" && rel.k_guard)
    fail("K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", `需至少 ${rel.k_guard.k} 人方可展示，不能输出明细`);
  else if (rel.layer === "entity" && ctx.require_aggregated)
    fail("K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", "分析结果仍是逐行或逐个体粒度，不能直接输出或保存");
}

type Checker<N extends GraphNode> = (ctx: Ctx, n: N, rels: RelationType[]) => NodeCheck | undefined;

function unary<N extends GraphNode>(
  check: (ctx: Ctx, node: N, input: RelationType) => NodeCheck | undefined,
): Checker<N> {
  return (ctx, node, inputs) => check(ctx, node, inputs[0]!);
}

const CHECKERS: { [K in Exclude<GraphOp, "call">]: Checker<Extract<GraphNode, { op: K }>> } = {
  scan: checkScan,
  survey_summarize: checkSurveySummarize,
  attach_survival: unary(checkAttachSurvival),
  filter: unary(checkFilter),
  select: unary(checkSelect),
  derive: unary(checkDerive),
  dedupe: unary(checkDedupe),
  join: (ctx, node, [left, right]) => checkJoin(ctx, node, left!, right!),
  window: unary(checkWindow),
  aggregate: unary(checkAggregate),
  union: checkUnion,
  sort_limit: unary(checkSortLimit),
};

/** The observation points of `clock` over a linked graph: `latest` anchors at its watermark. */
function clockPoints(
  linked: NonNullable<ReturnType<typeof linkCalls>>,
  output: string,
  clock: ClockSpec,
  marks: Publication["watermarks"],
): ClockPoint[] {
  const anchor = anchorSource(linked, output);
  const mark =
    clock.kind === "latest" ? latestWatermark(linked, output, marks) : anchor && own(marks, anchor);
  return resolveClock(clock, mark || undefined);
}

/**
 * The observation points `clock` resolves to for `unit`, as `typeCheck` resolves them before it
 * decides anything about a viewer. A clock that cannot resolve is a `KernelError`.
 */
export function resolveUnitClock(
  unit: AnalysisUnit,
  registry: UnitResolver,
  manifest: Publication,
  clock: ClockSpec,
): ClockPoint[] {
  const diags: KernelDiagnostic[] = [];
  const linked = linkCalls(unit, registry, diags);
  if (!linked) throw new KernelError(diags);
  return clockPoints(linked, unit.output, clock, manifest.watermarks);
}

/**
 * Resolves `clock` symmetrically across multiple units (matching `composeView`'s multi-metric
 * watermark semantics) so pre-composition audit entries never depend on metric order.
 */
export function resolveUnitsClock(
  units: readonly AnalysisUnit[],
  registry: UnitResolver,
  manifest: Publication,
  clock: ClockSpec,
): ClockPoint[] {
  if (clock.kind !== "latest") return resolveClock(clock, undefined);
  const exact: string[] = [];
  const all: string[] = [];
  for (const unit of units) {
    const diags: KernelDiagnostic[] = [];
    const linked = linkCalls(unit, registry, diags);
    if (!linked) throw new KernelError(diags);
    exact.push(...clockAnchorSources(linked, unit.output));
    all.push(...reachableSources(linked, unit.output));
  }
  return resolveClock(clock, latestWatermarkFromSets(exact, all, manifest.watermarks));
}

/** The checks both phases share. `params` is absent for a definition, which leaves them open. */
function checkGraph(input: CheckInput, minimum = false) {
  if (!minimum) return checkBoundGraph(input);
  const missingPeriods = new Set<string>();
  const result = checkBoundGraph(input, [], missingPeriods);
  // Recheck the whole graph: a required key must survive every projection, call and join.
  return !result.ok && missingPeriods.size
    ? checkBoundGraph(input, [...missingPeriods].sort())
    : result;
}

function checkNodes(
  input: CheckInput,
  {
    aggregate,
    groups,
    missingPeriods,
  }: { aggregate?: string; groups?: string[]; missingPeriods?: Set<string> } = {},
) {
  const grants = orgClauseIssues(input.viewer);
  if (grants.length) return { ok: false as const, diagnostics: grants };
  const valid = validateUnit(input.unit);
  if (!valid.ok) return { ok: false as const, diagnostics: valid.diagnostics };
  const diags: KernelDiagnostic[] = [];
  const { params: param_defs } = valid.unit;
  const params = resolveParams(param_defs, input.params, diags);
  const fixedOf = groupingOf(input.registry);
  const fixed_dimensions = fixedOf(valid.unit);
  const supports_group_by = unitAcceptsGrouping(valid.unit);
  const parsed = GroupBySchema.safeParse(groups ?? input.group_by ?? []);
  const group_by = additionalGroups(parsed.data ?? [], fixed_dimensions);
  if (!parsed.success || (!supports_group_by && group_by.length))
    diags.push(
      diagnostic(
        "PARAM_INVALID",
        "",
        parsed.success ? "指标不支持动态分组" : "group_by 不合法",
        "请检查分组维度",
      ),
    );
  const ctx: Ctx = {
    ...input,
    policy: input.policy ?? extractPolicy(input.catalog),
    diags,
    defs: new Map(param_defs.map((p) => [p.name, p])),
    resolvedParams: params.values,
    group_by,
    missingPeriods,
    timeEnds: params.ends,
    timeStarts: params.starts,
    points: [],
  };
  const failed = () => ({ ok: false as const, diagnostics: dedupeDiagnostics(diags) });
  const linked = linkCalls(valid.unit, input.registry, diags, { fixedOf });
  if (!linked) return failed();
  const unit = valid.unit;
  const needed = aggregate && reachableNodes(linked, aggregate);
  // Check grants before resolving watermarks. Drill privileges cover only the selected lineage.
  for (const { node } of linked) {
    if (needed && !needed.has(node.id)) continue;
    if (node.op === "scan" || node.op === "survey_summarize" || node.op === "attach_survival")
      findSource(ctx, at(ctx, node.id), node.source);
  }
  if (diags.length) return failed();
  try {
    ctx.points = clockPoints(linked, unit.output, input.clock, input.manifest.watermarks);
  } catch (error) {
    if (!(error instanceof KernelError)) throw error;
    diags.push(...error.diagnostics);
  }
  if (diags.length) return failed();
  const types = new Map<string, RelationType | undefined>();
  const checked: CheckedNode[] = [];
  const populations = new Map<string, PopulationCohort[]>();
  for (const { node, origin, alias_of, callee } of linked) {
    if (needed && !needed.has(node.id)) continue;
    if (types.has(node.id)) {
      at(ctx, node.id)(
        "GRAPH_INVALID",
        `展开调用后步骤「${node.id}」重名`,
        "请修改步骤名以避免与子调用冲突",
      );
      return failed();
    }
    const inputIds = nodeInputs(node);
    const inputs = inputIds.map((id) => types.get(id));
    const aliased = alias_of ? types.get(alias_of) : undefined;
    const fixed = origin?.callee.fixed;
    const result: NodeCheck | undefined = alias_of
      ? aliased && { node, type: aliased, input_types: [aliased] }
      : node.op !== "call" && inputs.every((t) => t)
        ? (CHECKERS[node.op] as Checker<GraphNode>)(
            fixed ? { ...ctx, group_by: additionalGroups(group_by, fixed) } : ctx,
            withLegacyUnit(node),
            inputs as RelationType[],
          )
        : undefined;
    types.set(node.id, result?.type);
    if (result) {
      const primary = callee?.primary_measure;
      if (primary && own(result.type.columns, primary)?.role !== "measure")
        at(ctx, node.id)(
          "GRAPH_INVALID",
          `被调用指标「${callee.title}」的主指标「${primary}」不是输出中的度量列`,
          "请修正被调用指标的 primary_measure",
        );
      const population = alias_of
        ? populations.get(alias_of)!
        : populationOf(
            result,
            inputIds.map((id) => populations.get(id)!),
          );
      populations.set(node.id, population);
      checked.push({
        ...result,
        linked: node,
        population,
        origin,
        ...(alias_of && { alias_of }),
        ...(callee && { callee }),
      });
    }
  }
  return {
    ok: true as const,
    ctx,
    checked,
    linked,
    unit,
    params,
    param_defs,
    supports_group_by,
    fixed_dimensions,
    diags,
    failed,
  };
}

function checkBoundGraph(input: CheckInput, groups?: string[], missingPeriods?: Set<string>) {
  const result = checkNodes(input, { groups, missingPeriods });
  if (!result.ok) return result;
  const { ctx, checked, linked, params, param_defs, fixed_dimensions, diags, failed } = result;
  const primary_measure = primaryMeasureOf(result.unit, linked, result.unit.output);
  const unit: AnalysisUnit = { ...result.unit, ...(primary_measure && { primary_measure }) };
  const reachable = reachableNodes(linked, unit.output);
  const nodes = checked.filter((c) => reachable.has(c.node.id));
  const output = nodes.find((c) => c.node.id === unit.output);
  if (output) {
    checkOutput(ctx, output);
    if (unit.primary_measure && own(output.type.columns, unit.primary_measure)?.role !== "measure")
      at(ctx, unit.output)(
        "GRAPH_INVALID",
        `主指标「${unit.primary_measure}」不是输出中的度量列`,
        "请将 primary_measure 设为最终输出中保留的指标列名",
      );
  }
  if (diags.length || !output) return failed();
  if (unit.status === "certified")
    for (const { node_id, measure } of unnamedMeasures(nodes, output))
      at(ctx, node_id)(
        "LIFECYCLE_INVALID",
        `官方指标「${unit.title}」的度量「${measure}」没有名称`,
        "请为它填写 title（中英文均可），写明统计的是什么",
      );
  if (diags.length) return failed();
  const vectorized = ctx.points.length > 1;
  const accessed_sources = mergeAccessed(
    output.type.accessed_sources,
    ...Object.values(output.type.columns).map((c) => originsToMap(c.origins)),
  );
  const graph = {
    unit,
    catalog: input.catalog,
    viewer: input.viewer,
    nodes,
    output,
    params: params.values,
    param_defs,
    group_by: ctx.group_by,
    supports_group_by: result.supports_group_by,
    fixed_dimensions,
    required_dimensions: new Set(checked.flatMap((c) => c.required_dimensions ?? [])),
    output_columns: outputColumns(output.type, vectorized, unit),
    accessed_sources,
  };
  return { ok: true as const, graph, linked, points: ctx.points, vectorized };
}

/**
 * Verifies a unit as its author wrote it. Business parameters with a default take it; any other stays a
 * symbol, neither missing nor given a made-up value, and what depends on its value is left to the
 * run that binds it.
 */
export function checkDefinition(input: DefinitionInput): DefinitionResult {
  const { clock = { kind: "latest" }, ...rest } = input;
  const result = checkGraph({ ...rest, clock, params: undefined }, true);
  return result.ok
    ? { ok: true, checked: { phase: "definition", ...result.graph, viewer: input.viewer } }
    : result;
}

/** Static type and governance verification of one run. Every diagnostic is reported before execution. */
export function typeCheck(input: CheckInput, minimum = false): CheckResult {
  const result = checkGraph({ ...input, params: input.params ?? {} }, minimum);
  if (!result.ok) return result;
  const { graph, linked, points, vectorized } = result;
  const sources = union(graph.nodes.flatMap((c) => (c.scan ? [c.scan.source.id] : [])));
  const watermarks = sources.flatMap((s) => {
    const mark = own(input.manifest.watermarks, s);
    return mark ? [[s, mark] as const] : [];
  });
  const anchor_source = anchorSource(linked, graph.unit.output);
  return {
    ok: true,
    checked: {
      phase: "run",
      ...graph,
      manifest: input.manifest,
      clock: { spec: input.clock, points, vectorized, anchor_source },
      effective_watermarks: Object.fromEntries(watermarks),
      suppression: suppressionContract(graph.nodes),
    },
  };
}

/** Type-checks an ordinary analysis run: accepts only `AnalysisViewer` and defaults `require_aggregated` to true. */
export function typeCheckAnalysis(input: AnalysisCheckInput, minimum = false): CheckResult {
  return typeCheck({ ...input, require_aggregated: input.require_aggregated ?? true }, minimum);
}

/** Type-checks a controlled drilldown run: accepts only `DrilldownViewer`. */
export function typeCheckDrilldown(input: DrilldownCheckInput): CheckResult {
  return typeCheck(input);
}

/** Only the admitted aggregate's ancestors may be read with record privileges. */
export function checkDrillPlan(
  input: DrilldownCheckInput,
  agg_node_id: string,
  measure_key: string,
): DrillPlanResult {
  const result = checkNodes({ ...input, params: input.params ?? {} }, { aggregate: agg_node_id });
  if (!result.ok) return result;
  const { checked: nodes, ctx, param_defs, params } = result;
  const agg = nodes.find((c) => c.node.id === agg_node_id);
  const node = agg?.node;
  const pre = node?.op === "aggregate" && nodes.find((c) => c.node.id === node.input);
  const measure = node?.op === "aggregate" && own(node.measures, measure_key);
  const lineage = agg && own(agg.type.columns, measure_key)?.drill_source;
  if (!agg || !pre || pre.type.layer !== "entity" || !measure || !lineage) {
    at(ctx, agg_node_id)("GRAPH_INVALID", "无法还原该度量的汇总来源");
    return result.failed();
  }
  checkOutput(ctx, agg);
  if (ctx.diags.length) return result.failed();
  const readable_columns = readableColumns(pre.type);
  const keys = new Set([...lineage.group_bindings.map((b) => b.group_key), pre.type.primary_key]);
  return {
    ok: true,
    checked: {
      nodes,
      agg,
      pre,
      measure,
      measure_key,
      param_defs,
      params: params.values,
      clock: { spec: input.clock, points: ctx.points, vectorized: ctx.points.length > 1 },
      readable_columns,
      row_filter: measureRowFilter(measure, pre.type),
      unique_entity:
        !!pre.type.primary_key && pre.type.unique_keys.some((key) => key.every((k) => keys.has(k))),
      accessed_sources: mergeAccessed(
        agg.type.accessed_sources,
        ...readable_columns.map((k) => originsToMap(pre.type.columns[k]?.origins)),
      ),
    },
  };
}
