import {
  type AnalysisUnit,
  diagnostic,
  formatExpr,
  KernelError,
  safeSliceDimensions,
  typeCheck,
  type UnitRegistry,
} from "@pa/kernel";
import type { WorkspaceSource, WorkspaceUnit } from "../protocol/workspace.ts";
import type { RequestContext } from "./request_context.ts";
import { policyForViewer, unitVisibleToViewer, WHOLE_GRANT } from "./viewer_adapter.ts";

export function filterBySearch<T>(
  items: T[],
  rawSearch: string | undefined,
  textsOf: (item: T) => (string | undefined)[],
): T[] {
  const tokens = (rawSearch ?? "")
    .trim()
    .toLowerCase()
    .split(/[\s,，、/]+/)
    .filter(Boolean);
  if (!tokens.length) return items;
  const hay = (item: T) => textsOf(item).filter(Boolean).join(" ").toLowerCase();
  const allMatch = items.filter((item) => {
    const text = hay(item);
    return tokens.every((tok) => text.includes(tok));
  });
  if (allMatch.length > 0 || tokens.length === 1) return allMatch;
  return items.filter((item) => {
    const text = hay(item);
    return tokens.some((tok) => text.includes(tok));
  });
}

export function visibleSources(ctx: Pick<RequestContext, "pkg" | "analysisFor" | "policy">) {
  const { catalog, manifest } = ctx.pkg;
  const viewer = ctx.analysisFor(WHOLE_GRANT);
  const visible = policyForViewer(catalog, ctx.policy, viewer);
  const granted = new Set(viewer.capabilities.sensitivities);
  return Object.values(catalog.sources).flatMap<WorkspaceSource & { default_predicate?: string }>(
    (s) => {
      const p = Object.hasOwn(ctx.policy.sources, s.id) ? ctx.policy.sources[s.id] : undefined;
      if (!p || !Object.hasOwn(visible.sources, s.id)) return [];
      const columns = Object.entries(s.columns).filter(([name]) => Object.hasOwn(p.columns, name));
      const withheld = columns.filter(([name]) => {
        const g = p.columns[name]!;
        return g.pii || g.sensitivity.some((t) => !granted.has(t));
      });
      const slices = safeSliceDimensions(s, p);
      return {
        id: s.id,
        title: s.title,
        role: s.role,
        privacy_tier: p.privacy_tier,
        ...(s.default_predicate && { default_predicate: formatExpr(s.default_predicate) }),
        time_column: s.time_column,
        time_grain: s.time_grain,
        watermark: manifest.watermarks[s.id] ?? null,
        ...(s.org_scope?.hierarchy && {
          org_hierarchy: s.org_scope.hierarchy.filter((key) =>
            Object.hasOwn(visible.sources[s.id]!.columns, key),
          ),
        }),
        ...(s.org_scope && { org_context: s.org_scope.context_label }),
        ...(p.k_anonymity > 0 && { k_anonymity: p.k_anonymity }),
        ...(slices.length > 0 && { safe_slice_dimensions: slices }),
        columns: columns
          .filter(([name]) => !withheld.some(([w]) => w === name))
          .map(([name, c]) => ({
            name,
            title: c.title,
            scalar: c.scalar,
            ...(c.hidden !== undefined && { hidden: c.hidden }),
            ...(c.groupable !== undefined && { groupable: c.groupable }),
            ...(c.display_order !== undefined && { display_order: c.display_order }),
            ...(c.description && { description: c.description }),
            ...(c.quantity && { quantity: c.quantity }),
            ...(c.ordered_values && { ordered_values: c.ordered_values }),
            ...(c.identity && { identity: c.identity.class }),
          })),
        sensitivity_titles: [
          ...new Set([...p.sensitivity, ...Object.values(p.columns).flatMap((c) => c.sensitivity)]),
        ]
          .filter((id) => granted.has(id))
          .map((id) => ctx.policy.sensitivity_domains?.[id]?.title ?? id),
        withheld_titles: Object.fromEntries(withheld.map(([name, c]) => [name, c.title])),
        withheld_reasons: Object.fromEntries(
          withheld.map(([name]) => [
            name,
            p.columns[name]?.pii ? "实名字段，仅限受控明细" : "未获敏感域授权",
          ]),
        ),
        withheld_columns: withheld.map(([name]) => name),
      };
    },
  );
}
export function unknownReference(): never {
  throw new KernelError([
    diagnostic(
      "REFERENCE_UNKNOWN",
      "",
      "这项内容不存在，或你没有查看权限",
      "请用 catalog 核对可见对象",
    ),
  ]);
}
export function readable(ctx: RequestContext, u: AnalysisUnit) {
  return unitVisibleToViewer(
    u,
    ctx.registry,
    ctx.pkg.catalog,
    ctx.policy,
    ctx.pkg.manifest,
    ctx.analysisFor(WHOLE_GRANT),
  );
}
export function checkMetric(
  ctx: RequestContext,
  unit: AnalysisUnit,
  params: Record<string, unknown> = {},
) {
  return typeCheck({
    unit,
    catalog: ctx.pkg.catalog,
    policy: ctx.policy,
    registry: ctx.registry,
    viewer: ctx.analysisFor(WHOLE_GRANT),
    clock: { kind: "latest" },
    manifest: ctx.pkg.manifest,
    params,
    require_aggregated: true,
  });
}
/** Archived personal metrics only replay through the saved views that already reference them. */
export function rejectArchivedMetric(ctx: RequestContext, id: string) {
  if (ctx.archivedPersonal.has(id))
    throw new KernelError([
      diagnostic(
        "REFERENCE_UNKNOWN",
        "",
        `个人指标「${id}」已归档，不能用于新的查询、定义、认证或查看`,
        "请改用 catalog 中的在用指标，或以新的标识重新定义；已保存的视图仍可回放",
      ),
    ]);
}
/** A metric the caller may actively use: resolvable, readable and not archived. */
export function requireMetric(ctx: RequestContext, id: string, version?: string) {
  rejectArchivedMetric(ctx, id);
  const unit = ctx.registry.resolve(id, version);
  if (!unit || !readable(ctx, unit)) unknownReference();
  return unit;
}

