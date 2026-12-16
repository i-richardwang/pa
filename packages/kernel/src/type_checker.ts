import {
  anonymousKey,
  entityKey,
  isPersonIdentity,
  orgColumns,
  type Catalog,
  type PublicationManifest,
  type SourceSpec,
} from "./catalog.ts";
import {
  ARITHMETIC,
  dedupeDiagnostics,
  exprChildren,
  exprColumns,
  exprScalar,
  isDate,
  nodeInputs,
  sameFamily,
  validateUnit,
  type ExprType,
  type AggregateNode,
  type AnalysisUnit,
  type AttachSurvivalNode,
  type ColumnSpec,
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
import { anchorSource, isTimeParam, linkCalls, resolveParams, type CallOrigin } from "./linker.ts";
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
  eventColumns,
  evalTimeExpr,
  resolveClock,
  timeExprParams,
  watermarkDate,
  type ClockPoint,
  type ClockSpec,
  type HorizonGuard,
  type TimeBinding,
  type TimeExpr,
} from "./temporal.ts";
import {
  diagnostic,
  KernelError,
  type CohortRelation,
  type ColumnType,
  type DiagnosticCode,
  type DrillLineage,
  type EntityRelation,
  type KernelDiagnostic,
  type KGuard,
  type OutputColumn,
  type RelationType,
  type ScalarType,
  type ViewerContext,
} from "./types.ts";

export const CLOCK_POINT = "__clock_point";
export const CLOCK_LABEL = "__clock_label";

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

const HINT: Partial<Record<DiagnosticCode, string>> = {
  TYPE_MISMATCH: "请检查两侧字段或表达式的数据类型",
  COLUMN_CONFLICT: "请换一个字段名，或设置 right_prefix / as 区分",
  PII_UNAUTHORIZED: "请改用假名化键做关联或计数，或申请实名下钻权限",
  IDENTITY_LEAK_FORBIDDEN: "个人假名键仅可用于关联、去重分区与 count_distinct，请改为聚合后输出",
  ANONYMOUS_ENTITY_JOIN_FORBIDDEN: "请用 survey_summarize 汇总后再按部门等共享维度关联",
  STRICT_ANONYMOUS_FILTER_FORBIDDEN:
    "survey_summarize.where 仅允许安全切片维度的等值/枚举筛选与时间范围；作答换算与条件计数只能引用作答字段",
  STRICT_ANONYMOUS_GROUP_FORBIDDEN: "仅允许按 safe_slice_dimensions 中的维度和问卷时间分组",
  SURVIVAL_REQUIRES_SCOPED_ANCHOR: "请用 attach_survival 按实体键补充到已授权的明细队列上",
  ORG_ATTRIBUTION_AMBIGUOUS: "请在 join 上声明 org_attribution（left / right / explicit）",
  SENSITIVITY_UNAUTHORIZED: "请移除敏感字段，或申请对应敏感域授权",
  ADDITIVITY_VIOLATION: "存量请先按期去重或按期分组后再汇总；比率请用 safe_ratio 由分子分母重算",
  K_ANONYMITY_ROW_OUTPUT_FORBIDDEN: "请先 aggregate 到非个体维度；逐人记录只能通过受控下钻查看",
  PLUGIN_NOT_REGISTERED: "请先在执行器中注册该插件的纯函数实现",
};
const CONDITIONAL_HINT =
  "请改用 filter、group_by 或 aggregate 的 measure.where 表达条件汇总，以便内核精确校验子群基数";

type Fail = (code: DiagnosticCode, message: string, hint?: string) => void;

const union = <T>(...lists: T[][]): T[] => [...new Set(lists.flat())];
const isClock = (name: string) => name === CLOCK_LABEL || name === CLOCK_POINT;

function protection(flags: string[]): Pick<ColumnType, "suppression_flags"> {
  return flags.length ? { suppression_flags: flags } : {};
}

/** A grouping column on the far side of an aggregate: entity-side tracking does not cross it. */
function dimension(c: ColumnType): ColumnType {
  const { suppression_flags, conditional_derived: _, non_null_deps: __, ...plain } = c;
  return { ...plain, role: "dimension", ...protection(suppression_flags ?? []) };
}

/** A `case_when` branch selects values by a row condition. */
function conditionalExpr(e: Expr): boolean {
  const own = e.kind === "case_when" && e.branches.some((b) => exprColumns(b.when).length > 0);
  return own || exprChildren(e).some(conditionalExpr);
}

