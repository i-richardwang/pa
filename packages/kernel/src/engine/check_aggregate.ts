// Aggregation and suppression: strict-anonymous survey summaries, measures and entity/cohort
// aggregates, the drilldown projection they publish, and the suppression contract a cached result
// is bound to.

import { anonymousKey, orgColumns } from "./catalog.ts";
import {
  absorb,
  absorbAccessed,
  at,
  checkBinding,
  checkExpr,
  checkSumOrAverage,
  checkPredicate,
  cohortLayer,
  colsOf,
  columnUnit,
  CONDITIONAL_HINT,
  dimension,
  hasLogicalColumn,
  isClock,
  lookup,
  newUse,
  orgTaint,
  originsOf,
  outputColumn,
  RECORDS_HINT,
  productUnit,
  protection,
  rejectCrossEntity,
  relabelViolation,
  scopeOf,
  type Ctx,
  type ExprUse,
  type Fail,
  type RowScope,
} from "./expr_check.ts";
import {
  additivity,
  exprNullable,
  hasNonNullPeriod,
  nonNullPeriod,
  inferQuantity,
  measureStock,
  settleQuantity,
  uniqueKeys,
  type Additivity,
} from "./grain.ts";
import {
  defaultPhysicalType,
  exprColumns,
  leafColumns,
  measureLeaves,
  measureValueColumn,
  bindGrouping,
  type AggregateNode,
  type Expr,
  type MeasureSpec,
  type SurveySummarizeNode,
} from "./ir.ts";
import { bindingSpansPeriods, checkPublished, findSource, readSource } from "./source_read.ts";
import {
  belowK,
  countsKey,
  inheritedSuppression,
  measureGuard,
  missingGuardColumns,
  suppressionPlanner,
  type AggregateSuppression,
} from "./suppression.ts";
import { classifyTimeExpr } from "./temporal.ts";
import type { CheckedNode, NodeCheck } from "./check_context.ts";
import {
  UNSUMMABLE_STOCK,
  type ColumnType,
  type DrillLineage,
  type EntityRelation,
  type KGuard,
  type RelationBase,
  type RelationType,
  type SuppressionContract,
  type SuppressionGate,
} from "./types.ts";
import { own } from "../protocol/types.ts";
import { canonical } from "../protocol/schema_primitives.ts";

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

function nonEmpty(fail: Fail, groupBy: string[], measures: object) {
  if (!groupBy.length && !Object.keys(measures).length)
    fail("GRAPH_INVALID", "汇总节点至少需要一个分组字段或一个指标", "补充 group_by 或 measures");
}

