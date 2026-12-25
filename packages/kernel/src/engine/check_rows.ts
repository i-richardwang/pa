// Unary row operators. `select` is the only pure passthrough; every other entity operator observes
// its reads through `lookup` and takes `orgTaint`, and windows never carry a stock proof forward.

import {
  absorb,
  at,
  checkExpr,
  checkPredicate,
  coalesceRefs,
  columnUnit,
  conditionalExpr,
  guardTaint,
  internalColumn,
  lookup,
  newUse,
  protection,
  refine,
  rejectCrossEntity,
  relabelViolation,
  remapDeps,
  resolveDimensionParam,
  scopeOf,
  taint,
  union,
  type Ctx,
  type Fail,
} from "./expr_check.ts";
import {
  additivity,
  dedupedStock,
  exprNullable,
  hasNonNullPeriod,
  inferQuantity,
  remapKeys,
  settleQuantity,
  survivingStock,
  uniqueKeys,
  type Additivity,
} from "./grain.ts";
import {
  defaultPhysicalType,
  valueRefs,
  type DedupeNode,
  type DeriveNode,
  type FilterNode,
  type SelectNode,
  type SortLimitNode,
  type WindowNode,
} from "./ir.ts";
import { flagsOf, SUPPRESSION_PREFIX, type WindowFlag } from "./suppression.ts";
import type { NodeCheck } from "./check_context.ts";
import { UNSUMMABLE_STOCK, type ColumnType, type RelationType } from "./types.ts";
import { own } from "../protocol/types.ts";

export function checkFilter(ctx: Ctx, node: FilterNode, input: RelationType): NodeCheck {
  const fail = at(ctx, node.id);
  const use = newUse();
  checkPredicate(ctx, fail, input, node.predicate, use);
  rejectCrossEntity(fail, input, use.refs, "筛选条件");
  const cross = use.clock && !input.clocked;
  const patch = { clocked: input.clocked || cross, sensitivity: taint(input, use.refs) };
  return { node, input_types: [input], cross_clock: cross, type: refine(input, patch, use, false) };
}

/** Pure projection / rename: it cannot branch on, deduplicate by or copy a value, so taint is kept. */
export function checkSelect(ctx: Ctx, node: SelectNode, input: RelationType): NodeCheck {
  const fail = at(ctx, node.id);
  const dynamic = resolveDimensionParam(ctx, fail, node.columns_param);
  const staticPassthrough = new Set(
    node.columns
      .filter((item) => item.as === undefined || item.as === item.column)
      .map((item) => item.column),
  );
  const dynamicItems: SelectNode["columns"] = [];
  for (const col of dynamic)
    if (!staticPassthrough.has(col) && !dynamicItems.some((item) => item.column === col))
      dynamicItems.push({ column: col });
  const resolvedColumns = [...dynamicItems, ...node.columns];
  if (resolvedColumns.length === 0)
    fail(
      "GRAPH_INVALID",
      "select 步骤解析后不包含任何输出列",
      "请在 cols 中至少保留一个静态列，或为 dimensions 参数传入非空列名列表",
    );
  const resolvedNode: SelectNode = node.columns_param
    ? { ...node, columns: resolvedColumns }
    : node;
  const columns: Record<string, ColumnType> = {};
  const projectedAs = new Map<string, string[]>();
  for (const item of resolvedColumns) {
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
    if (src && own(columns, target)) fail("COLUMN_CONFLICT", `输出字段「${target}」重复`);
    if (!src || own(columns, target)) continue;
    projectedAs.set(item.column, [...(projectedAs.get(item.column) ?? []), target]);
    columns[target] = { ...src, title: item.title ?? src.title };
  }
  const to = (name: string | undefined) => (name ? projectedAs.get(name)?.[0] : undefined);
  // A coalesce support dependency must stay addressable, or the column cannot be summarized.
  remapDeps(Object.values(columns), to);
  // A stock whose period column is dropped can no longer be grouped per period.
  for (const col of Object.values(columns))
    if (col.stock) col.stock = survivingStock(col.stock, columns);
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
    const type = { ...input, ...patch, primary_key: to(input.primary_key), k_guard };
    return { node: resolvedNode, input_types: [input], type };
  }
  const lineage = input.drill_source;
  const groups = Object.entries(lineage?.output_to_group ?? {}).map(([o, g]) => [to(o), g]);
  const drill =
    lineage && groups.every(([o]) => o !== undefined)
      ? { ...lineage, output_to_group: Object.fromEntries(groups) }
      : undefined;
  return {
    node: resolvedNode,
    input_types: [input],
    type: { ...input, ...patch, drill_source: drill },
  };
}

