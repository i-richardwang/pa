// Axiom 2: the entity-layer membrane. A relation is `org_tainted` once any non-passthrough operator
// read a dept-cropped org column; its rows, cardinality and match status may then encode the crop.
// An outer, semi or anti join observes the right side's match status, so it rejects a tainted
// right side or a cropped right key, and a left join's cropped right columns become `unreadable`.

import { entityKey, implicitSourceGrain } from "./catalog.ts";
import {
  absorbAccessed,
  at,
  checkBinding,
  cohortLayer,
  remapDrill,
  colsOf,
  guardTaint,
  hasLogicalColumn,
  lookup,
  mergeAccessed,
  newUse,
  orgTaint,
  originsOf,
  protection,
  rejectCrossEntity,
  remapDeps,
  resolveDimensionParam,
  sameOrder,
  scopeOf,
  union,
  type Ctx,
  type ExprUse,
  type Fail,
  type Scope,
} from "./expr_check.ts";
import { exactPair, fullJoinGrain, joinGrain, uniqueSides } from "./grain.ts";
import {
  isDate,
  sameFamily,
  type AttachSurvivalNode,
  type JoinKeyPair,
  type JoinNode,
  type UnionNode,
} from "./ir.ts";
import { bindingSpansPeriods, checkPublished, findSource, readSource } from "./source_read.ts";
import { SUPPRESSION_PREFIX, type UnionFlag } from "./suppression.ts";
import { watermarkDate, type HorizonGuard } from "./temporal.ts";
import type { JoinPlan, NodeCheck } from "./check_context.ts";
import { sameValueUnit } from "../protocol/schema_primitives.ts";
import { own } from "../protocol/types.ts";
import {
  UNSUMMABLE_STOCK,
  type CohortRelation,
  type ColumnType,
  type EntityRelation,
  type RelationBase,
  type RelationType,
} from "./types.ts";

/** Pairwise key checks shared by `join.on` and `attach_survival.extra_on`. */
function checkKeys(
  fail: Fail,
  L: Scope,
  R: Scope,
  on: JoinKeyPair[],
  use: ExprUse,
  rightPrefix?: string,
) {
  for (const { left, right } of on) {
    const l = lookup(fail, L, left, true, use);
    if (rightPrefix && right.startsWith(rightPrefix) && !own(R.columns, right)) {
      const raw = right.slice(rightPrefix.length);
      if (own(R.columns, raw)) {
        fail(
          "REFERENCE_UNKNOWN",
          `关联键右侧字段「${right}」多写了 right_prefix 前缀「${rightPrefix}」`,
          `on / extra_on 右侧应写源表原始列名「${raw}」（不带「${rightPrefix}」）；前缀只在后续步骤引用结果列时使用`,
        );
        continue;
      }
    }
    const r = lookup(fail, R, right, true, use);
    if (l && r && !sameFamily(l.scalar, r.scalar))
      fail("TYPE_MISMATCH", `关联键「${left}」与「${right}」类型不一致`);
    else if (l && r && !sameValueUnit(l.value_unit, r.value_unit))
      fail("TYPE_MISMATCH", `关联键「${left}」与「${right}」的基本单位不一致或仅一侧声明了单位`);
    else if (l?.identity && r?.identity && l.identity.entity !== r.identity.entity)
      fail("TYPE_MISMATCH", `关联键实体不一致：「${l.identity.entity}」与「${r.identity.entity}」`);
  }
}

