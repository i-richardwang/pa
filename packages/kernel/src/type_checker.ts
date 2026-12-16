import {
  isPersonIdentity,
  orgColumns,
  supportKey,
  type Catalog,
  type PublicationManifest,
  type SourceSpec,
} from "./catalog.ts";
import {
  dedupeDiagnostics,
  exprColumns,
  instantiateCall,
  primaryInput,
  topoSort,
  validateUnit,
  type AggregateNode,
  type AnalysisUnit,
  type CallNode,
  type ColumnSpec,
  type DedupeNode,
  type DeriveNode,
  type Expr,
  type FilterNode,
  type GraphNode,
  type JoinNode,
  type MeasureSpec,
  type OrderSpec,
  type ParamDef,
  type ScanNode,
  type SelectNode,
  type SortLimitNode,
  type TransformPluginNode,
  type UnionNode,
  type UnitResolver,
  type WindowNode,
} from "./ir.ts";
import {
  classifyTimeExpr,
  eventColumns,
  evalTimeExpr,
  paramValueToDate,
  resolveClock,
  timeExprParams,
  watermarkDate,
  type ClockPoint,
  type ClockSpec,
  type TimeBinding,
  type TimeExpr,
} from "./temporal.ts";
import {
  diagnostic,
  KernelError,
  type ColumnType,
  type DiagnosticCode,
  type KernelDiagnostic,
  type OutputColumn,
  type ScalarType,
  type ViewerContext,
} from "./types.ts";

export const CLOCK_POINT = "__clock_point";
export const CLOCK_LABEL = "__clock_label";
export const SUPPORT_COUNT = "__support_count";

export interface RelationType {
  columns: Record<string, ColumnType>;
  clocked: boolean;
  has_support: boolean;
  org_scoped: boolean;
  org_context: string | null;
  org_columns: string[];
  strict_anonymous: boolean;
  sensitivity: string[];
  k_anonymity: number;
  support_key?: string;
  withheld_pii: string[];
  survival_unanchored: boolean;
  /** Time column of a stock-carrying source still present in the relation. */
  period_column?: string;
  /** Rows span more than one period of `period_column` without per-entity deduplication. */
  multi_period: boolean;
  sources: string[];
}

export type RlsPlan =
  | { kind: "all" }
  | { kind: "none" }
  | { kind: "scoped"; orgs: string[]; dept_paths: string[] };

export interface ScanPlan {
  source: SourceSpec;
  projected: { name: string; pseudonym: boolean }[];
  rls: RlsPlan;
  clock_relative: boolean;
}

export interface JoinPlan {
  cross_left: boolean;
  align_clock: boolean;
  right_columns: { from: string; to: string }[];
  support: "none" | "left" | "right" | "least";
  horizon?: { watermark?: string; flag?: string };
}

export type SupportPlan =
  | { kind: "distinct"; column: string }
  | { kind: "count" }
  | { kind: "min_support" }
  | null;

export interface CallOrigin {
  call_id: string;
  unit_id: string;
  version: string;
  title: string;
  status: AnalysisUnit["status"];
  args: CallNode["args"];
}

export interface CheckedNode {
  node: GraphNode;
  type: RelationType;
  /** Compiler must cross join the (unclocked) input with `__clock_points`. */
  cross_clock?: boolean;
  /** Per-input cross flags for unions. */
  union_cross?: boolean[];
  scan?: ScanPlan;
  join?: JoinPlan;
  support?: SupportPlan;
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
}

const SUGGEST = {
  pii: "请改用假名化键做关联或计数，或申请实名下钻权限",
  identity: "个人假名键仅可用于关联、去重分区与 count_distinct，请改为聚合后输出",
  anonymous: "匿名问卷只能按部门 ID、组织名等共享非个人维度关联",
  strictFilter: "匿名问卷仅允许对安全切片维度做等值或枚举筛选，以及时间范围筛选",
  strictGroup: "匿名问卷仅允许按 safe_slice_dimensions 中的维度和观察时点分组",
  survival: "先以已授权的队列作为左侧，再以 left/semi join 关联全局存续流",
  attribution: "请在 join 上声明 org_attribution（left / right / explicit）指定组织归属",
  sensitivity: "请移除敏感字段，或申请对应敏感域授权",
  additivity: "存量请先按期去重或按期分组后再汇总；比率请用 safe_ratio 由分子分母重算",
} as const;

const TIME_PARAM_TYPES = new Set(["date", "month", "year"]);

function union<T>(...lists: T[][]): T[] {
  return [...new Set(lists.flat())];
}

interface Ctx {
  diags: KernelDiagnostic[];
  catalog: Catalog;
  viewer: ViewerContext;
  manifest: PublicationManifest;
  params: Map<string, ParamDef>;
  timeParams: Record<string, string>;
  timeParamStarts: Record<string, string>;
  points: ClockPoint[];
  pluginIds?: Set<string>;
}

function report(
  ctx: Ctx,
  code: DiagnosticCode,
  nodeId: string,
  message: string,
  suggestion: string,
) {
  ctx.diags.push(diagnostic(code, nodeId, message, suggestion));
}

function internalColumn(rel: RelationType, name: string): ColumnType | undefined {
  const base = { sensitivity: [] as string[], time_column: false };
  if (rel.clocked && name === CLOCK_LABEL)
    return { ...base, scalar: "string", title: "观察时点", role: "dimension", safe_slice: true };
  if (rel.clocked && name === CLOCK_POINT)
    return { ...base, scalar: "date", title: "观察时点日期", role: "dimension", safe_slice: true };
  return undefined;
}

function lookup(
  ctx: Ctx,
  nodeId: string,
  rel: RelationType,
  name: string,
  allowPseudonym: boolean,
): ColumnType | undefined {
  const col = rel.columns[name] ?? internalColumn(rel, name);
  if (!col) {
    if (rel.withheld_pii.includes(name))
      report(
        ctx,
        "PII_UNAUTHORIZED",
        nodeId,
        `字段「${name}」为实名信息，当前查看者无实名下钻权限，已在读取边界移除`,
        SUGGEST.pii,
      );
    else
      report(
        ctx,
        "REFERENCE_UNKNOWN",
        nodeId,
        `字段「${name}」在上游结果中不存在`,
        `可用字段：${Object.keys(rel.columns).join("、")}`,
      );
    return undefined;
  }
  if (!allowPseudonym && col.identity?.class === "join_only_pseudonym")
    report(
      ctx,
      "IDENTITY_LEAK_FORBIDDEN",
      nodeId,
      `个人假名键「${name}」只能用于关联、去重与去重计数，不能参与计算、筛选、排序或输出`,
      SUGGEST.identity,
    );
  return col;
}

type ExprType = ScalarType | "null";

function sameFamily(a: ExprType, b: ExprType): boolean {
  if (a === "null" || b === "null" || a === b) return true;
  const temporal = new Set<ExprType>(["date", "timestamp", "string"]);
  return temporal.has(a) && temporal.has(b);
}