export function checkDerive(ctx: Ctx, node: DeriveNode, input: RelationType): NodeCheck {
  const fail = at(ctx, node.id);
  const columns = { ...input.columns };
  const use = newUse();
  const guarded = input.layer === "entity" && !!input.k_guard;
  const columnOf = (n: string) => own(input.columns, n) ?? internalColumn(input, n);
  for (const [name, def] of Object.entries(node.columns)) {
    if (own(input.columns, name)) fail("COLUMN_CONFLICT", `新字段「${name}」与已有字段重名`);
    const local = newUse();
    const deriveFail: Fail = (code, message, suggestion) => {
      if (code === "REFERENCE_UNKNOWN") {
        const ref = /^字段「([^」]+)」在上游结果中不存在$/.exec(message)?.[1];
        if (ref && own(node.columns, ref) && !own(input.columns, ref)) {
          fail(
            code,
            `字段「${ref}」在当前 derive 步骤「${node.id}」中定义，同一 derive 步骤内不可引用本步骤新建的列`,
            `请将引用「${ref}」的列「${name}」拆分为紧随其后的下一个 derive 步骤（from: "${node.id}"）`,
          );
          return;
        }
      }
      fail(code, message, suggestion);
    };
    const { scalar: t, unit } = checkExpr(ctx, deriveFail, input, def.expr, local);
    absorb(use, local);
    const src = [...local.refs].flatMap((r) => own(input.columns, r) ?? []);
    const inheritedDeps = src.map((c) => c.guard_taint?.non_null_deps ?? []);
    const deps = guarded ? union(coalesceRefs(def.expr), ...inheritedDeps) : [];
    const conditional =
      guarded && (conditionalExpr(def.expr) || src.some((c) => c.guard_taint?.conditional));
    const crossEntity = input.layer === "entity" && src.some((c) => c.guard_taint?.cross_entity);
    const inferred = inferQuantity(def.expr, columnOf);
    const settled = settleQuantity(inferred, def.quantity);
    if (!settled) relabelViolation(fail, `新字段「${name}」`, inferred, def.quantity!);
    // A plain copy keeps the column's identity and grain role; any other value flow of a person
    // key or a row rank still singles out individuals.
    const copy = def.expr.kind === "col" ? columnOf(def.expr.name) : undefined;
    const flows = valueRefs(def.expr).flatMap((r) => columnOf(r) ?? []);
    const identifying = flows.some((c) => c.row_identifying || (c.identity?.person && c !== copy));
    const scalar = t === "null" ? "string" : t;
    const physical = copy ? copy.physical_type : defaultPhysicalType(scalar);
    columns[name] = {
      scalar,
      ...(physical && { physical_type: physical }),
      title: def.title ?? name,
      ...columnUnit(fail, name, scalar, def.value_unit, unit),
      ...additivity(settled ?? inferred),
      ...(copy?.ordered_values && { ordered_values: copy.ordered_values }),
      ...(copy?.identity && { identity: copy.identity }),
      nullable: exprNullable(def.expr, columnOf),
      ...(copy?.grain_role && { grain_role: copy.grain_role }),
      ...scopeOf(src),
      ...(identifying && { row_identifying: true }),
      ...(copy?.public_group_key && { public_group_key: true }),
      sensitivity: src.flatMap((c) => c.sensitivity),
      role: src.some((c) => c.role === "measure") ? "measure" : "dimension",
      ...protection(flagsOf(input.columns, local.refs)),
      ...guardTaint(conditional, crossEntity, deps),
    };
  }
  const cross = use.clock && !input.clocked;
  const patch = { columns, clocked: input.clocked || cross, sensitivity: taint(input, use.refs) };
  return {
    node,
    input_types: [input],
    cross_clock: cross,
    type: refine(input, patch, use, true),
  };
}

