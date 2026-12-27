// Scan-boundary governance shared by every node that reads a catalog source. Physical facts (table,
// grain, keys, types, frozen `default_predicate`) come only from the immutable `SourceSpec`;
// governance facts (privacy, k, PII, personal identity, public keys, column visibility) come only
// from the live `SourcePolicy` and the viewer's source/column allowlist.

import {
  anonymousKey,
  entityKey,
  explicitPerPeriodGrains,
  implicitSourceGrain,
  isPersonIdentity,
  orgColumns,
  structuralColumns,
  type SourceSpec,
} from "./catalog.ts";
import type { Ctx, Fail } from "./expr_check.ts";
import { defaultPhysicalType, exprColumns, type ColumnSpec } from "./ir.ts";
import { sameStructure, sourcePolicy } from "./policy.ts";
import { sourcePolicyIssues, type ColumnPolicy, type SourcePolicy } from "./policy_validate.ts";
import {
  classifyTimeExpr,
  evalTimeExpr,
  isPeriodEdge,
  namesDay,
  periodEdge,
  periodStart,
  timeExprParams,
  watermarkDate,
  type TimeBinding,
} from "./temporal.ts";
import { pointToStartDate } from "../protocol/clock.ts";
import { canonical, isValidIsoDate } from "../protocol/schema_primitives.ts";
import type { ScopedOrgScope } from "../protocol/org.ts";
import type { RlsPlan, ScanPlan } from "./check_context.ts";
import {
  SINGLE_STOCK,
  UNSUMMABLE_STOCK,
  type ColumnType,
  type OrgClause,
  type ViewerContext,
} from "./types.ts";
import { diagnostic, own, type KernelDiagnostic } from "../protocol/types.ts";

/** A catalog source paired with the live policy it is read under. */
interface GovernedSource {
  source: SourceSpec;
  policy: SourcePolicy;
}

/** Whether one clock point may read several periods of the source; `at` a month holds many waves. */
export function bindingSpansPeriods(ctx: Ctx, source: SourceSpec, binding: TimeBinding): boolean {
  if (binding.mode === "at" && source.time_grain === "wave") {
    const day = namesDay(binding.point, (param) => ctx.defs.get(param)?.type === "date");
    return day === "clock" ? ctx.points.some((p) => pointToStartDate(p.label) !== p.date) : !day;
  }
  if (binding.mode !== "during") return binding.mode === "all_history";
  const period = (v: string) => periodStart(v, source.time_grain);
  try {
    return ctx.points.some((p) => {
      const at = { clock: p.date, params: ctx.timeEnds, paramStarts: ctx.timeStarts };
      const from = evalTimeExpr(binding.from, at, "start");
      return period(from) !== period(evalTimeExpr(binding.to, at, "end"));
    });
  } catch {
    return !staysInOnePeriod(ctx, binding, source.time_grain);
  }
}

/** Calendar periods that lie whole within every later one; a week crosses months, a day nothing. */
const NESTED: readonly string[] = ["month", "quarter", "year"];
const nests = (inner: string, outer: string) =>
  inner === "date" ||
  inner === outer ||
  (NESTED.includes(inner) && NESTED.indexOf(inner) <= NESTED.indexOf(outer));

/** Whether a span lies within one period of `grain` whatever value its open parameter takes. */
function staysInOnePeriod(
  ctx: Ctx,
  { from, to }: Extract<TimeBinding, { mode: "during" }>,
  grain: string,
): boolean {
  if (isPeriodEdge(from) && isPeriodEdge(to)) {
    const [opens, closes] = [periodEdge(from.kind), periodEdge(to.kind)];
    return (
      opens.edge === "start" &&
      closes.edge === "end" &&
      opens.grain === closes.grain &&
      canonical(from.of) === canonical(to.of) &&
      nests(opens.grain, grain)
    );
  }
  if (from.kind !== "param_ref" || canonical(from) !== canonical(to)) return false;
  return nests(ctx.defs.get(from.param)?.type ?? "", grain);
}

/**
 * A declared column under its governance; a policy may classify a column as personal but never
 * downgrades a declared identity. `fromSource`: an `entity_key` read from its own source is the
 * relation's subject key.
 */
