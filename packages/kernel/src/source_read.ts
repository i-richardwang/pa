// Scan-boundary governance shared by every node that reads a catalog source.

import {
  anonymousKey,
  entityKey,
  isPersonIdentity,
  orgColumns,
  type SourceSpec,
} from "./catalog.ts";
import { union, type Ctx, type Fail } from "./expr_check.ts";
import { exprColumns, type ColumnSpec } from "./ir.ts";
import { evalTimeExpr, watermarkDate, type TimeBinding } from "./temporal.ts";
import type { RlsPlan, ScanPlan } from "./type_checker.ts";
import type { ColumnType, ViewerContext } from "./types.ts";

export function bindingSpansPeriods(ctx: Ctx, source: SourceSpec, binding: TimeBinding): boolean {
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

/** `fromSource`: an `entity_key` read from its own source is the relation's subject key. */
export function columnFromSpec(ctx: Ctx, spec: ColumnSpec, fromSource: boolean): ColumnType {
  const id = spec.identity?.class === "anonymous_key" ? undefined : spec.identity;
  const person = isPersonIdentity(id);
  const pseudonym = person && !ctx.viewer.capabilities.pii_drilldown;
  const cls = pseudonym ? "join_only_pseudonym" : "entity_key";
  const subject = fromSource && id?.class === "entity_key";
  return {
    scalar: spec.scalar,
    title: spec.title,
    quantity: spec.quantity,
    ...(id && { identity: { entity: id.entity, class: cls, person, subject } }),
    sensitivity: spec.sensitivity ?? [],
    role: "dimension",
  };
}

export function rlsFor(viewer: ViewerContext, source: SourceSpec): RlsPlan {
  if (!source.org_scope) return { kind: "none" };
  if (viewer.authorized_orgs.includes("*")) return { kind: "all" };
  const paths = source.org_scope.dept_path_column ? (viewer.authorized_dept_paths ?? []) : [];
  return { kind: "scoped", orgs: viewer.authorized_orgs, dept_paths: paths };
}

export function findSource(ctx: Ctx, fail: Fail, id: string): SourceSpec | undefined {
  const source = ctx.catalog.sources[id];
  if (!source)
    fail(
      "REFERENCE_UNKNOWN",
      `数据源「${id}」不在目录中`,
      `可用数据源：${Object.keys(ctx.catalog.sources).join("、")}`,
    );
  return source;
}

/**
 * Catalog columns implicitly read by a source scan: bounded time filter, `default_predicate`,
 * active RLS scope columns and any k-anonymity support key. Shared by static checking, workspace
 * discovery and run-time dependency snapshots so all three surfaces enforce identical rules.
 */
export function implicitScanColumns(
  source: SourceSpec,
  binding: TimeBinding,
  rls: RlsPlan,
): string[] {
  const cols: string[] = [];
  if (binding.mode !== "all_history") cols.push(source.time_column);
  if (source.default_predicate) cols.push(...exprColumns(source.default_predicate));
  if (rls.kind === "scoped" && source.org_scope) {
    if (rls.orgs.length && source.org_scope.org_column) cols.push(source.org_scope.org_column);
    if (rls.dept_paths.length && source.org_scope.dept_path_column)
      cols.push(source.org_scope.dept_path_column);
  }
  if ((source.k_anonymity ?? 0) > 0 || source.role === "entity_survival") {
    const key = anonymousKey(source) ?? entityKey(source);
    if (key) cols.push(key);
  }
  return [...new Set(cols)];
}

/**
 * Scan-boundary governance: PII is withheld and person keys become session pseudonyms. Stocks of
 * a read spanning several periods carry a scan-instance `period_key` so separate reads of the same
 * source cannot cross-satisfy each other's period grouping without a proven period equi-join.
 */
export function readSource(
  ctx: Ctx,
  nodeId: string,
  source: SourceSpec,
  binding: TimeBinding,
  clocked: boolean,
  spans: boolean,
  allowPii = ctx.viewer.capabilities.pii_drilldown,
) {
  const columns: Record<string, ColumnType> = {};
  const withheld: string[] = [];
  const published = new Set([
    ...orgColumns(source.org_scope),
    source.time_column,
    ...(source.safe_slice_dimensions ?? []),
  ]);
  const rls = rlsFor(ctx.viewer, source);
  const periodKey = `${nodeId}:${source.id}:${source.time_column}`;
  const orgGrain =
    source.role === "org_aggregate" ? new Set(orgColumns(source.org_scope)) : undefined;
  const croppedOrg =
    rls.kind === "scoped" && rls.dept_paths.length > 0 && source.org_scope?.dept_path_column
      ? source.org_scope.org_column
      : undefined;
  for (const [name, spec] of Object.entries(source.columns)) {
    if (spec.pii && !allowPii) {
      withheld.push(name);
      continue;
    }
    const col = columnFromSpec(ctx, spec, true);
    if (published.has(name)) col.public_group_key = true;
    if (name === source.time_column) col.period_key = periodKey;
    if (orgGrain?.has(name)) col.org_grain_period = periodKey;
    if (spans && col.quantity === "stock") col.stock_period = periodKey;
    if (name === croppedOrg) col.rls_cropped_org = true;
    columns[name] = col;
  }
  const implicitCols = implicitScanColumns(source, binding, rls);
  const missingImplicit = implicitCols.filter((c) => !source.columns[c]);
  const sensitivity = union(
    source.sensitivity ?? [],
    ...implicitCols.map((c) => source.columns[c]?.sensitivity ?? []),
  );
  const projected = Object.entries(columns).map(([name, c]) => ({
    name,
    pseudonym: c.identity?.class === "join_only_pseudonym",
  }));
  const plan: ScanPlan = { source, projected, rls, clock_relative: clocked };
  return { columns, withheld, plan, sensitivity, missingImplicit };
}

/** `at(t)` / `during(from, to)` on state or survival past its watermark would fabricate status. */
export function checkPublished(ctx: Ctx, fail: Fail, source: SourceSpec, time: TimeBinding) {
  if (
    (time.mode !== "at" && time.mode !== "during") ||
    (source.role !== "entity_state" && source.role !== "entity_survival")
  )
    return;
  const mark = ctx.manifest.watermarks[source.id];
  if (!mark)
    return fail(
      "CLOCK_INVALID",
      `「${source.title}」缺少数据水位线，无法判定观察时点的状态`,
      "请先发布该数据源的水位线",
    );
  const len = source.time_grain === "month" ? 7 : source.time_grain === "year" ? 4 : 10;
  const through = watermarkDate(mark).slice(0, len);
  const bounds = time.mode === "at" ? [time.point] : [time.from, time.to];
  const at = (clock: string) => ({ clock, params: ctx.timeEnds, paramStarts: ctx.timeStarts });
  let late: (typeof ctx.points)[number] | undefined;
  try {
    late = ctx.points.find((p) =>
      bounds.some((b) => evalTimeExpr(b, at(p.date), "end").slice(0, len) > through),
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
