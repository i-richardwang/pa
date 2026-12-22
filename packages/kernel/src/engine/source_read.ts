// Scan-boundary governance shared by every node that reads a catalog source. Physical facts (table,
// grain, keys, types, frozen `default_predicate`) come only from the immutable `SourceSpec`;
// governance facts (privacy, k, sensitivity, PII, personal identity, public keys, column
// visibility) come only from the live `SourcePolicy` it is read under.

import {
  anonymousKey,
  entityKey,
  isPersonIdentity,
  orgColumns,
  type SourceSpec,
} from "./catalog.ts";
import { union, type Ctx, type Fail } from "./expr_check.ts";
import { defaultPhysicalType, exprColumns, type ColumnSpec } from "./ir.ts";
import { sameStructure, sourcePolicy } from "./policy.ts";
import { sourcePolicyIssues, type ColumnPolicy, type SourcePolicy } from "./policy_validate.ts";
import {
  evalTimeExpr,
  namesDay,
  periodStart,
  watermarkDate,
  type TimeBinding,
} from "./temporal.ts";
import { pointToStartDate } from "../protocol/clock.ts";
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
    return true;
  }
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
): ColumnType {
  const declared = spec.identity?.class === "anonymous_key" ? undefined : spec.identity;
  const id = governance.personal_identity ?? declared;
  const person = isPersonIdentity(id);
  const pseudonym = person && !ctx.viewer.capabilities.pii_drilldown;
  const cls = pseudonym ? "join_only_pseudonym" : "entity_key";
  // Subject eligibility belongs solely to the physical catalog key; a policy cannot promote a column.
  const subject = fromSource && declared?.class === "entity_key";
  const physical = spec.physical_type ?? defaultPhysicalType(spec.scalar);
  return {
    scalar: spec.scalar,
    ...(physical && { physical_type: physical }),
    title: spec.title,
    quantity: spec.quantity,
    ...(spec.ordered_values && { ordered_values: [...spec.ordered_values] }),
    ...(id && { identity: { entity: id.entity, class: cls, person, subject } }),
    nullable: true,
    sensitivity: [...governance.sensitivity],
    role: "dimension",
  };
}

const DEPT_PATH_RE = /^\/(?:[^/]+\/)+$/;
/** A department id is one path segment; an empty or slashed one would match foreign subtrees. */
export const isDeptId = (id: string): boolean => id !== "" && !id.includes("/");
/** A canonical `/id1/id2/` subtree; `/` would match every row and `/id1` its namesakes. */
export const isDeptPath = (path: string): boolean => DEPT_PATH_RE.test(path);

