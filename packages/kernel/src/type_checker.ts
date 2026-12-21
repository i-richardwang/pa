// Static type and governance verification: the checked-graph contract, source scans, the output
// gate and the `typeCheck` entry point. Operator checkers live in `check_rows`, `check_relations`
// and `check_aggregate`; `typeCheck` is the single admissibility boundary of every server surface.

import {
  entityKey,
  orgColumns,
  type Catalog,
  type PublicationManifest,
  type SourceSpec,
} from "./catalog.ts";
import { checkAggregate, checkSurveySummarize, suppressionContract } from "./check_aggregate.ts";
import { checkAttachSurvival, checkJoin, checkUnion } from "./check_relations.ts";
import {
  checkDedupe,
  checkDerive,
  checkFilter,
  checkPlugin,
  checkSelect,
  checkSortLimit,
  checkWindow,
} from "./check_rows.ts";
import { at, checkBinding, CLOCK_LABEL, cohortLayer, union, type Ctx } from "./expr_check.ts";
import {
  dedupeDiagnostics,
  nodeInputs,
  validateUnit,
  type AnalysisUnit,
  type GraphNode,
  type GraphOp,
  type ParamDef,
  type ScanNode,
  type UnitResolver,
} from "./ir.ts";
import {
  anchorSource,
  latestWatermark,
  linkCalls,
  reachableNodes,
  resolveParams,
  type CallOrigin,
  type LinkedNode,
} from "./linker.ts";
import { extractPolicy, type GovernancePolicy } from "./policy.ts";
import { bindingSpansPeriods, checkPublished, findSource, readSource } from "./source_read.ts";
import type { AggregateSuppression, UnionFlag } from "./suppression.ts";
import { resolveClock, type ClockPoint, type ClockSpec } from "./temporal.ts";
import {
  KernelError,
  own,
  type KernelDiagnostic,
  type OutputColumn,
  type RelationBase,
  type RelationType,
  type SuppressionContract,
  type ViewerContext,
} from "./types.ts";

export { suppressionSubsumes } from "./check_aggregate.ts";
export { CLOCK_LABEL, CLOCK_POINT } from "./expr_check.ts";
export { governs, implicitScanColumns, rlsFor } from "./source_read.ts";

export type RlsPlan =
  | { kind: "all" }
  | { kind: "none" }
  | { kind: "scoped"; orgs: string[]; dept_paths: string[] };

export interface ScanPlan {
  source: SourceSpec;
  projected: { name: string; pseudonym: boolean }[];
  rls: RlsPlan;
  /** The read is evaluated once per clock point. */
  clock_relative: boolean;
  /** Live `k_anonymity` of the source under the policy it was read with. */
  k_anonymity: number;
}

export interface JoinPlan {
  cross_left: boolean;
  cross_right?: boolean;
  align_clock: boolean;
  right_columns: { from: string; to: string }[];
  /** Right-side suppression flags, renamed when a self-join would collide with the left side. */
  right_flags: { from: string; to: string }[];
  horizon?: { watermark?: string; flag?: string };
}

export interface CheckedNode {
  node: GraphNode;
  type: RelationType;
  /** Compiler must cross join the (unclocked) input with `__clock_points`. */
  cross_clock?: boolean;
  /** Per-input cross flags for unions. */
  union_cross?: boolean[];
  /** Source read of `scan`, `survey_summarize` and `attach_survival`. */
  scan?: ScanPlan;
  join?: JoinPlan;
  suppression?: AggregateSuppression;
  union_flags?: UnionFlag[];
  /** Set on callee nodes inlined for a `call`; the call node itself aliases `alias_of`. */
  origin?: CallOrigin;
  alias_of?: string;
  callee?: CallOrigin;
  input_types: RelationType[];
}

export interface CheckedGraph {
  unit: AnalysisUnit;
  catalog: Catalog;
  viewer: ViewerContext;
  manifest: PublicationManifest;
  nodes: CheckedNode[];
  output: CheckedNode;
  clock: { spec: ClockSpec; points: ClockPoint[]; vectorized: boolean; anchor_source?: string };
  params: Record<string, unknown>;
  param_defs: ParamDef[];
  output_columns: OutputColumn[];
  effective_watermarks: Record<string, string>;
  /** Every k-anonymity threshold the graph enforces; a cached result is valid only under it. */
  suppression: SuppressionContract;
}

export type CheckResult =
  | { ok: true; checked: CheckedGraph }
  | { ok: false; diagnostics: KernelDiagnostic[] };

