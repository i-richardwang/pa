// Scopes, column lookup and expression typing shared by every graph-node checker.

import {
  ARITHMETIC,
  exprChildren,
  exprColumns,
  exprScalar,
  isDate,
  isDateLiteral,
  orderDomain,
  sameFamily,
  valueBranches,
  valueRefs,
  type Expr,
  type ExprType,
} from "./ir.ts";
import {
  isValidIsoDate,
  type ParamDef,
  sameValueUnit,
  type ValueUnit,
} from "../protocol/schema_primitives.ts";
import { additionalGroups } from "./grouping.ts";
import { isTimeParam } from "./linker.ts";
import {
  classifyTimeExpr,
  eventColumns,
  timeExprParams,
  type ClockPoint,
  type TimeBinding,
  type TimeExpr,
} from "./temporal.ts";
import type { GovernancePolicy } from "./policy_validate.ts";
import type { CheckInput } from "./check_context.ts";
import type { Additivity } from "./grain.ts";
import {
  diagnostic,
  own,
  type DiagnosticCode,
  type DiagnosticDisposition,
  type KernelDiagnostic,
  type QuantityKind,
  type ScalarType,
} from "../protocol/types.ts";
import type {
  CohortRelation,
  ColumnType,
  EntityRelation,
  KGuard,
  RelationBase,
  RelationType,
  ScopeTag,
  SourceColumnRef,
} from "./types.ts";

export const CLOCK_POINT = "__clock_point";
export const CLOCK_LABEL = "__clock_label";

const HINT: Partial<Record<DiagnosticCode, string>> = {
  TYPE_MISMATCH: "请检查两侧字段或表达式的数据类型",
  COLUMN_CONFLICT: "请换一个字段名，或设置 right_prefix / as 区分",
  PII_UNAUTHORIZED:
    "当前查看者无实名明细权限；请停止实名明细查询并向用户说明权限限制，禁止编造名单或未经同意擅自改查聚合替代",
  IDENTITY_LEAK_FORBIDDEN: "个人假名键仅可用于关联、去重分区与 count_distinct，请改为聚合后输出",
  ANONYMOUS_ENTITY_JOIN_FORBIDDEN: "请用 survey_summarize 汇总后再按部门等共享维度关联",
  STRICT_ANONYMOUS_FILTER_FORBIDDEN:
    "survey_summarize.where 仅允许安全切片维度的等值/枚举筛选与时间范围；作答换算与条件计数只能引用作答字段",
  STRICT_ANONYMOUS_GROUP_FORBIDDEN: "仅允许按 safe_slice_dimensions 中的维度和问卷时间分组",
  SURVIVAL_REQUIRES_SCOPED_ANCHOR: "请用 attach_survival 按实体键补充到已授权的明细队列上",
  ORG_ATTRIBUTION_AMBIGUOUS: "请在 join 上声明 org_attribution（left / right / explicit）",
  ACCESS_UNAUTHORIZED:
    "当前查看者缺少所需数据访问授权；请停止该受限部分查询并提示用户核对权限（若用户同句明确询问了其他已授权子项，可仅返回已授权子项）",
  ADDITIVITY_VIOLATION: "请在同一统计口径内修正计算。存量按期处理，比率用分子分母重算。",
  K_ANONYMITY_ROW_OUTPUT_FORBIDDEN: "请先 aggregate 到非个体维度；逐人记录只能通过受控下钻查看",
};
export const CONDITIONAL_HINT =
  "请改用 filter、group_by 或 aggregate 的 measure.where 表达条件汇总，以便内核精确校验子群基数";

export type Fail = (
  code: DiagnosticCode,
  message: string,
  hint?: string,
  disposition?: DiagnosticDisposition,
) => void;

export function checkSumOrAverage(fail: Fail, name: string, quantity?: QuantityKind) {
  if (quantity === "rate") fail("ADDITIVITY_VIOLATION", `比率字段「${name}」不可直接求和或平均`);
  if (quantity === "ordinal")
    fail(
      "ADDITIVITY_VIOLATION",
      `序数评分字段「${name}」不可求和或求算术平均`,
      "该字段只声明了顺序，等级间距未定义。请说明限制，并向用户确认是否改看评分分布或其他明确的指标。",
      "ask_user",
    );
}

