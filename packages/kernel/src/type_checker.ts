import {
  anonymousKey,
  entityKey,
  orgColumns,
  type Catalog,
  type PublicationManifest,
  type SourceSpec,
} from "./catalog.ts";
import {
  dedupeDiagnostics,
  exprColumns,
  isDate,
  nodeInputs,
  leafColumns,
  measureLeaves,
  sameFamily,
  validateUnit,
  valueRefs,
  type AggregateNode,
  type AnalysisUnit,
  type AttachSurvivalNode,
  type DedupeNode,
  type DeriveNode,
  type Expr,
  type FilterNode,
  type GraphNode,
  type GraphOp,
  type JoinKeyPair,
  type JoinNode,
  type MeasureSpec,
  type ParamDef,
  type ScanNode,
  type SelectNode,
  type SortLimitNode,
  type SurveySummarizeNode,
  type TransformPluginNode,
  type UnionNode,
  type UnitResolver,
  type WindowNode,
} from "./ir.ts";
import {
  additivity,
  dedupedPeriod,
  hasPeriod,
  inferQuantity,
  joinGrain,
  measurePeriod,
  remapKeys,
  replicatedPeriod,
  settleQuantity,
  uniqueKeys,
  type Additivity,
} from "./grain.ts";
import {
  at,
  checkBinding,
  checkExpr,
  checkPredicate,
  CLOCK_LABEL,
  coalesceRefs,
  CONDITIONAL_HINT,
  conditionalExpr,
  dimension,
  internalColumn,
  isClock,
  lookup,
  newUse,
  protection,
  remapDeps,
  taint,
  union,
  type Ctx,
  type ExprUse,
  type Fail,
  type RowScope,
  type Scope,
} from "./expr_check.ts";
import {
  anchorSource,
  latestWatermark,
  linkCalls,
  reachableNodes,
  resolveParams,
  type CallOrigin,
  type LinkedNode,
} from "./linker.ts";
import {
  bindingSpansPeriods,
  checkPublished,
  columnFromSpec,
  findSource,
  readSource,
} from "./source_read.ts";
import {
  cohortMasking,
  countsKey,
  flagsOf,
  measureGuard,
  missingGuardColumns,
  SUPPRESSION_PREFIX,
  suppressionPlanner,
  type AggregateSuppression,
  type SuppressionCondition,
  type UnionFlag,
} from "./suppression.ts";
import {
  classifyTimeExpr,
  resolveClock,
  watermarkDate,
  type ClockPoint,
  type ClockSpec,
  type HorizonGuard,
} from "./temporal.ts";
import {
  DUPLICATED_PERIOD,
  KernelError,
  type CohortRelation,
  type ColumnType,
  type DrillLineage,
  type EntityRelation,
  type KernelDiagnostic,
  type KGuard,
  type OutputColumn,
  type QuantityKind,
  type RelationBase,
  type RelationType,
  type ScalarType,
  type ViewerContext,
} from "./types.ts";

export { CLOCK_LABEL, CLOCK_POINT } from "./expr_check.ts";
export { implicitScanColumns, rlsFor } from "./source_read.ts";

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
}

export interface JoinPlan {
  cross_left: boolean;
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
}

export type CheckResult =
  | { ok: true; checked: CheckedGraph }
  | { ok: false; diagnostics: KernelDiagnostic[] };