function columnFromSpec(
  ctx: Ctx,
  spec: ColumnSpec,
  governance: ColumnPolicy,
  fromSource: boolean,
  sourceId: string,
  columnName: string,
  allowPii: boolean,
): ColumnType {
  const declared = spec.identity?.class === "anonymous_key" ? undefined : spec.identity;
  const id = governance.personal_identity ?? declared;
  const person = isPersonIdentity(id);
  const pseudonym = person && (!allowPii || ctx.viewer.mode !== "drilldown");
  const cls = pseudonym ? "join_only_pseudonym" : "entity_key";
  // Subject eligibility belongs solely to the physical catalog key; a policy cannot promote a column.
  const subject = fromSource && declared?.class === "entity_key";
  const physical = spec.physical_type ?? defaultPhysicalType(spec.scalar);
  return {
    scalar: spec.scalar,
    ...(physical && { physical_type: physical }),
    title: spec.title,
    quantity: spec.quantity,
    ...(spec.value_unit && { value_unit: spec.value_unit }),
    ...(spec.ordered_values && { ordered_values: [...spec.ordered_values] }),
    ...(id && { identity: { entity: id.entity, class: cls, person, subject } }),
    nullable: true,
    origins: [{ source: sourceId, column: columnName }],
    role: "dimension",
  };
}

/** A department id is one path segment; an empty or slashed one would match foreign subtrees. */
const isDeptId = (id: string): boolean => id !== "" && !id.includes("/");

/**
 * One layer of organization narrowing as the clause rows are matched against. An entry that is not
 * a department id grants nothing.
 */
export function clauseOf(scope: ScopedOrgScope): OrgClause {
  return {
    orgs: [...new Set((scope.organizations ?? []).filter(Boolean))],
    dept_ids: [...new Set((scope.department_ids ?? []).filter(isDeptId))],
  };
}

/** Malformed department grants: row matching would let each admit departments it does not name. */
export function orgClauseIssues(viewer: ViewerContext): KernelDiagnostic[] {
  const malformed = viewer.org_clauses.flatMap((c) => c.dept_ids.filter((id) => !isDeptId(id)));
  return malformed.map((grant) =>
    diagnostic(
      "PARAM_INVALID",
      "",
      `查看者的部门授权「${grant}」不是有效的部门编号`,
      "部门编号是不含 / 的单个编号；请联系管理员修正授权",
      "stop_and_explain",
    ),
  );
}

/**
 * Whether one org-authorization clause admits a row. `GraphCompiler.scan` emits this same rule as
 * SQL, so directories and row-level security can never disagree.
 */
export function orgClauseAdmits(
  clause: OrgClause,
  organization: string | null,
  deptPath: string | null,
): boolean {
  if (organization !== null && clause.orgs.includes(organization)) return true;
  return deptPath !== null && clause.dept_ids.some((id) => deptPath.includes(`/${id}/`));
}

const deptScoped = (clause: OrgClause) => clause.dept_ids.length > 0;

export function rlsFor(viewer: ViewerContext, source: SourceSpec): RlsPlan {
  if (!source.org_scope) return { kind: "none" };
  if (!viewer.org_clauses.length) return { kind: "all" };
  const byDept = !!source.org_scope.dept_path_column;
  return {
    kind: "scoped",
    clauses: viewer.org_clauses.map((c) => ({ orgs: c.orgs, dept_ids: byDept ? c.dept_ids : [] })),
  };
}

/**
 * Columns whose values reach beyond the rows a scoped grant admits, so an absent row says nothing
 * about them: everything above the granted level of the organization hierarchy. Without a
 * department among its levels, a department grant treats the whole hierarchy as above it.
 */
function croppedColumns(source: SourceSpec, rls: RlsPlan): Set<string> {
  const scope = source.org_scope;
  if (rls.kind !== "scoped" || !scope) return new Set();
  const byDept = rls.clauses.some(deptScoped);
  const granted = byDept
    ? [scope.dept_id_column, scope.dept_label_column, scope.dept_path_column]
    : [scope.org_column];
  const levels = scope.hierarchy ?? [];
  const level = levels.findIndex((c) => granted.includes(c));
  return new Set([
    ...(scope.coarser_columns ?? []),
    ...(byDept ? [scope.org_column] : []),
    ...(level >= 0 ? levels.slice(0, level) : byDept ? levels : []),
  ]);
}