function paramScalar(def: ParamDef): ScalarType {
  switch (def.type) {
    case "string":
    case "string_list":
      return "string";
    case "number":
    case "number_list":
    case "year":
      return "number";
    case "boolean":
      return "boolean";
    default:
      return "date";
  }
}

/** Static scalar of an expression; shared with the compiler to place date casts. */
export function exprScalar(
  e: Expr,
  columns: (name: string) => ScalarType | undefined,
  params: Map<string, ParamDef>,
): ExprType {
  switch (e.kind) {
    case "lit":
      if (e.value === null) return "null";
      return e.scalar ?? (typeof e.value as "string" | "number" | "boolean");
    case "col":
      return columns(e.name) ?? "null";
    case "param": {
      const def = params.get(e.name);
      return def ? paramScalar(def) : "null";
    }
    case "binary":
      return ["+", "-", "*", "/", "safe_div"].includes(e.op) ? "number" : "boolean";
    case "unary":
    case "in_set":
    case "contains":
      return "boolean";
    case "case_when":
      return exprScalar(e.branches[0]!.result, columns, params);
    case "coalesce":
      return exprScalar(e.args[0]!, columns, params);
    case "date_diff":
    case "extract":
      return "number";
    case "date_trunc":
    case "time_eval":
      return "date";
  }
}

function checkTime(
  ctx: Ctx,
  nodeId: string,
  t: TimeExpr,
  rel: RelationType | undefined,
  allowEvent: boolean,
): { clock: boolean } {
  const cls = classifyTimeExpr(t);
  if (cls === "event_rel") {
    if (!allowEvent || !rel) {
      report(
        ctx,
        "TIME_BINDING_INVALID",
        nodeId,
        "数据源读取的时间绑定只能使用观察时钟相对或绝对时间，不能引用记录自身事件时间",
        "将事件相对时间移到 derive / filter / join 的 time_eval 或 horizon_guard 中",
      );
      return { clock: false };
    }
    for (const c of eventColumns(t)) {
      const col = lookup(ctx, nodeId, rel, c, false);
      if (col && col.scalar !== "date" && col.scalar !== "timestamp")
        report(ctx, "TYPE_MISMATCH", nodeId, `事件时间列「${c}」不是日期类型`, "请选择日期列");
    }
  }
  for (const p of timeExprParams(t)) {
    const def = ctx.params.get(p);
    if (!def)
      report(ctx, "REFERENCE_UNKNOWN", nodeId, `时间参数「${p}」未声明`, "在 params 中声明该参数");
    else if (!TIME_PARAM_TYPES.has(def.type))
      report(
        ctx,
        "PARAM_INVALID",
        nodeId,
        `参数「${p}」不是时间类型`,
        "时间参数须为 date / month / year",
      );
  }
  return { clock: cls === "clock_rel" };
}

interface ExprUse {
  clock: boolean;
  refs: Set<string>;
}

function checkExpr(
  ctx: Ctx,
  nodeId: string,
  rel: RelationType,
  e: Expr,
  use: ExprUse,
  allowPseudonym = false,
): ExprType {
  const typeOf = (x: Expr) => checkExpr(ctx, nodeId, rel, x, use);
  const mismatch = (message: string) =>
    report(ctx, "TYPE_MISMATCH", nodeId, message, "请检查表达式两侧的数据类型");
  switch (e.kind) {
    case "lit":
      return exprScalar(e, () => undefined, ctx.params);
    case "col": {
      use.refs.add(e.name);
      const col = lookup(ctx, nodeId, rel, e.name, allowPseudonym);
      return col?.scalar ?? "null";
    }
    case "param": {
      const def = ctx.params.get(e.name);
      if (!def) {
        report(
          ctx,
          "REFERENCE_UNKNOWN",
          nodeId,
          `参数「${e.name}」未声明`,
          "在 params 中声明该参数",
        );
        return "null";
      }
      return paramScalar(def);
    }
    case "binary": {
      const l = typeOf(e.left);
      const r = typeOf(e.right);
      if (["+", "-", "*", "/", "safe_div"].includes(e.op)) {
        if ((l !== "number" && l !== "null") || (r !== "number" && r !== "null"))
          mismatch(`算术运算「${e.op}」的两侧必须是数值`);
        return "number";
      }
      if (e.op === "and" || e.op === "or") {
        if ((l !== "boolean" && l !== "null") || (r !== "boolean" && r !== "null"))
          mismatch(`逻辑运算「${e.op}」的两侧必须是布尔条件`);
        return "boolean";
      }
      if (!sameFamily(l, r)) mismatch(`比较运算两侧类型不一致（${l} 与 ${r}）`);
      return "boolean";
    }
    case "unary": {
      const isNullCheck = e.op !== "not";
      const t = checkExpr(ctx, nodeId, rel, e.arg, use, isNullCheck && e.arg.kind === "col");
      if (e.op === "not" && t !== "boolean" && t !== "null")
        mismatch("「非」运算的参数必须是布尔条件");
      return "boolean";
    }
    case "in_set": {
      const t = typeOf(e.arg);
      for (const v of e.values) {
        const vt = typeOf(v);
        if (!sameFamily(t, vt)) mismatch(`集合成员类型与字段类型不一致（${t} 与 ${vt}）`);
      }
      return "boolean";
    }
    case "contains":
      typeOf(e.arg);
      typeOf(e.value);
      return "boolean";
    case "case_when": {
      for (const b of e.branches) {
        if (typeOf(b.when) !== "boolean") mismatch("case_when 条件必须是布尔表达式");
        typeOf(b.result);
      }
      if (e.else) typeOf(e.else);
      return exprScalar(e, (n) => rel.columns[n]?.scalar, ctx.params);
    }
    case "coalesce":
      return e.args.map(typeOf)[0]!;
    case "date_diff":
    case "date_trunc":
    case "extract": {
      const parts = e.kind === "date_diff" ? [e.from, e.to] : [e.arg];
      for (const p of parts) {
        const t = typeOf(p);
        if (t !== "date" && t !== "timestamp" && t !== "string" && t !== "null")
          mismatch(`${e.kind} 的参数必须是日期`);
      }
      return e.kind === "date_trunc" ? "date" : "number";
    }
    case "time_eval": {
      for (const c of eventColumns(e.time)) use.refs.add(c);
      if (checkTime(ctx, nodeId, e.time, rel, true).clock) use.clock = true;
      return "date";
    }
  }
}

function isValueExpr(e: Expr): boolean {
  return e.kind === "lit" || e.kind === "param" || e.kind === "time_eval";
}

function strictOrColumn(rel: RelationType, e: Expr): string | null {
  const col = (x: Expr) =>
    x.kind === "col" ? (rel.columns[x.name] ?? internalColumn(rel, x.name)) : undefined;
  if (e.kind === "binary" && e.op === "or") {
    const leftCol = strictOrColumn(rel, e.left);
    const rightCol = strictOrColumn(rel, e.right);
    return leftCol !== null && leftCol === rightCol ? leftCol : null;
  }
  if (e.kind === "binary" && e.op === "eq") {
    const [c, v] = e.left.kind === "col" ? [e.left, e.right] : [e.right, e.left];
    const t = col(c);
    return c.kind === "col" && t?.safe_slice && isValueExpr(v) ? c.name : null;
  }
  if (e.kind === "in_set") {
    const t = col(e.arg);
    return e.arg.kind === "col" &&
      t?.safe_slice &&
      e.values.every((v) => v.kind === "lit" || v.kind === "param")
      ? e.arg.name
      : null;
  }
  return null;
}