interface RightMerge {
  columns: Record<string, ColumnType>;
  right_columns: JoinPlan["right_columns"];
  withheld_right: JoinPlan["right_columns"];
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
  const lWithheld = new Set(union(L.withheld_unauthorized ?? [], L.withheld_pii ?? []));
  const rWithheld = union(R.withheld_unauthorized ?? [], R.withheld_pii ?? []);
  const shared = new Set<string>();
  const isCollapsedKey = (name: string) =>
    !prefix && on.some((p) => p.left === name && p.right === name);
  for (const [name, col] of Object.entries(R.columns)) {
    const to = `${prefix ?? ""}${name}`;
    const collidesLeft = own(columns, to) !== undefined || lWithheld.has(to);
    if (collidesLeft && isCollapsedKey(name)) shared.add(name);
    else if (collidesLeft) fail("COLUMN_CONFLICT", `右侧字段「${name}」与左侧字段重名`);
    else {
      columns[to] = { ...col, ...protection((col.suppression_flags ?? []).map(flagTo)) };
      right_columns.push({ from: name, to });
    }
  }
  const withheld_right: JoinPlan["right_columns"] = [];
  for (const name of rWithheld) {
    if (own(R.columns, name)) continue;
    const to = `${prefix ?? ""}${name}`;
    const collidesLeft = own(columns, to) !== undefined || lWithheld.has(to);
    if (collidesLeft && isCollapsedKey(name)) continue;
    if (collidesLeft) {
      fail("COLUMN_CONFLICT", `右侧字段「${name}」与左侧字段重名`);
      continue;
    }
    withheld_right.push({ from: name, to });
  }
  const renamed = (name: string) =>
    right_columns.find((r) => r.from === name)?.to ?? (shared.has(name) ? name : undefined);
  remapDeps(
    right_columns.map(({ to }) => columns[to]!),
    renamed,
  );
  return { columns, right_columns, withheld_right, renamed };
}

function checkHorizon(
  ctx: Ctx,
  fail: Fail,
  L: RelationType,
  g: HorizonGuard | undefined,
  sources: string[],
  columns: Record<string, ColumnType>,
  reserved: ReadonlySet<string>,
  use: ExprUse,
): (NonNullable<JoinPlan["horizon"]> & { anchor?: ColumnType }) | undefined {
  if (!g) return undefined;
  const anchor = lookup(fail, L, g.anchor_col, false, use);
  if (anchor && !isDate(anchor.scalar))
    fail("TIME_BINDING_INVALID", `观测期锚点「${g.anchor_col}」不是日期列`, "请选择事件日期列");
  if (g.policy === "exclude_immature") rejectCrossEntity(fail, L, [g.anchor_col], "观测期排除");
  const unmarked = sources.filter((s) => !own(ctx.manifest.watermarks, s));
  if (unmarked.length)
    fail(
      "CLOCK_INVALID",
      `观测期保护的目标数据源「${unmarked.join("、")}」缺少水位线，无法判定样本是否成熟`,
      "请先发布这些数据源的水位线",
    );
  const marks = sources.flatMap((s) => own(ctx.manifest.watermarks, s) ?? []).map(watermarkDate);
  const flag = g.policy === "flag_immature" ? (g.flag_column ?? "__is_mature") : undefined;
  if (flag && (own(columns, flag) || hasLogicalColumn(L, flag) || reserved.has(flag)))
    fail("COLUMN_CONFLICT", `成熟度标记列「${flag}」与已有字段重名`);
  else if (flag)
    columns[flag] = {
      scalar: "boolean",
      physical_type: "boolean",
      title: "观测期已成熟",
      nullable: anchor?.nullable ?? true,
      ...scopeOf([anchor]),
      ...originsOf([anchor]),
      role: "dimension",
      ...guardTaint(false, !!anchor?.guard_taint?.cross_entity, []),
    };
  return { watermark: marks.toSorted()[0], flag, anchor };
}

