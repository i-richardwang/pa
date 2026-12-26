// Unary row operators. `select` is the only pure passthrough; every other entity operator observes
// its reads through `lookup` and takes `orgTaint`, and windows never carry a stock proof forward.

import {
  absorb,
  absorbAccessed,
  at,
  checkExpr,
  checkSumOrAverage,
  checkPredicate,
  coalesceRefs,
  colsOf,
  columnUnit,
  conditionalExpr,
  guardTaint,
  hasLogicalColumn,
  internalColumn,
  lookup,
  newUse,
  originsOf,
  protection,
  refine,
  rejectCrossEntity,
  relabelViolation,
  remapDeps,
  resolveDimensionParam,
  scopeOf,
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
import type { OrderSpec } from "../protocol/schema_primitives.ts";
import { own } from "../protocol/types.ts";

function provesUniqueOrder(keys: readonly string[][], columns: ReadonlySet<string>): boolean {
  return keys.some((key) => key.every((c) => columns.has(c)));
}

export function checkFilter(ctx: Ctx, node: FilterNode, input: RelationType): NodeCheck {
  const fail = at(ctx, node.id);
  const use = newUse();
  checkPredicate(ctx, fail, input, node.predicate, use);
  rejectCrossEntity(fail, input, use.refs, "筛选条件");
  const cross = use.clock && !input.clocked;
  const patch = {
    clocked: input.clocked || cross,
    accessed_sources: absorbAccessed(input.accessed_sources, colsOf(input, use.refs)),
  };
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
    explicit_columns: true,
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
    const { withheld_unauthorized: _w, withheld_non_null: _wn, withheld_pii: _wp, ...rest } = input;
    const type = {
      ...rest,
      ...patch,
      primary_key: to(input.primary_key),
      k_guard,
      withheld_pii: [],
    };
    return { node: resolvedNode, input_types: [input], type };
  }
  const lineage = input.drill_source;
  const groups = Object.entries(lineage?.output_to_group ?? {}).map(([o, g]) => [to(o), g]);
  const drill =
    lineage && groups.every(([o]) => o !== undefined)
      ? { ...lineage, output_to_group: Object.fromEntries(groups) }
      : undefined;
  const { withheld_unauthorized: _w, withheld_non_null: _wn, withheld_pii: _wp, ...rest } = input;
  return {
    node: resolvedNode,
    input_types: [input],
    type: { ...rest, ...patch, drill_source: drill },
  };
}

export function checkDerive(ctx: Ctx, node: DeriveNode, input: RelationType): NodeCheck {
  const fail = at(ctx, node.id);
  const columns = { ...input.columns };
  const use = newUse();
  const guarded = input.layer === "entity" && !!input.k_guard;
  const columnOf = (n: string) => own(input.columns, n) ?? internalColumn(input, n);
  for (const [name, def] of Object.entries(node.columns)) {
    if (hasLogicalColumn(input, name)) fail("COLUMN_CONFLICT", `新字段「${name}」与已有字段重名`);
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
      ...originsOf(src),
      role: src.some((c) => c.role === "measure") ? "measure" : "dimension",
      ...protection(flagsOf(input.columns, local.refs)),
      ...guardTaint(conditional, crossEntity, deps),
    };
  }
  const aliasKeys = [...input.unique_keys];
  for (const [name, def] of Object.entries(node.columns)) {
    if (def.expr.kind !== "col" || !own(input.columns, def.expr.name)) continue;
    const srcName = def.expr.name;
    for (const key of input.unique_keys)
      if (key.includes(srcName)) aliasKeys.push(key.map((c) => (c === srcName ? name : c)));
  }
  const cross = use.clock && !input.clocked;
  const patch = {
    columns,
    clocked: input.clocked || cross,
    accessed_sources: absorbAccessed(input.accessed_sources, colsOf(input, use.refs)),
    ...(aliasKeys.length > input.unique_keys.length && { unique_keys: uniqueKeys(aliasKeys) }),
  };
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
  const before = ctx.diags.length;
  for (const c of node.partition_by) lookup(fail, input, c, true, use);
  for (const o of node.order_by) lookup(fail, input, o.column, false, use);
  const refs = [...node.partition_by, ...node.order_by.map((o) => o.column)];
  if (node.order_by.length && ctx.diags.length === before) {
    const covered = new Set(refs);
    if (!provesUniqueOrder(input.unique_keys, covered))
      fail(
        "GRAPH_INVALID",
        `去重步骤的分区与排序字段（${[...covered].join("、")}）无法唯一确定每组内保留哪一行`,
        "请在 order_by 中补充能唯一确定行序的字段，或在数据源 catalog 中声明并验证 unique_keys",
      );
  }
  rejectCrossEntity(fail, input, refs, "去重分区或排序");
  const columns: Record<string, ColumnType> = {};
  for (const [name, { stock, ...rest }] of Object.entries(input.columns)) {
    const kept = dedupedStock(stock, node.partition_by, input.columns);
    columns[name] = kept ? { ...rest, stock: kept } : rest;
  }
  const patch = {
    columns,
    accessed_sources: absorbAccessed(input.accessed_sources, colsOf(input, refs)),
    unique_keys: uniqueKeys([...input.unique_keys, node.partition_by]),
  };
  const type = refine(input, patch, use, false);
  if (type.layer === "entity" && node.partition_by.every((c) => c === type.primary_key))
    delete type.repeats_records;
  return { node, input_types: [input], type };
}