function strictSafe(rel: RelationType, e: Expr): boolean {
  const col = (x: Expr) =>
    x.kind === "col" ? (rel.columns[x.name] ?? internalColumn(rel, x.name)) : undefined;
  if (e.kind === "binary") {
    if (e.op === "and") return strictSafe(rel, e.left) && strictSafe(rel, e.right);
    if (e.op === "or") return strictOrColumn(rel, e) !== null;
    if (e.op === "eq") {
      const [c, v] = e.left.kind === "col" ? [e.left, e.right] : [e.right, e.left];
      const t = col(c);
      return !!t && isValueExpr(v) && (t.safe_slice || t.time_column);
    }
    if (["gt", "gte", "lt", "lte"].includes(e.op)) {
      const [c, v] = e.left.kind === "col" ? [e.left, e.right] : [e.right, e.left];
      const t = col(c);
      return !!t && t.time_column && isValueExpr(v);
    }
    return false;
  }
  if (e.kind === "in_set") {
    const t = col(e.arg);
    return !!t && t.safe_slice && e.values.every((v) => v.kind === "lit" || v.kind === "param");
  }
  return false;
}

function checkPredicate(ctx: Ctx, nodeId: string, rel: RelationType, e: Expr, use: ExprUse) {
  const t = checkExpr(ctx, nodeId, rel, e, use);
  if (t !== "boolean" && t !== "null")
    report(ctx, "TYPE_MISMATCH", nodeId, "筛选条件必须是布尔表达式", "请使用比较或逻辑运算");
  if (rel.strict_anonymous && !strictSafe(rel, e))
    report(
      ctx,
      "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
      nodeId,
      "强匿名数据只允许对安全切片维度做等值/枚举筛选（可用「且」组合）及时间范围筛选；禁止「非」「不等于」、非安全字段或跨字段「或」",
      SUGGEST.strictFilter,
    );
}

function taint(rel: RelationType, refs: Iterable<string>): string[] {
  const tags = [...refs].flatMap((r) => rel.columns[r]?.sensitivity ?? []);
  return union(rel.sensitivity, tags);
}

function hasMeasure(rel: RelationType, refs: Iterable<string>): boolean {
  return [...refs].some((r) => rel.columns[r]?.role === "measure");
}

function bindingSpansPeriods(ctx: Ctx, source: SourceSpec, binding: TimeBinding): boolean {
  if (binding.mode === "all_history") return true;
  if (binding.mode !== "during") return false;
  const key = (d: string) =>
    source.time_grain === "month"
      ? d.slice(0, 7)
      : source.time_grain === "year"
        ? d.slice(0, 4)
        : d;
  try {
    return ctx.points.some((p) => {
      const at = { clock: p.date, params: ctx.timeParams, paramStarts: ctx.timeParamStarts };
      return (
        key(evalTimeExpr(binding.from, at, "start")) !== key(evalTimeExpr(binding.to, at, "end"))
      );
    });
  } catch {
    return true;
  }
}

function columnFromSpec(
  ctx: Ctx,
  spec: ColumnSpec,
  opts: { safe: boolean; time: boolean; answer?: boolean },
): ColumnType {
  const person = isPersonIdentity(spec.identity);
  const pseudonym =
    person && spec.identity?.class === "entity_key" && !ctx.viewer.capabilities.pii_drilldown;
  return {
    scalar: spec.scalar,
    title: spec.title,
    quantity: spec.quantity,
    identity: spec.identity
      ? {
          entity: spec.identity.entity,
          class: pseudonym ? "join_only_pseudonym" : spec.identity.class,
          person,
        }
      : undefined,
    sensitivity: spec.sensitivity ?? [],
    role: "dimension",
    safe_slice: opts.safe,
    time_column: opts.time,
    anonymous_answer: opts.answer,
  };
}

function rlsFor(viewer: ViewerContext, source: SourceSpec): RlsPlan {
  if (source.role === "entity_survival" || !source.org_scope) return { kind: "none" };
  if (viewer.authorized_orgs.includes("*")) return { kind: "all" };
  return {
    kind: "scoped",
    orgs: viewer.authorized_orgs,
    dept_paths: source.org_scope.dept_path_column ? (viewer.authorized_dept_paths ?? []) : [],
  };
}

function checkScan(ctx: Ctx, node: ScanNode): CheckedNode | undefined {
  const source = ctx.catalog.sources[node.source];
  if (!source) {
    report(
      ctx,
      "REFERENCE_UNKNOWN",
      node.id,
      `数据源「${node.source}」不在目录中`,
      `可用数据源：${Object.keys(ctx.catalog.sources).join("、")}`,
    );
    return undefined;
  }
  const b = node.time;
  const times = b.mode === "all_history" ? [] : b.mode === "during" ? [b.from, b.to] : [b.point];
  let clockRelative = false;
  for (const t of times)
    if (checkTime(ctx, node.id, t, undefined, false).clock) clockRelative = true;
  const strict = source.privacy_tier === "strict_anonymous";
  const safe = new Set(source.safe_slice_dimensions ?? []);
  const scopedOrgCols = new Set(orgColumns(source.org_scope));
  const columns: Record<string, ColumnType> = {};
  const withheld: string[] = [];
  const projected: ScanPlan["projected"] = [];
  for (const [name, spec] of Object.entries(source.columns)) {
    if (spec.pii && !ctx.viewer.capabilities.pii_drilldown) {
      withheld.push(name);
      continue;
    }
    const isSafe = strict && safe.has(name);
    const isTime = name === source.time_column;
    const isAnswer =
      strict && !!spec.quantity && !isSafe && !isTime && !scopedOrgCols.has(name) && !spec.identity;
    const col = columnFromSpec(ctx, spec, {
      safe: isSafe,
      time: isTime,
      answer: isAnswer,
    });
    columns[name] = col;
    projected.push({ name, pseudonym: col.identity?.class === "join_only_pseudonym" });
  }
  const stock = source.role === "entity_state" || source.role === "org_aggregate";
  const isSurvival = source.role === "entity_survival";
  const type: RelationType = {
    columns,
    clocked: clockRelative,
    has_support: false,
    org_scoped: !isSurvival,
    org_context: isSurvival ? null : (node.alias_org_context ?? source.org_scope!.context_label),
    org_columns: orgColumns(source.org_scope),
    strict_anonymous: strict,
    sensitivity: source.sensitivity ?? [],
    k_anonymity: source.k_anonymity ?? 0,
    support_key: supportKey(source),
    withheld_pii: withheld,
    survival_unanchored: isSurvival,
    period_column: stock ? source.time_column : undefined,
    multi_period: stock && bindingSpansPeriods(ctx, source, b),
    sources: [source.id],
  };
  return {
    node,
    type,
    input_types: [],
    scan: { source, projected, rls: rlsFor(ctx.viewer, source), clock_relative: clockRelative },
  };
}