export function checkAttachSurvival(
  ctx: Ctx,
  node: AttachSurvivalNode,
  L: RelationType,
): NodeCheck | undefined {
  const fail = at(ctx, node.id);
  const governed = findSource(ctx, fail, node.source);
  const source = governed?.source;
  if (L.layer === "cohort")
    fail(
      L.from_anonymous ? "ANONYMOUS_ENTITY_JOIN_FORBIDDEN" : "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      "全局存续流只能逐个体补充到明细队列上，不能补充到已聚合的群体结果",
    );
  else if (source && source.role !== "entity_survival")
    fail("SURVIVAL_REQUIRES_SCOPED_ANCHOR", `数据源「${source.title}」不是全局存续流`);
  if (L.layer === "cohort" || !governed || source?.role !== "entity_survival") return undefined;
  const use = newUse();
  const anchor = lookup(fail, L, node.entity_col, true, use);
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
  const read = readSource(ctx, node.id, governed, node.time, clocked, spans);
  const key = entityKey(source);
  if (!key) {
    fail("CATALOG_INVALID", `存续数据源「${source.title}」缺少主体键，拒绝在降级状态下执行`);
    return undefined;
  }
  if (read.piiImplicit.length) {
    fail(
      "PII_UNAUTHORIZED",
      `存续数据源「${source.title}」引用了未授权的实名列「${read.piiImplicit.join("、")}」`,
    );
    return undefined;
  }
  const grain = implicitSourceGrain(source);
  const R = {
    columns: read.columns,
    clocked,
    withheld_pii: read.withheld,
    withheld_unauthorized: read.withheldUnauthorized,
    ...(read.withheldNonNull.length && { withheld_non_null: read.withheldNonNull }),
    unique_keys: grain ? [spans ? [...grain, source.time_column] : grain] : [],
  };
  const rKey = own(R.columns, key);
  if (anchor && rKey && !exactPair(anchor, rKey))
    fail(
      "TYPE_MISMATCH",
      `存续关联主体键「${node.entity_col}」与「${key}」的存储类型不具备精确无损等价性`,
    );
  const extra = node.extra_on ?? [];
  if (
    (node.time.mode === "at" || node.time.mode === "latest_on_or_before") &&
    extra.some((p) => p.right === source.time_column)
  )
    fail(
      "TIME_BINDING_INVALID",
      `存续流「${source.title}」在 extra_on 中按时间列「${source.time_column}」对齐多期检查点，但 time 为单期模式（${node.time.mode}），会导致非当期历史检查点全部静默失配`,
      `将 attach_survival.time 改为 "all_history"（或覆盖全部检查点的 "during(...)"）；若只需观测单期 clock 状态，请移除 extra_on 中的「${source.time_column}」`,
    );
  checkKeys(fail, L, R, extra, use, node.right_prefix);
  const leftKeys = [node.entity_col, ...extra.map((p) => p.left)];
  rejectCrossEntity(fail, L, leftKeys, "存续关联键");
  const on = [{ left: node.entity_col, right: key }, ...extra];
  const { columns, right_columns, withheld_right } = mergeRight(fail, L, R, on, node.right_prefix);
  const keys = joinGrain(L, R, on, false, columns, right_columns, withheld_right, node.id);
  const horizon = checkHorizon(
    ctx,
    fail,
    L,
    node.horizon_guard,
    [source.id],
    columns,
    new Set(withheld_right.map((r) => r.to)),
    use,
  );
  const crossLeft = !L.clocked && (clocked || !!horizon);
  const join: JoinPlan = {
    cross_left: crossLeft,
    align_clock: clocked,
    right_columns,
    right_flags: [],
    horizon: horizon && { watermark: horizon.watermark, flag: horizon.flag },
  };
  const withheldUnauthorized = union(
    L.withheld_unauthorized ?? [],
    read.withheldUnauthorized.map((c) => `${node.right_prefix ?? ""}${c}`),
  );
  const withheldPii = union(
    L.withheld_pii,
    read.withheld.map((c) => `${node.right_prefix ?? ""}${c}`),
  );
  const rightOut = new Set(right_columns.map((r) => r.to));
  const withheldNonNull = (L.withheld_non_null ?? []).filter((c) => !rightOut.has(c));
  const { withheld_unauthorized: _w, withheld_non_null: _wn, ...leftRest } = L;
  const type: EntityRelation = {
    ...leftRest,
    columns,
    clocked: L.clocked || crossLeft,
    explicit_columns: false,
    accessed_sources: absorbAccessed(mergeAccessed(L.accessed_sources, read.accessed_sources), [
      anchor,
      rKey,
      ...extra.flatMap((p) => [own(L.columns, p.left), own(R.columns, p.right)]),
      ...(horizon?.anchor ? [horizon.anchor] : []),
    ]),
    ...(withheldUnauthorized.length && { withheld_unauthorized: withheldUnauthorized }),
    withheld_pii: withheldPii,
    ...(withheldNonNull.length && { withheld_non_null: withheldNonNull }),
    unique_keys: keys,
    sources: union(L.sources, [source.id]),
    ...repeats(L, R, on),
    ...orgTaint(use, L),
  };
  return { node, input_types: [L], scan: read.plan, join, type };
}