export function checkDedupe(ctx: Ctx, node: DedupeNode, input: RelationType): NodeCheck {
  const fail = at(ctx, node.id);
  if (!node.order_by.length)
    fail("GRAPH_INVALID", "去重（dedupe）需要 order_by", "补充排序字段以确定保留哪一行");
  const use = newUse();
  for (const c of node.partition_by) lookup(fail, input, c, true, use);
  for (const o of node.order_by) lookup(fail, input, o.column, false, use);
  const refs = [...node.partition_by, ...node.order_by.map((o) => o.column)];
  rejectCrossEntity(fail, input, refs, "去重分区或排序");
  const columns: Record<string, ColumnType> = {};
  for (const [name, { stock, ...rest }] of Object.entries(input.columns)) {
    const kept = dedupedStock(stock, node.partition_by, input.columns);
    columns[name] = kept ? { ...rest, stock: kept } : rest;
  }
  const patch = {
    columns,
    sensitivity: taint(input, refs),
    unique_keys: uniqueKeys([...input.unique_keys, node.partition_by]),
  };
  const type = refine(input, patch, use, false);
  if (type.layer === "entity" && node.partition_by.every((c) => c === type.primary_key))
    delete type.repeats_records;
  return { node, input_types: [input], type };
}

const RANKING_WINDOW = new Set(["row_number", "rank", "dense_rank"]);
const ORDERED_WINDOW = new Set([...RANKING_WINDOW, "lag", "lead", "first_value", "last_value"]);
const NUMERIC_WINDOW = new Set([...RANKING_WINDOW, "count", "sum", "avg"]);
/** Values of another row (or of the whole partition) copied onto each row. */
const COPYING_WINDOW = new Set(["lag", "lead", "first_value", "last_value", "min", "max"]);
/** Window values that are never NULL. */
const COUNTING_WINDOW = new Set([...RANKING_WINDOW, "count"]);

/**
 * Additivity of a window value over `src` (`undefined` marks a forbidden stock sum). A window
 * value over a stock is replicated or shifted across rows, so it is never summable again.
 */
function windowAdditivity(
  w: WindowNode["functions"][string],
  src: ColumnType | undefined,
  node: WindowNode,
  input: RelationType,
): Additivity | undefined {
  if (!src?.quantity || w.fn === "count" || RANKING_WINDOW.has(w.fn)) return {};
  if (src.quantity !== "stock") return { quantity: src.quantity };
  const stock = src.stock ?? UNSUMMABLE_STOCK;
  const crossPeriod =
    stock.kind === "unsummable" ||
    (stock.kind === "per_period" &&
      !hasNonNullPeriod(node.partition_by, stock.period, input.columns));
  if ((w.fn === "sum" || w.fn === "avg") && crossPeriod) return undefined;
  return { quantity: "stock", stock: UNSUMMABLE_STOCK };
}