// A constant can take its context's unit. A column without a declaration cannot.
type ExprUnit = ValueUnit | "constant" | "needs_declaration" | undefined;

interface CheckedExpr {
  scalar: ExprType;
  unit: ExprUnit;
}

/** Operators that keep a value's unit can change its display scale, never its raw unit. */
export function columnUnit(
  fail: Fail,
  name: string,
  scalar: ScalarType,
  declared?: ValueUnit,
  inferred?: ExprUnit,
): Pick<ColumnType, "value_unit"> {
  if (inferred === "needs_declaration" && !declared)
    fail(
      "TYPE_MISMATCH",
      `字段「${name}」对有单位的值做乘除运算，须声明结果的 value_unit`,
      "请按结果的实际单位填写 value_unit，比例可用 percent",
    );
  const inherited =
    inferred === "constant" || inferred === "needs_declaration" ? undefined : inferred;
  const value_unit = declared ?? inherited;
  if (!value_unit) return {};
  if (scalar !== "number") fail("TYPE_MISMATCH", `字段「${name}」为非数值列，不能声明 value_unit`);
  if (declared && inherited && !sameValueUnit(declared, inherited))
    fail(
      "TYPE_MISMATCH",
      `字段「${name}」与原值单位不一致`,
      "请保留基本单位，仅显示倍率可改用 scale",
    );
  return { value_unit };
}

export function productUnit(left: ExprUnit, right: ExprUnit): ExprUnit {
  if (left === "constant" && right === "constant") return "constant";
  return [left, right].some((u) => u && u !== "constant") ? "needs_declaration" : undefined;
}

function commonUnit(fail: Fail, operation: string, inputs: CheckedExpr[]): ExprUnit {
  const units = inputs.map((v) => v.unit).filter((u) => u !== "constant");
  if (!units.length) return "constant";
  if (units.length === 1) return units[0];
  if (!units.every((u) => u !== "needs_declaration")) {
    fail(
      "TYPE_MISMATCH",
      `${operation}无法确定乘除结果与其他值的单位是否一致`,
      "请先在单独的 derive 步骤中为乘除结果声明 value_unit",
    );
    return;
  }
  if (!units.every((u) => sameValueUnit(u, units[0]))) {
    fail(
      "TYPE_MISMATCH",
      `${operation}的取值单位不一致`,
      "请使用基本单位相同的字段，未声明单位的字段不能与有单位的字段混用",
    );
    return;
  }
  return units[0];
}

export const union = <T>(...lists: T[][]): T[] => [...new Set(lists.flat())];
export const isClock = (name: string) => name === CLOCK_LABEL || name === CLOCK_POINT;

export function protection(flags: string[]): Pick<ColumnType, "suppression_flags"> {
  return flags.length ? { suppression_flags: flags } : {};
}

const SCOPE_RANK: Record<ScopeTag, number> = { cropped_org: 1, unreadable: 2 };

/** Lattice max of scope tags: `unreadable > cropped_org > untagged`. */
export function scopeOf(cols: Iterable<ColumnType | undefined>): Pick<ColumnType, "scope_tag"> {
  let tag: ScopeTag | undefined;
  for (const c of cols)
    if (c?.scope_tag && (!tag || SCOPE_RANK[c.scope_tag] > SCOPE_RANK[tag])) tag = c.scope_tag;
  return tag ? { scope_tag: tag } : {};
}

export function guardTaint(
  conditional: boolean,
  crossEntity: boolean,
  deps: string[],
): Pick<ColumnType, "guard_taint"> {
  if (!conditional && !crossEntity && !deps.length) return {};
  return {
    guard_taint: {
      ...(conditional && { conditional: true }),
      ...(crossEntity && { cross_entity: true }),
      ...(deps.length && { non_null_deps: deps }),
    },
  };
}

/** A grouping column on the far side of an aggregate; entity-layer aggregates keep org-crop provenance. */
export function dimension(c: ColumnType, staysEntity = false): ColumnType {
  const { suppression_flags, guard_taint: _taint, drill_source: _drill, scope_tag, ...plain } = c;
  return {
    ...plain,
    role: "dimension",
    ...protection(suppression_flags ?? []),
    ...(staysEntity && scope_tag && { scope_tag }),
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
    const taint = col.guard_taint;
    const deps = taint?.non_null_deps?.map(to);
    if (!deps) continue;
    col.guard_taint = deps.every((d): d is string => d !== undefined)
      ? { ...taint, non_null_deps: deps }
      : { ...taint, conditional: true };
  }
}