const certified = new WeakMap<UnitRegistry, Map<string, AnalysisUnit[]>>();
/**
 * Certified units the context's publication admits for its caller. One registry is one publication,
 * one state of the unit table and one account, so an answer holds for that registry and the viewer
 * scope it was computed under.
 */
export function visibleCertified(ctx: RequestContext): AnalysisUnit[] {
  let byViewer = certified.get(ctx.registry);
  if (!byViewer) {
    byViewer = new Map();
    certified.set(ctx.registry, byViewer);
  }
  const key = JSON.stringify(ctx.analysisFor(WHOLE_GRANT));
  let units = byViewer.get(key);
  if (!units) {
    units = ctx.registry.listCertified().filter((u) => readable(ctx, u));
    byViewer.set(key, units);
  }
  return units;
}

/** The caller's own metrics still in use. */
export const visiblePersonal = (ctx: RequestContext): AnalysisUnit[] =>
  ctx.registry
    .listSpace("personal")
    .filter((u) => !ctx.archivedPersonal.has(u.id) && readable(ctx, u));

export const workspaceUnit = (u: AnalysisUnit): WorkspaceUnit => ({
  id: u.id,
  version: u.version,
  title: u.title,
  ...(u.domain && { domain: u.domain }),
  ...(u.primary_measure && { primary_measure: u.primary_measure }),
  ...(u.description && { description: u.description }),
  params: u.params,
  output: u.output,
  node_ids: u.nodes.map((n) => ({ id: n.id, op: n.op, ...(n.label && { label: n.label }) })),
});