export function checkSurveySummarize(ctx: Ctx, node: SurveySummarizeNode): NodeCheck | undefined {
  const fail = at(ctx, node.id);
  const governed = findSource(ctx, fail, node.source);
  if (!governed) return undefined;
  const { source, policy } = governed;
  if (policy.privacy_tier !== "strict_anonymous") {
    fail("GRAPH_INVALID", `「${source.title}」不是强匿名问卷`, "请改用 scan 读取");
    return undefined;
  }
  const dynamic = node.with_group_by ? ctx.group_by : [];
  const resolvedNode = bindGrouping(node, ctx.group_by);
  const groupBy = resolvedNode.group_by;
  nonEmpty(fail, groupBy, node.measures);
  const bindingClock = checkBinding(ctx, fail, node.time);
  checkPublished(ctx, fail, source, node.time);
  const spans = bindingSpansPeriods(ctx, source, node.time);
  const read = readSource(ctx, node.id, governed, node.time, bindingClock, spans);
  if (read.piiImplicit.length) {
    fail(
      "PII_UNAUTHORIZED",
      `强匿名问卷「${source.title}」的默认规则或治理键引用了实名列「${read.piiImplicit.join("、")}」`,
    );
    return undefined;
  }
  const key = anonymousKey(source);
  if (!key) {
    fail("CATALOG_INVALID", `强匿名问卷「${source.title}」缺少匿名作答键`);
    return undefined;
  }
  const k = policy.k_anonymity;
  if (!Number.isInteger(k) || k < 2)
    fail("CATALOG_INVALID", `强匿名问卷「${source.title}」的 k_anonymity 必须为不小于 2 的整数`);
  const unsafeSlice = (c: string) => {
    const governance = own(policy.columns, c);
    const personal = !!governance?.personal_identity || !!own(source.columns, c)?.identity;
    return !governance || governance.pii || personal || c === key;
  };
  for (const dim of policy.strict_slice_keys)
    if (unsafeSlice(dim))
      fail(
        "CATALOG_INVALID",
        `强匿名问卷「${source.title}」的 safe_slice_dimensions 不能包含身份键或实名列「${dim}」`,
      );
  const slices = new Set(policy.strict_slice_keys.filter((c) => !unsafeSlice(c)));
  const isTime = (c: string) => c === source.time_column && !unsafeSlice(c);
  const answers = new Set(
    policy.strict_answer_keys.filter(
      (n) =>
        Object.hasOwn(read.columns, n) &&
        !unsafeSlice(n) &&
        !slices.has(n) &&
        n !== source.time_column,
    ),
  );
  const isWithheld = (r: string) =>
    read.withheld.includes(r) || read.withheldUnauthorized.includes(r);
  const answersOnly = (what: string, refs: Iterable<string>) => {
    const other = [...refs].filter((r) => !answers.has(r) && !isWithheld(r));
    if (other.length)
      fail(
        "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
        `${what}只能引用作答字段，不能引用「${other.join("、")}」`,
      );
  };
  const baseColumns = { ...read.columns };
  const baseRows: RowScope = {
    columns: baseColumns,
    clocked: bindingClock,
    withheld_pii: read.withheld,
    withheld_unauthorized: read.withheldUnauthorized,
    unique_keys: [],
  };
  const rows: RowScope = { ...baseRows, columns: read.columns };
  const use = newUse(groupBy);
  for (const [name, def] of Object.entries(node.answer_derive ?? {})) {
    if (hasLogicalColumn(rows, name)) fail("COLUMN_CONFLICT", `作答换算「${name}」与已有字段重名`);
    const local = newUse();
    const { scalar: t, unit } = checkExpr(ctx, fail, baseRows, def.expr, local);
    absorb(use, local);
    answersOnly(`作答换算「${name}」`, local.refs);
    const inferred = inferQuantity(def.expr, (n) => own(baseColumns, n));
    const settled = settleQuantity(inferred, def.quantity);
    if (!settled) relabelViolation(fail, `作答换算「${name}」`, inferred, def.quantity!);
    const scalar = t === "null" ? "string" : t;
    const physical = defaultPhysicalType(scalar);
    rows.columns[name] = {
      scalar,
      ...(physical && { physical_type: physical }),
      title: def.title ?? name,
      ...columnUnit(fail, name, scalar, def.value_unit, unit),
      ...additivity(settled ?? inferred),
      nullable: exprNullable(def.expr, (n) => own(baseColumns, n)),
      ...originsOf(colsOf(baseRows, local.refs)),
      role: "dimension",
    };
  }
  for (const name of Object.keys(node.answer_derive ?? {})) answers.add(name);
  if (node.where) {
    checkPredicate(ctx, fail, baseRows, node.where, use);
    if (
      !exprColumns(node.where).some(isWithheld) &&
      !strictSafe(node.where, (c) => slices.has(c), isTime)
    )
      fail(
        "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
        "强匿名问卷只允许安全切片维度的等值/枚举筛选（可用「且」组合）与时间范围筛选；禁止「非」「不等于」、非安全字段或跨字段「或」",
      );
  }
  const out: Record<string, ColumnType> = {};
  const groups = groupBy.filter((g) => !isClock(g));
  for (const g of groups) {
    const col = lookup(fail, rows, g, false);
    if (col && !slices.has(g) && !isTime(g))
      fail("STRICT_ANONYMOUS_GROUP_FORBIDDEN", `强匿名问卷不能按非安全维度「${g}」分组`);
    if (col) out[g] = dimension(col);
  }
  const guard: KGuard | undefined = k > 0 ? { key, k } : undefined;
  const planner = suppressionPlanner(node.id, guard && belowK(guard, []));
  const grouping: GroupingProof = {
    fixed: node.group_by,
    open: node.with_group_by,
    dynamic,
    required: new Set(),
  };
  const masks: AggregateSuppression["measures"] = {};
  for (const [name, m] of Object.entries(node.measures)) {
    if (own(out, name)) fail("COLUMN_CONFLICT", `指标「${name}」与分组字段重名`);
    const local = newUse();
    const value = checkMeasure(ctx, fail, rows, grouping, name, m, local);
    absorb(use, local);
    for (const part of measureLeaves(m)) {
      answersOnly(`指标「${name}」的条件`, part.where ? exprColumns(part.where) : []);
      answersOnly(`指标「${name}」`, countsKey(part, key) ? [] : leafColumns(part));
    }
    const flag = guard && planner.allocate([measureGuard(m, guard, () => [], true)]);
    if (flag) masks[name] = flag;
    out[name] = measureColumn(fail, m, name, value, rows, groupBy, local, flag);
  }
  const clocked = bindingClock || use.clock;
  const keptOrg = orgColumns(source.org_scope).filter((c) => groupBy.includes(c));
  const flags = planner.flags.map((f) => f.name);
  const orgContext = node.alias_org_context ?? source.org_scope!.context_label;
  return {
    node: resolvedNode,
    input_types: [],
    scan: { ...read.plan, clock_relative: clocked },
    ...(guard && { suppression: { flags: planner.flags, measures: masks } }),
    ...(grouping.required.size && { required_dimensions: [...grouping.required] }),
    type: {
      columns: out,
      clocked,
      explicit_columns: true,
      org_context: keptOrg.length ? orgContext : null,
      org_columns: keptOrg,
      accessed_sources: absorbAccessed(read.accessed_sources, colsOf(rows, use.refs)),
      unique_keys: uniqueKeys([groups]),
      sources: [source.id],
      ...cohortLayer(flags, planner.rowFlags, k, true),
    },
  };
}