/** A right side with several rows per key repeats the left records it matches. */
function repeats(
  L: EntityRelation,
  R: Pick<RelationBase, "columns" | "unique_keys">,
  on: JoinKeyPair[],
): Pick<EntityRelation, "repeats_records"> {
  return L.repeats_records || !uniqueSides(L, R, on).right ? { repeats_records: true } : {};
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

/** Entity ⋈ Entity under k-anonymity: only exact same-entity primary-key equality keeps support honest. */
function joinGuard(fail: Fail, node: JoinNode, L: EntityRelation, R: EntityRelation) {
  if (!L.k_guard && !R.k_guard) return undefined;
  const semiLike = node.join_type === "semi" || node.join_type === "anti";
  const [pk, right] = [L.primary_key, semiLike ? R.k_guard?.key : R.primary_key];
  const keyed =
    !!pk &&
    !!right &&
    node.on.some(
      (p) =>
        p.left === pk &&
        p.right === right &&
        exactPair(own(L.columns, p.left), own(R.columns, p.right)),
    ) &&
    own(L.columns, pk)?.identity?.entity === own(R.columns, right)?.identity?.entity;
  if ((!semiLike || R.k_guard) && !keyed)
    fail(
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      "含小样本匿名保护的明细只能按同一实体主键 1:1 关联",
      "请各自 aggregate 到共享维度（如部门）后再关联，或按同一实体主键 1:1 关联",
    );
  const key = L.k_guard?.key ?? pk;
  return key ? { key, k: Math.max(L.k_guard?.k ?? 0, R.k_guard?.k ?? 0) } : undefined;
}

export function checkJoin(
  ctx: Ctx,
  node: JoinNode,
  L: RelationType,
  R: RelationType,
): NodeCheck | undefined {
  const fail = at(ctx, node.id);
  const full = node.join_type === "full";
  if (full && (L.layer !== "cohort" || R.layer !== "cohort")) {
    fail(
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      "全外关联仅支持群体结果",
      "请先将两侧明细汇总到相同维度",
    );
    return undefined;
  }
  if (full && node.horizon_guard) {
    fail("GRAPH_INVALID", "全外关联不支持观测期保护", "请在汇总前完成观测期判断");
    return undefined;
  }
  if (!sameLayer(fail, [L, R], "关联")) return undefined;
  const dynamic = resolveDimensionParam(ctx, fail, node.on_param);
  const seenKey = new Set<string>();
  const resolvedOn = [...dynamic.map((c) => ({ left: c, right: c })), ...node.on].filter((p) => {
    const k = `${p.left}=${p.right}`;
    if (seenKey.has(k)) return false;
    seenKey.add(k);
    return true;
  });
  const resolvedNode: JoinNode = node.on_param || full ? { ...node, on: resolvedOn } : node;
  const semiLike = node.join_type === "semi" || node.join_type === "anti";
  const keys = (side: "left" | "right") => resolvedOn.map((p) => p[side]);
  const use = newUse();
  checkKeys(fail, L, R, resolvedOn, use, node.right_prefix);
  rejectCrossEntity(fail, L, keys("left"), "关联键");
  rejectCrossEntity(fail, R, keys("right"), "关联键");
  const entityJoin = L.layer === "entity" && R.layer === "entity";
  if (entityJoin && (node.join_type === "left" || semiLike)) {
    const croppedKey = resolvedOn.find((p) => own(R.columns, p.right)?.scope_tag);
    if (croppedKey || R.org_tainted)
      fail(
        "ORG_ATTRIBUTION_AMBIGUOUS",
        croppedKey
          ? `当前账号的组织授权有限，右侧快照缺少授权范围外的行，不能在关联键中按「${croppedKey.right}」匹配`
          : "当前账号的组织授权有限，右侧结果的行集依赖更粗粒度的组织列，左关联/半关联无法区分缺失的行是离开还是调往授权范围外",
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
  const usedFlags = new Set(leftFlags);
  const rightFlags = (R.layer === "cohort" && !semiLike ? R.suppression_flags : []).map((from) => {
    let to = from;
    while (usedFlags.has(to)) to += `__r_${node.id}`;
    usedFlags.add(to);
    return { from, to };
  });
  const flagTo = (f: string) => rightFlags.find((r) => r.from === f)?.to ?? f;
  const merged: RightMerge = semiLike
    ? { columns: { ...L.columns }, right_columns: [], withheld_right: [], renamed: () => undefined }
    : mergeRight(fail, L, R, resolvedOn, node.right_prefix, flagTo);
  const { columns, renamed } = merged;
  if (full) {
    if (new Set(keys("left")).size !== resolvedOn.length)
      fail("GRAPH_INVALID", "全外关联的同一左键不能对应多个右键", "请为每个左键指定唯一的右键");
    for (const [name, col] of Object.entries(columns)) {
      columns[name] = { ...col, nullable: true };
      delete columns[name]!.grain_role;
    }
    for (const { left, right } of resolvedOn) {
      const l = own(L.columns, left);
      const r = own(R.columns, right);
      if (!l || !r) continue;
      const key = mergeUnionColumn(fail, left, [l, r], false);
      columns[left] = {
        ...key,
        ...protection(union(l.suppression_flags ?? [], (r.suppression_flags ?? []).map(flagTo))),
      };
    }
  }
  if (L.layer === "cohort" && !semiLike) {
    const exact = (p: JoinKeyPair) => exactPair(own(L.columns, p.left), own(R.columns, p.right));
    if (full) {
      for (const name of Object.keys(L.columns)) {
        remapDrill(columns[name]!, (key) => {
          const pair = resolvedOn.find((p) => p.left === key);
          return pair && !exact(pair) ? undefined : key;
        });
      }
    }
    for (const { to } of merged.right_columns) {
      remapDrill(columns[to]!, (key) => {
        const retained = merged.right_columns.find((col) => col.from === key);
        const pair = resolvedOn.find((p) => p.right === key && exact(p));
        if (full && pair) return pair.left;
        return retained?.to ?? pair?.left;
      });
    }
  }
  let [orgContext, orgCols] = [L.org_context, L.org_columns];
  if (!semiLike && (attribution?.mode === "right" || (!attribution && !L.org_context))) {
    orgContext = R.org_context;
    orgCols = R.org_columns.flatMap((c) => renamed(c) ?? []);
  } else if (!semiLike && attribution?.mode === "explicit") {
    const { org_column, context_label } = attribution;
    if (!org_column || !context_label || !own(columns, org_column))
      fail(
        "GRAPH_INVALID",
        "explicit 组织归属必须指定结果中存在的 org_column 与 context_label",
        "补充 org_column 与 context_label",
      );
    orgContext = context_label ?? null;
    orgCols = org_column ? [org_column] : [];
  }
  const horizon = checkHorizon(
    ctx,
    fail,
    L,
    node.horizon_guard,
    R.sources,
    columns,
    new Set(merged.withheld_right.map((r) => r.to)),
    use,
  );
  // Sibling departments cropped from the right side would surface as NULL-padded non-matches.
  if (entityJoin && node.join_type === "left")
    for (const { to } of merged.right_columns)
      if (own(columns, to)?.scope_tag) columns[to]!.scope_tag = "unreadable";
  const inner = node.join_type === "inner";
  const withheldUnauthorized = semiLike
    ? (L.withheld_unauthorized ?? [])
    : union(
        L.withheld_unauthorized ?? [],
        (R.withheld_unauthorized ?? []).map((c) => `${node.right_prefix ?? ""}${c}`),
      );
  const withheldPii = semiLike
    ? (L.withheld_pii ?? [])
    : union(
        L.withheld_pii ?? [],
        (R.withheld_pii ?? []).map((c) => `${node.right_prefix ?? ""}${c}`),
      );
  const rightOut = new Set(merged.right_columns.map((r) => r.to));
  const leftNonNull = (L.withheld_non_null ?? []).filter((c) => !rightOut.has(c));
  const rightWithheldMap = new Map(merged.withheld_right.map((r) => [r.from, r.to]));
  const withheldNonNull = full
    ? []
    : inner
      ? union(
          leftNonNull,
          (R.withheld_non_null ?? []).flatMap((c) => {
            const to = rightWithheldMap.get(c);
            return to ? [to] : [];
          }),
        )
      : leftNonNull;
  const common: RelationBase = {
    columns,
    clocked: L.clocked || R.clocked || !!horizon,
    explicit_columns: semiLike ? L.explicit_columns : L.explicit_columns && R.explicit_columns,
    org_context: orgContext,
    org_columns: orgCols,
    accessed_sources: absorbAccessed(mergeAccessed(L.accessed_sources, R.accessed_sources), [
      ...colsOf(L, keys("left")),
      ...colsOf(R, keys("right")),
      ...(horizon?.anchor ? [horizon.anchor] : []),
    ]),
    ...(withheldUnauthorized.length && { withheld_unauthorized: withheldUnauthorized }),
    ...(withheldPii.length && { withheld_pii: withheldPii }),
    ...(withheldNonNull.length && { withheld_non_null: withheldNonNull }),
    unique_keys: semiLike
      ? L.unique_keys
      : full
        ? fullJoinGrain(L, R, resolvedOn, columns)
        : joinGrain(
            L,
            R,
            resolvedOn,
            inner,
            columns,
            merged.right_columns,
            merged.withheld_right,
            node.id,
          ),
    sources: union(L.sources, R.sources),
  };
  let type: RelationType;
  if (L.layer === "entity" && R.layer === "entity") {
    const guard = joinGuard(fail, resolvedNode, L, R);
    type = {
      ...common,
      layer: "entity",
      row_entities: union(L.row_entities, semiLike ? [] : R.row_entities),
      primary_key: L.primary_key,
      ...(guard && { k_guard: guard }),
      withheld_pii: withheldPii,
      drillable_base: L.drillable_base,
      ...(semiLike ? L.repeats_records && { repeats_records: true } : repeats(L, R, resolvedOn)),
      ...orgTaint(use, L, R),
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
    type = {
      ...common,
      ...cohortLayer(flags, full ? [] : union(l.row_suppression_flags, rows), k, anonymous),
    };
  }
  const join: JoinPlan = {
    cross_left: !L.clocked && (R.clocked || !!horizon),
    cross_right: full && L.clocked && !R.clocked,
    align_clock: R.clocked || (full && L.clocked),
    right_columns: merged.right_columns,
    right_flags: rightFlags,
    horizon: horizon && { watermark: horizon.watermark, flag: horizon.flag },
  };
  return { node: resolvedNode, input_types: [L, R], join, type };
}

/** Column-level lattice join across union branches; reports identity mixing it cannot merge. */
function mergeUnionColumn(fail: Fail, name: string, cols: ColumnType[], guarded: boolean) {
  const ids = cols.map((c) => c.identity);
  const personal = ids.find((i) => i?.person);
  if (personal && !ids.every((i) => i?.entity === personal.entity))
    fail("IDENTITY_LEAK_FORBIDDEN", `合并字段「${name}」混合了个人实体键与其他取值`);
  const first = cols[0]!;
  // Branches of differing storage types (e.g. DATE with TIMESTAMP) widen to an unknown type.
  const physical = cols.every((c) => c.physical_type === first.physical_type)
    ? first.physical_type
    : undefined;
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
    (["rate", "ordinal", "stock"] as const).find((q) => cols.some((c) => c.quantity === q)) ??
    first.quantity;
  const nullable = cols.some((c) => c.nullable);
  const roles = new Set(cols.map((c) => JSON.stringify(c.grain_role ?? null)));
  const role = roles.size === 1 && !nullable ? first.grain_role : undefined;
  // Under k-anonymity, branches may fill one column per entity from different derivations.
  const taints = cols.map((c) => c.guard_taint);
  const conditional = taints.some((t) => t?.conditional) || (guarded && !identity);
  const crossEntity = taints.some((t) => t?.cross_entity);
  const deps = union(...taints.map((t) => t?.non_null_deps ?? []));
  if (!cols.every((c) => sameValueUnit(c.value_unit, first.value_unit)))
    fail("TYPE_MISMATCH", `合并字段「${name}」的基本单位不一致或部分来源没有声明单位`);
  // Merged values must share one declared order, or sorting and comparing them has no meaning.
  if (!cols.every((c) => sameOrder(c.ordered_values, first.ordered_values)))
    fail(
      "TYPE_MISMATCH",
      `合并字段「${name}」的各来源声明的有序取值域不一致，或有序字段与普通文本混合`,
      "各来源须引用声明了完全相同 ordered_values 的字段，或在目录中统一该列的 ordered_values 声明",
    );
  // A union can repeat one unit's stock across branches, so no stock proof survives it.
  return {
    scalar: first.scalar,
    ...(physical && { physical_type: physical }),
    title: first.title,
    ...(quantity && { quantity }),
    ...(first.value_unit && { value_unit: first.value_unit }),
    ...(first.ordered_values && { ordered_values: first.ordered_values }),
    ...(quantity === "stock" && { stock: UNSUMMABLE_STOCK }),
    ...(identity && { identity }),
    nullable,
    ...(role && { grain_role: role }),
    ...scopeOf(cols),
    ...(cols.some((c) => c.row_identifying) && { row_identifying: true }),
    ...(cols.every((c) => c.public_group_key) && { public_group_key: true }),
    ...originsOf(cols),
    role: cols.some((c) => c.role === "measure") ? "measure" : "dimension",
    ...guardTaint(conditional, crossEntity, deps),
  } satisfies ColumnType;
}

/**
 * `union(all)` is a passthrough that keeps its branches' taint. `union(distinct)` compares every
 * column, so comparing a `cropped_org` column taints the result and an `unreadable` one is rejected.
 */
export function checkUnion(
  ctx: Ctx,
  node: UnionNode,
  inputs: RelationType[],
): NodeCheck | undefined {
  const fail = at(ctx, node.id);
  if (!sameLayer(fail, inputs, "合并")) return undefined;
  if (inputs.some((r) => !r.explicit_columns)) {
    fail(
      "GRAPH_INVALID",
      "合并分支包含整表隐式输出列，请先用 select 显式指定要合并的列",
      "为每个合并分支补充 select 步骤，显式列出要合并的列",
    );
    return undefined;
  }
  const first = inputs[0]!;
  const names = Object.keys(first.columns);
  let reportedAuth = false;
  for (const rel of inputs) {
    for (const n of names) {
      if (own(rel.columns, n)) continue;
      if (rel.withheld_pii?.includes(n)) {
        fail("PII_UNAUTHORIZED", `字段「${n}」为实名信息，当前查看者无实名下钻权限`);
        reportedAuth = true;
      } else if (rel.withheld_unauthorized?.includes(n)) {
        fail("ACCESS_UNAUTHORIZED", `字段「${n}」未获当前查看者授权`);
        reportedAuth = true;
      }
    }
    for (const n of Object.keys(rel.columns)) {
      if (own(first.columns, n)) continue;
      if (first.withheld_pii?.includes(n)) {
        fail("PII_UNAUTHORIZED", `字段「${n}」为实名信息，当前查看者无实名下钻权限`);
        reportedAuth = true;
      } else if (first.withheld_unauthorized?.includes(n)) {
        fail("ACCESS_UNAUTHORIZED", `字段「${n}」未获当前查看者授权`);
        reportedAuth = true;
      }
    }
  }
  const aligned = (rel: RelationType) =>
    Object.keys(rel.columns).length === names.length &&
    names.every((n) => sameFamily(own(rel.columns, n)?.scalar ?? "null", first.columns[n]!.scalar));
  if (!reportedAuth)
    for (const [i, rel] of inputs.entries())
      if (!aligned(rel) || names.some((n) => !own(rel.columns, n)))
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
    const cols = inputs.flatMap((r) => own(r.columns, name) ?? []);
    const flags = unify(
      name,
      cohorts.map((r) => own(r.columns, name)?.suppression_flags ?? []),
    );
    columns[name] = { ...mergeUnionColumn(fail, name, cols, !!guardKey), ...protection(flags) };
  }
  const clocked = inputs.some((r) => r.clocked);
  const distinct = node.mode === "distinct" ? names : [];
  const unreadable = distinct.filter((n) => columns[n]!.scope_tag === "unreadable");
  if (unreadable.length)
    fail(
      "ORG_ATTRIBUTION_AMBIGUOUS",
      `当前账号的组织授权有限，去重合并不能比较左关联右侧快照的「${unreadable.join("、")}」`,
      "请先用 select 移除这些列再去重合并，或使用全组织权限查看",
    );
  const baseAccessed = mergeAccessed(...inputs.map((r) => r.accessed_sources));
  const accessed_sources =
    node.mode === "distinct" ? absorbAccessed(baseAccessed, Object.values(columns)) : baseAccessed;
  const withheldUnauthorized = union(...inputs.map((r) => r.withheld_unauthorized ?? []));
  const withheldPii = union(...inputs.map((r) => r.withheld_pii ?? []));
  const common: RelationBase = {
    columns,
    clocked,
    explicit_columns: true,
    org_context: new Set(inputs.map((r) => r.org_context)).size === 1 ? first.org_context : null,
    org_columns: first.org_columns.filter((c) => inputs.every((r) => r.org_columns.includes(c))),
    accessed_sources,
    ...(withheldUnauthorized.length && { withheld_unauthorized: withheldUnauthorized }),
    ...(withheldPii.length && { withheld_pii: withheldPii }),
    unique_keys: [],
    sources: union(...inputs.map((r) => r.sources)),
  };
  const ks = inputs.map((r) => (r.layer === "entity" ? (r.k_guard?.k ?? 0) : r.k_anonymity));
  const k = Math.max(...ks);
  const keys = new Set(entities.map((r) => r.primary_key));
  const tainted =
    entities.some((r) => r.org_tainted) || distinct.some((n) => columns[n]!.scope_tag);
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
          ...(tainted && { org_tainted: true }),
        }
      : {
          ...common,
          ...cohortLayer(
            unionFlags.map((f) => f.name),
            rowFlags,
            k,
            cohorts.some((r) => r.from_anonymous),
          ),
        };
  const union_cross = inputs.map((r) => clocked && !r.clocked);
  return { node, input_types: inputs, union_cross, union_flags: unionFlags, type };
}
