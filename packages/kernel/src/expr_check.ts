// Scopes, column lookup and expression typing shared by every graph-node checker.

import {
  ARITHMETIC,
  exprChildren,
  exprColumns,
  exprScalar,
  isDate,
  isDateLiteral,
  isValidIsoDate,
  sameFamily,
  valueBranches,
  type Expr,
  type ExprType,
  type ParamDef,
} from "./ir.ts";
import { isTimeParam } from "./linker.ts";
import {
  classifyTimeExpr,
  eventColumns,
  timeExprParams,
  type ClockPoint,
  type TimeBinding,
  type TimeExpr,
} from "./temporal.ts";
import type { CheckInput } from "./type_checker.ts";
import {
  diagnostic,
  type ColumnType,
  type DiagnosticCode,
  type KernelDiagnostic,
  type KGuard,
  type ScalarType,
} from "./types.ts";

export const CLOCK_POINT = "__clock_point";
export const CLOCK_LABEL = "__clock_label";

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
export const CONDITIONAL_HINT =
  "请改用 filter、group_by 或 aggregate 的 measure.where 表达条件汇总，以便内核精确校验子群基数";

export type Fail = (code: DiagnosticCode, message: string, hint?: string) => void;

export const union = <T>(...lists: T[][]): T[] => [...new Set(lists.flat())];
export const isClock = (name: string) => name === CLOCK_LABEL || name === CLOCK_POINT;

export function protection(flags: string[]): Pick<ColumnType, "suppression_flags"> {
  return flags.length ? { suppression_flags: flags } : {};
}

/** A grouping column on the far side of an aggregate; entity-layer aggregates keep org-crop provenance. */
export function dimension(c: ColumnType, keepEntityMeta = false): ColumnType {
  const {
    suppression_flags,
    conditional_derived: _1,
    cross_entity_derived: _2,
    non_null_deps: _3,
    rls_cropped_org,
    cropped_right_org,
    ...plain
  } = c;
  return {
    ...plain,
    role: "dimension",
    ...protection(suppression_flags ?? []),
    ...(keepEntityMeta && rls_cropped_org && { rls_cropped_org: true }),
    ...(keepEntityMeta && cropped_right_org && { cropped_right_org: true }),
  };
}

/** A `case_when` branch selects values by a row condition. */
export function conditionalExpr(e: Expr): boolean {
  const own = e.kind === "case_when" && e.branches.some((b) => exprColumns(b.when).length > 0);
  return own || exprChildren(e).some(conditionalExpr);
}

/** Columns whose nullness a `coalesce` anywhere in `e` can hide. */
export function coalesceRefs(e: Expr): string[] {
  const own = e.kind === "coalesce" ? e.args.flatMap(exprColumns) : [];
  return union(own, ...exprChildren(e).map(coalesceRefs));
}

/** Remaps `non_null_deps` through a projection; an unaddressable dependency makes it conditional. */
export function remapDeps(columns: ColumnType[], to: (n: string) => string | undefined) {
  for (const col of columns) {
    const deps = col.non_null_deps?.map(to);
    if (!deps) continue;
    if (deps.every((d): d is string => d !== undefined)) col.non_null_deps = deps;
    else col.conditional_derived = true;
  }
}

/** Columns an expression or measure resolves against; entity relations also explain withheld PII. */
export interface Scope {
  columns: Record<string, ColumnType>;
  clocked: boolean;
  withheld_pii?: string[];
}

/** A relation-shaped scope that measures can be checked against. */
export interface RowScope extends Scope {
  sensitivity: string[];
  unique_keys: string[][];
  k_guard?: KGuard;
}

export interface Ctx extends CheckInput {
  diags: KernelDiagnostic[];
  defs: Map<string, ParamDef>;
  timeEnds: Record<string, string>;
  timeStarts: Record<string, string>;
  points: ClockPoint[];
}