interface MeasureValue extends Pick<ColumnType, "scalar" | "value_unit"> {
  source?: ColumnType;
}

interface GroupingProof {
  open?: true;
  fixed: string[];
  dynamic: string[];
  required: Set<string>;
}

function checkMeasure(
  ctx: Ctx,
  fail: Fail,
  input: RowScope,
  grouping: GroupingProof,
  name: string,
  m: MeasureSpec,
  use: ExprUse,
): MeasureValue {
  if (m.op === "safe_ratio") {
    const num = checkMeasure(ctx, fail, input, grouping, `${name}.numerator`, m.numerator, use);
    const den = checkMeasure(ctx, fail, input, grouping, `${name}.denominator`, m.denominator, use);
    if (num.scalar !== "number" || den.scalar !== "number")
      fail(
        "TYPE_MISMATCH",
        `指标「${name}」的比率分子与分母必须是数值（当前为 ${num.scalar} / ${den.scalar}）`,
      );
    const unit = productUnit(num.value_unit, den.value_unit);
    return { scalar: "number", ...columnUnit(fail, name, "number", m.value_unit, unit) };
  }
  const local = newUse();
  const whereType = m.where && checkExpr(ctx, fail, input, m.where, local).scalar;
  if (whereType && whereType !== "boolean" && whereType !== "null")
    fail("TYPE_MISMATCH", `指标「${name}」的 where 必须是布尔条件`);
  const counting = m.op === "count" || m.op === "count_distinct";
  const col = m.column ? lookup(fail, input, m.column, counting, local) : undefined;
  const cols = leafColumns(m);
  for (const c of cols) local.refs.add(c);
  rejectCrossEntity(fail, input, local.refs, `指标「${name}」`);
  const other = m.op === "corr" ? lookup(fail, input, m.column_b, false, local) : undefined;
  absorb(use, local);
  if (other && other.scalar !== "number")
    fail(
      "TYPE_MISMATCH",
      `指标「${name}」需要数值字段，「${m.op === "corr" && m.column_b}」不是数值`,
    );
  const conditional = cols.filter((c) => own(input.columns, c)?.guard_taint?.conditional);
  if (input.k_guard && conditional.length)
    fail(
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      `含小样本匿名保护的数据不能对按条件挑选取值的派生列「${conditional.join("、")}」直接汇总`,
      CONDITIONAL_HINT,
    );
  if (col && ["sum", "avg", "quantile", "corr"].includes(m.op) && col.scalar !== "number")
    fail("TYPE_MISMATCH", `指标「${name}」需要数值字段，「${m.column}」不是数值`);
  if (m.op === "sum" || m.op === "avg") checkSumOrAverage(fail, m.column, col?.quantity);
  if (col?.quantity === "stock" && m.op === "sum") {
    const stock = col.stock ?? UNSUMMABLE_STOCK;
    if (stock.kind === "unsummable")
      fail(
        "ADDITIVITY_VIOLATION",
        `存量字段「${m.column}」经关联扩行、合并、窗口或未证明粒度的加工后可能重复计数，禁止直接求和`,
        "请先按实体去重，或在扩行前完成存量汇总",
      );
    else if (
      stock.kind === "per_period" &&
      !hasNonNullPeriod(grouping.fixed, stock.period, input.columns)
    ) {
      const period = nonNullPeriod(grouping.dynamic, stock.period, input.columns);
      if (period) grouping.required.add(period);
      else {
        if (grouping.open && ctx.missingPeriods) {
          const key = nonNullPeriod(Object.keys(input.columns), stock.period, input.columns);
          if (key) ctx.missingPeriods.add(key);
        }
        fail(
          "ADDITIVITY_VIOLATION",
          `存量字段「${m.column}」跨多个快照期直接求和会重复计数`,
          "请按对应时间列分组，或先按实体去重到单期",
        );
      }
    }
  }
  const scalar = m.op === "min" || m.op === "max" ? (col?.scalar ?? "number") : "number";
  const source = measureValueColumn(m) ? col : undefined;
  return { scalar, source, ...columnUnit(fail, name, scalar, m.value_unit, source?.value_unit) };
}