/**
 * A policy governs a source when it shares the source's physical structure and governs every column
 * a scan may read implicitly: time, entity, anonymous and org keys and `default_predicate` inputs.
 */
export function governs(source: SourceSpec, policy: SourcePolicy): boolean {
  const required = structuralColumns(source);
  if (
    !sameStructure(sourcePolicy(source), policy) ||
    sourcePolicyIssues(source.id, policy).length > 0 ||
    !required.every((c) => Object.hasOwn(policy.columns, c))
  )
    return false;
  return Object.entries(source.columns).every(([name, spec]) => {
    if (!Object.hasOwn(policy.columns, name)) return true;
    const cp = policy.columns[name]!;
    const d = spec.identity;
    if (
      d &&
      d.class !== "anonymous_key" &&
      isPersonIdentity(d) &&
      (!cp.personal_identity ||
        cp.personal_identity.entity !== d.entity ||
        cp.personal_identity.class !== d.class)
    )
      return false;
    if (cp.personal_identity) {
      if (d) {
        if (
          d.class === "anonymous_key" ||
          cp.personal_identity.entity !== d.entity ||
          cp.personal_identity.class !== d.class
        )
          return false;
      } else if (cp.personal_identity.class !== "reference_key") {
        return false;
      }
    }
    return true;
  });
}

/** A catalog source and its live policy; ungoverned or unauthorized sources fail closed. */
export function findSource(ctx: Ctx, fail: Fail, id: string): GovernedSource | undefined {
  const visibleSourceIds = () =>
    Object.values(ctx.catalog.sources)
      .filter((s) => {
        const p = own(ctx.policy.sources, s.id);
        if (!p || !governs(s, p)) return false;
        return ctx.viewer.sources === "all" || Object.hasOwn(ctx.viewer.sources, s.id);
      })
      .map((s) => s.id);
  if (ctx.viewer.sources !== "all" && !Object.hasOwn(ctx.viewer.sources, id)) {
    const usable = visibleSourceIds();
    fail(
      "ACCESS_UNAUTHORIZED",
      `当前查看者无权访问数据源「${id}」`,
      usable.length
        ? `当前已授权数据源：${usable.join("、")}；请停止该受限部分查询并提示用户核对权限`
        : "请停止该受限部分查询并提示用户核对权限",
    );
    return undefined;
  }
  const source = own(ctx.catalog.sources, id);
  const policy = own(ctx.policy.sources, id);
  if (!source || !policy || !governs(source, policy)) {
    const usable = visibleSourceIds();
    fail(
      "REFERENCE_UNKNOWN",
      source ? `数据源「${id}」在当前治理策略下不可用` : `数据源「${id}」不在目录中`,
      usable.length ? `可用数据源：${usable.join("、")}` : "当前无可用数据源",
    );
    return undefined;
  }
  return { source, policy };
}

/**
 * Catalog columns implicitly read by a source scan: bounded time filter, `default_predicate`,
 * active RLS scope columns and any k-anonymity support key. Shared by static checking, workspace
 * discovery and run-time dependency snapshots so all three surfaces enforce identical rules.
 */
export function implicitScanColumns(
  { source, policy }: GovernedSource,
  binding: TimeBinding,
  rls: RlsPlan,
): string[] {
  const cols: string[] = [];
  if (binding.mode !== "all_history") cols.push(source.time_column);
  if (source.default_predicate) cols.push(...exprColumns(source.default_predicate));
  if (rls.kind === "scoped" && source.org_scope) {
    if (rls.clauses.some((c) => c.orgs.length)) cols.push(source.org_scope.org_column);
    if (rls.clauses.some(deptScoped)) cols.push(source.org_scope.dept_path_column!);
  }
  if (policy.k_anonymity > 0 || source.role === "entity_survival") {
    const key = anonymousKey(source) ?? entityKey(source);
    if (key) cols.push(key);
  }
  return [...new Set(cols)];
}