export function at(ctx: Ctx, nodeId: string): Fail {
  return (code, message, hint) => {
    ctx.diags.push(diagnostic(code, nodeId, message, hint ?? HINT[code] ?? "请按提示修正分析图"));
  };
}

export function internalColumn(rel: Scope, name: string): ColumnType | undefined {
  if (!rel.clocked || !isClock(name)) return undefined;
  const [scalar, title] = name === CLOCK_LABEL ? ["string", "观察时点"] : ["date", "观察时点日期"];
  return {
    scalar: scalar as ScalarType,
    title,
    sensitivity: [],
    role: "dimension",
    public_group_key: true,
  };
}

export function lookup(fail: Fail, rel: Scope, name: string, allowPseudonym: boolean) {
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
export function checkTime(ctx: Ctx, fail: Fail, t: TimeExpr, rel: Scope | undefined): boolean {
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
export function checkBinding(ctx: Ctx, fail: Fail, b: TimeBinding): boolean {
  const times = b.mode === "all_history" ? [] : b.mode === "during" ? [b.from, b.to] : [b.point];
  return times.map((t) => checkTime(ctx, fail, t, undefined)).includes(true);
}

export interface ExprUse {
  clock: boolean;
  refs: Set<string>;
}

export const newUse = (refs: string[] = []): ExprUse => ({ clock: false, refs: new Set(refs) });

const isListParam = (def: ParamDef | undefined) =>
  def?.type === "string_list" || def?.type === "number_list";

/** `listSlot`: the expression is a member of `in_set.values`, the only slot a list param fits. */
export function checkExpr(
  ctx: Ctx,
  fail: Fail,
  rel: Scope,
  e: Expr,
  use: ExprUse,
  allowPseudonym = false,
  listSlot = false,
): ExprType {
  if (e.kind === "lit" && (e.scalar === "date" || e.scalar === "timestamp")) {
    if (typeof e.value !== "string" || !isValidIsoDate(e.value))
      fail("TYPE_MISMATCH", `日期字面量「${String(e.value)}」不是有效的日历日期`);
  } else if (e.kind === "col") {
    use.refs.add(e.name);
    lookup(fail, rel, e.name, allowPseudonym);
  } else if (e.kind === "param" && !ctx.defs.has(e.name))
    fail("REFERENCE_UNKNOWN", `参数「${e.name}」未声明`, "在 params 中声明该参数");
  else if (e.kind === "param" && !listSlot && isListParam(ctx.defs.get(e.name)))
    fail(
      "TYPE_MISMATCH",
      `列表参数「${e.name}」只能作为 IN (...) 的取值`,
      `写作 <列> IN (param(${e.name}))`,
    );
  else if (e.kind === "time_eval") {
    for (const c of eventColumns(e.time)) use.refs.add(c);
    use.clock = checkTime(ctx, fail, e.time, rel) || use.clock;
  }
  const croppedIn = (x: Expr) => exprColumns(x).find((c) => rel.columns[c]?.cropped_right_org);
  const croppedHit =
    (e.kind === "binary" && !ARITHMETIC.has(e.op)) ||
    e.kind === "in_set" ||
    e.kind === "contains" ||
    e.kind === "unary"
      ? croppedIn(e)
      : e.kind === "case_when"
        ? e.branches.map((b) => croppedIn(b.when)).find((c): c is string => c !== undefined)
        : undefined;
  if (croppedHit)
    fail(
      "ORG_ATTRIBUTION_AMBIGUOUS",
      `当前账号仅按部门子树授权，左关联右侧快照不包含同组织下的兄弟部门，不能用「${croppedHit}」判定组织归属`,
      "请改用更细粒度的部门列（如 now_department_id = department_id）判定留存，或使用全组织权限查看",
    );
  const nullCheck = e.kind === "unary" && e.op !== "not" && e.arg.kind === "col";
  const children = exprChildren(e);
  const kids = children.map((c, i) =>
    checkExpr(ctx, fail, rel, c, use, nullCheck, e.kind === "in_set" && i > 0),
  );
  const want = (types: ExprType[], ok: (t: ExprType) => boolean, message: string) => {
    if (!types.every((t) => t === "null" || ok(t))) fail("TYPE_MISMATCH", message);
  };
  const dateCompatible = (t: ExprType, node: Expr) => isDate(t) || isDateLiteral(node);
  const compatible = (a: ExprType, aNode: Expr, b: ExprType, bNode: Expr) =>
    sameFamily(a, b) || (isDate(a) && isDateLiteral(bNode)) || (isDate(b) && isDateLiteral(aNode));
  const [first, second] = [kids[0]!, kids[1]!];
  if (e.kind === "binary" && ARITHMETIC.has(e.op))
    want(kids, (t) => t === "number", `算术运算「${e.op}」的两侧必须是数值`);
  else if (e.kind === "binary" && (e.op === "and" || e.op === "or"))
    want(kids, (t) => t === "boolean", `逻辑运算「${e.op}」的两侧必须是布尔条件`);
  else if (e.kind === "binary") {
    if (!compatible(first, e.left, second, e.right))
      fail("TYPE_MISMATCH", `比较运算两侧类型不一致（${first} 与 ${second}）`);
  } else if (e.kind === "unary" && e.op === "not")
    want(kids, (t) => t === "boolean", "「非」运算的参数必须是布尔条件");
  else if (e.kind === "in_set") {
    if (!kids.slice(1).every((t, i) => compatible(first, e.arg, t, e.values[i]!)))
      fail("TYPE_MISMATCH", "集合成员类型与字段类型不一致");
  } else if (e.kind === "date_diff" || e.kind === "date_trunc" || e.kind === "extract") {
    if (!kids.every((t, i) => t === "null" || dateCompatible(t, children[i]!)))
      fail("TYPE_MISMATCH", `${e.kind} 的参数必须是日期`);
  }
  const scalarOf = (n: string) => (rel.columns[n] ?? internalColumn(rel, n))?.scalar;
  if (e.kind === "case_when") {
    const whens = kids.filter((_, i) => i % 2 === 0 && i < e.branches.length * 2);
    want(whens, (t) => t === "boolean", "case_when 条件必须是布尔表达式");
  }
  if (e.kind === "case_when" || e.kind === "coalesce") {
    const branches = valueBranches(e);
    const types = branches.map((b) => exprScalar(b, scalarOf, ctx.defs));
    const headIdx = types.findIndex((t) => isDate(t));
    const refIdx = headIdx >= 0 ? headIdx : types.findIndex((t) => t !== "null");
    if (refIdx >= 0) {
      const [head, headNode] = [types[refIdx]!, branches[refIdx]!];
      if (!types.every((t, i) => compatible(head, headNode, t, branches[i]!)))
        fail("TYPE_MISMATCH", `${e.kind} 各分支取值类型不一致（${types.join("、")}）`);
    }
  }
  return exprScalar(e, scalarOf, ctx.defs);
}

export function checkPredicate(ctx: Ctx, fail: Fail, rel: Scope, e: Expr, use: ExprUse) {
  const t = checkExpr(ctx, fail, rel, e, use);
  const cropped = [...use.refs].find((c) => rel.columns[c]?.cropped_right_org);
  if (cropped)
    fail(
      "ORG_ATTRIBUTION_AMBIGUOUS",
      `当前账号仅按部门子树授权，左关联右侧快照不包含同组织下的兄弟部门，不能用「${cropped}」筛选或判定组织归属`,
      "请改用更细粒度的部门列（如 now_department_id = department_id）判定留存，或使用全组织权限查看",
    );
  if (t !== "boolean" && t !== "null") fail("TYPE_MISMATCH", "筛选条件必须是布尔表达式");
}

export function taint(rel: RowScope, refs: Iterable<string>): string[] {
  const read = [...refs].flatMap((r) => rel.columns[r]?.sensitivity ?? []);
  return union(rel.sensitivity, read);
}