/** A stock summed per period stays a stock of that period, so a later cross-period sum fails. */
function measureColumn(
  fail: Fail,
  m: MeasureSpec,
  name: string,
  { scalar, source: valueCol, value_unit }: MeasureValue,
  input: RowScope,
  groupBy: string[],
  use: ExprUse,
  flag: string | undefined,
): ColumnType {
  const inferred: Additivity = { quantity: m.op === "safe_ratio" ? "rate" : valueCol?.quantity };
  const settled = settleQuantity(inferred, m.quantity);
  if (!settled) relabelViolation(fail, `指标「${name}」`, inferred, m.quantity!);
  const kind = (settled ?? inferred).quantity;
  const stock = kind === "stock" ? measureStock(valueCol, groupBy, input) : undefined;
  const refCols = [...use.refs].flatMap((r) => own(input.columns, r) ?? []);
  const counted = m.op === "count" || m.op === "count_distinct";
  const physical = counted ? "int64" : defaultPhysicalType(scalar);
  // An extreme of an ordered column is one of its values, so it keeps their order downstream.
  const ordered = (m.op === "min" || m.op === "max") && valueCol?.ordered_values;
  return {
    scalar,
    ...(physical && { physical_type: physical }),
    title: m.title ?? name,
    ...(value_unit && { value_unit }),
    ...additivity({ quantity: kind, stock }),
    ...(ordered && { ordered_values: ordered }),
    nullable: !counted,
    ...scopeOf(refCols),
    ...originsOf(refCols),
    role: "measure",
    ...protection(flag ? [flag] : []),
  };
}

function conjuncts(expr?: Expr): string[] {
  if (!expr) return [];
  return expr.kind === "binary" && expr.op === "and"
    ? [...conjuncts(expr.left), ...conjuncts(expr.right)]
    : [canonical(expr)];
}

function drillKind(
  m: MeasureSpec,
  input: EntityRelation,
  unique: boolean,
): DrillLineage["kind"] | undefined {
  if (m.op !== "safe_ratio") {
    if (input.repeats_records && m.op === "count_distinct") return;
    const primary = input.primary_key;
    const person = unique && primary && input.columns[primary]?.identity?.person;
    return person && (m.op === "count" || (m.op === "count_distinct" && m.column === primary))
      ? "people"
      : "records";
  }
  const { numerator: n, denominator: d } = m;
  if (
    (n.op !== "count" && n.op !== "count_distinct") ||
    n.op !== d.op ||
    n.column !== d.column ||
    (n.op === "count_distinct" && input.repeats_records)
  )
    return;
  const conditions = new Set(conjuncts(n.where));
  return conjuncts(d.where).every((c) => conditions.has(c)) ? "denominator" : undefined;
}