function passThrough(input: RelationType, patch: Partial<RelationType> = {}): RelationType {
  return { ...input, columns: { ...input.columns }, ...patch };
}

function checkFilter(ctx: Ctx, node: FilterNode, input: RelationType): CheckedNode {
  const use: ExprUse = { clock: false, refs: new Set() };
  checkPredicate(ctx, node.id, input, node.predicate, use);
  const cross = use.clock && !input.clocked;
  return {
    node,
    input_types: [input],
    cross_clock: cross,
    type: passThrough(input, {
      clocked: input.clocked || cross,
      sensitivity: taint(input, use.refs),
    }),
  };
}

function checkSelect(ctx: Ctx, node: SelectNode, input: RelationType): CheckedNode {
  const columns: Record<string, ColumnType> = {};
  const refs: string[] = [];
  const projectedAs = new Map<string, string[]>();
  for (const item of node.columns) {
    if (
      item.column === CLOCK_LABEL ||
      item.column === CLOCK_POINT ||
      item.column === SUPPORT_COUNT
    ) {
      report(
        ctx,
        "GRAPH_INVALID",
        node.id,
        `「${item.column}」为内核自动携带的内部列，无需在 select 中显式声明`,
        "请从 select.columns 中移除内部列，内核会自动保留观察时点与匿名支持度",
      );
      continue;
    }
    const src = lookup(ctx, node.id, input, item.column, true);
    if (!src) continue;
    const target = item.as ?? item.column;
    if (columns[target]) {
      report(
        ctx,
        "COLUMN_CONFLICT",
        node.id,
        `输出字段「${target}」重复`,
        "请用 as 指定不重名的列名",
      );
      continue;
    }
    refs.push(item.column);
    const list = projectedAs.get(item.column) ?? [];
    list.push(target);
    projectedAs.set(item.column, list);
    columns[target] = { ...src, title: item.title ?? src.title };
  }
  const keptOrg = input.org_columns.flatMap((c) => projectedAs.get(c) ?? []);
  const keptSupportKey = input.support_key ? projectedAs.get(input.support_key)?.[0] : undefined;
  const keptPeriod = input.period_column ? projectedAs.get(input.period_column)?.[0] : undefined;
  return {
    node,
    input_types: [input],
    type: passThrough(input, {
      columns,
      sensitivity: taint(input, refs),
      org_columns: keptOrg,
      org_context: keptOrg.length ? input.org_context : null,
      support_key: keptSupportKey,
      period_column: keptPeriod,
    }),
  };
}

function checkDerive(ctx: Ctx, node: DeriveNode, input: RelationType): CheckedNode {
  const columns = { ...input.columns };
  let clock = false;
  let sensitivity = input.sensitivity;
  for (const [name, def] of Object.entries(node.columns)) {
    if (input.columns[name])
      report(ctx, "COLUMN_CONFLICT", node.id, `新字段「${name}」与已有字段重名`, "请换一个字段名");
    const use: ExprUse = { clock: false, refs: new Set() };
    const t = checkExpr(ctx, node.id, input, def.expr, use);
    clock ||= use.clock;
    sensitivity = union(sensitivity, taint(input, use.refs));
    columns[name] = {
      scalar: t === "null" ? "string" : t,
      title: def.title ?? name,
      quantity: def.quantity,
      sensitivity: [...use.refs].flatMap((r) => input.columns[r]?.sensitivity ?? []),
      role: hasMeasure(input, use.refs) ? "measure" : "dimension",
      safe_slice: false,
      time_column: false,
      k_protected: [...use.refs].some((r) => input.columns[r]?.k_protected),
      anonymous_answer:
        use.refs.size > 0 && [...use.refs].every((r) => input.columns[r]?.anonymous_answer),
    };
  }
  const cross = clock && !input.clocked;
  return {
    node,
    input_types: [input],
    cross_clock: cross,
    type: passThrough(input, { columns, clocked: input.clocked || cross, sensitivity }),
  };
}

function checkOrder(ctx: Ctx, nodeId: string, rel: RelationType, order: OrderSpec[]) {
  for (const o of order) lookup(ctx, nodeId, rel, o.column, false);
}

function checkDedupe(ctx: Ctx, node: DedupeNode, input: RelationType): CheckedNode {
  const keys = node.partition_by.map((c) => lookup(ctx, node.id, input, c, true));
  checkOrder(ctx, node.id, input, node.order_by);
  const perEntity = keys.some((k) => !!k?.identity);
  return {
    node,
    input_types: [input],
    type: passThrough(input, {
      multi_period: input.multi_period && !perEntity,
      sensitivity: taint(input, [...node.partition_by, ...node.order_by.map((o) => o.column)]),
    }),
  };
}