/** Columns whose nullness a `coalesce` anywhere in `e` can hide. */
function coalesceRefs(e: Expr): string[] {
  const own = e.kind === "coalesce" ? e.args.flatMap(exprColumns) : [];
  return union(own, ...exprChildren(e).map(coalesceRefs));
}

/** Remaps `non_null_deps` through a projection; an unaddressable dependency makes it conditional. */
function remapDeps(columns: ColumnType[], to: (n: string) => string | undefined) {
  for (const col of columns) {
    const deps = col.non_null_deps?.map(to);
    if (!deps) continue;
    if (deps.every((d): d is string => d !== undefined)) col.non_null_deps = deps;
    else col.conditional_derived = true;
  }
}

/** Columns an expression or measure resolves against; entity relations also explain withheld PII. */
interface Scope {
  columns: Record<string, ColumnType>;
  clocked: boolean;
  withheld_pii?: string[];
}

/** A relation-shaped scope that measures can be checked against. */
interface RowScope extends Scope {
  sensitivity: string[];
  multi_period: boolean;
  period_column?: string;
  k_guard?: KGuard;
}

interface Ctx extends CheckInput {
  diags: KernelDiagnostic[];
  defs: Map<string, ParamDef>;
  timeEnds: Record<string, string>;
  timeStarts: Record<string, string>;
  points: ClockPoint[];
}

function at(ctx: Ctx, nodeId: string): Fail {
  return (code, message, hint) => {
    ctx.diags.push(diagnostic(code, nodeId, message, hint ?? HINT[code] ?? "请按提示修正分析图"));
  };
}

function internalColumn(rel: Scope, name: string): ColumnType | undefined {
  if (!rel.clocked || !isClock(name)) return undefined;
  const [scalar, title] = name === CLOCK_LABEL ? ["string", "观察时点"] : ["date", "观察时点日期"];
  return { scalar: scalar as ScalarType, title, sensitivity: [], role: "dimension" };
}

function lookup(fail: Fail, rel: Scope, name: string, allowPseudonym: boolean) {
  const col = rel.columns[name] ?? internalColumn(rel, name);
  if (!col && rel.withheld_pii?.includes(name))
    fail("PII_UNAUTHORIZED", `字段「${name}」为实名信息，当前查看者无实名下钻权限`);
  else if (!col)
    fail(
      "REFERENCE_UNKNOWN",
      `字段「${name}」在上游结果中不存在`,
      `可用字段：${Object.keys(rel.columns).join("、")}`,
    );
  else if (!allowPseudonym && col.identity?.class === "join_only_pseudonym")
    fail("IDENTITY_LEAK_FORBIDDEN", `个人假名键「${name}」只能用于关联、去重与去重计数`);
  return col;
}

/** Checks a time expression; returns whether it is relative to the observation clock. */
function checkTime(ctx: Ctx, fail: Fail, t: TimeExpr, rel: Scope | undefined): boolean {
  const cls = classifyTimeExpr(t);
  if (cls === "event_rel" && !rel)
    fail(
      "TIME_BINDING_INVALID",
      "数据源读取的时间绑定只能使用观察时钟相对或绝对时间，不能引用记录自身事件时间",
      "将事件相对时间移到 derive / filter / join 的 time_eval 或 horizon_guard 中",
    );
  else if (cls === "event_rel")
    for (const c of eventColumns(t)) {
      const col = lookup(fail, rel!, c, false);
      if (col && !isDate(col.scalar)) fail("TYPE_MISMATCH", `事件时间列「${c}」不是日期类型`);
    }
  for (const p of timeExprParams(t)) {
    const def = ctx.defs.get(p);
    if (!def) fail("REFERENCE_UNKNOWN", `时间参数「${p}」未声明`, "在 params 中声明该参数");
    else if (!isTimeParam(def))
      fail("PARAM_INVALID", `参数「${p}」不是时间类型`, "时间参数须为 date / month / year");
  }
  return cls === "clock_rel";
}

/** Checks a source read binding; returns whether it is clock-relative. */
function checkBinding(ctx: Ctx, fail: Fail, b: TimeBinding): boolean {
  const times = b.mode === "all_history" ? [] : b.mode === "during" ? [b.from, b.to] : [b.point];
  return times.map((t) => checkTime(ctx, fail, t, undefined)).includes(true);
}

interface ExprUse {
  clock: boolean;
  refs: Set<string>;
}

const newUse = (refs: string[] = []): ExprUse => ({ clock: false, refs: new Set(refs) });

