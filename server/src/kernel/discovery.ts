import {
  type AnalysisUnit,
  type DefinedGraph,
  diagnostic,
  formatExpr,
  KernelError,
  projectHierarchies,
  projectHierarchyLevels,
  safeSliceDimensions,
  type UnitRegistry,
} from "@pa/kernel";
import type { CardMetricOption } from "@pa/kernel/protocol";
import type { WorkspaceSource, WorkspaceUnit } from "../protocol/workspace.ts";
import type { RequestContext } from "./request_context.ts";
import { checkStanding, policyForViewer, WHOLE_GRANT } from "./viewer_adapter.ts";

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
      const sliceSet = new Set(slices);
      const hierarchyColumns = new Set(
        columns
          .filter(
            ([name, c]) =>
              !withheld.some(([w]) => w === name) &&
              !c.hidden &&
              !c.identity &&
              name !== s.time_column &&
              (c.scalar === "string" || c.scalar === "boolean") &&
              c.groupable !== false &&
              (p.privacy_tier !== "strict_anonymous" || sliceSet.has(name)),
          )
          .map(([name]) => name),
      );
      const sourceHierarchies = projectHierarchies(catalog.hierarchies, hierarchyColumns);
      const orgHierarchy = s.org_scope?.hierarchy
        ? projectHierarchyLevels(s.org_scope.hierarchy, hierarchyColumns)
        : undefined;
      return {
        id: s.id,
        title: s.title,
        role: s.role,
        privacy_tier: p.privacy_tier,
        ...(s.default_predicate && { default_predicate: formatExpr(s.default_predicate) }),
        time_column: s.time_column,
        time_grain: s.time_grain,
        watermark: manifest.watermarks[s.id] ?? null,
        ...(orgHierarchy !== undefined && { org_hierarchy: orgHierarchy }),
        ...(sourceHierarchies.length > 0 && { hierarchies: sourceHierarchies }),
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
            ...(c.value_unit && { value_unit: c.value_unit }),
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
/** What checking a metric for the caller takes. */
export type MetricReader = Pick<RequestContext, "pkg" | "policy" | "registry" | "analysisFor">;

declare const READ: unique symbol;
/**
 * A metric whose definition its reader was admitted to. Anything that tells a definition, its
 * recipe, its reading or how it differs from another takes one the caller was checked for.
 */
export type ReadableUnit = AnalysisUnit & { readonly [READ]: true };

function checkMetric(ctx: MetricReader, unit: AnalysisUnit) {
  const check = checkStanding(
    unit,
    ctx.registry,
    ctx.pkg.catalog,
    ctx.policy,
    ctx.pkg.manifest,
    ctx.analysisFor(WHOLE_GRANT),
  );
  return check.ok ? { ok: true as const, unit: unit as ReadableUnit, graph: check.checked } : check;
}
export const readable = (ctx: MetricReader, unit: AnalysisUnit): unit is ReadableUnit =>
  checkMetric(ctx, unit).ok;

/** A metric its reader was admitted to, with the graph that check left behind. */
export interface AdmittedMetric {
  unit: ReadableUnit;
  graph: DefinedGraph;
}
/** A metric with its checked graph; one the caller may not read is refused with the reason why. */
export function admitMetric(ctx: MetricReader, unit: AnalysisUnit): AdmittedMetric {
  const check = checkMetric(ctx, unit);
  if (!check.ok) throw new KernelError(check.diagnostics);
  return { unit: check.unit, graph: check.graph };
}

/** `metric` by another name, which has no part in who may read it or in what it computes. */
export function renamed(
  { unit: { title: _, description: __, ...unnamed }, graph }: AdmittedMetric,
  wording: Pick<AnalysisUnit, "title" | "description">,
): AdmittedMetric {
  const unit = { ...unnamed, ...wording } as ReadableUnit;
  return { unit, graph: { ...graph, unit } };
}

/** Archived personal metrics only replay through the saved views that already reference them. */
export function rejectArchivedMetric(ctx: RequestContext, id: string) {
  if (ctx.archivedPersonal.has(id))
    throw new KernelError([
      diagnostic(
        "REFERENCE_UNKNOWN",
        "",
        `个人指标「${id}」已归档，不能用于新的查询、定义、发布或查看`,
        "请改用 catalog 中的在用指标，或以新的标识重新定义；已保存的视图仍可回放",
      ),
    ]);
}
/** A metric the caller may actively use: resolvable, readable and not archived. */
export function usableMetric(
  ctx: RequestContext,
  id: string,
  version?: string,
): ReadableUnit | undefined {
  const unit = ctx.archivedPersonal.has(id) ? undefined : ctx.registry.resolve(id, version);
  return unit && readable(ctx, unit) ? unit : undefined;
}
/** The same, refused with the reason why it may not be used. */
export function requireMetric(ctx: RequestContext, id: string, version?: string): ReadableUnit {
  rejectArchivedMetric(ctx, id);
  return usableMetric(ctx, id, version) ?? unknownReference();
}

interface ListedMetric {
  unit: ReadableUnit;
  option: CardMetricOption;
}

/** The admission check may have inferred a sole primary measure. */
function listMetric(ctx: MetricReader, unit: AnalysisUnit): ListedMetric[] {
  const check = checkMetric(ctx, unit);
  if (!check.ok) return [];
  const { id, title, primary_measure } = check.graph.unit;
  return [{ unit: check.unit, option: { id, title, ...(primary_measure && { primary_measure }) } }];
}

const certified = new WeakMap<UnitRegistry, Map<string, ListedMetric[]>>();
/**
 * Certified units the context's publication admits for its caller. One registry is one publication,
 * one state of the unit table and one account, so an answer holds for that registry and the viewer
 * scope it was computed under.
 */
export function visibleCertified(ctx: RequestContext): ListedMetric[] {
  let byViewer = certified.get(ctx.registry);
  if (!byViewer) {
    byViewer = new Map();
    certified.set(ctx.registry, byViewer);
  }
  const key = JSON.stringify(ctx.analysisFor(WHOLE_GRANT));
  let units = byViewer.get(key);
  if (!units) {
    units = ctx.registry.listCertified().flatMap((u) => listMetric(ctx, u));
    byViewer.set(key, units);
  }
  return units;
}

/** The caller's own metrics still in use. */
export const visiblePersonal = (ctx: RequestContext): ListedMetric[] =>
  ctx.registry
    .listSpace("personal")
    .filter((u) => !ctx.archivedPersonal.has(u.id))
    .flatMap((u) => listMetric(ctx, u));

export const workspaceUnit = (u: AnalysisUnit): WorkspaceUnit => ({
  id: u.id,
  version: u.version,
  title: u.title,
  ...(u.domain && { domain: u.domain }),
  ...(u.primary_measure && { primary_measure: u.primary_measure }),
  ...(u.description && { description: u.description }),
  params: u.params,
  output: u.output,
});