const RANKING_WINDOW = new Set(["row_number", "rank", "dense_rank"]);
const TIE_RANK_WINDOW = new Set(["rank", "dense_rank"]);
const ROW_COPY_WINDOW = new Set(["lag", "lead", "first_value", "last_value"]);
const ORDERED_WINDOW = new Set([...RANKING_WINDOW, ...ROW_COPY_WINDOW]);
const NUMERIC_WINDOW = new Set([...RANKING_WINDOW, "count", "sum", "avg"]);
/** Values of another row (or of the whole partition) copied onto each row. */
const COPYING_WINDOW = new Set([...ROW_COPY_WINDOW, "min", "max"]);
/** Window values that are never NULL. */
const COUNTING_WINDOW = new Set([...RANKING_WINDOW, "count"]);

/** Row-exact window functions whose output changes if tied rows are reordered. */
const isRowSensitiveWindow = (w: WindowNode["functions"][string]) =>
  w.fn === "row_number" ||
  ROW_COPY_WINDOW.has(w.fn) ||
  (w.frame === "running" && !TIE_RANK_WINDOW.has(w.fn));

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
  const axisBefore = ctx.diags.length;
  for (const c of node.partition_by) lookup(fail, input, c, true, use);
  for (const o of node.order_by) lookup(fail, input, o.column, false, use);
  const axisValid = ctx.diags.length === axisBefore;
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
    if (hasLogicalColumn(input, name) || own(columns, name))
      fail("COLUMN_CONFLICT", `窗口字段「${name}」与已有字段重名`);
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
    if (summed && w.column) checkSumOrAverage(fail, w.column, src?.quantity);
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
      ...originsOf([...axisCols, src]),
      role: src?.role === "measure" ? "measure" : "dimension",
      ...protection(union(axisFlags, src?.suppression_flags ?? [], flagged ? [read.name] : [])),
      ...guardTaint(
        (!!guard && crossEntity) || !!taintOf?.conditional,
        crossEntity || axisCross || !!taintOf?.cross_entity,
        taintOf?.non_null_deps ?? [],
      ),
    };
  }
  const sensitiveFns = Object.values(node.functions).filter(isRowSensitiveWindow);
  const missingOrder = sensitiveFns.some((w) => ORDERED_WINDOW.has(w.fn) && !node.order_by.length);
  if (
    sensitiveFns.length &&
    axisValid &&
    !missingOrder &&
    !provesUniqueOrder(input.unique_keys, new Set(axis))
  ) {
    const names = [...new Set(sensitiveFns.map((w) => w.fn))].join("、");
    const hasTieRank = Object.values(node.functions).some((w) => TIE_RANK_WINDOW.has(w.fn));
    fail(
      "GRAPH_INVALID",
      `窗口函数（${names}）依赖逐行顺序，但分区与排序字段（${axis.join("、") || "无"}）无法唯一确定每组内行序`,
      hasTieRank
        ? "请在 order_by 中补充能唯一确定行序的字段或在数据源 catalog 中声明并验证 unique_keys；若需同时计算保留并列的 rank/dense_rank，请拆分为两个 window 步骤"
        : "请在 order_by 中补充能唯一确定行序的字段，或在数据源 catalog 中声明并验证 unique_keys",
    );
  }
  const type = refine(
    input,
    { columns, accessed_sources: absorbAccessed(input.accessed_sources, colsOf(input, refs)) },
    use,
    false,
  );
  const flags = Object.values(windowFlags).map((f) => f.name);
  if (type.layer !== "cohort" || !flags.length) return { node, input_types: [input], type };
  type.suppression_flags = union(type.suppression_flags, flags);
  return { node, input_types: [input], window_flags: windowFlags, type };
}