function checkJoin(
  ctx: Ctx,
  node: JoinNode,
  L: RelationType,
  R: RelationType,
): CheckedNode | undefined {
  const fail = (code: DiagnosticCode, message: string, suggestion: string) =>
    report(ctx, code, node.id, message, suggestion);
  const semiLike = node.join_type === "semi" || node.join_type === "anti";
  if (L.survival_unanchored)
    fail(
      "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      "全局存续流不能作为关联左侧（其行不受组织权限约束）",
      SUGGEST.survival,
    );
  if (
    R.survival_unanchored &&
    (!(node.join_type === "left" || node.join_type === "semi") || !L.org_scoped)
  )
    fail(
      "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      "全局存续流只能作为 left / semi join 的右侧，且左侧必须是已按组织权限裁剪的队列",
      SUGGEST.survival,
    );
  for (const pair of node.on) {
    const l = lookup(ctx, node.id, L, pair.left, true);
    const r = lookup(ctx, node.id, R, pair.right, true);
    if (!l || !r) continue;
    if (!sameFamily(l.scalar, r.scalar))
      fail(
        "TYPE_MISMATCH",
        `关联键「${pair.left}」与「${pair.right}」类型不一致`,
        "请选择同类型字段关联",
      );
    const anonL = l.identity?.class === "anonymous_key";
    const anonR = r.identity?.class === "anonymous_key";
    const personL = !!l.identity?.person;
    const personR = !!r.identity?.person;
    const anonymousMismatch =
      ((anonL || anonR) && !(anonL && anonR && l.identity!.entity === r.identity!.entity)) ||
      (personL && R.strict_anonymous) ||
      (personR && L.strict_anonymous);
    if (anonymousMismatch)
      fail(
        "ANONYMOUS_ENTITY_JOIN_FORBIDDEN",
        `关联键「${pair.left}」=「${pair.right}」把匿名域与个人实体相连，违反匿名隔离`,
        SUGGEST.anonymous,
      );
    else if (l.identity && r.identity && l.identity.entity !== r.identity.entity)
      fail(
        "TYPE_MISMATCH",
        `关联键实体不一致：「${l.identity.entity}」与「${r.identity.entity}」`,
        "只能关联同一实体的键",
      );
  }
  const attribution = node.org_attribution;
  if (
    !semiLike &&
    !attribution &&
    L.org_context &&
    R.org_context &&
    L.org_context !== R.org_context
  )
    fail(
      "ORG_ATTRIBUTION_AMBIGUOUS",
      `关联两侧分别按「${L.org_context}」与「${R.org_context}」时点的组织归属，未声明以哪一侧为准`,
      SUGGEST.attribution,
    );
  const columns: Record<string, ColumnType> = { ...L.columns };
  const rightColumns: JoinPlan["right_columns"] = [];
  if (!semiLike)
    for (const [name, col] of Object.entries(R.columns)) {
      const to = node.right_prefix ? `${node.right_prefix}${name}` : name;
      if (columns[to]) {
        if (!node.right_prefix && node.on.some((p) => p.left === name && p.right === name))
          continue;
        fail(
          "COLUMN_CONFLICT",
          `右侧字段「${name}」与左侧字段重名`,
          "请设置 right_prefix 区分右侧字段",
        );
        continue;
      }
      columns[to] = { ...col };
      rightColumns.push({ from: name, to });
    }
  const renamed = (c: string) => rightColumns.find((r) => r.from === c)?.to;
  let orgContext = L.org_context;
  let orgCols = L.org_columns;
  if (!semiLike) {
    if (attribution?.mode === "right") {
      orgContext = R.org_context;
      orgCols = R.org_columns.map(renamed).filter((c): c is string => !!c);
    } else if (attribution?.mode === "explicit") {
      if (!attribution.org_column || !attribution.context_label || !columns[attribution.org_column])
        fail(
          "GRAPH_INVALID",
          "explicit 组织归属必须指定结果中存在的 org_column 与 context_label",
          "补充 org_column 与 context_label",
        );
      orgContext = attribution.context_label ?? null;
      orgCols = attribution.org_column ? [attribution.org_column] : [];
    } else if (!attribution && !L.org_context) {
      orgContext = R.org_context;
      orgCols = R.org_columns.map(renamed).filter((c): c is string => !!c);
    }
  }
  let horizon: JoinPlan["horizon"];
  if (node.horizon_guard) {
    const g = node.horizon_guard;
    const anchor = lookup(ctx, node.id, L, g.anchor_col, false);
    if (anchor && anchor.scalar !== "date" && anchor.scalar !== "timestamp")
      fail("TIME_BINDING_INVALID", `观测期锚点「${g.anchor_col}」不是日期列`, "请选择事件日期列");
    const marks = R.sources
      .map((s) => ctx.manifest.watermarks[s])
      .filter((w): w is string => !!w)
      .map(watermarkDate)
      .toSorted();
    const flag = g.policy === "flag_immature" ? (g.flag_column ?? "__is_mature") : undefined;
    if (flag) {
      if (columns[flag])
        fail("COLUMN_CONFLICT", `成熟度标记列「${flag}」与已有字段重名`, "换一个 flag_column");
      columns[flag] = {
        scalar: "boolean",
        title: "观测期已成熟",
        sensitivity: [],
        role: "dimension",
        safe_slice: false,
        time_column: false,
      };
    }
    horizon = { watermark: marks[0], flag };
  }
  const crossLeft = !L.clocked && (R.clocked || !!horizon);
  const support: JoinPlan["support"] = semiLike
    ? L.has_support
      ? "left"
      : "none"
    : L.has_support && R.has_support
      ? "least"
      : L.has_support
        ? "left"
        : R.has_support
          ? "right"
          : "none";
  const keep = (a: boolean, b: boolean) => (semiLike ? a : a || b);
  const refs = node.on.flatMap((p) => [p.left]);
  return {
    node,
    input_types: [L, R],
    join: {
      cross_left: crossLeft,
      align_clock: R.clocked,
      right_columns: rightColumns,
      support,
      horizon,
    },
    type: {
      columns,
      clocked: L.clocked || R.clocked || !!horizon,
      has_support: support !== "none",
      org_scoped: L.org_scoped || (node.join_type === "inner" && R.org_scoped),
      org_context: orgContext,
      org_columns: orgCols,
      strict_anonymous: L.strict_anonymous || R.strict_anonymous,
      sensitivity: union(
        taint(L, refs),
        R.sensitivity,
        taint(
          R,
          node.on.map((p) => p.right),
        ),
      ),
      k_anonymity: Math.max(L.k_anonymity, R.k_anonymity),
      support_key:
        L.support_key ?? (semiLike ? undefined : R.support_key && renamed(R.support_key)),
      withheld_pii: union(L.withheld_pii, semiLike ? [] : R.withheld_pii),
      survival_unanchored: false,
      period_column:
        L.period_column ?? (semiLike ? undefined : R.period_column && renamed(R.period_column)),
      multi_period: keep(L.multi_period, R.multi_period),
      sources: union(L.sources, R.sources),
    },
  };
}

const ORDERED_WINDOW = new Set(["row_number", "rank", "dense_rank", "lag", "lead"]);

function checkWindow(ctx: Ctx, node: WindowNode, input: RelationType): CheckedNode {
  for (const c of node.partition_by) lookup(ctx, node.id, input, c, true);
  checkOrder(ctx, node.id, input, node.order_by);
  const columns = { ...input.columns };
  const refs = new Set<string>([...node.partition_by, ...node.order_by.map((o) => o.column)]);
  for (const [name, w] of Object.entries(node.functions)) {
    if (columns[name])
      report(
        ctx,
        "COLUMN_CONFLICT",
        node.id,
        `窗口字段「${name}」与已有字段重名`,
        "请换一个字段名",
      );
    if (ORDERED_WINDOW.has(w.fn) && node.order_by.length === 0)
      report(ctx, "GRAPH_INVALID", node.id, `窗口函数「${w.fn}」需要 order_by`, "补充排序字段");
    let src: ColumnType | undefined;
    if (w.column) {
      refs.add(w.column);
      src = lookup(ctx, node.id, input, w.column, w.fn === "count");
      if (src?.quantity === "rate" && (w.fn === "sum" || w.fn === "avg"))
        report(
          ctx,
          "ADDITIVITY_VIOLATION",
          node.id,
          `比率字段「${w.column}」不可直接求和或平均`,
          SUGGEST.additivity,
        );
    } else if (!["row_number", "rank", "dense_rank", "count"].includes(w.fn))
      report(ctx, "GRAPH_INVALID", node.id, `窗口函数「${w.fn}」需要 column`, "补充 column");
    const numeric = ["row_number", "rank", "dense_rank", "count", "sum", "avg"].includes(w.fn);
    columns[name] = {
      scalar: numeric ? "number" : (src?.scalar ?? "string"),
      title: w.title ?? name,
      quantity: w.quantity ?? (numeric ? undefined : src?.quantity),
      sensitivity: src?.sensitivity ?? [],
      role: src?.role === "measure" ? "measure" : "dimension",
      safe_slice: false,
      time_column: false,
      k_protected: src?.k_protected,
    };
  }
  return {
    node,
    input_types: [input],
    type: passThrough(input, { columns, sensitivity: taint(input, refs) }),
  };
}