export function measureRowFilter(m: MeasureSpec, input: EntityRelation): Expr | undefined {
  if (m.op === "safe_ratio") return measureRowFilter(m.denominator, input);
  let filter = m.where;
  for (const name of leafColumns(m)) {
    if (!own(input.columns, name)?.nullable) continue;
    const present: Expr = { kind: "unary", op: "is_not_null", arg: { kind: "col", name } };
    filter = filter ? { kind: "binary", op: "and", left: filter, right: present } : present;
  }
  return filter;
}

export function checkAggregate(ctx: Ctx, node: AggregateNode, input: RelationType): NodeCheck {
  const fail = at(ctx, node.id);
  const dynamic = node.with_group_by ? ctx.group_by : [];
  const resolvedNode = bindGrouping(node, ctx.group_by);
  const groupBy = resolvedNode.group_by;
  nonEmpty(fail, groupBy, node.measures);
  const entity = input.layer === "entity" ? input : undefined;
  const cohort = input.layer === "cohort" ? input : undefined;
  const columns: Record<string, ColumnType> = {};
  const use = newUse(groupBy);
  const groups = groupBy.filter((g) => !isClock(g));
  const groupCols: [string, ColumnType][] = [];
  let entityGroup: string | undefined;
  for (const g of groups) {
    const col = outputColumn(ctx, node.id, input, g, use);
    const id = col?.identity;
    const individual =
      col?.row_identifying || (id && (id.person || entity?.row_entities.includes(id.entity)));
    if (entity && individual) entityGroup ??= g;
    if (col) groupCols.push([g, col]);
  }
  const staysEntity = !!(entity && entityGroup);
  if (entityGroup && entity?.k_guard)
    fail(
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      `受保护明细不能按个体键「${entityGroup}」汇总`,
      RECORDS_HINT,
    );
  const guard = entityGroup ? undefined : entity?.k_guard;
  if (guard) rejectCrossEntity(fail, input, groups, "分组字段");
  // Masking a group's measures still publishes its key; non-public keys must not appear below k.
  const exposed = !!guard && groups.some((g) => !own(input.columns, g)?.public_group_key);
  const deps = (c: string) => own(input.columns, c)?.guard_taint?.non_null_deps ?? [];
  const hiddenRows = cohort?.row_suppression_flags ?? [];
  const planner = suppressionPlanner(
    node.id,
    guard
      ? belowK(guard, [])
      : hiddenRows.length
        ? { kind: "all_hidden", flags: hiddenRows }
        : undefined,
  );
  const grouping: GroupingProof = {
    fixed: node.group_by,
    open: node.with_group_by,
    dynamic,
    required: new Set(),
  };
  for (const [g, col] of groupCols) {
    const flags = col.suppression_flags;
    const flag = flags?.length ? planner.allocate([{ kind: "group_key", flags }]) : undefined;
    columns[g] = dimension(col, staysEntity, flag);
  }
  const masks: AggregateSuppression["measures"] = {};
  for (const [name, m] of Object.entries(node.measures)) {
    if (own(columns, name)) fail("COLUMN_CONFLICT", `指标「${name}」与分组字段重名`);
    const local = newUse();
    const value = checkMeasure(ctx, fail, input, grouping, name, m, local);
    absorb(use, local);
    const support = guard && measureGuard(m, guard, deps, false);
    for (const c of support ? missingGuardColumns(support, input.columns) : [])
      fail(
        "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
        `指标「${name}」的匿名支持度依赖字段「${c}」已不在上游结果中`,
        CONDITIONAL_HINT,
      );
    const flag = planner.allocate([
      ...(support ? [support] : []),
      ...(cohort ? inheritedSuppression(cohort, m) : []),
    ]);
    if (flag) masks[name] = flag;
    columns[name] = measureColumn(fail, m, name, value, input, groupBy, local, flag);
  }
  const crossClock = use.clock && !input.clocked;
  const keptOrg = input.org_columns.filter((c) => groupBy.includes(c));
  const flags = planner.flags.map((f) => f.name);
  const common: RelationBase = {
    columns,
    clocked: input.clocked || use.clock,
    explicit_columns: true,
    org_context: keptOrg.length ? input.org_context : null,
    org_columns: keptOrg,
    accessed_sources: absorbAccessed(input.accessed_sources, colsOf(input, use.refs)),
    unique_keys: uniqueKeys([groups]),
    sources: input.sources,
  };
  if (entity?.drillable_base && !staysEntity && !crossClock) {
    const primary = entity.primary_key;
    const keys = new Set([...groups, primary]);
    const unique_entity =
      !!primary && entity.unique_keys.some((key) => key.every((k) => keys.has(k)));
    const group_bindings = groups.map((group_key) => ({ group_key, output_key: group_key }));
    for (const [measure_key, m] of Object.entries(node.measures)) {
      const kind = drillKind(m, entity, unique_entity);
      if (kind)
        columns[measure_key]!.drill_source = {
          agg_node_id: node.id,
          measure_key,
          group_bindings,
          unique_entity,
          kind,
        };
    }
  }
  const k = cohort ? cohort.k_anonymity : (guard?.k ?? 0);
  const type: RelationType =
    entity && entityGroup
      ? {
          ...common,
          layer: "entity",
          row_entities: entity.row_entities,
          primary_key: entityGroup,
          withheld_pii: entity.withheld_pii,
          drillable_base: false,
          ...orgTaint(use, entity),
        }
      : { ...common, ...cohortLayer(flags, planner.rowFlags, k, !!cohort?.from_anonymous) };
  const suppression: AggregateSuppression | undefined =
    flags.length || exposed
      ? {
          flags: planner.flags,
          measures: masks,
          ...(exposed && guard && { min_support: guard }),
        }
      : undefined;
  return {
    node: resolvedNode,
    input_types: [input],
    cross_clock: crossClock,
    suppression,
    ...(grouping.required.size && { required_dimensions: [...grouping.required] }),
    type,
  };
}