/**
 * Scan-boundary governance: revoked columns vanish, PII is withheld and person keys become session
 * pseudonyms. Physical structural keys carry the scan instance's `grain_role`; stocks of a read
 * spanning several periods are `per_period` of that scan, so separate reads never satisfy each
 * other's period grouping without a proven period equi-join. Columns above the granted organization
 * level are `cropped_org`, and a `default_predicate` reading one taints the scan's rows
 * (`org_tainted`). `findSource` guarantees every implicit read is governed; implicit reads of
 * withheld PII are reported in `piiImplicit` for the caller to reject.
 */
export function readSource(
  ctx: Ctx,
  nodeId: string,
  governed: GovernedSource,
  binding: TimeBinding,
  clocked: boolean,
  spans: boolean,
  allowPii = ctx.viewer.mode === "drilldown",
) {
  const { source, policy } = governed;
  const columns: Record<string, ColumnType> = {};
  const withheld: string[] = [];
  const withheldUnauthorized: string[] = [];
  const withheldNonNull: string[] = [];
  const published = new Set(policy.public_group_keys);
  const rls = rlsFor(ctx.viewer, source);
  const scan = `${nodeId}:${source.id}`;
  const orgCols = orgColumns(source.org_scope);
  const grain = implicitSourceGrain(source);
  const units = source.role === "org_aggregate" ? (grain ?? []) : [entityKey(source)];
  const nonNull = new Set(
    [
      source.time_column,
      entityKey(source),
      anonymousKey(source),
      ...(source.role === "org_aggregate" && !grain ? [] : orgCols),
      ...(source.unique_keys?.flat() ?? []),
    ].filter((c): c is string => c !== undefined),
  );
  const cropped = croppedColumns(source, rls);
  const hasUnitGrain =
    (source.role === "entity_state" || source.role === "org_aggregate") &&
    (grain !== undefined || explicitPerPeriodGrains(source).length > 0);
  const viewer = ctx.viewer;
  const allowedAnalysisCols =
    viewer.sources === "all"
      ? undefined
      : new Set([
          ...structuralColumns(source),
          ...(viewer.mode === "analysis"
            ? (own(viewer.sources, source.id) ?? [])
            : (own(viewer.sources, source.id)?.columns ?? [])),
        ]);
  const allowedPiiCols =
    allowPii && viewer.mode === "drilldown"
      ? viewer.sources === "all"
        ? "all"
        : new Set(own(viewer.sources, source.id)?.pii_columns ?? [])
      : undefined;
  const piiAllowed = (name: string): boolean =>
    allowedPiiCols === "all" || (allowedPiiCols instanceof Set && allowedPiiCols.has(name));

  for (const [name, spec] of Object.entries(source.columns)) {
    const governance = own(policy.columns, name);
    if (!governance) continue;
    if (governance.pii) {
      if (!piiAllowed(name)) {
        withheld.push(name);
        if (nonNull.has(name)) withheldNonNull.push(name);
        continue;
      }
    } else if (allowedAnalysisCols && !allowedAnalysisCols.has(name)) {
      withheldUnauthorized.push(name);
      if (nonNull.has(name)) withheldNonNull.push(name);
      continue;
    }
    const col = columnFromSpec(ctx, spec, governance, true, source.id, name, allowPii);
    col.nullable = !nonNull.has(name);
    if (published.has(name)) col.public_group_key = true;
    if (name === source.time_column)
      col.grain_role = { id: scan, kind: "period", grain: source.time_grain };
    else if (units.includes(name)) col.grain_role = { id: scan, kind: "unit" };
    if (col.quantity === "stock")
      col.stock = !hasUnitGrain
        ? UNSUMMABLE_STOCK
        : spans
          ? { kind: "per_period", period: scan, ...(grain && { unit: scan }) }
          : SINGLE_STOCK;
    if (cropped.has(name)) col.scope_tag = "cropped_org";
    columns[name] = col;
  }
  const implicitCols = implicitScanColumns(governed, binding, rls);
  const predicate = source.default_predicate ? exprColumns(source.default_predicate) : [];
  const org_tainted = predicate.some((name) => cropped.has(name));
  const piiImplicit = implicitCols.filter((c) => own(policy.columns, c)?.pii && !piiAllowed(c));
  const accessed_sources: Record<string, string[]> = {
    [source.id]: [...new Set(implicitCols)].sort(),
  };
  const projected = Object.entries(columns).map(([name, c]) => ({
    name,
    pseudonym: c.identity?.class === "join_only_pseudonym",
  }));
  const plan: ScanPlan = {
    source,
    projected,
    rls,
    clock_relative: clocked,
    k_anonymity: policy.k_anonymity,
  };
  return {
    columns,
    withheld,
    withheldUnauthorized,
    withheldNonNull,
    plan,
    accessed_sources,
    piiImplicit,
    org_tainted,
  };
}