function checkMeasure(
  ctx: Ctx,
  node: AggregateNode,
  input: RelationType,
  name: string,
  m: MeasureSpec,
  use: ExprUse,
): ScalarType {
  const fail = (code: DiagnosticCode, message: string, suggestion: string) =>
    report(ctx, code, node.id, message, suggestion);
  if (m.where) {
    const t = checkExpr(ctx, node.id, input, m.where, use);
    if (t !== "boolean" && t !== "null")
      fail("TYPE_MISMATCH", `指标「${name}」的 where 必须是布尔条件`, "请使用比较或逻辑运算");
    const slicing = exprColumns(m.where).filter((c) => !input.columns[c]?.anonymous_answer);
    if (input.strict_anonymous && slicing.length)
      fail(
        "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
        `强匿名数据的条件计数只能引用作答数值字段，不能按「${slicing.join("、")}」再切分单元格`,
        SUGGEST.strictFilter,
      );
  }
  if (m.op === "safe_ratio") {
    if (!m.numerator || !m.denominator) {
      fail(
        "GRAPH_INVALID",
        `指标「${name}」的 safe_ratio 缺少分子或分母`,
        "补充 numerator 与 denominator",
      );
      return "number";
    }
    checkMeasure(ctx, node, input, name, m.numerator, use);
    checkMeasure(ctx, node, input, name, m.denominator, use);
    return "number";
  }
  const needsColumn = m.op !== "count";
  if (needsColumn && !m.column) {
    fail("GRAPH_INVALID", `指标「${name}」（${m.op}）缺少 column`, "补充 column");
    return "number";
  }
  const col = m.column
    ? lookup(ctx, node.id, input, m.column, m.op === "count" || m.op === "count_distinct")
    : undefined;
  if (m.column) use.refs.add(m.column);
  if (m.op === "corr") {
    if (!m.column_b) fail("GRAPH_INVALID", `指标「${name}」（corr）缺少 column_b`, "补充 column_b");
    else {
      use.refs.add(m.column_b);
      lookup(ctx, node.id, input, m.column_b, false);
    }
  }
  if (m.op === "quantile" && m.quantile === undefined)
    fail("GRAPH_INVALID", `指标「${name}」缺少 quantile 分位点`, "设置 0~1 之间的 quantile");
  if (col && ["sum", "avg", "quantile", "corr"].includes(m.op) && col.scalar !== "number")
    fail("TYPE_MISMATCH", `指标「${name}」需要数值字段，「${m.column}」不是数值`, "请选择数值字段");
  if (col?.quantity === "rate" && (m.op === "sum" || m.op === "avg"))
    fail(
      "ADDITIVITY_VIOLATION",
      `比率字段「${m.column}」不可直接${m.op === "sum" ? "求和" : "平均"}`,
      SUGGEST.additivity,
    );
  if (
    col?.quantity === "stock" &&
    m.op === "sum" &&
    input.multi_period &&
    !(input.period_column && node.group_by.includes(input.period_column))
  )
    fail(
      "ADDITIVITY_VIOLATION",
      `存量字段「${m.column}」跨多个快照期直接求和会重复计数`,
      SUGGEST.additivity,
    );
  return m.op === "min" || m.op === "max" ? (col?.scalar ?? "number") : "number";
}

function defaultQuantity(m: MeasureSpec, input: RelationType): ColumnType["quantity"] {
  if (m.quantity) return m.quantity;
  if (m.op === "safe_ratio") return "rate";
  if (m.column && ["sum", "min", "max", "avg", "quantile"].includes(m.op))
    return input.columns[m.column]?.quantity;
  return undefined;
}

function checkAggregate(ctx: Ctx, node: AggregateNode, input: RelationType): CheckedNode {
  const k = input.k_anonymity;
  const support: SupportPlan =
    k > 0
      ? input.has_support
        ? { kind: "min_support" }
        : input.support_key && input.columns[input.support_key]
          ? { kind: "distinct", column: input.support_key }
          : { kind: "count" }
      : null;
  const columns: Record<string, ColumnType> = {};
  const use: ExprUse = { clock: false, refs: new Set(node.group_by) };
  for (const g of node.group_by) {
    if (g === CLOCK_LABEL || g === CLOCK_POINT) continue;
    const col = lookup(ctx, node.id, input, g, true);
    if (!col) continue;
    if (input.strict_anonymous && !col.safe_slice && !col.time_column)
      report(
        ctx,
        "STRICT_ANONYMOUS_GROUP_FORBIDDEN",
        node.id,
        `强匿名数据不能按非安全维度「${g}」分组`,
        SUGGEST.strictGroup,
      );
    columns[g] = { ...col, role: "dimension" };
  }
  for (const [name, m] of Object.entries(node.measures)) {
    if (columns[name])
      report(ctx, "COLUMN_CONFLICT", node.id, `指标「${name}」与分组字段重名`, "请换一个指标名");
    const own: ExprUse = { clock: false, refs: new Set() };
    const scalar = checkMeasure(ctx, node, input, name, m, own);
    use.clock ||= own.clock;
    for (const r of own.refs) use.refs.add(r);
    columns[name] = {
      scalar,
      title: m.title ?? name,
      quantity: defaultQuantity(m, input),
      sensitivity: [...own.refs].flatMap((r) => input.columns[r]?.sensitivity ?? []),
      role: "measure",
      safe_slice: false,
      time_column: false,
      k_protected: support !== null,
    };
  }
  const keptOrg = input.org_columns.filter((c) => node.group_by.includes(c));
  const byPeriod = !!input.period_column && node.group_by.includes(input.period_column);
  return {
    node,
    input_types: [input],
    cross_clock: use.clock && !input.clocked,
    support,
    type: {
      ...input,
      columns,
      clocked: input.clocked || use.clock,
      has_support: support !== null,
      org_context: keptOrg.length ? input.org_context : null,
      org_columns: keptOrg,
      sensitivity: taint(input, use.refs),
      support_key: undefined,
      period_column: byPeriod ? input.period_column : undefined,
      multi_period: byPeriod && input.multi_period,
    },
  };
}