export interface CheckInput {
  unit: AnalysisUnit;
  catalog: Catalog;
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

function cohortLayer(
  flags: string[],
  rowFlags: string[],
  k: number,
  fromAnonymous: boolean,
  drill?: DrillLineage,
) {
  return {
    layer: "cohort" as const,
    suppression_flags: flags,
    row_suppression_flags: rowFlags,
    k_anonymity: k,
    from_anonymous: fromAnonymous,
    ...(drill && { drill_source: drill }),
  };
}

function rejectCrossEntity(fail: Fail, input: RowScope, refs: Iterable<string>, what: string) {
  if (!input.k_guard) return;
  const bad = [...new Set([...refs].filter((r) => input.columns[r]?.cross_entity_derived))];
  if (bad.length)
    fail(
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      `含小样本匿名保护的数据不能在${what}中引用跨个体窗口复制字段「${bad.join("、")}」`,
      CONDITIONAL_HINT,
    );
}

function rejectCroppedOrg(fail: Fail, input: Scope, refs: Iterable<string>, what: string) {
  const bad = [...new Set([...refs].filter((r) => input.columns[r]?.cropped_right_org))];
  if (bad.length)
    fail(
      "ORG_ATTRIBUTION_AMBIGUOUS",
      `当前账号仅按部门子树授权，左关联右侧快照不包含同组织下的兄弟部门，不能在${what}中使用「${bad.join("、")}」`,
      "请改用更细粒度的部门列（如 now_department_id）判定留存，或使用全组织权限查看",
    );
}

function checkScan(ctx: Ctx, node: ScanNode): CheckedNode | undefined {
  const fail = at(ctx, node.id);
  const source = findSource(ctx, fail, node.source);
  const survival = source?.role === "entity_survival";
  const strict = source?.privacy_tier === "strict_anonymous";
  if (survival)
    fail("SURVIVAL_REQUIRES_SCOPED_ANCHOR", `全局存续流「${source.title}」不能直接读取`);
  else if (strict)
    fail("STRICT_ANONYMOUS_FILTER_FORBIDDEN", `「${source.title}」是强匿名问卷，不能逐行读取`);
  if (!source || survival || strict) return undefined;
  const clocked = checkBinding(ctx, fail, node.time);
  checkPublished(ctx, fail, source, node.time);
  const spans = bindingSpansPeriods(ctx, source, node.time);
  const { columns, withheld, plan, sensitivity, missingImplicit } = readSource(
    ctx,
    node.id,
    source,
    node.time,
    clocked,
    spans,
  );
  const key = entityKey(source);
  const k = source.k_anonymity ?? 0;
  if (missingImplicit.length) {
    fail(
      "CATALOG_INVALID",
      `数据源「${source.title}」缺少治理或默认筛选所需的列「${missingImplicit.join("、")}」`,
    );
    return undefined;
  }
  if ((source.role !== "org_aggregate" || k > 0) && !key) {
    fail("CATALOG_INVALID", `数据源「${source.title}」缺少主体实体键，拒绝在降级状态下执行`);
    return undefined;
  }
  const orgCols = orgColumns(source.org_scope);
  const grain =
    source.role === "entity_state" ? [key!] : source.role === "org_aggregate" ? orgCols : undefined;
  const base: RelationBase = {
    columns,
    clocked,
    org_context: node.alias_org_context ?? source.org_scope!.context_label,
    org_columns: orgCols,
    sensitivity,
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
          withheld_pii: withheld,
          drillable_base: true,
        };
  return { node, type, input_types: [], scan: plan };
}

/** Safe-slice equality / IN (same-column OR allowed) and time comparisons, joined by AND. */
function strictSafe(e: Expr, slice: (c: string) => boolean, time: (c: string) => boolean): boolean {
  const value = (x: Expr) =>
    x.kind === "lit" ||
    x.kind === "param" ||
    (x.kind === "time_eval" && classifyTimeExpr(x.time) !== "event_rel");
  const column = (x: Expr) => {
    if (x.kind !== "binary") return undefined;
    if (x.left.kind === "col" && value(x.right)) return x.left.name;
    return x.right.kind === "col" && value(x.left) ? x.right.name : undefined;
  };
  const sliceOf = (x: Expr): string | undefined => {
    if (x.kind === "binary" && x.op === "or") {
      const l = sliceOf(x.left);
      return l !== undefined && l === sliceOf(x.right) ? l : undefined;
    }
    const c = x.kind === "binary" && x.op === "eq" ? column(x) : undefined;
    if (c && slice(c)) return c;
    if (x.kind !== "in_set" || x.arg.kind !== "col" || !slice(x.arg.name)) return undefined;
    return x.values.every((v) => v.kind === "lit" || v.kind === "param") ? x.arg.name : undefined;
  };
  if (e.kind === "binary" && e.op === "and")
    return strictSafe(e.left, slice, time) && strictSafe(e.right, slice, time);
  const t = e.kind === "binary" && ["eq", "gt", "gte", "lt", "lte"].includes(e.op) && column(e);
  return (!!t && time(t)) || sliceOf(e) !== undefined;
}

/** Relabeling that would hide stock / rate semantics behind an explicit `quantity`. */
function relabelViolation(fail: Fail, what: string, inferred: Additivity, explicit: QuantityKind) {
  fail(
    "ADDITIVITY_VIOLATION",
    `${what}的取值是${inferred.quantity === "stock" ? "存量" : "比率"}，不能改标为「${explicit}」`,
    "移除 quantity 或改用与取值一致的类型；比率请由分子分母相除得到",
  );
}

function nonEmpty(fail: Fail, groupBy: string[], measures: object) {
  if (!groupBy.length && !Object.keys(measures).length)
    fail("GRAPH_INVALID", "汇总节点至少需要一个分组字段或一个指标", "补充 group_by 或 measures");
}

function checkSurveySummarize(ctx: Ctx, node: SurveySummarizeNode): CheckedNode | undefined {
  const fail = at(ctx, node.id);
  const source = findSource(ctx, fail, node.source);
  if (source && source.privacy_tier !== "strict_anonymous")
    fail("GRAPH_INVALID", `「${source.title}」不是强匿名问卷`, "请改用 scan 读取");
  if (source?.privacy_tier !== "strict_anonymous") return undefined;
  nonEmpty(fail, node.group_by, node.measures);
  const bindingClock = checkBinding(ctx, fail, node.time);
  const spans = bindingSpansPeriods(ctx, source, node.time);
  const { columns, withheld, plan, sensitivity, missingImplicit } = readSource(
    ctx,
    node.id,
    source,
    node.time,
    bindingClock,
    spans,
    false,
  );
  if (missingImplicit.length) {
    fail(
      "CATALOG_INVALID",
      `强匿名问卷「${source.title}」缺少治理或默认筛选所需的列「${missingImplicit.join("、")}」`,
    );
    return undefined;
  }
  const key = anonymousKey(source);
  if (!key) {
    fail("CATALOG_INVALID", `强匿名问卷「${source.title}」缺少匿名作答键`);
    return undefined;
  }
  if (!Number.isInteger(source.k_anonymity) || (source.k_anonymity ?? 0) < 2)
    fail("CATALOG_INVALID", `强匿名问卷「${source.title}」的 k_anonymity 必须为不小于 2 的整数`);
  const unsafeSlice = (c: string) => {
    const spec = source.columns[c];
    return !spec || !!spec.identity || !!spec.pii || c === key;
  };
  for (const dim of source.safe_slice_dimensions ?? [])
    if (unsafeSlice(dim))
      fail(
        "CATALOG_INVALID",
        `强匿名问卷「${source.title}」的 safe_slice_dimensions 不能包含身份键或实名列「${dim}」`,
      );
  const slices = new Set((source.safe_slice_dimensions ?? []).filter((c) => !unsafeSlice(c)));
  const orgCols = orgColumns(source.org_scope);
  const answers = new Set(
    Object.keys(columns).filter((n) => {
      const c = source.columns[n]!;
      const structural = n === source.time_column || slices.has(n) || orgCols.includes(n);
      return !!c.quantity && !c.identity && !c.pii && !structural;
    }),
  );
  const answersOnly = (what: string, refs: Iterable<string>) => {
    const other = [...refs].filter((r) => !answers.has(r));
    if (other.length)
      fail(
        "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
        `${what}只能引用作答字段，不能引用「${other.join("、")}」`,
      );
  };
  const baseColumns = { ...columns };
  const baseRows: RowScope = {
    columns: baseColumns,
    clocked: bindingClock,
    withheld_pii: withheld,
    sensitivity,
    unique_keys: [],
  };
  const rows: RowScope = { ...baseRows, columns };
  const use = newUse(node.group_by);
  for (const [name, def] of Object.entries(node.answer_derive ?? {})) {
    if (rows.columns[name]) fail("COLUMN_CONFLICT", `作答换算「${name}」与已有字段重名`);
    const own = newUse();
    const t = checkExpr(ctx, fail, baseRows, def.expr, own);
    use.clock ||= own.clock;
    answersOnly(`作答换算「${name}」`, own.refs);
    const inferred = inferQuantity(def.expr, (n) => baseColumns[n]);
    const settled = settleQuantity(inferred, def.quantity);
    if (!settled) relabelViolation(fail, `作答换算「${name}」`, inferred, def.quantity!);
    rows.columns[name] = {
      scalar: t === "null" ? "string" : t,
      title: def.title ?? name,
      ...additivity(settled ?? inferred),
      sensitivity: [...own.refs].flatMap((r) => baseColumns[r]?.sensitivity ?? []),
      role: "dimension",
    };
  }
  for (const name of Object.keys(node.answer_derive ?? {})) answers.add(name);
  if (node.where) {
    checkPredicate(ctx, fail, baseRows, node.where, use);
    if (
      !strictSafe(
        node.where,
        (c) => slices.has(c),
        (c) => c === source.time_column && !unsafeSlice(c),
      )
    )
      fail(
        "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
        "强匿名问卷只允许安全切片维度的等值/枚举筛选（可用「且」组合）与时间范围筛选；禁止「非」「不等于」、非安全字段或跨字段「或」",
      );
  }
  const out: Record<string, ColumnType> = {};
  const groups = node.group_by.filter((g) => !isClock(g));
  for (const g of groups) {
    const col = lookup(fail, rows, g, false);
    if (
      col &&
      (g === key ||
        !!source.columns[g]?.identity ||
        !!source.columns[g]?.pii ||
        (!slices.has(g) && g !== source.time_column))
    )
      fail("STRICT_ANONYMOUS_GROUP_FORBIDDEN", `强匿名问卷不能按非安全维度「${g}」分组`);
    if (col) out[g] = dimension(col);
  }
  const k = source.k_anonymity ?? 0;
  const guard: KGuard | undefined = k > 0 ? { key, k } : undefined;
  const planner = suppressionPlanner(node.id, guard);
  for (const [name, m] of Object.entries(node.measures)) {
    if (out[name]) fail("COLUMN_CONFLICT", `指标「${name}」与分组字段重名`);
    const own = newUse();
    const scalar = checkMeasure(ctx, fail, rows, node.group_by, name, m, own);
    use.clock ||= own.clock;
    for (const r of own.refs) use.refs.add(r);
    for (const part of measureLeaves(m)) {
      answersOnly(`指标「${name}」的条件`, part.where ? exprColumns(part.where) : []);
      answersOnly(`指标「${name}」`, countsKey(part, key) ? [] : leafColumns(part));
    }
    const flag = guard && planner.allocate([measureGuard(m, guard, () => [], true)], false);
    planner.measures[name] = { ...(flag && { flag }), exclude: [] };
    out[name] = measureColumn(fail, m, name, scalar, rows, node.group_by, own, flag);
  }
  const clocked = bindingClock || use.clock;
  const keptOrg = orgCols.filter((c) => node.group_by.includes(c));
  const flags = planner.flags.map((f) => f.name);
  const orgContext = node.alias_org_context ?? source.org_scope!.context_label;
  return {
    node,
    input_types: [],
    scan: { ...plan, clock_relative: clocked },
    ...(guard && { suppression: { flags: planner.flags, measures: planner.measures } }),
    type: {
      columns: out,
      clocked,
      org_context: keptOrg.length ? orgContext : null,
      org_columns: keptOrg,
      sensitivity: taint(rows, use.refs),
      unique_keys: uniqueKeys([groups]),
      sources: [source.id],
      ...cohortLayer(
        flags,
        flags.filter((f) => f === planner.rowFlag),
        k,
        true,
      ),
    },
  };
}

/** Pairwise key checks shared by `join.on` and `attach_survival.extra_on`. */
function checkKeys(fail: Fail, L: Scope, R: Scope, on: JoinKeyPair[]) {
  for (const { left, right } of on) {
    const l = lookup(fail, L, left, true);
    const r = lookup(fail, R, right, true);
    if (l && r && !sameFamily(l.scalar, r.scalar))
      fail("TYPE_MISMATCH", `关联键「${left}」与「${right}」类型不一致`);
    else if (l?.identity && r?.identity && l.identity.entity !== r.identity.entity)
      fail("TYPE_MISMATCH", `关联键实体不一致：「${l.identity.entity}」与「${r.identity.entity}」`);
  }
}

interface RightMerge {
  columns: Record<string, ColumnType>;
  right_columns: JoinPlan["right_columns"];
  renamed: (name: string) => string | undefined;
}

/** Brings the right side's columns over; equal-named equated keys collapse without a prefix. */
function mergeRight(
  fail: Fail,
  L: Scope,
  R: Scope,
  on: JoinKeyPair[],
  prefix: string | undefined,
  flagTo: (flag: string) => string = (f) => f,
): RightMerge {
  const columns: Record<string, ColumnType> = { ...L.columns };
  const right_columns: JoinPlan["right_columns"] = [];
  const shared = new Set<string>();
  for (const [name, col] of Object.entries(R.columns)) {
    const to = `${prefix ?? ""}${name}`;
    if (columns[to] && !prefix && on.some((p) => p.left === name && p.right === name))
      shared.add(name);
    else if (columns[to]) fail("COLUMN_CONFLICT", `右侧字段「${name}」与左侧字段重名`);
    else {
      columns[to] = { ...col, ...protection((col.suppression_flags ?? []).map(flagTo)) };
      right_columns.push({ from: name, to });
    }
  }
  const renamed = (name: string) =>
    right_columns.find((r) => r.from === name)?.to ?? (shared.has(name) ? name : undefined);
  remapDeps(
    right_columns.map(({ to }) => columns[to]!),
    renamed,
  );
  return { columns, right_columns, renamed };
}

function checkHorizon(
  ctx: Ctx,
  fail: Fail,
  L: RelationType,
  g: HorizonGuard | undefined,
  sources: string[],
  columns: Record<string, ColumnType>,
): (NonNullable<JoinPlan["horizon"]> & { sensitivity: string[] }) | undefined {
  if (!g) return undefined;
  const anchor = lookup(fail, L, g.anchor_col, false);
  if (anchor && !isDate(anchor.scalar))
    fail("TIME_BINDING_INVALID", `观测期锚点「${g.anchor_col}」不是日期列`, "请选择事件日期列");
  if (g.policy === "exclude_immature") {
    rejectCrossEntity(fail, L, [g.anchor_col], "观测期排除");
    rejectCroppedOrg(fail, L, [g.anchor_col], "观测期排除");
  }
  const unmarked = sources.filter((s) => !ctx.manifest.watermarks[s]);
  if (unmarked.length)
    fail(
      "CLOCK_INVALID",
      `观测期保护的目标数据源「${unmarked.join("、")}」缺少水位线，无法判定样本是否成熟`,
      "请先发布这些数据源的水位线",
    );
  const marks = sources.flatMap((s) => ctx.manifest.watermarks[s] ?? []).map(watermarkDate);
  const sensitivity = anchor?.sensitivity ?? [];
  const flag = g.policy === "flag_immature" ? (g.flag_column ?? "__is_mature") : undefined;
  if (flag && columns[flag]) fail("COLUMN_CONFLICT", `成熟度标记列「${flag}」与已有字段重名`);
  else if (flag)
    columns[flag] = {
      scalar: "boolean",
      title: "观测期已成熟",
      sensitivity,
      role: "dimension",
      ...(anchor?.cross_entity_derived && { cross_entity_derived: true }),
      ...(anchor?.cropped_right_org && { cropped_right_org: true }),
    };
  return { watermark: marks.toSorted()[0], flag, sensitivity };
}

function checkAttachSurvival(
  ctx: Ctx,
  node: AttachSurvivalNode,
  L: RelationType,
): CheckedNode | undefined {
  const fail = at(ctx, node.id);
  const source = findSource(ctx, fail, node.source);
  if (L.layer === "cohort")
    fail(
      L.from_anonymous ? "ANONYMOUS_ENTITY_JOIN_FORBIDDEN" : "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      "全局存续流只能逐个体补充到明细队列上，不能补充到已聚合的群体结果",
    );
  else if (source && source.role !== "entity_survival")
    fail("SURVIVAL_REQUIRES_SCOPED_ANCHOR", `数据源「${source.title}」不是全局存续流`);
  if (L.layer === "cohort" || source?.role !== "entity_survival") return undefined;
  const anchor = lookup(fail, L, node.entity_col, true);
  if (anchor && anchor.identity?.entity !== source.entity)
    fail(
      "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      `「${node.entity_col}」不是「${source.entity}」的实体键`,
    );
  else if (anchor && !anchor.identity?.subject)
    fail(
      "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      `「${node.entity_col}」是引用他人的键，不是队列自身个体的主体键`,
      "请以队列主体的实体键（如员工本人工号）补充存续状态",
    );
  const clocked = checkBinding(ctx, fail, node.time);
  checkPublished(ctx, fail, source, node.time);
  const spans = bindingSpansPeriods(ctx, source, node.time);
  const {
    columns,
    plan,
    sensitivity: readSens,
    missingImplicit,
  } = readSource(ctx, node.id, source, node.time, clocked, spans);
  const key = entityKey(source);
  if (missingImplicit.length || !key) {
    fail(
      "CATALOG_INVALID",
      `存续数据源「${source.title}」缺少主体键或治理所需列，拒绝在降级状态下执行`,
    );
    return undefined;
  }
  const R = { columns, clocked, unique_keys: [spans ? [key, source.time_column] : [key]] };
  const extra = node.extra_on ?? [];
  checkKeys(fail, L, R, extra);
  const leftKeys = [node.entity_col, ...extra.map((p) => p.left)];
  rejectCrossEntity(fail, L, leftKeys, "存续关联键");
  rejectCroppedOrg(fail, L, leftKeys, "存续关联键");
  const extraSens = extra.flatMap((p) => [
    ...(L.columns[p.left]?.sensitivity ?? []),
    ...(R.columns[p.right]?.sensitivity ?? []),
  ]);
  const on = [{ left: node.entity_col, right: key }, ...extra];
  const merged = mergeRight(fail, L, R, on, node.right_prefix);
  const { columns: out, right_columns, renamed } = merged;
  const keys = joinGrain(L, R, on, false, out, right_columns, renamed, node.id);
  const horizon = checkHorizon(ctx, fail, L, node.horizon_guard, [source.id], out);
  const crossLeft = !L.clocked && (clocked || !!horizon);
  const join: JoinPlan = {
    cross_left: crossLeft,
    align_clock: clocked,
    right_columns,
    right_flags: [],
    horizon,
  };
  const type = refineEntity(L, {
    columns: out,
    clocked: L.clocked || crossLeft,
    sensitivity: union(
      L.sensitivity,
      readSens,
      anchor?.sensitivity ?? [],
      extraSens,
      horizon?.sensitivity ?? [],
    ),
    unique_keys: keys,
    sources: union(L.sources, [source.id]),
  });
  return { node, input_types: [L], scan: plan, join, type };
}

/** Joins and unions never mix the entity layer with the cohort layer. */
function sameLayer(fail: Fail, rels: RelationType[], verb: string): boolean {
  if (rels.every((r) => r.layer === rels[0]!.layer)) return true;
  if (rels.some((r) => r.layer === "cohort" && r.from_anonymous))
    fail("ANONYMOUS_ENTITY_JOIN_FORBIDDEN", `匿名问卷群体结果不能与逐个体明细${verb}`);
  else
    fail(
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      `不能把明细层与已聚合的群体层直接${verb}`,
      `请先用 aggregate 把明细汇总到共享维度，再与群体结果${verb}`,
    );
  return false;
}

/** Entity ⋈ Entity under k-anonymity: only same-entity primary-key equality keeps support honest. */
function joinGuard(fail: Fail, node: JoinNode, L: EntityRelation, R: EntityRelation) {
  if (!L.k_guard && !R.k_guard) return undefined;
  const semiLike = node.join_type === "semi" || node.join_type === "anti";
  const [pk, right] = [L.primary_key, semiLike ? R.k_guard?.key : R.primary_key];
  const keyed =
    !!pk &&
    !!right &&
    node.on.some((p) => p.left === pk && p.right === right) &&
    L.columns[pk]?.identity?.entity === R.columns[right]?.identity?.entity;
  if ((!semiLike || R.k_guard) && !keyed)
    fail(
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      "含小样本匿名保护的明细只能按同一实体主键 1:1 关联",
      "请各自 aggregate 到共享维度（如部门）后再关联，或按同一实体主键 1:1 关联",
    );
  const key = L.k_guard?.key ?? pk;
  return key ? { key, k: Math.max(L.k_guard?.k ?? 0, R.k_guard?.k ?? 0) } : undefined;
}

function checkJoin(
  ctx: Ctx,
  node: JoinNode,
  L: RelationType,
  R: RelationType,
): CheckedNode | undefined {
  const fail = at(ctx, node.id);
  if (!sameLayer(fail, [L, R], "关联")) return undefined;
  const semiLike = node.join_type === "semi" || node.join_type === "anti";
  checkKeys(fail, L, R, node.on);
  rejectCrossEntity(
    fail,
    L,
    node.on.map((p) => p.left),
    "关联键",
  );
  rejectCrossEntity(
    fail,
    R,
    node.on.map((p) => p.right),
    "关联键",
  );
  rejectCroppedOrg(
    fail,
    L,
    node.on.map((p) => p.left),
    "关联键",
  );
  rejectCroppedOrg(
    fail,
    R,
    node.on.map((p) => p.right),
    "关联键",
  );
  if (L.layer === "entity" && R.layer === "entity" && (node.join_type === "left" || semiLike)) {
    const croppedKey = node.on.find((p) => R.columns[p.right]?.rls_cropped_org);
    if (croppedKey || R.rls_cropped_org_filtered)
      fail(
        "ORG_ATTRIBUTION_AMBIGUOUS",
        croppedKey
          ? `当前账号仅按部门子树授权，右侧快照不包含同组织下的兄弟部门，不能在关联键中按「${croppedKey.right}」匹配`
          : "当前账号仅按部门子树授权，右侧结果已按更粗粒度的组织列筛选，左关联/半关联无法区分同组织下的跨部门调动",
        "请改用更细粒度的部门列（如 department_id）判定或匹配，或使用全组织权限查看",
      );
  }
  const attribution = node.org_attribution;
  const contexts = [L.org_context, R.org_context];
  if (!semiLike && !attribution && contexts.every((c) => c) && contexts[0] !== contexts[1])
    fail(
      "ORG_ATTRIBUTION_AMBIGUOUS",
      `关联两侧分别按「${contexts[0]}」与「${contexts[1]}」时点的组织归属，未声明以哪一侧为准`,
    );
  const leftFlags = L.layer === "cohort" ? L.suppression_flags : [];
  const rightFlags = (R.layer === "cohort" && !semiLike ? R.suppression_flags : []).map((f) => ({
    from: f,
    to: leftFlags.includes(f) ? `${f}__r_${node.id}` : f,
  }));
  const flagTo = (f: string) => rightFlags.find((r) => r.from === f)?.to ?? f;
  const merged: RightMerge = semiLike
    ? { columns: { ...L.columns }, right_columns: [], renamed: () => undefined }
    : mergeRight(fail, L, R, node.on, node.right_prefix, flagTo);
  const { columns, renamed } = merged;
  let [orgContext, orgCols] = [L.org_context, L.org_columns];
  if (!semiLike && (attribution?.mode === "right" || (!attribution && !L.org_context))) {
    orgContext = R.org_context;
    orgCols = R.org_columns.flatMap((c) => renamed(c) ?? []);
  } else if (!semiLike && attribution?.mode === "explicit") {
    const { org_column, context_label } = attribution;
    if (!org_column || !context_label || !columns[org_column])
      fail(
        "GRAPH_INVALID",
        "explicit 组织归属必须指定结果中存在的 org_column 与 context_label",
        "补充 org_column 与 context_label",
      );
    orgContext = context_label ?? null;
    orgCols = org_column ? [org_column] : [];
  }
  const horizon = checkHorizon(ctx, fail, L, node.horizon_guard, R.sources, columns);
  if (L.layer === "entity" && R.layer === "entity" && node.join_type === "left")
    for (const { to } of merged.right_columns)
      if (columns[to]?.rls_cropped_org) columns[to] = { ...columns[to]!, cropped_right_org: true };
  const keys = (side: "left" | "right") => node.on.map((p) => p[side]);
  const inner = node.join_type === "inner";
  const common: RelationBase = {
    columns,
    clocked: L.clocked || R.clocked || !!horizon,
    org_context: orgContext,
    org_columns: orgCols,
    sensitivity: union(taint(L, keys("left")), taint(R, keys("right")), horizon?.sensitivity ?? []),
    unique_keys: semiLike
      ? L.unique_keys
      : joinGrain(L, R, node.on, inner, columns, merged.right_columns, renamed, node.id),
    sources: union(L.sources, R.sources),
  };
  let type: RelationType;
  if (L.layer === "entity" && R.layer === "entity") {
    const guard = joinGuard(fail, node, L, R);
    const croppedFiltered =
      L.rls_cropped_org_filtered ||
      R.rls_cropped_org_filtered ||
      node.on.some(
        (p) => L.columns[p.left]?.rls_cropped_org || R.columns[p.right]?.rls_cropped_org,
      );
    type = {
      ...common,
      layer: "entity",
      row_entities: union(L.row_entities, semiLike ? [] : R.row_entities),
      primary_key: L.primary_key,
      ...(guard && { k_guard: guard }),
      withheld_pii: union(L.withheld_pii, semiLike ? [] : R.withheld_pii),
      drillable_base: L.drillable_base,
      ...(croppedFiltered && { rls_cropped_org_filtered: true }),
    };
  } else {
    const [l, r] = [L, R] as [CohortRelation, CohortRelation];
    const rows = inner ? r.row_suppression_flags.map(flagTo) : [];
    const flags = union(
      l.suppression_flags,
      rightFlags.map((f) => f.to),
    );
    const k = Math.max(l.k_anonymity, r.k_anonymity);
    const anonymous = l.from_anonymous || r.from_anonymous;
    type = { ...common, ...cohortLayer(flags, union(l.row_suppression_flags, rows), k, anonymous) };
  }
  const join: JoinPlan = {
    cross_left: !L.clocked && (R.clocked || !!horizon),
    align_clock: R.clocked,
    right_columns: merged.right_columns,
    right_flags: rightFlags,
    horizon,
  };
  return { node, input_types: [L, R], join, type };
}

/** Column-level lattice join across union branches; reports identity mixing it cannot merge. */
function mergeUnionColumn(fail: Fail, name: string, cols: ColumnType[], guarded: boolean) {
  const ids = cols.map((c) => c.identity);
  const personal = ids.find((i) => i?.person);
  if (personal && !ids.every((i) => i?.entity === personal.entity))
    fail("IDENTITY_LEAK_FORBIDDEN", `合并字段「${name}」混合了个人实体键与其他取值`);
  const first = cols[0]!;
  const same = ids.every((i) => i && i.entity === ids[0]?.entity);
  const pseudonym = ids.some((i) => i?.class === "join_only_pseudonym");
  const identity = same
    ? {
        entity: first.identity!.entity,
        class: pseudonym ? ("join_only_pseudonym" as const) : ("entity_key" as const),
        person: ids.some((i) => !!i?.person),
        subject: ids.every((i) => !!i?.subject),
      }
    : personal && { ...personal, subject: false };
  const quantity =
    (["rate", "stock"] as const).find((q) => cols.some((c) => c.quantity === q)) ?? first.quantity;
  const periodKeys = new Set(cols.map((c) => c.period_key));
  const [periodKey] = periodKeys;
  const deps = union(...cols.map((c) => c.non_null_deps ?? []));
  // Under k-anonymity, branches may fill one column per entity from different derivations.
  const conditional = cols.some((c) => c.conditional_derived) || (guarded && !identity);
  const crossEntity = cols.some((c) => c.cross_entity_derived);
  // Union (ALL or DISTINCT with distinguishing tag columns) cannot prove non-repeating stocks.
  const merged: ColumnType = {
    scalar: first.scalar,
    title: first.title,
    ...(quantity && { quantity }),
    ...(quantity === "stock" && { stock_period: DUPLICATED_PERIOD }),
    ...(periodKeys.size === 1 && periodKey !== undefined && { period_key: periodKey }),
    ...(cols.some((c) => c.rls_cropped_org) && { rls_cropped_org: true }),
    ...(cols.some((c) => c.cropped_right_org) && { cropped_right_org: true }),
    ...(identity && { identity }),
    ...(cols.some((c) => c.row_identifying) && { row_identifying: true }),
    ...(cols.every((c) => c.public_group_key) && { public_group_key: true }),
    sensitivity: union(...cols.map((c) => c.sensitivity)),
    role: cols.some((c) => c.role === "measure") ? "measure" : "dimension",
    ...(conditional && { conditional_derived: true }),
    ...(crossEntity && { cross_entity_derived: true }),
    ...(deps.length && { non_null_deps: deps }),
  };
  return merged;
}

function checkUnion(ctx: Ctx, node: UnionNode, inputs: RelationType[]): CheckedNode | undefined {
  const fail = at(ctx, node.id);
  if (!sameLayer(fail, inputs, "合并")) return undefined;
  const first = inputs[0]!;
  const names = Object.keys(first.columns);
  const aligned = (rel: RelationType) =>
    Object.keys(rel.columns).length === names.length &&
    names.every((n) => sameFamily(rel.columns[n]?.scalar ?? "null", first.columns[n]!.scalar));
  for (const [i, rel] of inputs.entries())
    if (!aligned(rel) || names.some((n) => !rel.columns[n]))
      fail("TYPE_MISMATCH", `合并分支 ${i + 1} 的字段名或类型与第一个分支不一致`);
  const entities = inputs.flatMap((r) => (r.layer === "entity" ? [r] : []));
  const cohorts = inputs.flatMap((r) => (r.layer === "cohort" ? [r] : []));
  const guardKey = entities.find((r) => r.k_guard)?.k_guard?.key;
  if (guardKey && !entities.every((r) => r.k_guard?.key === guardKey))
    fail("K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", `各合并分支须带同一匿名保护主键「${guardKey}」`);
  const unionFlags: UnionFlag[] = [];
  const unify = (suffix: string, branches: string[][]) => {
    if (!branches.some((b) => b.length)) return [];
    const base = `${SUPPRESSION_PREFIX}${node.id}_${suffix}`;
    let name = base;
    for (let i = 2; unionFlags.some((f) => f.name === name); i++) name = `${base}_${i}`;
    unionFlags.push({ name, branches });
    return [name];
  };
  const rowFlags = unify(
    "row",
    cohorts.map((r) => r.row_suppression_flags),
  );
  const columns: Record<string, ColumnType> = {};
  for (const name of names) {
    const cols = inputs.flatMap((r) => r.columns[name] ?? []);
    const flags = unify(
      name,
      cohorts.map((r) => r.columns[name]?.suppression_flags ?? []),
    );
    const merged = mergeUnionColumn(fail, name, cols, !!guardKey);
    columns[name] = { ...merged, ...protection(flags) };
  }
  const clocked = inputs.some((r) => r.clocked);
  const dedupeSensitivity =
    node.mode === "distinct" ? Object.values(columns).flatMap((c) => c.sensitivity) : [];
  const common: RelationBase = {
    columns,
    clocked,
    org_context: new Set(inputs.map((r) => r.org_context)).size === 1 ? first.org_context : null,
    org_columns: first.org_columns.filter((c) => inputs.every((r) => r.org_columns.includes(c))),
    sensitivity: union(...inputs.map((r) => r.sensitivity), dedupeSensitivity),
    unique_keys: [],
    sources: union(...inputs.map((r) => r.sources)),
  };
  const ks = inputs.map((r) => (r.layer === "entity" ? (r.k_guard?.k ?? 0) : r.k_anonymity));
  const k = Math.max(...ks);
  const keys = new Set(entities.map((r) => r.primary_key));
  const anonymous = cohorts.some((r) => r.from_anonymous);
  const type: RelationType =
    first.layer === "entity"
      ? {
          ...common,
          layer: "entity",
          row_entities: union(...entities.map((r) => r.row_entities)),
          primary_key: keys.size === 1 ? first.primary_key : undefined,
          ...(guardKey && { k_guard: { key: guardKey, k } }),
          withheld_pii: union(...entities.map((r) => r.withheld_pii)),
          drillable_base: false,
          ...(entities.some((r) => r.rls_cropped_org_filtered) && {
            rls_cropped_org_filtered: true,
          }),
        }
      : {
          ...common,
          ...cohortLayer(
            unionFlags.map((f) => f.name),
            rowFlags,
            k,
            anonymous,
          ),
        };
  const union_cross = inputs.map((r) => clocked && !r.clocked);
  return { node, input_types: inputs, union_cross, union_flags: unionFlags, type };
}

type EntityPatch = Partial<Omit<EntityRelation, "layer">>;
type CohortPatch = Partial<Omit<CohortRelation, "layer" | "drill_source">>;

function refineEntity(input: EntityRelation, patch: EntityPatch): EntityRelation {
  return { ...input, ...patch };
}

/** Row-reshaping operators end the cohort's drill lineage. */
function refineCohort(input: CohortRelation, patch: CohortPatch, keepDrill: boolean) {
  const { drill_source, ...rest } = input;
  const out: CohortRelation = { ...rest, ...patch };
  return keepDrill && drill_source ? { ...out, drill_source } : out;
}

/** Same layer with patched relation-level fields. */
function refine(input: RelationType, patch: Partial<RelationBase>, keepDrill: boolean) {
  return input.layer === "entity"
    ? refineEntity(input, patch)
    : refineCohort(input, patch, keepDrill);
}

function checkFilter(ctx: Ctx, node: FilterNode, input: RelationType): CheckedNode {
  const fail = at(ctx, node.id);
  const use = newUse();
  checkPredicate(ctx, fail, input, node.predicate, use);
  rejectCrossEntity(fail, input, use.refs, "筛选条件");
  const cross = use.clock && !input.clocked;
  const croppedFiltered =
    input.layer === "entity" &&
    (input.rls_cropped_org_filtered ||
      [...use.refs].some((r) => input.columns[r]?.rls_cropped_org));
  const patch = { clocked: input.clocked || cross, sensitivity: taint(input, use.refs) };
  const type =
    input.layer === "entity"
      ? refineEntity(input, {
          ...patch,
          ...(croppedFiltered && { rls_cropped_org_filtered: true }),
        })
      : refineCohort(input, patch, false);
  return { node, input_types: [input], cross_clock: cross, type };
}

function checkSelect(ctx: Ctx, node: SelectNode, input: RelationType): CheckedNode {
  const fail = at(ctx, node.id);
  const columns: Record<string, ColumnType> = {};
  const projectedAs = new Map<string, string[]>();
  for (const item of node.columns) {
    const target = item.as ?? item.column;
    if (item.column.startsWith("__")) {
      fail(
        "GRAPH_INVALID",
        `「${item.column}」为内核自动携带的内部列，无需在 select 中显式声明`,
        "请从 select.columns 中移除内部列，内核会自动保留观察时点与匿名保护标记",
      );
      continue;
    }
    const src = lookup(fail, input, item.column, true);
    if (src && columns[target]) fail("COLUMN_CONFLICT", `输出字段「${target}」重复`);
    if (!src || columns[target]) continue;
    projectedAs.set(item.column, [...(projectedAs.get(item.column) ?? []), target]);
    columns[target] = { ...src, title: item.title ?? src.title };
  }
  const to = (name: string | undefined) => (name ? projectedAs.get(name)?.[0] : undefined);
  // A coalesce support dependency must stay addressable, or the column cannot be summarized.
  remapDeps(Object.values(columns), to);
  // A stock whose period column is dropped can no longer be grouped per period.
  const survivingPeriods = new Set(
    Object.values(columns).flatMap((c) => (c.period_key ? [c.period_key] : [])),
  );
  for (const col of Object.values(columns))
    if (col.stock_period && col.stock_period !== DUPLICATED_PERIOD)
      col.stock_period = survivingPeriods.has(col.stock_period)
        ? col.stock_period
        : DUPLICATED_PERIOD;
  const keptOrg = input.org_columns.flatMap((c) => projectedAs.get(c) ?? []);
  const patch = {
    columns,
    sensitivity: taint(input, projectedAs.keys()),
    org_columns: keptOrg,
    org_context: keptOrg.length ? input.org_context : null,
    unique_keys: remapKeys(input.unique_keys, to),
  };
  if (input.layer === "entity") {
    const guard = input.k_guard;
    const key = to(guard?.key);
    if (guard && !key)
      fail(
        "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
        `聚合前的 select 不能丢弃匿名支持度主键「${guard.key}」`,
        `请保留「${guard.key}」直到 aggregate 之后再裁剪列`,
      );
    const k_guard = guard && key ? { key, k: guard.k } : undefined;
    const type = refineEntity(input, { ...patch, primary_key: to(input.primary_key), k_guard });
    return { node, input_types: [input], type };
  }
  const lineage = input.drill_source;
  const groups = Object.entries(lineage?.output_to_group ?? {}).map(([o, g]) => [to(o), g]);
  const drill =
    lineage && groups.every(([o]) => o !== undefined)
      ? { ...lineage, output_to_group: Object.fromEntries(groups) }
      : undefined;
  return { node, input_types: [input], type: { ...input, ...patch, drill_source: drill } };
}

function checkDerive(ctx: Ctx, node: DeriveNode, input: RelationType): CheckedNode {
  const fail = at(ctx, node.id);
  const columns = { ...input.columns };
  const use = newUse();
  const guarded = input.layer === "entity" && !!input.k_guard;
  const columnOf = (n: string) => input.columns[n] ?? internalColumn(input, n);
  for (const [name, def] of Object.entries(node.columns)) {
    if (input.columns[name]) fail("COLUMN_CONFLICT", `新字段「${name}」与已有字段重名`);
    const own = newUse();
    const t = checkExpr(ctx, fail, input, def.expr, own);
    use.clock ||= own.clock;
    for (const r of own.refs) use.refs.add(r);
    const src = [...own.refs].flatMap((r) => input.columns[r] ?? []);
    const inheritedDeps = src.map((c) => c.non_null_deps ?? []);
    const deps = guarded ? union(coalesceRefs(def.expr), ...inheritedDeps) : [];
    const conditional =
      guarded && (conditionalExpr(def.expr) || src.some((c) => c.conditional_derived));
    const crossEntity = input.layer === "entity" && src.some((c) => c.cross_entity_derived);
    const inferred = inferQuantity(def.expr, columnOf);
    const settled = settleQuantity(inferred, def.quantity);
    if (!settled) relabelViolation(fail, `新字段「${name}」`, inferred, def.quantity!);
    // A plain copy keeps the column's identity; any other value flow of a person key or a row
    // rank still singles out individuals.
    const copy = def.expr.kind === "col" ? columnOf(def.expr.name) : undefined;
    const flows = valueRefs(def.expr).flatMap((r) => columnOf(r) ?? []);
    const identifying = flows.some((c) => c.row_identifying || (c.identity?.person && c !== copy));
    columns[name] = {
      scalar: t === "null" ? "string" : t,
      title: def.title ?? name,
      ...additivity(settled ?? inferred),
      ...(copy?.period_key && { period_key: copy.period_key }),
      ...(copy?.org_grain_period && { org_grain_period: copy.org_grain_period }),
      ...(src.some((c) => c.rls_cropped_org) && { rls_cropped_org: true }),
      ...(src.some((c) => c.cropped_right_org) && { cropped_right_org: true }),
      ...(copy?.identity && { identity: copy.identity }),
      ...(identifying && { row_identifying: true }),
      ...(copy?.public_group_key && { public_group_key: true }),
      sensitivity: src.flatMap((c) => c.sensitivity),
      role: src.some((c) => c.role === "measure") ? "measure" : "dimension",
      ...protection(flagsOf(input.columns, own.refs)),
      ...(conditional && { conditional_derived: true }),
      ...(crossEntity && { cross_entity_derived: true }),
      ...(deps.length && { non_null_deps: deps }),
    };
  }
  const cross = use.clock && !input.clocked;
  const patch = { columns, clocked: input.clocked || cross, sensitivity: taint(input, use.refs) };
  return { node, input_types: [input], cross_clock: cross, type: refine(input, patch, true) };
}

function checkDedupe(ctx: Ctx, node: DedupeNode, input: RelationType): CheckedNode {
  const fail = at(ctx, node.id);
  for (const c of node.partition_by) lookup(fail, input, c, true);
  for (const o of node.order_by) lookup(fail, input, o.column, false);
  const refs = [...node.partition_by, ...node.order_by.map((o) => o.column)];
  rejectCrossEntity(fail, input, refs, "去重分区或排序");
  rejectCroppedOrg(fail, input, refs, "去重分区或排序");
  const columns: Record<string, ColumnType> = {};
  for (const [name, col] of Object.entries(input.columns)) {
    const { stock_period: period, ...rest } = col;
    const kept = dedupedPeriod(period, node.partition_by, input);
    columns[name] = kept === undefined ? rest : { ...rest, stock_period: kept };
  }
  const croppedFiltered =
    input.layer === "entity" &&
    (input.rls_cropped_org_filtered || refs.some((r) => input.columns[r]?.rls_cropped_org));
  const patch = {
    columns,
    sensitivity: taint(input, refs),
    unique_keys: uniqueKeys([...input.unique_keys, node.partition_by]),
  };
  const type =
    input.layer === "entity"
      ? refineEntity(input, {
          ...patch,
          ...(croppedFiltered && { rls_cropped_org_filtered: true }),
        })
      : refineCohort(input, patch, false);
  return { node, input_types: [input], type };
}

const RANKING_WINDOW = new Set(["row_number", "rank", "dense_rank"]);
const ORDERED_WINDOW = new Set([...RANKING_WINDOW, "lag", "lead"]);
const NUMERIC_WINDOW = new Set([...RANKING_WINDOW, "count", "sum", "avg"]);
/** Values of another row (or of the whole partition) copied onto each row. */
const COPYING_WINDOW = new Set(["lag", "lead", "first_value", "last_value", "min", "max"]);

/** Additivity of a window value over `src`; `undefined` marks a cross-period stock sum. */
function windowAdditivity(
  w: WindowNode["functions"][string],
  src: ColumnType | undefined,
  node: WindowNode,
  input: RelationType,
): Additivity | undefined {
  if (!src?.quantity || w.fn === "count" || RANKING_WINDOW.has(w.fn)) return {};
  if (src.quantity !== "stock" || w.fn === "lag" || w.fn === "lead")
    return { quantity: src.quantity, stock_period: src.stock_period };
  const period = src.stock_period;
  const summed = w.fn === "sum" || w.fn === "avg";
  if (summed && period !== undefined && !hasPeriod(node.partition_by, period, input.columns))
    return undefined;
  return { quantity: "stock", stock_period: replicatedPeriod(period, node.partition_by, input) };
}

function checkWindow(ctx: Ctx, node: WindowNode, input: RelationType): CheckedNode {
  const fail = at(ctx, node.id);
  for (const c of node.partition_by) lookup(fail, input, c, true);
  for (const o of node.order_by) lookup(fail, input, o.column, false);
  // Outside a per-entity partition a window copies other individuals' values onto each row.
  const guard = input.layer === "entity" ? input.k_guard : undefined;
  const subjectPartition =
    input.layer === "entity" &&
    node.partition_by.some(
      (c) =>
        c === guard?.key ||
        (input.columns[c]?.identity?.subject && (!input.primary_key || c === input.primary_key)),
    );
  const crossEntity = input.layer === "entity" && !subjectPartition;
  const axis = [...node.partition_by, ...node.order_by.map((o) => o.column)];
  const axisCross = axis.some((c) => input.columns[c]?.cross_entity_derived);
  const axisCroppedOrg = axis.some((c) => input.columns[c]?.rls_cropped_org);
  rejectCroppedOrg(fail, input, axis, "窗口分区或排序");
  const columns = { ...input.columns };
  const refs = new Set(axis);
  const axisFlags = flagsOf(input.columns, refs);
  for (const [name, w] of Object.entries(node.functions)) {
    if (columns[name]) fail("COLUMN_CONFLICT", `窗口字段「${name}」与已有字段重名`);
    if (ORDERED_WINDOW.has(w.fn) && !node.order_by.length)
      fail("GRAPH_INVALID", `窗口函数「${w.fn}」需要 order_by`, "补充排序字段");
    if (RANKING_WINDOW.has(w.fn) && w.column)
      fail(
        "GRAPH_INVALID",
        `排名函数「${w.fn}」不接受 column`,
        "移除 column，排名只由 order_by 决定",
      );
    else if (!w.column && !RANKING_WINDOW.has(w.fn) && w.fn !== "count")
      fail("GRAPH_INVALID", `窗口函数「${w.fn}」需要 column`, "补充 column");
    if (w.column) refs.add(w.column);
    const src = w.column ? lookup(fail, input, w.column, w.fn === "count") : undefined;
    const summed = w.fn === "sum" || w.fn === "avg";
    if (summed && src && src.scalar !== "number")
      fail("TYPE_MISMATCH", `窗口函数「${w.fn}」需要数值字段，「${w.column}」不是数值`);
    if (summed && src?.quantity === "rate")
      fail("ADDITIVITY_VIOLATION", `比率字段「${w.column}」不可直接求和或平均`);
    const inferred = windowAdditivity(w, src, node, input);
    if (!inferred)
      fail("ADDITIVITY_VIOLATION", `存量字段「${w.column}」在窗口内跨多个快照期累加会重复计数`);
    const settled = settleQuantity(inferred ?? {}, w.quantity);
    if (!settled) relabelViolation(fail, `窗口字段「${name}」`, inferred ?? {}, w.quantity!);
    const copies = COPYING_WINDOW.has(w.fn);
    const runningSequence =
      input.layer === "entity" &&
      (w.fn === "count" || w.fn === "sum") &&
      node.order_by.length > 0 &&
      w.frame !== "partition";
    const ranked = (RANKING_WINDOW.has(w.fn) && input.layer === "entity") || runningSequence;
    const identity = copies && src?.identity ? { ...src.identity, subject: false } : undefined;
    columns[name] = {
      scalar: NUMERIC_WINDOW.has(w.fn) ? "number" : (src?.scalar ?? "string"),
      title: w.title ?? name,
      ...additivity(settled ?? inferred ?? {}),
      ...((src?.rls_cropped_org || axisCroppedOrg) && { rls_cropped_org: true }),
      ...(src?.cropped_right_org && { cropped_right_org: true }),
      ...(identity && { identity }),
      ...((ranked || (copies && src?.row_identifying)) && { row_identifying: true }),
      sensitivity: src?.sensitivity ?? [],
      role: src?.role === "measure" ? "measure" : "dimension",
      ...protection(union(axisFlags, src?.suppression_flags ?? [])),
      ...(((!!guard && crossEntity) || src?.conditional_derived) && { conditional_derived: true }),
      ...((crossEntity || axisCross || src?.cross_entity_derived) && {
        cross_entity_derived: true,
      }),
      ...(src?.non_null_deps && { non_null_deps: src.non_null_deps }),
    };
  }
  const type = refine(input, { columns, sensitivity: taint(input, refs) }, false);
  return { node, input_types: [input], type };
}

function checkSortLimit(ctx: Ctx, node: SortLimitNode, input: RelationType): CheckedNode {
  const fail = at(ctx, node.id);
  const refs = node.order_by.map((o) => o.column);
  for (const c of refs) lookup(fail, input, c, false);
  rejectCrossEntity(fail, input, refs, "排序限制");
  rejectCroppedOrg(fail, input, refs, "排序限制");
  const croppedFiltered =
    input.layer === "entity" &&
    (input.rls_cropped_org_filtered || refs.some((r) => input.columns[r]?.rls_cropped_org));
  const patch = { sensitivity: taint(input, refs) };
  const type =
    input.layer === "entity"
      ? refineEntity(input, {
          ...patch,
          ...(croppedFiltered && { rls_cropped_org_filtered: true }),
        })
      : refineCohort(input, patch, true);
  return { node, input_types: [input], type };
}

/**
 * Host code is opaque: it runs only on cohort results, every output column carries all upstream
 * sensitivity, and its rows have no proven grain.
 */
function checkPlugin(ctx: Ctx, node: TransformPluginNode, input: RelationType) {
  const fail = at(ctx, node.id);
  if (ctx.plugin_ids && !ctx.plugin_ids.includes(node.plugin_id))
    fail("PLUGIN_NOT_REGISTERED", `插件「${node.plugin_id}」未在宿主注册`);
  if (input.layer === "entity") {
    fail(
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      "插件只能处理已聚合的群体结果，不能接收逐行明细",
      "请先 aggregate 到共享维度，再交给插件",
    );
    return undefined;
  }
  const upstream = union(
    input.sensitivity,
    ...Object.values(input.columns).map((c) => c.sensitivity),
  );
  const columns: Record<string, ColumnType> = {};
  for (const [name, spec] of Object.entries(node.output_schema)) {
    if (spec.pii && !ctx.viewer.capabilities.pii_drilldown)
      fail("PII_UNAUTHORIZED", `插件输出字段「${name}」声明为实名信息，当前查看者无实名下钻权限`);
    const inherited = input.columns[name];
    const col = columnFromSpec(ctx, spec, false);
    col.sensitivity = union(col.sensitivity, upstream);
    const measure = spec.quantity && spec.quantity !== "attribute";
    col.role = inherited?.role ?? (measure ? "measure" : "dimension");
    const flags = inherited ? (inherited.suppression_flags ?? []) : input.suppression_flags;
    columns[name] = { ...col, ...protection(flags) };
  }
  const patch = {
    columns,
    sensitivity: upstream,
    org_columns: input.org_columns.filter((c) => columns[c]),
    unique_keys: [],
  };
  return { node, input_types: [input], type: refineCohort(input, patch, false) };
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

function checkMeasure(
  ctx: Ctx,
  fail: Fail,
  input: RowScope,
  groupBy: string[],
  name: string,
  m: MeasureSpec,
  use: ExprUse,
): ScalarType {
  if (m.op === "safe_ratio") {
    const num = checkMeasure(ctx, fail, input, groupBy, name, m.numerator, use);
    const den = checkMeasure(ctx, fail, input, groupBy, name, m.denominator, use);
    if (num !== "number" || den !== "number")
      fail("TYPE_MISMATCH", `指标「${name}」的比率分子与分母必须是数值（当前为 ${num} / ${den}）`);
    return "number";
  }
  const own = newUse();
  const whereType = m.where && checkExpr(ctx, fail, input, m.where, own);
  if (whereType && whereType !== "boolean" && whereType !== "null")
    fail("TYPE_MISMATCH", `指标「${name}」的 where 必须是布尔条件`);
  const counting = m.op === "count" || m.op === "count_distinct";
  const col = m.column ? lookup(fail, input, m.column, counting) : undefined;
  const cols = leafColumns(m);
  for (const c of cols) own.refs.add(c);
  use.clock ||= own.clock;
  for (const r of own.refs) use.refs.add(r);
  rejectCrossEntity(fail, input, own.refs, `指标「${name}」`);
  rejectCroppedOrg(fail, input, own.refs, `指标「${name}」`);
  const other = m.op === "corr" ? lookup(fail, input, m.column_b, false) : undefined;
  if (other && other.scalar !== "number")
    fail(
      "TYPE_MISMATCH",
      `指标「${name}」需要数值字段，「${m.op === "corr" && m.column_b}」不是数值`,
    );
  const conditional = cols.filter((c) => input.columns[c]?.conditional_derived);
  if (input.k_guard && conditional.length)
    fail(
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      `含小样本匿名保护的数据不能对按条件挑选取值的派生列「${conditional.join("、")}」直接汇总`,
      CONDITIONAL_HINT,
    );
  if (col && ["sum", "avg", "quantile", "corr"].includes(m.op) && col.scalar !== "number")
    fail("TYPE_MISMATCH", `指标「${name}」需要数值字段，「${m.column}」不是数值`);
  if (col?.quantity === "rate" && (m.op === "sum" || m.op === "avg"))
    fail("ADDITIVITY_VIOLATION", `比率字段「${m.column}」不可直接求和或平均`);
  const period = col?.quantity === "stock" && m.op === "sum" ? col.stock_period : undefined;
  if (period === DUPLICATED_PERIOD)
    fail(
      "ADDITIVITY_VIOLATION",
      `存量字段「${m.column}」经关联扩行或合并后同一个体可能出现多次，直接求和会重复计数`,
      "请先按实体去重，或在扩行前完成存量汇总",
    );
  else if (period !== undefined && !hasPeriod(groupBy, period, input.columns))
    fail(
      "ADDITIVITY_VIOLATION",
      `存量字段「${m.column}」跨多个快照期直接求和会重复计数`,
      `请按对应时间列分组，或先按实体去重到单期`,
    );
  return m.op === "min" || m.op === "max" ? (col?.scalar ?? "number") : "number";
}

const UNIT_KEEPING = new Set(["sum", "min", "max", "avg", "quantile"]);

/** A stock summed per period stays a stock of that period, so a later cross-period sum fails. */
function measureColumn(
  fail: Fail,
  m: MeasureSpec,
  name: string,
  scalar: ScalarType,
  input: RowScope,
  groupBy: string[],
  use: ExprUse,
  flag: string | undefined,
): ColumnType {
  let quantity: Additivity = {};
  let valueCol: ColumnType | undefined;
  if (m.op === "safe_ratio") {
    const inferred: Additivity = { quantity: "rate" };
    const settled = settleQuantity(inferred, m.quantity);
    if (!settled) relabelViolation(fail, `指标「${name}」`, inferred, m.quantity!);
    quantity = settled ?? inferred;
  } else {
    valueCol = m.column && UNIT_KEEPING.has(m.op) ? input.columns[m.column] : undefined;
    const inferred: Additivity = { quantity: valueCol?.quantity };
    const settled = settleQuantity(inferred, m.quantity);
    if (!settled) relabelViolation(fail, `指标「${name}」`, inferred, m.quantity!);
    const kind = (settled ?? inferred).quantity;
    const period = kind === "stock" ? measurePeriod(valueCol, groupBy, input) : undefined;
    quantity = { quantity: kind, stock_period: period };
  }
  const refCols = [...use.refs].flatMap((r) => input.columns[r] ?? []);
  return {
    scalar,
    title: m.title ?? name,
    ...additivity(quantity),
    ...(refCols.some((c) => c.rls_cropped_org) && { rls_cropped_org: true }),
    ...(refCols.some((c) => c.cropped_right_org) && { cropped_right_org: true }),
    sensitivity: refCols.flatMap((c) => c.sensitivity),
    role: "measure",
    ...protection(flag ? [flag] : []),
  };
}

function checkAggregate(ctx: Ctx, node: AggregateNode, input: RelationType): CheckedNode {
  const fail = at(ctx, node.id);
  nonEmpty(fail, node.group_by, node.measures);
  const entity = input.layer === "entity" ? input : undefined;
  const cohort = input.layer === "cohort" ? input : undefined;
  const columns: Record<string, ColumnType> = {};
  const use = newUse(node.group_by);
  const groups = node.group_by.filter((g) => !isClock(g));
  const groupCols: [string, ColumnType][] = [];
  let entityGroup: string | undefined;
  for (const g of groups) {
    const col = lookup(fail, input, g, true);
    const id = col?.identity;
    const individual =
      col?.row_identifying || (id && (id.person || entity?.row_entities.includes(id.entity)));
    if (entity && individual) entityGroup ??= g;
    if (col) groupCols.push([g, col]);
  }
  const staysEntity = !!(entity && entityGroup);
  for (const [g, col] of groupCols) columns[g] = dimension(col, staysEntity);
  if (entityGroup && entity?.k_guard)
    fail("K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", `受保护明细不能按个体键「${entityGroup}」汇总`);
  const guard = entityGroup ? undefined : entity?.k_guard;
  if (guard) rejectCrossEntity(fail, input, groups, "分组字段");
  rejectCroppedOrg(fail, input, groups, "分组字段");
  // Masking a group's measures still publishes its key; non-public keys must not appear below k.
  const exposed = !!guard && groups.some((g) => !input.columns[g]?.public_group_key);
  const masked = !!cohort?.suppression_flags.length;
  const deps = (c: string) => input.columns[c]?.non_null_deps ?? [];
  const planner = suppressionPlanner(node.id, guard);
  for (const [name, m] of Object.entries(node.measures)) {
    if (columns[name]) fail("COLUMN_CONFLICT", `指标「${name}」与分组字段重名`);
    const own = newUse();
    const scalar = checkMeasure(ctx, fail, input, node.group_by, name, m, own);
    use.clock ||= own.clock;
    for (const r of own.refs) use.refs.add(r);
    const support = guard && measureGuard(m, guard, deps, false);
    for (const c of support ? missingGuardColumns(support, input.columns) : [])
      fail(
        "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
        `指标「${name}」的匿名支持度依赖字段「${c}」已不在上游结果中`,
        CONDITIONAL_HINT,
      );
    const residual = cohort && masked ? cohortMasking(cohort, m) : undefined;
    const conds = [support, residual?.condition].filter((c): c is SuppressionCondition => !!c);
    const flag = planner.allocate(conds, !!residual?.wholeRow);
    planner.measures[name] = { ...(flag && { flag }), exclude: residual?.exclude ?? [] };
    columns[name] = measureColumn(fail, m, name, scalar, input, node.group_by, own, flag);
  }
  const crossClock = use.clock && !input.clocked;
  const keptOrg = input.org_columns.filter((c) => node.group_by.includes(c));
  const flags = planner.flags.map((f) => f.name);
  const common: RelationBase = {
    columns,
    clocked: input.clocked || use.clock,
    org_context: keptOrg.length ? input.org_context : null,
    org_columns: keptOrg,
    sensitivity: taint(input, use.refs),
    unique_keys: uniqueKeys([groups]),
    sources: input.sources,
  };
  const drill: DrillLineage | undefined =
    entity?.drillable_base && !crossClock
      ? {
          pre_node_id: node.input,
          agg_node_id: node.id,
          output_to_group: Object.fromEntries(groups.map((g) => [g, g])),
          pre_clocked: input.clocked,
          ...(guard && { k_guard: guard }),
        }
      : undefined;
  const k = cohort ? cohort.k_anonymity : (guard?.k ?? 0);
  const rowFlags = flags.filter((f) => f === planner.rowFlag);
  const type: RelationType =
    entity && entityGroup
      ? {
          ...common,
          layer: "entity",
          row_entities: entity.row_entities,
          primary_key: entityGroup,
          withheld_pii: entity.withheld_pii,
          drillable_base: false,
          ...(entity.rls_cropped_org_filtered && { rls_cropped_org_filtered: true }),
        }
      : { ...common, ...cohortLayer(flags, rowFlags, k, !!cohort?.from_anonymous, drill) };
  const suppression =
    flags.length || masked || exposed
      ? {
          flags: planner.flags,
          measures: planner.measures,
          ...(exposed && guard && { min_support: guard }),
        }
      : undefined;
  return { node, input_types: [input], cross_clock: crossClock, suppression, type };
}

function outputColumns(rel: RelationType, vectorized: boolean): OutputColumn[] {
  const clock: OutputColumn = {
    key: CLOCK_LABEL,
    title: "观察时点",
    scalar: "string",
    role: "clock",
    suppressible: false,
  };
  const cols = Object.entries(rel.columns).map(([key, c]) => ({
    key,
    title: c.title,
    scalar: c.scalar,
    role: c.role,
    quantity: c.quantity,
    suppressible: !!c.suppression_flags?.length,
  }));
  return vectorized && rel.clocked ? [clock, ...cols] : cols;
}

function checkOutput(ctx: Ctx, out: CheckedNode) {
  const rel = out.type;
  const fail = at(ctx, out.node.id);
  rejectCroppedOrg(fail, rel, Object.keys(rel.columns), "输出结果");
  for (const [name, c] of Object.entries(rel.columns))
    if (c.identity?.class === "join_only_pseudonym")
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
    diags,
    defs,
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
        : anchor && marks[anchor];
    ctx.points = resolveClock(input.clock, mark || undefined);
  } catch (error) {
    if (!(error instanceof KernelError)) throw error;
    diags.push(...error.diagnostics);
  }
  if (diags.length) return failed();
  const types = new Map<string, RelationType | undefined>();
  const checked: CheckedNode[] = [];
  for (const { node, origin, alias_of } of linked) {
    const inputs = nodeInputs(node).map((id) => types.get(id));
    const aliased = alias_of ? types.get(alias_of) : undefined;
    const result: CheckedNode | undefined = alias_of
      ? aliased && { node, type: aliased, input_types: [aliased], alias_of }
      : node.op !== "call" && inputs.every((t) => t)
        ? (CHECKERS[node.op] as Checker<GraphNode>)(ctx, node, inputs as RelationType[])
        : undefined;
    types.set(node.id, result?.type);
    if (result) checked.push({ ...result, origin });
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
  if (output) checkOutput(ctx, output);
  if (diags.length || !output) return failed();
  const vectorized = ctx.points.length > 1;
  const sources = union(active.flatMap((c) => (c.scan ? [c.scan.source.id] : [])));
  const watermarks = sources.flatMap((s) => {
    const mark = input.manifest.watermarks[s];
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
      output_columns: outputColumns(output.type, vectorized),
      effective_watermarks: Object.fromEntries(watermarks),
    },
  };
}