/** Malformed department grants: row matching would let each admit departments it does not name. */
export function orgClauseIssues(viewer: ViewerContext): KernelDiagnostic[] {
  const malformed = viewer.org_clauses.flatMap((c) => [
    ...c.dept_ids.filter((id) => !isDeptId(id)),
    ...(c.dept_paths ?? []).filter((path) => !isDeptPath(path)),
  ]);
  return malformed.map((grant) =>
    diagnostic(
      "PARAM_INVALID",
      "",
      `查看者的部门授权「${grant}」不是有效的部门编号或部门路径`,
      "部门编号不含 /，部门路径写作 /上级编号/部门编号/；请联系管理员修正授权",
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
  if (deptPath === null) return false;
  return (
    clause.dept_ids.some((id) => deptPath.includes(`/${id}/`)) ||
    (clause.dept_paths ?? []).some((prefix) => deptPath.startsWith(prefix))
  );
}

const deptScoped = (clause: Required<OrgClause>) =>
  clause.dept_ids.length > 0 || clause.dept_paths.length > 0;

export function rlsFor(viewer: ViewerContext, source: SourceSpec): RlsPlan {
  if (!source.org_scope) return { kind: "none" };
  if (!viewer.org_clauses.length) return { kind: "all" };
  const byDept = !!source.org_scope.dept_path_column;
  return {
    kind: "scoped",
    clauses: viewer.org_clauses.map((c) => ({
      orgs: c.orgs,
      dept_ids: byDept ? c.dept_ids : [],
      dept_paths: byDept ? (c.dept_paths ?? []) : [],
    })),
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
  const required = [
    source.time_column,
    entityKey(source),
    anonymousKey(source),
    ...orgColumns(source.org_scope),
    ...(source.default_predicate ? exprColumns(source.default_predicate) : []),
  ];
  if (
    !sameStructure(sourcePolicy(source), policy) ||
    sourcePolicyIssues(source.id, policy).length > 0 ||
    !required.every((c) => c === undefined || Object.hasOwn(policy.columns, c))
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

/** A catalog source and its live policy; a source its policy cannot govern fails closed. */
export function findSource(ctx: Ctx, fail: Fail, id: string): GovernedSource | undefined {
  const source = own(ctx.catalog.sources, id);
  const policy = own(ctx.policy.sources, id);
  if (source && policy && governs(source, policy)) return { source, policy };
  const usable = Object.values(ctx.catalog.sources)
    .filter((s) => {
      const p = own(ctx.policy.sources, s.id);
      return !!p && governs(s, p);
    })
    .map((s) => s.id);
  fail(
    "REFERENCE_UNKNOWN",
    source ? `数据源「${id}」在当前治理策略下不可用` : `数据源「${id}」不在目录中`,
    `可用数据源：${usable.join("、")}`,
  );
  return undefined;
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
  allowPii = ctx.viewer.capabilities.pii_drilldown,
) {
  const { source, policy } = governed;
  const columns: Record<string, ColumnType> = {};
  const withheld: string[] = [];
  const published = new Set(policy.public_group_keys);
  const rls = rlsFor(ctx.viewer, source);
  const scan = `${nodeId}:${source.id}`;
  const orgCols = orgColumns(source.org_scope);
  const units = source.role === "org_aggregate" ? orgCols : [entityKey(source)];
  const structural = new Set([
    source.time_column,
    entityKey(source),
    anonymousKey(source),
    ...orgCols,
  ]);
  const cropped = croppedColumns(source, rls);
  const hasUnitGrain = source.role === "entity_state" || source.role === "org_aggregate";
  for (const [name, spec] of Object.entries(source.columns)) {
    const governance = own(policy.columns, name);
    if (!governance) continue;
    if (governance.pii && !allowPii) {
      withheld.push(name);
      continue;
    }
    const col = columnFromSpec(ctx, spec, governance, true);
    col.nullable = !structural.has(name);
    if (published.has(name)) col.public_group_key = true;
    if (name === source.time_column)
      col.grain_role = { id: scan, kind: "period", grain: source.time_grain };
    else if (units.includes(name)) col.grain_role = { id: scan, kind: "unit" };
    if (col.quantity === "stock")
      col.stock = !hasUnitGrain
        ? UNSUMMABLE_STOCK
        : spans
          ? { kind: "per_period", period: scan, unit: scan }
          : SINGLE_STOCK;
    if (cropped.has(name)) col.scope_tag = "cropped_org";
    columns[name] = col;
  }
  const implicitCols = implicitScanColumns(governed, binding, rls);
  const predicate = source.default_predicate ? exprColumns(source.default_predicate) : [];
  const org_tainted = predicate.some((name) => cropped.has(name));
  const piiImplicit = implicitCols.filter((c) => own(policy.columns, c)?.pii && !allowPii);
  const sensitivity = union(
    policy.sensitivity,
    ...implicitCols.map((c) => own(policy.columns, c)?.sensitivity ?? []),
  );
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
  return { columns, withheld, plan, sensitivity, piiImplicit, org_tainted };
}

/** `at(t)` / `during(from, to)` on state or survival past its watermark would fabricate status. */
export function checkPublished(ctx: Ctx, fail: Fail, source: SourceSpec, time: TimeBinding) {
  if (
    (time.mode !== "at" && time.mode !== "during") ||
    (source.role !== "entity_state" && source.role !== "entity_survival")
  )
    return;
  const mark = own(ctx.manifest.watermarks, source.id);
  if (!mark)
    return fail(
      "CLOCK_INVALID",
      `「${source.title}」缺少数据水位线，无法判定观察时点的状态`,
      "请先发布该数据源的水位线",
    );
  const period = (v: string) => periodStart(v, source.time_grain);
  const through = period(watermarkDate(mark));
  const bounds = time.mode === "at" ? [time.point] : [time.from, time.to];
  const at = (clock: string) => ({ clock, params: ctx.timeEnds, paramStarts: ctx.timeStarts });
  let late: (typeof ctx.points)[number] | undefined;
  try {
    late = ctx.points.find((p) =>
      bounds.some((b) => period(evalTimeExpr(b, at(p.date), "end")) > through),
    );
  } catch {
    return;
  }
  if (late)
    fail(
      "CLOCK_INVALID",
      `「${source.title}」数据仅截至 ${mark}，无法在观察时点 ${late.label} 判定状态`,
      `请改用不晚于 ${mark} 的时点或 latest_on_or_before(clock)`,
    );
}