function checkUnion(ctx: Ctx, node: UnionNode, inputs: RelationType[]): CheckedNode {
  const [first] = inputs as [RelationType];
  const names = Object.keys(first.columns);
  for (const [i, rel] of inputs.entries()) {
    const other = Object.keys(rel.columns);
    const same =
      other.length === names.length &&
      names.every(
        (n) => rel.columns[n] && sameFamily(rel.columns[n]!.scalar, first.columns[n]!.scalar),
      );
    if (!same)
      report(
        ctx,
        "TYPE_MISMATCH",
        node.id,
        `合并分支 ${i + 1} 的字段与第一个分支不一致`,
        "合并前请先用 derive / aggregate 对齐字段名与类型",
      );
    if (rel.has_support !== first.has_support)
      report(
        ctx,
        "TYPE_MISMATCH",
        node.id,
        "合并分支的匿名支持度口径不一致",
        "请对齐各分支的聚合方式",
      );
    if (rel.survival_unanchored)
      report(
        ctx,
        "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
        node.id,
        "全局存续流不能直接参与合并",
        SUGGEST.survival,
      );
  }
  const clocked = inputs.some((r) => r.clocked);
  const contexts = new Set(inputs.map((r) => r.org_context));
  const periods = inputs.filter((r) => r.period_column).length;
  return {
    node,
    input_types: inputs,
    union_cross: inputs.map((r) => clocked && !r.clocked),
    type: {
      ...first,
      columns: { ...first.columns },
      clocked,
      org_scoped: inputs.every((r) => r.org_scoped),
      org_context: contexts.size === 1 ? first.org_context : null,
      org_columns: first.org_columns.filter((c) => inputs.every((r) => r.org_columns.includes(c))),
      strict_anonymous: inputs.some((r) => r.strict_anonymous),
      sensitivity: union(...inputs.map((r) => r.sensitivity)),
      k_anonymity: Math.max(...inputs.map((r) => r.k_anonymity)),
      withheld_pii: union(...inputs.map((r) => r.withheld_pii)),
      survival_unanchored: false,
      multi_period: inputs.some((r) => r.multi_period) || periods > 1,
      sources: union(...inputs.map((r) => r.sources)),
    },
  };
}

function checkSortLimit(ctx: Ctx, node: SortLimitNode, input: RelationType): CheckedNode {
  checkOrder(ctx, node.id, input, node.order_by);
  return {
    node,
    input_types: [input],
    type: passThrough(input, {
      sensitivity: taint(
        input,
        node.order_by.map((o) => o.column),
      ),
    }),
  };
}

function checkPlugin(ctx: Ctx, node: TransformPluginNode, input: RelationType): CheckedNode {
  if (ctx.pluginIds && !ctx.pluginIds.has(node.plugin_id))
    report(
      ctx,
      "PLUGIN_NOT_REGISTERED",
      node.id,
      `插件「${node.plugin_id}」未在宿主注册`,
      "请先在执行器中注册该插件的纯函数实现",
    );
  const columns: Record<string, ColumnType> = {};
  let sensitivity = input.sensitivity;
  for (const [name, spec] of Object.entries(node.output_schema)) {
    if (spec.pii && !ctx.viewer.capabilities.pii_drilldown)
      report(
        ctx,
        "PII_UNAUTHORIZED",
        node.id,
        `插件输出字段「${name}」声明为实名信息，当前查看者无实名下钻权限`,
        SUGGEST.pii,
      );
    const inherited = input.columns[name];
    const col = columnFromSpec(ctx, spec, {
      safe: !!inherited?.safe_slice && inherited.scalar === spec.scalar,
      time: !!inherited?.time_column,
    });
    col.sensitivity = union(col.sensitivity, inherited?.sensitivity ?? []);
    col.role =
      inherited?.role ?? (spec.quantity && spec.quantity !== "attribute" ? "measure" : "dimension");
    col.k_protected = inherited ? inherited.k_protected : input.has_support;
    columns[name] = col;
    sensitivity = union(sensitivity, col.sensitivity);
  }
  return {
    node,
    input_types: [input],
    type: passThrough(input, {
      columns,
      sensitivity,
      org_columns: input.org_columns.filter((c) => columns[c]),
      support_key: input.support_key && columns[input.support_key] ? input.support_key : undefined,
      period_column:
        input.period_column && columns[input.period_column] ? input.period_column : undefined,
    }),
  };
}

function checkSurvivalConsumer(ctx: Ctx, node: GraphNode, inputs: RelationType[]) {
  if (node.op === "join" || node.op === "union") return;
  const passThroughOps = new Set(["filter", "select", "derive", "dedupe", "window"]);
  if (inputs.some((r) => r.survival_unanchored) && !passThroughOps.has(node.op))
    report(
      ctx,
      "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      node.id,
      "全局存续流必须先作为右侧关联到已授权队列，才能进入聚合、排序或插件计算",
      SUGGEST.survival,
    );
}

function resolveParams(
  ctx: Ctx,
  defs: ParamDef[],
  provided: Record<string, unknown>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  const known = new Set(defs.map((d) => d.name));
  for (const name of Object.keys(provided))
    if (!known.has(name))
      report(
        ctx,
        "REFERENCE_UNKNOWN",
        "",
        `传入了未声明的参数「${name}」`,
        `已声明参数：${[...known].join("、")}`,
      );
  for (const def of defs) {
    const value = provided[def.name] ?? def.default;
    if (value === undefined) {
      report(
        ctx,
        "PARAM_INVALID",
        "",
        `参数「${def.title}」缺少取值且无默认值`,
        `请传入「${def.name}」`,
      );
      continue;
    }
    if (!paramValueValid(def, value)) {
      report(
        ctx,
        "PARAM_INVALID",
        "",
        `参数「${def.title}」的取值与类型 ${def.type} 不符`,
        "请按参数类型传值",
      );
      continue;
    }
    values[def.name] = value;
    if (TIME_PARAM_TYPES.has(def.type)) {
      ctx.timeParams[def.name] = paramValueToDate(
        def.type as "date" | "month" | "year",
        value,
        "end",
      );
      ctx.timeParamStarts[def.name] = paramValueToDate(
        def.type as "date" | "month" | "year",
        value,
        "start",
      );
    }
  }
  return values;
}

export function paramValueValid(def: ParamDef, value: unknown): boolean {
  switch (def.type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "year":
      return Number.isInteger(value) && (value as number) >= 1900 && (value as number) <= 2200;
    case "month":
      return typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
    case "date":
      return (
        typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)
      );
    case "string_list":
      return Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "string");
    case "number_list":
      return Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "number");
  }
}

const MAX_CALL_DEPTH = 8;

interface Flattened {
  node: GraphNode;
  origin?: CallOrigin;
  alias_of?: string;
}

function flatten(
  ctx: Ctx,
  unit: AnalysisUnit,
  registry: UnitResolver,
  stack: string[],
  origin?: CallOrigin,
): Flattened[] | undefined {
  const { order, diagnostics } = topoSort(unit);
  if (diagnostics.length) {
    ctx.diags.push(...diagnostics);
    return undefined;
  }
  const out: Flattened[] = [];
  for (const node of order) {
    if (node.op !== "call") {
      out.push({ node, origin });
      continue;
    }
    const callee = registry.resolve(node.unit_id, node.version);
    if (!callee) {
      report(
        ctx,
        "REFERENCE_UNKNOWN",
        node.id,
        `被调用单元「${node.unit_id}${node.version ? ` v${node.version}` : ""}」不存在`,
        "请先在注册表中登记该单元",
      );
      return undefined;
    }
    if (stack.includes(callee.id) || stack.length >= MAX_CALL_DEPTH) {
      report(
        ctx,
        "GRAPH_INVALID",
        node.id,
        `调用链「${[...stack, callee.id].join(" → ")}」成环或过深`,
        "移除循环调用",
      );
      return undefined;
    }
    const outputId = `${node.id}__${callee.output}`;
    const inst = instantiateCall(node, callee, outputId);
    if (inst.diagnostics.length) {
      ctx.diags.push(...inst.diagnostics);
      return undefined;
    }
    const calleeOrigin: CallOrigin = {
      call_id: node.id,
      unit_id: callee.id,
      version: callee.version,
      title: callee.title,
      status: callee.status,
      args: node.args,
    };
    const inner = flatten(
      ctx,
      { ...callee, nodes: inst.nodes, output: outputId, params: unit.params },
      registry,
      [...stack, callee.id],
      calleeOrigin,
    );
    if (!inner) return undefined;
    out.push(...inner, { node, origin, alias_of: outputId });
  }
  return out;
}