const isEvent = (role: SourceSpec["role"]) => role === "entity_event" || role === "process_event";

/**
 * `at(t)` / `during(from, to)` past a source's watermark would fabricate status, or report events
 * nobody has published yet as none. Events in a window named outright, such as the current hire
 * year, are complete as of the observation point, so only that part must be published.
 */
export function checkPublished(ctx: Ctx, fail: Fail, source: SourceSpec, time: TimeBinding) {
  const events = isEvent(source.role);
  if (time.mode === "all_history") return;
  const start = own(ctx.manifest.coverage_starts ?? {}, source.id);
  const enforceEnd =
    time.mode !== "latest_on_or_before" &&
    (source.role === "entity_state" || source.role === "entity_survival" || events);
  if (!start && !enforceEnd) return;
  const mark = own(ctx.manifest.watermarks, source.id);
  if (enforceEnd && !mark)
    return fail(
      "CLOCK_INVALID",
      `「${source.title}」缺少数据水位线，无法判定观察时点的状态`,
      "请先发布该数据源的水位线",
    );
  const bounds =
    time.mode !== "during"
      ? [{ expr: time.point, edge: "end" as const }]
      : [
          { expr: time.from, edge: "start" as const },
          { expr: time.to, edge: "end" as const },
        ];
  // `checkBinding` has reported a bound it cannot place in time.
  const placed = ({ expr }: (typeof bounds)[number]) =>
    classifyTimeExpr(expr) !== "event_rel" &&
    timeExprParams(expr).every((param) => own(ctx.timeEnds, param) !== undefined);
  if (!bounds.every(placed)) return;
  const period = (v: string) => periodStart(v, source.time_grain);
  const needed = (clock: string, { expr, edge }: (typeof bounds)[number]) => {
    const at = { clock, params: ctx.timeEnds, paramStarts: ctx.timeStarts };
    const day = evalTimeExpr(expr, at, edge);
    if (!isValidIsoDate(day)) throw new RangeError(`Time bound out of range: ${day}`);
    const accrues = events && time.mode === "during" && edge === "end";
    return accrues && classifyTimeExpr(expr) !== "clock_rel" && clock < day ? clock : day;
  };
  let late: (typeof ctx.points)[number] | undefined;
  try {
    if (start) {
      const first = period(pointToStartDate(start));
      const early = ctx.points.find((p) => period(needed(p.date, bounds[0]!)) < first);
      if (early)
        return fail(
          "CLOCK_INVALID",
          `「${source.title}」历史覆盖不足，数据始于 ${start}，观察时点 ${early.label} 需要从 ${needed(early.date, bounds[0]!)} 读取`,
          "请改用更晚的观察时点，或补齐历史数据",
        );
    }
    if (!enforceEnd || !mark) return;
    const through = period(watermarkDate(mark));
    late = ctx.points.find((p) => bounds.some((b) => period(needed(p.date, b)) > through));
  } catch {
    return fail(
      "CLOCK_INVALID",
      `「${source.title}」的读取时段无法换算为有效日期，不能核对数据是否已发布`,
      "请检查时间表达式中的平移幅度与参数取值",
    );
  }
  if (!late) return;
  if (events)
    fail(
      "CLOCK_INVALID",
      `「${source.title}」数据仅截至 ${mark}，观察时点 ${late.label} 要读取的时段尚未全部发布`,
      `请改用不晚于 ${mark} 的观察时点或时段`,
    );
  else
    fail(
      "CLOCK_INVALID",
      `「${source.title}」数据仅截至 ${mark}，无法在观察时点 ${late.label} 判定状态`,
      `请改用不晚于 ${mark} 的时点或 latest_on_or_before(clock)`,
    );
}