/** Columns an expression or measure resolves against; relations also explain withheld fields. */
export interface Scope {
  columns: Record<string, ColumnType>;
  clocked: boolean;
  withheld_pii?: string[];
  withheld_unauthorized?: string[];
}

/** True when `name` occupies `scope`'s logical column namespace (visible or withheld). */
export function hasLogicalColumn(scope: Scope, name: string): boolean {
  return (
    own(scope.columns, name) !== undefined ||
    (scope.withheld_unauthorized?.includes(name) ?? false) ||
    (scope.withheld_pii?.includes(name) ?? false)
  );
}

/** A relation-shaped scope that measures can be checked against. */
export interface RowScope extends Scope {
  unique_keys: string[][];
  k_guard?: KGuard;
}

export interface Ctx extends CheckInput {
  policy: GovernancePolicy;
  diags: KernelDiagnostic[];
  defs: Map<string, ParamDef>;
  resolvedParams: Record<string, unknown>;
  fixed?: ReadonlySet<string>;
  missingPeriods?: Set<string>;
  timeEnds: Record<string, string>;
  timeStarts: Record<string, string>;
  points: ClockPoint[];
}

/** Expands a `dimensions` parameter reference into its validated column list. */
export function resolveDimensionParam(
  ctx: Ctx,
  fail: Fail,
  paramName: string | undefined,
): string[] {
  if (!paramName) return [];
  const def = ctx.defs.get(paramName);
  if (!def) {
    fail(
      "REFERENCE_UNKNOWN",
      `维度参数「${paramName}」未声明`,
      "在 params 中声明 type 为 dimensions 的参数",
    );
    return [];
  }
  if (def.type !== "dimensions") {
    fail(
      "PARAM_INVALID",
      `参数「${paramName}」的类型是 ${def.type}，不能作为分组维度、关联键或输出列列表`,
      "将该参数类型声明为 dimensions",
    );
    return [];
  }
  return additionalGroups(
    (own(ctx.resolvedParams, paramName) as string[] | undefined) ?? [],
    ctx.fixed,
  );
}

export function at(ctx: Ctx, nodeId: string): Fail {
  return (code, message, hint, disposition) => {
    ctx.diags.push(
      diagnostic(code, nodeId, message, hint ?? HINT[code] ?? "请按提示修正分析图", disposition),
    );
  };
}

export function internalColumn(rel: Scope, name: string): ColumnType | undefined {
  if (!rel.clocked || !isClock(name)) return undefined;
  const [scalar, title] = name === CLOCK_LABEL ? ["string", "观察时点"] : ["date", "观察时点日期"];
  return {
    scalar: scalar as ScalarType,
    physical_type: name === CLOCK_LABEL ? "utf8" : "date",
    title,
    nullable: false,
    role: "dimension",
    public_group_key: true,
  };
}

/**
 * The one gate every column read passes through. It rejects `unreadable` columns and raises the
 * reading operator's PC-taint (`use.cropped_org`) on any `cropped_org` read.
 */
export function lookup(
  fail: Fail,
  rel: Scope,
  name: string,
  allowPseudonym: boolean,
  use?: ExprUse,
) {
  const col = own(rel.columns, name) ?? internalColumn(rel, name);
  if (!col && rel.withheld_pii?.includes(name))
    fail("PII_UNAUTHORIZED", `字段「${name}」为实名信息，当前查看者无实名下钻权限`);
  else if (!col && rel.withheld_unauthorized?.includes(name))
    fail("ACCESS_UNAUTHORIZED", `字段「${name}」未获当前查看者授权`);
  else if (!col)
    fail(
      "REFERENCE_UNKNOWN",
      `字段「${name}」在上游结果中不存在`,
      `可用字段：${Object.keys(rel.columns).join("、")}`,
    );
  else if (col.scope_tag === "unreadable")
    fail(
      "ORG_ATTRIBUTION_AMBIGUOUS",
      `当前账号的组织授权有限，左关联右侧快照缺少授权范围外的行，不能读取「${name}」`,
      "请改用更细粒度的部门列（如 now_department_id = department_id）判定留存，或使用全组织权限查看",
    );
  else if (!allowPseudonym && col.identity?.class === "join_only_pseudonym")
    fail("IDENTITY_LEAK_FORBIDDEN", `个人假名键「${name}」只能用于关联、去重与去重计数`);
  if (use && col?.scope_tag === "cropped_org") use.cropped_org = true;
  return col;
}