function anchorSource(flat: Flattened[], output: string): string | undefined {
  const byId = new Map(flat.map((f) => [f.node.id, f]));
  let cursor: string | undefined = output;
  for (let guard = 0; cursor && guard < 10_000; guard++) {
    const f = byId.get(cursor);
    if (!f) return undefined;
    if (f.node.op === "scan") return f.node.source;
    cursor = f.alias_of ?? primaryInput(f.node);
  }
  return undefined;
}

function outputColumns(rel: RelationType, vectorized: boolean): OutputColumn[] {
  const cols: OutputColumn[] = [];
  if (vectorized && rel.clocked)
    cols.push({
      key: CLOCK_LABEL,
      title: "观察时点",
      scalar: "string",
      role: "clock",
      suppressible: false,
    });
  for (const [key, c] of Object.entries(rel.columns))
    cols.push({
      key,
      title: c.title,
      scalar: c.scalar,
      role: c.role,
      quantity: c.quantity,
      suppressible: !!c.k_protected,
    });
  return cols;
}

function checkOutput(ctx: Ctx, out: CheckedNode) {
  const rel = out.type;
  const id = out.node.id;
  for (const [name, c] of Object.entries(rel.columns))
    if (c.identity?.class === "join_only_pseudonym")
      report(
        ctx,
        "IDENTITY_LEAK_FORBIDDEN",
        id,
        `输出结果包含个人假名键「${name}」，会泄露个体身份`,
        SUGGEST.identity,
      );
  if (rel.survival_unanchored)
    report(
      ctx,
      "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      id,
      "全局存续流不能独立作为分析结果，必须锚定在已授权队列上",
      SUGGEST.survival,
    );
  const tags = union(rel.sensitivity, ...Object.values(rel.columns).map((c) => c.sensitivity));
  const missing = tags.filter((t) => !ctx.viewer.capabilities.sensitivities.includes(t));
  if (missing.length)
    report(
      ctx,
      "SENSITIVITY_UNAUTHORIZED",
      id,
      `结果携带敏感域「${missing.join("、")}」，当前查看者未获授权`,
      SUGGEST.sensitivity,
    );
  if (rel.k_anonymity > 0 && !rel.has_support)
    report(
      ctx,
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      id,
      `数据要求至少 ${rel.k_anonymity} 人方可展示，不能输出逐行明细`,
      "请先聚合，内核会自动按支持度隐藏小样本单元格",
    );
}

/** Static type and governance verification. Every diagnostic is reported before execution. */
export function typeCheck(input: CheckInput): CheckResult {
  const ctx: Ctx = {
    diags: [],
    catalog: input.catalog,
    viewer: input.viewer,
    manifest: input.manifest,
    params: new Map(),
    timeParams: {},
    timeParamStarts: {},
    points: [],
    pluginIds: input.plugin_ids ? new Set(input.plugin_ids) : undefined,
  };
  const valid = validateUnit(input.unit);
  if (!valid.ok) return { ok: false, diagnostics: valid.diagnostics };
  const unit = valid.unit;
  ctx.params = new Map(unit.params.map((p) => [p.name, p]));
  const params = resolveParams(ctx, unit.params, input.params ?? {});
  const flat = flatten(ctx, unit, input.registry, [unit.id]);
  if (!flat) return { ok: false, diagnostics: dedupeDiagnostics(ctx.diags) };
  const anchor = anchorSource(flat, unit.output);
  try {
    ctx.points = resolveClock(input.clock, anchor ? input.manifest.watermarks[anchor] : undefined);
  } catch (error) {
    if (!(error instanceof KernelError)) throw error;
    ctx.diags.push(...error.diagnostics);
  }
  if (ctx.diags.length) return { ok: false, diagnostics: dedupeDiagnostics(ctx.diags) };
  const types = new Map<string, RelationType | undefined>();
  const checked: CheckedNode[] = [];
  for (const f of flat) {
    const node = f.node;
    if (f.alias_of) {
      const t = types.get(f.alias_of);
      types.set(node.id, t);
      if (t)
        checked.push({ node, type: t, input_types: [t], alias_of: f.alias_of, origin: f.origin });
      continue;
    }
    const inputIds =
      node.op === "join"
        ? [node.left, node.right]
        : node.op === "union"
          ? node.inputs
          : node.op === "scan" || node.op === "call"
            ? []
            : [node.input];
    const inputs = inputIds.map((id) => types.get(id));
    if (inputs.some((t) => !t)) {
      types.set(node.id, undefined);
      continue;
    }
    const rels = inputs as RelationType[];
    checkSurvivalConsumer(ctx, node, rels);
    let result: CheckedNode | undefined;
    switch (node.op) {
      case "scan":
        result = checkScan(ctx, node);
        break;
      case "filter":
        result = checkFilter(ctx, node, rels[0]!);
        break;
      case "select":
        result = checkSelect(ctx, node, rels[0]!);
        break;
      case "derive":
        result = checkDerive(ctx, node, rels[0]!);
        break;
      case "dedupe":
        result = checkDedupe(ctx, node, rels[0]!);
        break;
      case "join":
        result = checkJoin(ctx, node, rels[0]!, rels[1]!);
        break;
      case "window":
        result = checkWindow(ctx, node, rels[0]!);
        break;
      case "aggregate":
        result = checkAggregate(ctx, node, rels[0]!);
        break;
      case "union":
        result = checkUnion(ctx, node, rels);
        break;
      case "sort_limit":
        result = checkSortLimit(ctx, node, rels[0]!);
        break;
      case "transform_plugin":
        result = checkPlugin(ctx, node, rels[0]!);
        break;
      case "call":
        throw new Error("call nodes are flattened before checking");
    }
    types.set(node.id, result?.type);
    if (result) checked.push({ ...result, origin: f.origin });
  }
  const output = checked.find((c) => c.node.id === unit.output);
  if (output) checkOutput(ctx, output);
  if (ctx.diags.length || !output) return { ok: false, diagnostics: dedupeDiagnostics(ctx.diags) };
  const vectorized = ctx.points.length > 1;
  const sources = union(...checked.filter((c) => c.scan).map((c) => [c.scan!.source.id]));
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
      params,
      param_defs: unit.params,
      output_columns: outputColumns(output.type, vectorized),
      effective_watermarks: Object.fromEntries(
        sources
          .filter((s) => input.manifest.watermarks[s])
          .map((s) => [s, input.manifest.watermarks[s]!]),
      ),
    },
  };
}