/**
 * Every k-anonymity threshold a checked graph enforces: the `k_anonymity` of each source it reads,
 * and the gate of each aggregate, survey summary and immature-sample censor.
 */
export function suppressionContract(nodes: CheckedNode[]): SuppressionContract {
  const source_k: Record<string, number> = {};
  const gates: SuppressionGate[] = [];
  for (const c of nodes) {
    if (c.alias_of) continue;
    const { node, type, scan, suppression } = c;
    if (scan) source_k[scan.source.id] = scan.k_anonymity;
    const censor =
      (node.op === "join" || node.op === "attach_survival") &&
      node.horizon_guard?.policy === "exclude_immature";
    if (node.op !== "aggregate" && node.op !== "survey_summarize" && !censor) continue;
    gates.push({
      node_id: node.id,
      k: type.layer === "cohort" ? type.k_anonymity : (type.k_guard?.k ?? 0),
      having_min_support: !!suppression?.min_support,
      masked_columns: Object.keys(type.columns)
        .filter((key) => type.columns[key]!.suppression_flags?.length)
        .sort(),
    });
  }
  const sorted = Object.entries(source_k).sort(([a], [b]) => a.localeCompare(b));
  gates.sort((a, b) => a.node_id.localeCompare(b.node_id));
  return { source_k: Object.fromEntries(sorted), gates };
}

/** `recorded` already enforced every threshold `current` demands, so its cached result stays valid. */
export function suppressionSubsumes(
  current: SuppressionContract,
  recorded: SuppressionContract,
): boolean {
  const sources = Object.entries(current.source_k).every(([id, k]) => {
    const was = own(recorded.source_k, id);
    return k <= 0 || (was !== undefined && k <= was);
  });
  return (
    sources &&
    current.gates.every((cur) => {
      const rec = recorded.gates.find((g) => g.node_id === cur.node_id);
      return (
        !!rec &&
        cur.k <= rec.k &&
        (!cur.having_min_support || rec.having_min_support) &&
        cur.masked_columns.every((c) => rec.masked_columns.includes(c))
      );
    })
  );
}