/** Checks a time expression; returns whether it is relative to the observation clock. */
export function checkTime(
  ctx: Ctx,
  fail: Fail,
  t: TimeExpr,
  rel: Scope | undefined,
  use?: ExprUse,
): boolean {
  const cls = classifyTimeExpr(t);
  if (cls === "event_rel" && !rel)
    fail(
      "TIME_BINDING_INVALID",
      "数据源读取的时间绑定只能使用观察时钟相对或绝对时间，不能引用记录自身事件时间",
      "将事件相对时间移到 derive / filter / join 的 time_eval 或 horizon_guard 中",
    );
  else if (cls === "event_rel")
    for (const c of eventColumns(t)) {
      const col = lookup(fail, rel!, c, false, use);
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

/** What one operator observed while checking: clock use, column refs and `cropped_org` reads. */
export interface ExprUse {
  clock: boolean;
  refs: Set<string>;
  cropped_org: boolean;
}

export const newUse = (refs: string[] = []): ExprUse => ({
  clock: false,
  refs: new Set(refs),
  cropped_org: false,
});

/** Folds an inner operand's observations into its operator's. */
export function absorb(use: ExprUse, own: ExprUse) {
  use.clock ||= own.clock;
  use.cropped_org ||= own.cropped_org;
  for (const r of own.refs) use.refs.add(r);
}

const isListParam = (def: ParamDef | undefined) =>
  def?.type === "string_list" || def?.type === "number_list";

/**
 * String value(s) of a literal or a string/string_list parameter; an open parameter has none yet,
 * and its value is checked once a run binds it.
 */
function extractDomainValues(e: Expr, ctx: Ctx, allowList = false): string[] | undefined {
  if (e.kind === "lit") return typeof e.value === "string" ? [e.value] : undefined;
  if (e.kind === "param") {
    const def = ctx.defs.get(e.name);
    if (def?.type !== "string" && !(allowList && def?.type === "string_list")) return undefined;
    const value = own(ctx.resolvedParams, e.name);
    if (typeof value === "string") return [value];
    if (value === undefined) return [];
    if (Array.isArray(value) && value.every((v): v is string => typeof v === "string"))
      return value;
  }
  return undefined;
}

/** Rejects compared values outside a column's closed `ordered_values` domain at check time. */
function checkClosedDomain(fail: Fail, col: ColumnType | undefined, values: string[] | undefined) {
  if (!col?.ordered_values?.length || !values?.length) return;
  if (col.scope_tag === "unreadable") return;
  const allowed = new Set(col.ordered_values);
  const invalid = [...new Set(values.filter((v) => !allowed.has(v)))];
  if (invalid.length)
    fail(
      "DOMAIN_VIOLATION",
      `字段「${col.title}」的封闭枚举域不包含「${invalid.join("」「")}」`,
      `请从合法取值中选择：${col.ordered_values.join(" / ")}`,
    );
}

export const sameOrder = (a: readonly string[] | undefined, b: readonly string[] | undefined) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * `<` / `<=` / `>` / `>=` over an `ordered_values` column follows its declared order, so the other
 * side is one of its values or a column of the same order. Text order is never a fallback: a value
 * derived from such a column cannot be ordered at all.
 */
function checkDeclaredOrder(
  ctx: Ctx,
  fail: Fail,
  rel: Scope,
  e: Extract<Expr, { kind: "binary" }>,
) {
  const ordered = (name: string) => own(rel.columns, name)?.ordered_values;
  if (!orderDomain(e, ordered)) {
    const derived = [e.left, e.right].flatMap(valueRefs).filter(ordered);
    if (derived.length)
      fail(
        "TYPE_MISMATCH",
        `有序字段「${[...new Set(derived)].join("、")}」经表达式加工后失去声明顺序，不能比较大小`,
        "请直接用该字段与它的合法取值或同一取值域的字段比较",
      );
    return;
  }
  for (const [side, other] of [
    [e.left, e.right],
    [e.right, e.left],
  ] as const) {
    if (side.kind !== "col") continue;
    const col = own(rel.columns, side.name);
    if (!col?.ordered_values) continue;
    const values = extractDomainValues(other, ctx);
    if (values) checkClosedDomain(fail, col, values);
    else if (other.kind !== "col" || !sameOrder(ordered(other.name), col.ordered_values))
      return fail(
        "TYPE_MISMATCH",
        `字段「${side.name}」按声明的取值顺序比较大小，另一侧必须是它的合法取值或同一取值域的字段`,
        "请改为与该字段的某个合法取值比较，或与声明了完全相同 ordered_values 的字段比较",
      );
  }
}

/** `listSlot`: the expression is a member of `in_set.values`, the only slot a list param fits. */
export function checkExpr(
  ctx: Ctx,
  fail: Fail,
  rel: Scope,
  e: Expr,
  use: ExprUse,
  allowPseudonym = false,
  listSlot = false,
): CheckedExpr {
  let unit: ExprUnit = e.kind === "lit" || e.kind === "param" ? "constant" : undefined;
  if (e.kind === "lit" && (e.scalar === "date" || e.scalar === "timestamp")) {
    if (typeof e.value !== "string" || !isValidIsoDate(e.value))
      fail("TYPE_MISMATCH", `日期字面量「${String(e.value)}」不是有效的日历日期`);
  } else if (e.kind === "col") {
    use.refs.add(e.name);
    unit = lookup(fail, rel, e.name, allowPseudonym, use)?.value_unit;
  } else if (e.kind === "param" && !ctx.defs.has(e.name))
    fail("REFERENCE_UNKNOWN", `参数「${e.name}」未声明`, "在 params 中声明该参数");
  else if (e.kind === "param" && ctx.defs.get(e.name)?.type === "dimensions")
    fail(
      "TYPE_MISMATCH",
      `维度列表参数「${e.name}」不能用于行级表达式`,
      "dimensions 参数只能用于 aggregate / survey_summarize 的 by、join 的 on 或 select 的 cols",
    );
  else if (e.kind === "param" && !listSlot && isListParam(ctx.defs.get(e.name)))
    fail(
      "TYPE_MISMATCH",
      `列表参数「${e.name}」只能作为 IN (...) 的取值`,
      `写作 <列> IN (param(${e.name}))`,
    );
  else if (e.kind === "time_eval") {
    for (const c of eventColumns(e.time)) use.refs.add(c);
    use.clock = checkTime(ctx, fail, e.time, rel, use) || use.clock;
  }
  const nullCheck = e.kind === "unary" && e.op !== "not" && e.arg.kind === "col";
  const children = exprChildren(e);
  const operands = children.map((c, i) =>
    checkExpr(ctx, fail, rel, c, use, nullCheck, e.kind === "in_set" && i > 0),
  );
  const kids = operands.map((v) => v.scalar);
  const want = (types: ExprType[], ok: (t: ExprType) => boolean, message: string) => {
    if (!types.every((t) => t === "null" || ok(t))) fail("TYPE_MISMATCH", message);
  };
  const dateCompatible = (t: ExprType, node: Expr) => isDate(t) || isDateLiteral(node);
  const compatible = (a: ExprType, aNode: Expr, b: ExprType, bNode: Expr) =>
    sameFamily(a, b) || (isDate(a) && isDateLiteral(bNode)) || (isDate(b) && isDateLiteral(aNode));
  const [first, second] = [kids[0]!, kids[1]!];
  if (e.kind === "binary" && ARITHMETIC.has(e.op)) {
    want(kids, (t) => t === "number", `算术运算「${e.op}」的两侧必须是数值`);
    if (e.op === "+" || e.op === "-") unit = commonUnit(fail, `运算「${e.op}」`, operands);
    else unit = productUnit(operands[0]!.unit, operands[1]!.unit);
  } else if (e.kind === "binary" && (e.op === "and" || e.op === "or"))
    want(kids, (t) => t === "boolean", `逻辑运算「${e.op}」的两侧必须是布尔条件`);
  else if (e.kind === "binary") {
    if (!compatible(first, e.left, second, e.right))
      fail("TYPE_MISMATCH", `比较运算两侧类型不一致（${first} 与 ${second}）`);
    else if (e.op === "eq" || e.op === "neq") {
      if (e.left.kind === "col")
        checkClosedDomain(fail, own(rel.columns, e.left.name), extractDomainValues(e.right, ctx));
      if (e.right.kind === "col")
        checkClosedDomain(fail, own(rel.columns, e.right.name), extractDomainValues(e.left, ctx));
    } else checkDeclaredOrder(ctx, fail, rel, e);
  } else if (e.kind === "unary" && e.op === "not")
    want(kids, (t) => t === "boolean", "「非」运算的参数必须是布尔条件");
  else if (e.kind === "in_set") {
    if (!kids.slice(1).every((t, i) => compatible(first, e.arg, t, e.values[i]!)))
      fail("TYPE_MISMATCH", "集合成员类型与字段类型不一致");
    else if (e.arg.kind === "col")
      checkClosedDomain(
        fail,
        own(rel.columns, e.arg.name),
        e.values.flatMap((v) => extractDomainValues(v, ctx, true) ?? []),
      );
  } else if (e.kind === "date_diff" || e.kind === "date_trunc" || e.kind === "extract") {
    if (!kids.every((t, i) => t === "null" || dateCompatible(t, children[i]!)))
      fail("TYPE_MISMATCH", `${e.kind} 的参数必须是日期`);
  }
  const scalarOf = (n: string) => (own(rel.columns, n) ?? internalColumn(rel, n))?.scalar;
  if (e.kind === "case_when" || e.kind === "coalesce") {
    const isWhen = (i: number) =>
      e.kind === "case_when" && i % 2 === 0 && i < e.branches.length * 2;
    if (e.kind === "case_when") {
      const whens = kids.filter((_, i) => isWhen(i));
      want(whens, (t) => t === "boolean", "case_when 条件必须是布尔表达式");
    }
    const branches = valueBranches(e);
    const values = operands.filter((_, i) => !isWhen(i));
    const types = values.map((v) => v.scalar);
    unit = commonUnit(fail, e.kind, values);
    const headIdx = types.findIndex((t) => isDate(t));
    const refIdx = headIdx >= 0 ? headIdx : types.findIndex((t) => t !== "null");
    if (refIdx >= 0) {
      const [head, headNode] = [types[refIdx]!, branches[refIdx]!];
      if (!types.every((t, i) => compatible(head, headNode, t, branches[i]!)))
        fail("TYPE_MISMATCH", `${e.kind} 各分支取值类型不一致（${types.join("、")}）`);
    }
  }
  const scalar = exprScalar(e, scalarOf, ctx.defs);
  if (scalar === "boolean" && operands.some((v) => v.unit === "needs_declaration"))
    fail(
      "TYPE_MISMATCH",
      "条件中的乘除结果缺少单位",
      "请先在单独的 derive 步骤中为乘除结果声明 value_unit",
    );
  else if (scalar === "boolean" && (e.kind === "binary" || e.kind === "in_set"))
    commonUnit(fail, "比较运算", operands);
  return { scalar, unit };
}

export function checkPredicate(ctx: Ctx, fail: Fail, rel: Scope, e: Expr, use: ExprUse) {
  const { scalar: t } = checkExpr(ctx, fail, rel, e, use);
  if (t !== "boolean" && t !== "null") fail("TYPE_MISMATCH", "筛选条件必须是布尔表达式");
}

export function originsOf(cols: Iterable<ColumnType | undefined>): Pick<ColumnType, "origins"> {
  const seen = new Map<string, SourceColumnRef>();
  for (const c of cols) {
    if (!c?.origins) continue;
    for (const ref of c.origins) seen.set(`${ref.source}\0${ref.column}`, ref);
  }
  if (!seen.size) return {};
  const origins = [...seen.values()].sort((a, b) =>
    a.source === b.source
      ? a.column < b.column
        ? -1
        : a.column > b.column
          ? 1
          : 0
      : a.source < b.source
        ? -1
        : 1,
  );
  return { origins };
}

export function originsToMap(
  origins: readonly SourceColumnRef[] | undefined,
): Record<string, string[]> {
  if (!origins?.length) return {};
  const map = new Map<string, Set<string>>();
  for (const { source, column } of origins) {
    let set = map.get(source);
    if (!set) {
      set = new Set();
      map.set(source, set);
    }
    set.add(column);
  }
  return Object.fromEntries(
    [...map.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([source, cols]) => [source, [...cols].sort()]),
  );
}

export function mergeAccessed(
  ...maps: (Readonly<Record<string, readonly string[]>> | undefined)[]
): Record<string, string[]> {
  const merged = new Map<string, Set<string>>();
  for (const map of maps) {
    if (!map) continue;
    for (const [source, cols] of Object.entries(map)) {
      let set = merged.get(source);
      if (!set) {
        set = new Set();
        merged.set(source, set);
      }
      for (const col of cols) set.add(col);
    }
  }
  return Object.fromEntries(
    [...merged.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([source, cols]) => [source, [...cols].sort()]),
  );
}

export function absorbAccessed(
  base: Readonly<Record<string, readonly string[]>>,
  cols: Iterable<ColumnType | undefined>,
): Record<string, string[]> {
  const maps: Record<string, string[]>[] = [];
  for (const col of cols) {
    if (col?.origins?.length) maps.push(originsToMap(col.origins));
  }
  return mergeAccessed(base, ...maps);
}

export function colsOf(rel: Scope, refs: Iterable<string>): (ColumnType | undefined)[] {
  const out: (ColumnType | undefined)[] = [];
  for (const ref of refs) out.push(own(rel.columns, ref));
  return out;
}

/**
 * PC-taint of a non-passthrough entity operator: any tainted input, or any `cropped_org` read.
 * Only pure passthroughs (`select`, `union(all)`) carry the inputs' taint without this rule.
 */
export function orgTaint(
  use: ExprUse,
  ...inputs: EntityRelation[]
): Pick<EntityRelation, "org_tainted"> {
  return use.cropped_org || inputs.some((r) => r.org_tainted) ? { org_tainted: true } : {};
}

export function cohortLayer(
  flags: string[],
  rowFlags: string[],
  k: number,
  fromAnonymous: boolean,
): Omit<CohortRelation, keyof RelationBase> {
  return {
    layer: "cohort",
    suppression_flags: flags,
    row_suppression_flags: rowFlags,
    k_anonymity: k,
    from_anonymous: fromAnonymous,
  };
}

export function rejectCrossEntity(
  fail: Fail,
  input: RowScope,
  refs: Iterable<string>,
  what: string,
) {
  if (!input.k_guard) return;
  const bad = [
    ...new Set([...refs].filter((r) => own(input.columns, r)?.guard_taint?.cross_entity)),
  ];
  if (bad.length)
    fail(
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      `含小样本匿名保护的数据不能在${what}中引用跨个体窗口复制字段「${bad.join("、")}」`,
      CONDITIONAL_HINT,
    );
}

/** Relabeling that would hide stock / rate semantics behind an explicit `quantity`. */
export function relabelViolation(
  fail: Fail,
  what: string,
  inferred: Additivity,
  explicit: QuantityKind,
) {
  fail(
    "ADDITIVITY_VIOLATION",
    `${what}的取值是${inferred.quantity === "stock" ? "存量" : "比率"}，不能改标为「${explicit}」`,
    "移除 quantity 或改用与取值一致的类型；比率请由分子分母相除得到",
  );
}

export function remapDrill(col: ColumnType, to: (key: string) => string | undefined) {
  const source = col.drill_source;
  if (!source) return;
  const group_bindings = [];
  for (const binding of source.group_bindings) {
    const output_key = to(binding.output_key);
    if (!output_key) {
      delete col.drill_source;
      return;
    }
    group_bindings.push({ ...binding, output_key });
  }
  col.drill_source = { ...source, group_bindings };
}

export function refine(
  input: RelationType,
  patch: Partial<RelationBase>,
  use: ExprUse | undefined,
): RelationType {
  if (input.layer === "entity") return { ...input, ...patch, ...(use && orgTaint(use, input)) };
  return { ...input, ...patch };
}