export interface CheckInput {
  unit: AnalysisUnit;
  /** Immutable physical schema: tables, grain, keys, types and frozen default predicates. */
  catalog: Catalog;
  /** Live governance the catalog is read under (defaults to the catalog's inline policy). */
  policy?: GovernancePolicy;
  registry: UnitResolver;
  viewer: ViewerContext;
  clock: ClockSpec;
  manifest: PublicationManifest;
  params?: Record<string, unknown>;
  /** When provided, `transform_plugin` nodes are also checked against registered plugin ids. */
  plugin_ids?: readonly string[];
  /** Reject entity-layer outputs even without k-anonymity. */
  require_aggregated?: boolean;
}

function checkScan(ctx: Ctx, node: ScanNode): CheckedNode | undefined {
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
  // Physical grain comes from the immutable source, never from revocable public group keys.
  const orgCols = orgColumns(source.org_scope);
  const grain =
    source.role === "entity_state" ? [key!] : source.role === "org_aggregate" ? orgCols : undefined;
  const base: RelationBase = {
    columns: read.columns,
    clocked,
    org_context: node.alias_org_context ?? source.org_scope!.context_label,
    org_columns: orgCols,
    sensitivity: read.sensitivity,
    unique_keys: grain ? [spans ? [...grain, source.time_column] : grain] : [],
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

/** A plugin is a terminal extension: only `select` / `sort_limit` may consume its result. */
function checkPluginsTerminal(ctx: Ctx, linked: LinkedNode[]) {
  const consumers = new Map<string, LinkedNode[]>();
  for (const f of linked)
    for (const id of f.alias_of ? [f.alias_of] : nodeInputs(f.node))
      consumers.set(id, [...(consumers.get(id) ?? []), f]);
  const blocked = (id: string): string | undefined => {
    for (const f of consumers.get(id) ?? []) {
      const passes = f.alias_of || f.node.op === "select" || f.node.op === "sort_limit";
      const hit = passes ? blocked(f.node.id) : f.node.id;
      if (hit) return hit;
    }
    return undefined;
  };
  for (const { node } of linked) {
    const hit = node.op === "transform_plugin" ? blocked(node.id) : undefined;
    if (hit)
      at(ctx, node.id)(
        "GRAPH_INVALID",
        `插件是末端受控扩展节点，其结果不能再交给「${hit}」继续加工`,
        "插件之后只允许 select / sort_limit；请把其余加工移到插件之前",
      );
  }
}

function outputColumns(
  rel: RelationType,
  vectorized: boolean,
  primaryMeasure?: string,
  unitTitle?: string,
): OutputColumn[] {
  const clock: OutputColumn = {
    key: CLOCK_LABEL,
    title: "观察时点",
    scalar: "string",
    role: "clock",
    suppressible: false,
  };
  const cols = Object.entries(rel.columns).map(([key, c]) => ({
    key,
    title:
      c.role === "measure" && c.title === key && key === primaryMeasure && unitTitle
        ? unitTitle
        : c.title,
    scalar: c.scalar,
    role: c.role,
    quantity: c.quantity,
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
        `当前账号仅按部门子树授权，左关联右侧快照不包含同组织下的兄弟部门，不能输出「${name}」`,
        "请改用更细粒度的部门列（如 now_department_id = department_id）判定留存，或使用全组织权限查看",
      );
    else if (c.identity?.class === "join_only_pseudonym")
      fail("IDENTITY_LEAK_FORBIDDEN", `输出结果包含个人假名键「${name}」，会泄露个体身份`);
  const tags = union(rel.sensitivity, ...Object.values(rel.columns).map((c) => c.sensitivity));
  const missing = tags.filter((t) => !ctx.viewer.capabilities.sensitivities.includes(t));
  if (missing.length)
    fail("SENSITIVITY_UNAUTHORIZED", `结果携带敏感域「${missing.join("、")}」，当前查看者未获授权`);
  if (rel.layer === "entity" && rel.k_guard)
    fail("K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", `需至少 ${rel.k_guard.k} 人方可展示，不能输出明细`);
  else if (rel.layer === "entity" && ctx.require_aggregated)
    fail("K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", "分析结果仍是逐行或逐个体粒度，不能直接输出或保存");
}

type Checker<N extends GraphNode> = (
  ctx: Ctx,
  n: N,
  rels: RelationType[],
) => CheckedNode | undefined;

function unary<N extends GraphNode>(
  check: (ctx: Ctx, node: N, input: RelationType) => CheckedNode | undefined,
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
  transform_plugin: unary(checkPlugin),
};

/** Static type and governance verification. Every diagnostic is reported before execution. */
export function typeCheck(input: CheckInput): CheckResult {
  const valid = validateUnit(input.unit);
  if (!valid.ok) return { ok: false, diagnostics: valid.diagnostics };
  const unit = valid.unit;
  const diags: KernelDiagnostic[] = [];
  const params = resolveParams(unit.params, input.params ?? {}, diags);
  const defs = new Map(unit.params.map((p) => [p.name, p]));
  const ctx: Ctx = {
    ...input,
    policy: input.policy ?? extractPolicy(input.catalog),
    diags,
    defs,
    resolvedParams: params.values,
    timeEnds: params.ends,
    timeStarts: params.starts,
    points: [],
  };
  const failed = (): CheckResult => ({ ok: false, diagnostics: dedupeDiagnostics(diags) });
  const linked = linkCalls(unit, input.registry, diags);
  if (!linked) return failed();
  const anchor = anchorSource(linked, unit.output);
  const marks = input.manifest.watermarks;
  try {
    const mark =
      input.clock.kind === "latest"
        ? latestWatermark(linked, unit.output, marks)
        : anchor && own(marks, anchor);
    ctx.points = resolveClock(input.clock, mark || undefined);
  } catch (error) {
    if (!(error instanceof KernelError)) throw error;
    diags.push(...error.diagnostics);
  }
  if (diags.length) return failed();
  const types = new Map<string, RelationType | undefined>();
  const checked: CheckedNode[] = [];
  for (const { node, origin, alias_of, callee } of linked) {
    if (types.has(node.id)) {
      at(ctx, node.id)(
        "GRAPH_INVALID",
        `展开调用后步骤「${node.id}」重名`,
        "请修改步骤名以避免与子调用冲突",
      );
      return failed();
    }
    const inputs = nodeInputs(node).map((id) => types.get(id));
    const aliased = alias_of ? types.get(alias_of) : undefined;
    const result: CheckedNode | undefined = alias_of
      ? aliased && { node, type: aliased, input_types: [aliased], alias_of }
      : node.op !== "call" && inputs.every((t) => t)
        ? (CHECKERS[node.op] as Checker<GraphNode>)(ctx, node, inputs as RelationType[])
        : undefined;
    types.set(node.id, result?.type);
    if (result) {
      const primary = callee?.primary_measure;
      if (primary && own(result.type.columns, primary)?.role !== "measure")
        at(ctx, node.id)(
          "GRAPH_INVALID",
          `被调用指标《${callee.title}》的主指标「${primary}」不是输出中的度量列`,
          "请修正被调用指标的 primary_measure",
        );
      checked.push({ ...result, origin, ...(callee && { callee }) });
    }
  }
  checkPluginsTerminal(ctx, linked);
  const reachable = reachableNodes(linked, unit.output);
  for (const c of checked) {
    if (reachable.has(c.node.id)) continue;
    const missing = c.type.sensitivity.filter(
      (t) => !ctx.viewer.capabilities.sensitivities.includes(t),
    );
    if (missing.length)
      at(ctx, c.node.id)(
        "SENSITIVITY_UNAUTHORIZED",
        `步骤「${c.node.id}」携带敏感域「${missing.join("、")}」，当前查看者未获授权`,
      );
  }
  const active = checked.filter((c) => reachable.has(c.node.id));
  const output = active.find((c) => c.node.id === unit.output);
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
  const vectorized = ctx.points.length > 1;
  const sources = union(active.flatMap((c) => (c.scan ? [c.scan.source.id] : [])));
  const watermarks = sources.flatMap((s) => {
    const mark = own(input.manifest.watermarks, s);
    return mark ? [[s, mark] as const] : [];
  });
  return {
    ok: true,
    checked: {
      unit,
      catalog: input.catalog,
      viewer: input.viewer,
      manifest: input.manifest,
      nodes: active,
      output,
      clock: { spec: input.clock, points: ctx.points, vectorized, anchor_source: anchor },
      params: params.values,
      param_defs: unit.params,
      output_columns: outputColumns(output.type, vectorized, unit.primary_measure, unit.title),
      effective_watermarks: Object.fromEntries(watermarks),
      suppression: suppressionContract(active),
    },
  };
}