export function canonicalGroupKey(input: Extract<RelationType, { layer: "cohort" }>) {
  const orgSet = new Set(input.org_columns);
  return input.unique_keys
    .filter((key) =>
      key.every((c) => own(input.columns, c)?.identity?.class !== "join_only_pseudonym"),
    )
    .map((key) => [...key].sort())
    .sort((a, b) => {
      const aOrg = a.every((c) => orgSet.has(c)) ? 0 : 1;
      const bOrg = b.every((c) => orgSet.has(c)) ? 0 : 1;
      if (aOrg !== bOrg) return aOrg - bOrg;
      if (a.length !== b.length) return a.length - b.length;
      const sa = a.join("\0");
      const sb = b.join("\0");
      return sa < sb ? -1 : sa > sb ? 1 : 0;
    })[0];
}

export function checkSortLimit(ctx: Ctx, node: SortLimitNode, input: RelationType): NodeCheck {
  const fail = at(ctx, node.id);
  const use = newUse();
  const refs = node.order_by.map((o) => o.column);
  const before = ctx.diags.length;
  for (const c of refs) lookup(fail, input, c, false, use);
  rejectCrossEntity(fail, input, refs, "排序限制");
  let tieBreakers: OrderSpec[] | undefined;
  const extraRefs: string[] = [];
  if (node.limit !== undefined && ctx.diags.length === before) {
    const orderSet = new Set(refs);
    if (input.layer === "cohort") {
      if (!provesUniqueOrder(input.unique_keys, orderSet)) {
        // Choose one canonical logical key strictly from viewer-independent graph/schema structure,
        // then enforce the viewer's read permissions on it rather than falling back to another key.
        const candidate = canonicalGroupKey(input);
        if (!candidate) {
          fail(
            "GRAPH_INVALID",
            `排序截断（limit: ${node.limit}）的上游结果缺少唯一键，无法确定并列时的截断边界`,
            "请先按确定维度汇总（aggregate）或在 order_by 中补足能唯一确定行序的字段",
          );
        } else {
          const added = candidate.filter((c) => !orderSet.has(c));
          for (const c of added) lookup(fail, input, c, false, use);
          if (added.length) {
            tieBreakers = added.map((column) => ({ column, direction: "asc" as const }));
            extraRefs.push(...added);
          }
        }
      }
    } else if (!provesUniqueOrder(input.unique_keys, orderSet)) {
      fail(
        "GRAPH_INVALID",
        `明细层排序截断（limit: ${node.limit}）的排序字段（${refs.join("、") || "无"}）无法唯一确定截断边界`,
        "请在 order_by 中补充能唯一确定行序的字段，或先汇总到群体层后再截断",
      );
    }
  }
  const type = refine(
    input,
    {
      accessed_sources: absorbAccessed(
        input.accessed_sources,
        colsOf(input, [...refs, ...extraRefs]),
      ),
    },
    use,
    true,
  );
  return {
    node,
    input_types: [input],
    ...(tieBreakers && { tie_breakers: tieBreakers }),
    type,
  };
}