function checkExpr(
  ctx: Ctx,
  fail: Fail,
  rel: Scope,
  e: Expr,
  use: ExprUse,
  allowPseudonym = false,
): ExprType {
  if (e.kind === "col") {
    use.refs.add(e.name);
    lookup(fail, rel, e.name, allowPseudonym);
  } else if (e.kind === "param" && !ctx.defs.has(e.name))
    fail("REFERENCE_UNKNOWN", `参数「${e.name}」未声明`, "在 params 中声明该参数");
  else if (e.kind === "time_eval") {
    for (const c of eventColumns(e.time)) use.refs.add(c);
    use.clock = checkTime(ctx, fail, e.time, rel) || use.clock;
  }
  const nullCheck = e.kind === "unary" && e.op !== "not" && e.arg.kind === "col";
  const kids = exprChildren(e).map((c) => checkExpr(ctx, fail, rel, c, use, nullCheck));
  const want = (types: ExprType[], ok: (t: ExprType) => boolean, message: string) => {
    if (!types.every((t) => t === "null" || ok(t))) fail("TYPE_MISMATCH", message);
  };
  const [first, second] = [kids[0]!, kids[1]!];
  if (e.kind === "binary" && ARITHMETIC.has(e.op))
    want(kids, (t) => t === "number", `算术运算「${e.op}」的两侧必须是数值`);
  else if (e.kind === "binary" && (e.op === "and" || e.op === "or"))
    want(kids, (t) => t === "boolean", `逻辑运算「${e.op}」的两侧必须是布尔条件`);
  else if (e.kind === "binary")
    want([second], (t) => sameFamily(first, t), `比较运算两侧类型不一致（${first} 与 ${second}）`);
  else if (e.kind === "unary" && e.op === "not")
    want(kids, (t) => t === "boolean", "「非」运算的参数必须是布尔条件");
  else if (e.kind === "in_set")
    want(kids.slice(1), (t) => sameFamily(first, t), "集合成员类型与字段类型不一致");
  else if (e.kind === "case_when") {
    const whens = kids.filter((_, i) => i % 2 === 0 && i < e.branches.length * 2);
    want(whens, (t) => t === "boolean", "case_when 条件必须是布尔表达式");
  } else if (e.kind === "date_diff" || e.kind === "date_trunc" || e.kind === "extract")
    want(kids, (t) => isDate(t) || t === "string", `${e.kind} 的参数必须是日期`);
  const scalarOf = (n: string) => (rel.columns[n] ?? internalColumn(rel, n))?.scalar;
  return exprScalar(e, scalarOf, ctx.defs);
}

function checkPredicate(ctx: Ctx, fail: Fail, rel: Scope, e: Expr, use: ExprUse) {
  const t = checkExpr(ctx, fail, rel, e, use);
  if (t !== "boolean" && t !== "null") fail("TYPE_MISMATCH", "筛选条件必须是布尔表达式");
}

function taint(rel: RowScope, refs: Iterable<string>): string[] {
  const read = [...refs].flatMap((r) => rel.columns[r]?.sensitivity ?? []);
  return union(rel.sensitivity, read);
}

function bindingSpansPeriods(ctx: Ctx, source: SourceSpec, binding: TimeBinding): boolean {
  if (binding.mode !== "during") return binding.mode === "all_history";
  const len = source.time_grain === "month" ? 7 : source.time_grain === "year" ? 4 : 10;
  try {
    return ctx.points.some((p) => {
      const at = { clock: p.date, params: ctx.timeEnds, paramStarts: ctx.timeStarts };
      const from = evalTimeExpr(binding.from, at, "start");
      return from.slice(0, len) !== evalTimeExpr(binding.to, at, "end").slice(0, len);
    });
  } catch {
    return true;
  }
}

function columnFromSpec(ctx: Ctx, spec: ColumnSpec): ColumnType {
  const id = spec.identity?.class === "entity_key" ? spec.identity : undefined;
  const person = isPersonIdentity(id);
  const pseudonym = person && !ctx.viewer.capabilities.pii_drilldown;
  const cls = pseudonym ? "join_only_pseudonym" : "entity_key";
  return {
    scalar: spec.scalar,
    title: spec.title,
    quantity: spec.quantity,
    ...(id && { identity: { entity: id.entity, class: cls, person } }),
    sensitivity: spec.sensitivity ?? [],
    role: "dimension",
  };
}

function rlsFor(viewer: ViewerContext, source: SourceSpec): RlsPlan {
  if (!source.org_scope) return { kind: "none" };
  if (viewer.authorized_orgs.includes("*")) return { kind: "all" };
  const paths = source.org_scope.dept_path_column ? (viewer.authorized_dept_paths ?? []) : [];
  return { kind: "scoped", orgs: viewer.authorized_orgs, dept_paths: paths };
}