export function checkWindow(ctx: Ctx, node: WindowNode, input: RelationType): NodeCheck {
  const fail = at(ctx, node.id);
  const use = newUse();
  for (const c of node.partition_by) lookup(fail, input, c, true, use);
  for (const o of node.order_by) lookup(fail, input, o.column, false, use);
  // Outside a per-entity partition a window copies other individuals' values onto each row.
  const guard = input.layer === "entity" ? input.k_guard : undefined;
  const subjectPartition =
    input.layer === "entity" &&
    node.partition_by.some(
      (c) =>
        c === guard?.key ||
        (own(input.columns, c)?.identity?.subject &&
          (!input.primary_key || c === input.primary_key)),
    );
  const crossEntity = input.layer === "entity" && !subjectPartition;
  const axis = [...node.partition_by, ...node.order_by.map((o) => o.column)];
  const axisCols = axis.map((c) => own(input.columns, c));
  const axisCross = axisCols.some((c) => c?.guard_taint?.cross_entity);
  const columns = { ...input.columns };
  const refs = new Set(axis);
  const axisFlags = flagsOf(input.columns, refs);
  // A hidden cohort row is read like any other: whatever a window computes over one is hidden too.
  const hiddenRows = input.layer === "cohort" ? input.row_suppression_flags : [];
  const orderFlags = flagsOf(
    input.columns,
    node.order_by.map((o) => o.column),
  );
  const windowFlags: Record<string, WindowFlag> = {};
  for (const [name, w] of Object.entries(node.functions)) {
    if (own(columns, name)) fail("COLUMN_CONFLICT", `窗口字段「${name}」与已有字段重名`);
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
    const src = w.column ? lookup(fail, input, w.column, w.fn === "count", use) : undefined;
    const summed = w.fn === "sum" || w.fn === "avg";
    if (summed && src && src.scalar !== "number")
      fail("TYPE_MISMATCH", `窗口函数「${w.fn}」需要数值字段，「${w.column}」不是数值`);
    if (summed && src?.quantity === "rate")
      fail("ADDITIVITY_VIOLATION", `比率字段「${w.column}」不可直接求和或平均`);
    if (summed && src?.quantity === "ordinal")
      fail(
        "ADDITIVITY_VIOLATION",
        `序数评分字段「${w.column}」不可在窗口内求和或求算术平均`,
        "请向用户说明序数评分不宜求算术平均的原因，并直接改用高分认同度（条件计数/safe_ratio）、分位数分布或已认证调研口径继续完成查询",
      );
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
    const taintOf = src?.guard_taint;
    const physical = COUNTING_WINDOW.has(w.fn) ? "int64" : copies ? src?.physical_type : undefined;
    // A rank counts every row of its partition; any other value reads the rows of its own frame.
    const ranking = RANKING_WINDOW.has(w.fn);
    const read: WindowFlag = {
      name: `${SUPPRESSION_PREFIX}${node.id}_${name}`,
      partition: union(orderFlags, ranking ? hiddenRows : []),
      frame: ranking ? [] : union(src?.suppression_flags ?? [], hiddenRows),
    };
    const flagged = read.partition.length + read.frame.length > 0;
    if (flagged) windowFlags[name] = read;
    const scalar = NUMERIC_WINDOW.has(w.fn) ? "number" : (src?.scalar ?? "string");
    columns[name] = {
      scalar,
      ...(physical && { physical_type: physical }),
      title: w.title ?? name,
      ...columnUnit(
        fail,
        name,
        scalar,
        w.value_unit,
        COUNTING_WINDOW.has(w.fn) ? undefined : src?.value_unit,
      ),
      ...additivity(settled ?? inferred ?? {}),
      ...(copies && src?.ordered_values && { ordered_values: src.ordered_values }),
      ...(identity && { identity }),
      nullable: !COUNTING_WINDOW.has(w.fn),
      ...scopeOf([...axisCols, src]),
      ...((ranked || (copies && src?.row_identifying)) && { row_identifying: true }),
      sensitivity: src?.sensitivity ?? [],
      role: src?.role === "measure" ? "measure" : "dimension",
      ...protection(union(axisFlags, src?.suppression_flags ?? [], flagged ? [read.name] : [])),
      ...guardTaint(
        (!!guard && crossEntity) || !!taintOf?.conditional,
        crossEntity || axisCross || !!taintOf?.cross_entity,
        taintOf?.non_null_deps ?? [],
      ),
    };
  }
  const type = refine(input, { columns, sensitivity: taint(input, refs) }, use, false);
  const flags = Object.values(windowFlags).map((f) => f.name);
  if (type.layer !== "cohort" || !flags.length) return { node, input_types: [input], type };
  type.suppression_flags = union(type.suppression_flags, flags);
  return { node, input_types: [input], window_flags: windowFlags, type };
}

export function checkSortLimit(ctx: Ctx, node: SortLimitNode, input: RelationType): NodeCheck {
  const fail = at(ctx, node.id);
  const use = newUse();
  const refs = node.order_by.map((o) => o.column);
  for (const c of refs) lookup(fail, input, c, false, use);
  rejectCrossEntity(fail, input, refs, "排序限制");
  const type = refine(input, { sensitivity: taint(input, refs) }, use, true);
  return { node, input_types: [input], type };
}