function findSource(ctx: Ctx, fail: Fail, id: string): SourceSpec | undefined {
  const source = ctx.catalog.sources[id];
  if (!source)
    fail(
      "REFERENCE_UNKNOWN",
      `数据源「${id}」不在目录中`,
      `可用数据源：${Object.keys(ctx.catalog.sources).join("、")}`,
    );
  return source;
}

/** Scan-boundary governance: PII is withheld and person keys become session pseudonyms. */
function readSource(ctx: Ctx, source: SourceSpec, clocked: boolean) {
  const columns: Record<string, ColumnType> = {};
  const withheld: string[] = [];
  for (const [name, spec] of Object.entries(source.columns))
    if (spec.pii && !ctx.viewer.capabilities.pii_drilldown) withheld.push(name);
    else columns[name] = columnFromSpec(ctx, spec);
  const projected = Object.entries(columns).map(([name, c]) => ({
    name,
    pseudonym: c.identity?.class === "join_only_pseudonym",
  }));
  const rls = rlsFor(ctx.viewer, source);
  const plan: ScanPlan = { source, projected, rls, clock_relative: clocked };
  return { columns, withheld, plan };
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
  const { columns, withheld, plan } = readSource(ctx, source, clocked);
  const stock = source.role === "entity_state" || source.role === "org_aggregate";
  const base = {
    columns,
    clocked,
    org_context: node.alias_org_context ?? source.org_scope!.context_label,
    org_columns: orgColumns(source.org_scope),
    sensitivity: source.sensitivity ?? [],
    period_column: stock ? source.time_column : undefined,
    multi_period: stock && bindingSpansPeriods(ctx, source, node.time),
    sources: [source.id],
  };
  const key = entityKey(source);
  const k = source.k_anonymity ?? 0;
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

function measureTree(m: MeasureSpec | undefined): MeasureSpec[] {
  return m ? [m, ...measureTree(m.numerator), ...measureTree(m.denominator)] : [];
}

function checkSurveySummarize(ctx: Ctx, node: SurveySummarizeNode): CheckedNode | undefined {
  const fail = at(ctx, node.id);
  const source = findSource(ctx, fail, node.source);
  if (source && source.privacy_tier !== "strict_anonymous")
    fail("GRAPH_INVALID", `「${source.title}」不是强匿名问卷`, "请改用 scan 读取");
  if (source?.privacy_tier !== "strict_anonymous") return undefined;
  const bindingClock = checkBinding(ctx, fail, node.time);
  const { columns, withheld, plan } = readSource(ctx, source, bindingClock);
  const key = anonymousKey(source)!;
  const slices = new Set(source.safe_slice_dimensions);
  const orgCols = orgColumns(source.org_scope);
  const answers = new Set(
    Object.keys(columns).filter((n) => {
      const c = source.columns[n]!;
      const structural = n === source.time_column || slices.has(n) || orgCols.includes(n);
      return !!c.quantity && !c.identity && !structural;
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
    sensitivity: source.sensitivity ?? [],
    multi_period: false,
  };
  const rows: RowScope = { ...baseRows, columns };
  const use = newUse(node.group_by);
  for (const [name, def] of Object.entries(node.answer_derive ?? {})) {
    if (rows.columns[name]) fail("COLUMN_CONFLICT", `作答换算「${name}」与已有字段重名`);
    const own = newUse();
    const t = checkExpr(ctx, fail, baseRows, def.expr, own);
    use.clock ||= own.clock;
    answersOnly(`作答换算「${name}」`, own.refs);
    rows.columns[name] = {
      scalar: t === "null" ? "string" : t,
      title: def.title ?? name,
      quantity: def.quantity,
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
        (c) => c === source.time_column,
      )
    )
      fail(
        "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
        "强匿名问卷只允许安全切片维度的等值/枚举筛选（可用「且」组合）与时间范围筛选；禁止「非」「不等于」、非安全字段或跨字段「或」",
      );
  }
  const out: Record<string, ColumnType> = {};
  for (const g of node.group_by.filter((g) => !isClock(g))) {
    const col = lookup(fail, rows, g, false);
    if (col && !slices.has(g) && g !== source.time_column)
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
    for (const part of measureTree(m)) {
      answersOnly(`指标「${name}」的条件`, part.where ? exprColumns(part.where) : []);
      const cols = [part.column, part.column_b].filter((c): c is string => !!c);
      answersOnly(`指标「${name}」`, countsKey(part, key) ? [] : cols);
    }
    const flag = guard && planner.allocate([measureGuard(m, guard, () => [], true)], false);
    planner.measures[name] = { ...(flag && { flag }), exclude: [] };
    out[name] = measureColumn(m, name, scalar, rows, own, flag);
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
      multi_period: false,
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
  L: Scope,
  g: HorizonGuard | undefined,
  sources: string[],
  columns: Record<string, ColumnType>,
): JoinPlan["horizon"] {
  if (!g) return undefined;
  const anchor = lookup(fail, L, g.anchor_col, false);
  if (anchor && !isDate(anchor.scalar))
    fail("TIME_BINDING_INVALID", `观测期锚点「${g.anchor_col}」不是日期列`, "请选择事件日期列");
  const marks = sources.flatMap((s) => ctx.manifest.watermarks[s] ?? []).map(watermarkDate);
  const flag = g.policy === "flag_immature" ? (g.flag_column ?? "__is_mature") : undefined;
  if (flag && columns[flag]) fail("COLUMN_CONFLICT", `成熟度标记列「${flag}」与已有字段重名`);
  else if (flag)
    columns[flag] = {
      scalar: "boolean",
      title: "观测期已成熟",
      sensitivity: [],
      role: "dimension",
    };
  return { watermark: marks.toSorted()[0], flag };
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
  const clocked = checkBinding(ctx, fail, node.time);
  const { columns, plan } = readSource(ctx, source, clocked);
  const R: Scope = { columns, clocked };
  const extra = node.extra_on ?? [];
  checkKeys(fail, L, R, extra);
  const on = [{ left: node.entity_col, right: entityKey(source)! }, ...extra];
  const merged = mergeRight(fail, L, R, on, node.right_prefix);
  const horizon = checkHorizon(ctx, fail, L, node.horizon_guard, [source.id], merged.columns);
  const crossLeft = !L.clocked && (clocked || !!horizon);
  const join: JoinPlan = {
    cross_left: crossLeft,
    align_clock: clocked,
    right_columns: merged.right_columns,
    right_flags: [],
    horizon,
  };
  const sources = union(L.sources, [source.id]);
  const hasStock = Object.values(L.columns).some((c) => c.quantity === "stock");
  const multiPeriod =
    L.multi_period ||
    (hasStock &&
      bindingSpansPeriods(ctx, source, node.time) &&
      !extra.some((e) => e.right === source.time_column));
  const type = {
    ...L,
    columns: merged.columns,
    clocked: L.clocked || crossLeft,
    multi_period: multiPeriod,
    sources,
  };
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
  const keys = (side: "left" | "right") => node.on.map((p) => p[side]);
  const rightPeriod = semiLike || !R.period_column ? undefined : renamed(R.period_column);
  const common = {
    columns,
    clocked: L.clocked || R.clocked || !!horizon,
    org_context: orgContext,
    org_columns: orgCols,
    sensitivity: union(taint(L, keys("left")), taint(R, keys("right"))),
    period_column: L.period_column ?? rightPeriod,
    multi_period: L.multi_period || (!semiLike && R.multi_period),
    sources: union(L.sources, R.sources),
  };
  let type: RelationType;
  if (L.layer === "entity" && R.layer === "entity") {
    const guard = joinGuard(fail, node, L, R);
    type = {
      ...common,
      layer: "entity",
      row_entities: union(L.row_entities, semiLike ? [] : R.row_entities),
      primary_key: L.primary_key,
      ...(guard && { k_guard: guard }),
      withheld_pii: union(L.withheld_pii, semiLike ? [] : R.withheld_pii),
      drillable_base: L.drillable_base,
    };
  } else {
    const [l, r] = [L, R] as [CohortRelation, CohortRelation];
    const rows = node.join_type === "inner" ? r.row_suppression_flags.map(flagTo) : [];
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
      }
    : personal;
  const quantity =
    (["rate", "stock"] as const).find((q) => cols.some((c) => c.quantity === q)) ?? first.quantity;
  const deps = union(...cols.map((c) => c.non_null_deps ?? []));
  // Under k-anonymity, branches may fill one column per entity from different derivations.
  const conditional = cols.some((c) => c.conditional_derived) || (guarded && !identity);
  const merged: ColumnType = {
    scalar: first.scalar,
    title: first.title,
    ...(quantity && { quantity }),
    ...(identity && { identity }),
    sensitivity: union(...cols.map((c) => c.sensitivity)),
    role: cols.some((c) => c.role === "measure") ? "measure" : "dimension",
    ...(conditional && { conditional_derived: true }),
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
    columns[name] = { ...mergeUnionColumn(fail, name, cols, !!guardKey), ...protection(flags) };
  }
  const clocked = inputs.some((r) => r.clocked);
  const periods = inputs.filter((r) => r.period_column).length;
  const common = {
    columns,
    clocked,
    org_context: new Set(inputs.map((r) => r.org_context)).size === 1 ? first.org_context : null,
    org_columns: first.org_columns.filter((c) => inputs.every((r) => r.org_columns.includes(c))),
    sensitivity: union(...inputs.map((r) => r.sensitivity)),
    period_column: first.period_column,
    multi_period: inputs.some((r) => r.multi_period) || periods > 1,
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

/** Same layer with patched fields; row-reshaping operators end the cohort's drill lineage. */
function refine(input: RelationType, patch: Partial<RelationType>, keepDrill: boolean) {
  const drill = input.layer === "cohort" && keepDrill ? input.drill_source : undefined;
  const lineage = input.layer === "cohort" ? { drill_source: drill } : {};
  return { ...input, ...patch, ...lineage } as RelationType;
}

function checkFilter(ctx: Ctx, node: FilterNode, input: RelationType): CheckedNode {
  const use = newUse();
  checkPredicate(ctx, at(ctx, node.id), input, node.predicate, use);
  const cross = use.clock && !input.clocked;
  const patch = { clocked: input.clocked || cross, sensitivity: taint(input, use.refs) };
  return { node, input_types: [input], cross_clock: cross, type: refine(input, patch, false) };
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
  const keptOrg = input.org_columns.flatMap((c) => projectedAs.get(c) ?? []);
  const patch = {
    columns,
    sensitivity: taint(input, projectedAs.keys()),
    org_columns: keptOrg,
    org_context: keptOrg.length ? input.org_context : null,
    period_column: to(input.period_column),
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
    const type = { ...input, ...patch, primary_key: to(input.primary_key), k_guard };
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
    columns[name] = {
      scalar: t === "null" ? "string" : t,
      title: def.title ?? name,
      quantity: def.quantity,
      sensitivity: src.flatMap((c) => c.sensitivity),
      role: src.some((c) => c.role === "measure") ? "measure" : "dimension",
      ...protection(flagsOf(input.columns, own.refs)),
      ...(conditional && { conditional_derived: true }),
      ...(deps.length && { non_null_deps: deps }),
    };
  }
  const cross = use.clock && !input.clocked;
  const patch = { columns, clocked: input.clocked || cross, sensitivity: taint(input, use.refs) };
  return { node, input_types: [input], cross_clock: cross, type: refine(input, patch, true) };
}

function checkDedupe(ctx: Ctx, node: DedupeNode, input: RelationType): CheckedNode {
  const fail = at(ctx, node.id);
  const keys = node.partition_by.map((c) => lookup(fail, input, c, true));
  for (const o of node.order_by) lookup(fail, input, o.column, false);
  const refs = [...node.partition_by, ...node.order_by.map((o) => o.column)];
  const perEntity = keys.some((k) => !!k?.identity);
  const patch = { multi_period: input.multi_period && !perEntity, sensitivity: taint(input, refs) };
  return { node, input_types: [input], type: refine(input, patch, false) };
}

const ORDERED_WINDOW = new Set(["row_number", "rank", "dense_rank", "lag", "lead"]);
const COLUMNLESS_WINDOW = new Set(["row_number", "rank", "dense_rank", "count"]);

function checkWindow(ctx: Ctx, node: WindowNode, input: RelationType): CheckedNode {
  const fail = at(ctx, node.id);
  for (const c of node.partition_by) lookup(fail, input, c, true);
  for (const o of node.order_by) lookup(fail, input, o.column, false);
  // Outside a per-entity partition a window copies other individuals' values onto each row.
  const guard = input.layer === "entity" ? input.k_guard : undefined;
  const crossEntity = !!guard && !node.partition_by.includes(guard.key);
  const columns = { ...input.columns };
  const refs = new Set([...node.partition_by, ...node.order_by.map((o) => o.column)]);
  const axisFlags = flagsOf(input.columns, refs);
  for (const [name, w] of Object.entries(node.functions)) {
    if (columns[name]) fail("COLUMN_CONFLICT", `窗口字段「${name}」与已有字段重名`);
    if (ORDERED_WINDOW.has(w.fn) && !node.order_by.length)
      fail("GRAPH_INVALID", `窗口函数「${w.fn}」需要 order_by`, "补充排序字段");
    if (!w.column && !COLUMNLESS_WINDOW.has(w.fn))
      fail("GRAPH_INVALID", `窗口函数「${w.fn}」需要 column`, "补充 column");
    if (w.column) refs.add(w.column);
    const src = w.column ? lookup(fail, input, w.column, w.fn === "count") : undefined;
    if (src?.quantity === "rate" && (w.fn === "sum" || w.fn === "avg"))
      fail("ADDITIVITY_VIOLATION", `比率字段「${w.column}」不可直接求和或平均`);
    const numeric = COLUMNLESS_WINDOW.has(w.fn) || w.fn === "sum" || w.fn === "avg";
    columns[name] = {
      scalar: numeric ? "number" : (src?.scalar ?? "string"),
      title: w.title ?? name,
      quantity: w.quantity ?? (numeric ? undefined : src?.quantity),
      sensitivity: src?.sensitivity ?? [],
      role: src?.role === "measure" ? "measure" : "dimension",
      ...protection(union(axisFlags, src?.suppression_flags ?? [])),
      ...((crossEntity || src?.conditional_derived) && { conditional_derived: true }),
      ...(src?.non_null_deps && { non_null_deps: src.non_null_deps }),
    };
  }
  const type = refine(input, { columns, sensitivity: taint(input, refs) }, false);
  return { node, input_types: [input], type };
}

function checkSortLimit(ctx: Ctx, node: SortLimitNode, input: RelationType): CheckedNode {
  const refs = node.order_by.map((o) => o.column);
  for (const c of refs) lookup(at(ctx, node.id), input, c, false);
  const type = refine(input, { sensitivity: taint(input, refs) }, true);
  return { node, input_types: [input], type };
}

function checkPlugin(ctx: Ctx, node: TransformPluginNode, input: RelationType): CheckedNode {
  const fail = at(ctx, node.id);
  if (ctx.plugin_ids && !ctx.plugin_ids.includes(node.plugin_id))
    fail("PLUGIN_NOT_REGISTERED", `插件「${node.plugin_id}」未在宿主注册`);
  // Host code may select values by any condition, so its row-level outputs count as conditional.
  const guard = input.layer === "entity" ? input.k_guard : undefined;
  const columns: Record<string, ColumnType> = {};
  for (const [name, spec] of Object.entries(node.output_schema)) {
    if (spec.pii && !ctx.viewer.capabilities.pii_drilldown)
      fail("PII_UNAUTHORIZED", `插件输出字段「${name}」声明为实名信息，当前查看者无实名下钻权限`);
    const inherited = input.columns[name];
    const col = columnFromSpec(ctx, spec);
    col.sensitivity = union(col.sensitivity, inherited?.sensitivity ?? []);
    const measure = spec.quantity && spec.quantity !== "attribute";
    col.role = inherited?.role ?? (measure ? "measure" : "dimension");
    if (input.layer === "cohort")
      col.suppression_flags = inherited ? inherited.suppression_flags : input.suppression_flags;
    if (!col.suppression_flags?.length) delete col.suppression_flags;
    if (guard && !col.identity) col.conditional_derived = true;
    columns[name] = col;
  }
  if (guard && !columns[guard.key])
    fail(
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      `插件输出必须保留匿名支持度主键「${guard.key}」`,
      `请在 output_schema 中保留「${guard.key}」，或先 aggregate 再交给插件`,
    );
  const kept = (name: string | undefined) => (name && columns[name] ? name : undefined);
  const patch = {
    columns,
    sensitivity: union(input.sensitivity, ...Object.values(columns).map((c) => c.sensitivity)),
    org_columns: input.org_columns.filter((c) => columns[c]),
    period_column: kept(input.period_column),
    ...(input.layer === "entity" && {
      primary_key: kept(input.primary_key),
      drillable_base: false,
    }),
  };
  return { node, input_types: [input], type: refine(input, patch, false) };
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
  const whereType = m.where && checkExpr(ctx, fail, input, m.where, use);
  if (whereType && whereType !== "boolean" && whereType !== "null")
    fail("TYPE_MISMATCH", `指标「${name}」的 where 必须是布尔条件`);
  if (m.op === "safe_ratio") {
    if (!m.numerator || !m.denominator)
      fail(
        "GRAPH_INVALID",
        `指标「${name}」的 safe_ratio 缺少分子或分母`,
        "补充 numerator 与 denominator",
      );
    for (const part of [m.numerator, m.denominator])
      if (part) checkMeasure(ctx, fail, input, groupBy, name, part, use);
    return "number";
  }
  if (m.op !== "count" && !m.column) {
    fail("GRAPH_INVALID", `指标「${name}」（${m.op}）缺少 column`, "补充 column");
    return "number";
  }
  const counting = m.op === "count" || m.op === "count_distinct";
  const col = m.column ? lookup(fail, input, m.column, counting) : undefined;
  for (const c of [m.column, m.column_b]) if (c) use.refs.add(c);
  if (m.op === "corr" && !m.column_b)
    fail("GRAPH_INVALID", `指标「${name}」（corr）缺少 column_b`, "补充 column_b");
  else if (m.op === "corr") lookup(fail, input, m.column_b!, false);
  if (m.op === "quantile" && m.quantile === undefined)
    fail("GRAPH_INVALID", `指标「${name}」缺少 quantile 分位点`, "设置 0~1 之间的 quantile");
  const conditional = [m.column, m.column_b].filter(
    (c) => c && input.columns[c]?.conditional_derived,
  );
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
  const perPeriod = !!input.period_column && groupBy.includes(input.period_column);
  if (col?.quantity === "stock" && m.op === "sum" && input.multi_period && !perPeriod)
    fail("ADDITIVITY_VIOLATION", `存量字段「${m.column}」跨多个快照期直接求和会重复计数`);
  return m.op === "min" || m.op === "max" ? (col?.scalar ?? "number") : "number";
}

function measureColumn(
  m: MeasureSpec,
  name: string,
  scalar: ScalarType,
  input: Scope,
  use: ExprUse,
  flag: string | undefined,
): ColumnType {
  const keepsUnit = m.column && ["sum", "min", "max", "avg", "quantile"].includes(m.op);
  const unit = keepsUnit ? input.columns[m.column!]?.quantity : undefined;
  return {
    scalar,
    title: m.title ?? name,
    quantity: m.quantity ?? (m.op === "safe_ratio" ? "rate" : unit),
    sensitivity: [...use.refs].flatMap((r) => input.columns[r]?.sensitivity ?? []),
    role: "measure",
    ...protection(flag ? [flag] : []),
  };
}

function checkAggregate(ctx: Ctx, node: AggregateNode, input: RelationType): CheckedNode {
  const fail = at(ctx, node.id);
  const entity = input.layer === "entity" ? input : undefined;
  const cohort = input.layer === "cohort" ? input : undefined;
  const columns: Record<string, ColumnType> = {};
  const use = newUse(node.group_by);
  const groups = node.group_by.filter((g) => !isClock(g));
  let entityGroup: string | undefined;
  for (const g of groups) {
    const col = lookup(fail, input, g, true);
    const id = col?.identity;
    if (entity && id && (id.person || entity.row_entities.includes(id.entity))) entityGroup ??= g;
    if (col) columns[g] = dimension(col);
  }
  if (entityGroup && entity?.k_guard)
    fail("K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", `受保护明细不能按个体键「${entityGroup}」汇总`);
  const guard = entityGroup ? undefined : entity?.k_guard;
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
    columns[name] = measureColumn(m, name, scalar, input, own, flag);
  }
  const crossClock = use.clock && !input.clocked;
  const keptOrg = input.org_columns.filter((c) => node.group_by.includes(c));
  const byPeriod = !!input.period_column && node.group_by.includes(input.period_column);
  const flags = planner.flags.map((f) => f.name);
  const common = {
    columns,
    clocked: input.clocked || use.clock,
    org_context: keptOrg.length ? input.org_context : null,
    org_columns: keptOrg,
    sensitivity: taint(input, use.refs),
    period_column: byPeriod ? input.period_column : undefined,
    multi_period: byPeriod && input.multi_period,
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
        }
      : { ...common, ...cohortLayer(flags, rowFlags, k, !!cohort?.from_anonymous, drill) };
  const suppression =
    flags.length || masked ? { flags: planner.flags, measures: planner.measures } : undefined;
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
  try {
    ctx.points = resolveClock(input.clock, anchor ? input.manifest.watermarks[anchor] : undefined);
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
  const output = checked.find((c) => c.node.id === unit.output);
  if (output) checkOutput(ctx, output);
  if (diags.length || !output) return failed();
  const vectorized = ctx.points.length > 1;
  const sources = union(checked.flatMap((c) => (c.scan ? [c.scan.source.id] : [])));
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
      nodes: checked,
      output,
      clock: { spec: input.clock, points: ctx.points, vectorized, anchor_source: anchor },
      params: params.values,
      param_defs: unit.params,
      output_columns: outputColumns(output.type, vectorized),
      effective_watermarks: Object.fromEntries(watermarks),
    },
  };
}
