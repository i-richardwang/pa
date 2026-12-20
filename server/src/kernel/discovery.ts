import {
  buildExploreGuide,
  classifyPinIntent,
  typeCheck,
  narrateGraph,
  diagnostic,
  formatExpr,
  formatHybridUnit,
  KernelError,
  OrgScopeSchema,
  safeSliceDimensions,
  unfold,
  type AnalysisUnit,
  type BusinessTerm,
  type WorkspaceSource,
} from "@pa/kernel";
import { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import type { KernelBoardService } from "./boards.ts";
import type { KernelService, RequestContext } from "./service.ts";
import { policyForViewer, unitVisibleToViewer } from "./viewer_adapter.ts";
import { hasDrift, viewSummary, visibleView } from "./views.ts";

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

export function visibleSources(ctx: RequestContext) {
  const { catalog, manifest } = ctx.pkg;
  const visible = policyForViewer(catalog, ctx.policy, ctx.analysis);
  const granted = new Set(ctx.viewer.capabilities.sensitivities);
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
        ...(s.org_scope && { org_context: s.org_scope.context_label }),
        ...(p.k_anonymity > 0 && { k_anonymity: p.k_anonymity }),
        ...(slices.length > 0 && { safe_slice_dimensions: slices }),
        columns: columns
          .filter(([name]) => !withheld.some(([w]) => w === name))
          .map(([name, c]) => ({
            name,
            title: c.title,
            scalar: c.scalar,
            ...(c.description && { description: c.description }),
            ...(c.quantity && { quantity: c.quantity }),
            ...(c.ordered_values && { ordered_values: c.ordered_values }),
            ...(c.identity && { identity: c.identity.class }),
          })),
        withheld_columns: withheld.map(([name]) => name),
      };
    },
  );
}
export interface CatalogDeps {
  boards?: KernelBoardService;
  terms?: { listActive(): BusinessTerm[] };
}
const name = z.string().min(1).max(200);
const ids = z.array(name).max(100);
const search = z.string().max(200).optional();
export const catalogInput = z.strictObject({
  search,
  domain: name.optional(),
  include_guide: z.boolean().optional(),
  inspect: z
    .strictObject({
      sources: ids.optional(),
      metrics: ids.optional(),
      unfold: z.boolean().optional(),
      views: ids.optional(),
      boards: ids.optional(),
      terms: search,
      run_id: name.optional(),
    })
    .optional(),
});
const limit = z.number().int().positive().optional();
export const lookupInput = z.strictObject({
  orgs: z.strictObject({ parent: name.optional(), search, limit }).optional(),
  dimensions: z
    .array(
      z.strictObject({
        column: name,
        sources: ids.optional(),
        org_scope: OrgScopeSchema.optional(),
        search,
        limit,
      }),
    )
    .max(20)
    .optional(),
});

function unknownReference(): never {
  throw new KernelError([
    diagnostic("REFERENCE_UNKNOWN", "", "对象不存在或当前账号不可见", "请用 catalog 核对可见对象"),
  ]);
}
export function readable(ctx: RequestContext, u: AnalysisUnit) {
  return unitVisibleToViewer(
    u,
    ctx.registry,
    ctx.pkg.catalog,
    ctx.policy,
    ctx.pkg.manifest,
    ctx.analysis,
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
    viewer: ctx.analysis,
    clock: { kind: "latest" },
    manifest: ctx.pkg.manifest,
    params,
    plugin_ids: [],
    require_aggregated: true,
  });
}
export function requireMetric(ctx: RequestContext, id: string, version?: string) {
  const unit = ctx.registry.resolve(id, version);
  if (!unit || !readable(ctx, unit)) unknownReference();
  return unit;
}
function termsFor(deps: CatalogDeps, query?: string) {
  return filterBySearch(deps.terms?.listActive() ?? [], query, (t) => [
    t.name,
    ...t.aliases,
    t.definition,
    ...t.members,
  ]).map(({ name, aliases, definition, members }) => ({ name, aliases, definition, members }));
}
export async function browse(
  principal: Principal,
  ctx: RequestContext,
  workspace: Awaited<ReturnType<KernelService["discoverWorkspace"]>>,
  raw: unknown,
  deps: CatalogDeps,
) {
  const { search, domain } = catalogInput.parse(raw);
  const terms = termsFor(deps, search);
  const members = new Set(terms.flatMap((t) => t.members));
  function select<T extends { id: string; title: string; domain?: string; description?: string }>(
    items: T[],
    extra: (i: T) => string[] = () => [],
    byDomain = false,
  ) {
    const scoped = items.filter(
      (i) => !byDomain || !domain || i.domain?.toLowerCase() === domain.toLowerCase(),
    );
    const matches = new Set(
      filterBySearch(scoped, search, (i) => [i.id, i.title, i.description, i.domain, ...extra(i)]),
    );
    return scoped.filter(
      (i) => matches.has(i) || members.has(i.id) || extra(i).some((k) => members.has(k)),
    );
  }
  const { publication_version, published_at, viewer, watermarks } = workspace;
  const personal_metrics = select(
    ctx.registry.listSpace("personal").filter((u) => readable(ctx, u)),
    undefined,
    true,
  ).map(({ id, version, status, title, domain, primary_measure }) => ({
    id,
    version,
    status,
    title,
    domain,
    primary_measure,
  }));
  return {
    publication_version,
    published_at,
    watermarks,
    viewer: {
      ...viewer,
      visibility_note: "仅列可见项。缺项请核对权限或接入情况，勿推断未上传或要求上传。",
    },
    official_views: select(
      workspace.official_views,
      (v) => v.metrics.map((m) => m.unit_id),
      true,
    ).map(({ id, title, domain, metrics, group_by }) => ({
      id,
      title,
      domain,
      metrics: metrics.map((m) => m.unit_id),
      default_group_by: metrics.every(
        (m) =>
          JSON.stringify(
            ctx.registry.resolve(m.unit_id, m.version)?.params.find((p) => p.type === "dimensions")
              ?.default,
          ) === JSON.stringify(group_by),
      )
        ? undefined
        : group_by,
    })),
    metrics: select(
      workspace.certified_units,
      (u) => (u.primary_measure ? [u.primary_measure] : []),
      true,
    ).map(({ id, version, title, domain, primary_measure, params }) => ({
      id,
      version,
      title,
      domain,
      primary_measure: primary_measure === id ? undefined : primary_measure,
      supports_group_by: params.some((p) => p.type === "dimensions"),
    })),
    ...(personal_metrics.length && { personal_metrics }),
    sources: select(workspace.sources, (s) => s.columns.flatMap((c) => [c.name, c.title])).map(
      ({ id, title, role, privacy_tier, watermark }) => ({
        id,
        title,
        role,
        privacy_tier,
        watermark,
      }),
    ),
    saved_views: select(workspace.artifacts).map(
      ({ id, title, visibility, logic_pin: l, vintage_pin: v, clock_pin: c, drift }) => ({
        id,
        title,
        visibility,
        has_drift: hasDrift(drift),
        intent: classifyPinIntent(
          { logic_mode: l.mode, vintage_mode: v.mode, clock_mode: c.mode },
          l.unit_status,
        ),
      }),
    ),
    ...(deps.boards && {
      boards: select(await deps.boards.list(principal)).map(
        ({ id, title, preset, visibility, tile_count, has_drift }) => ({
          id,
          title,
          preset,
          visibility,
          tile_count,
          has_drift,
        }),
      ),
    }),
    ...(terms.length && { terms }),
  };
}

export async function inspect(
  service: KernelService,
  p: Principal,
  ctx: RequestContext,
  raw: unknown,
  deps: CatalogDeps,
) {
  const { inspect: i = {}, include_guide } = catalogInput.parse(raw);
  const result: Record<string, unknown> = {};
  if (i.sources) {
    const sources = visibleSources(ctx);
    result.sources = i.sources.map((id) => {
      const source = sources.find((s) => s.id === id) ?? unknownReference();
      return {
        ...source,
        k_anonymity: source.k_anonymity ?? 0,
        safe_slice_dimensions: source.safe_slice_dimensions ?? [],
      };
    });
  }
  if (i.metrics)
    result.metrics = i.metrics.map((id) => {
      const u = requireMetric(ctx, id);
      const check = checkMetric(ctx, u);
      if (!check.ok && !u.params.some((p) => p.default === undefined))
        throw new KernelError(check.diagnostics);
      const formatted = i.unfold
        ? formatHybridUnit(unfold(u, ctx.registry), { include_assertions: false })
        : undefined;
      const { version, status, title, domain, primary_measure, description, params } = u;
      return {
        id,
        version,
        status,
        title,
        domain,
        primary_measure,
        description,
        params,
        ...(check.ok && { caliber: narrateGraph(check.checked).caliber }),
        ...(formatted && { steps: formatted.steps, output: formatted.output }),
      };
    });
  if (i.views) {
    const saved = await service.describeArtifacts(p, i.views);
    result.views = i.views.map((id) => {
      const preset = ctx.pkg.views.find((v) => v.id === id);
      if (preset) return visibleView(ctx, preset) ? viewSummary(preset) : unknownReference();
      const view = saved.get(id);
      if (!view || view.archived) unknownReference();
      return view;
    });
  }
  if (i.boards)
    result.boards = await Promise.all(
      i.boards.map((id) => deps.boards?.get(p, id) ?? unknownReference()),
    );
  if (i.terms !== undefined) result.terms = termsFor(deps, i.terms);
  if (i.run_id) {
    const {
      run_id,
      unit_id,
      unit_version,
      view_spec,
      title,
      trust_badge,
      clock,
      publication_version,
      effective_watermarks,
      params,
      narrative: { caliber, steps },
      hybrid_unit,
      diff,
    } = await service.getCrystalPayload(p, i.run_id);
    result.run = {
      run_id,
      unit_id,
      unit_version,
      metrics: view_spec?.metrics,
      title,
      trust_badge,
      clock,
      publication_version,
      effective_watermarks,
      params,
      caliber,
      steps,
      hybrid_unit,
      ...(diff && { diff }),
    };
  }
  if (include_guide) result.guide = buildExploreGuide();
  return result;
}

const matches = (value: unknown, search = "") =>
  String(value).toLowerCase().includes(search.toLowerCase());
export async function lookup(
  service: KernelService,
  p: Principal,
  ctx: RequestContext,
  raw: unknown,
) {
  const { orgs, dimensions } = lookupInput.parse(raw);
  if (!orgs && !dimensions?.length)
    throw new KernelError([
      diagnostic(
        "PARAM_INVALID",
        "",
        "请至少指定 orgs 或 dimensions 之一",
        "提供组织或维度查找条件",
      ),
    ]);
  function orgResults(
    directory: Awaited<ReturnType<KernelService["getOrgDirectory"]>>,
    input: NonNullable<typeof orgs>,
  ) {
    const { parent, search } = input;
    const cap = Math.min(100, input.limit ?? 50);
    const parents = new Set(
      directory.departments
        .filter((d) => parent === d.department_name || parent === d.department_id)
        .map((d) => d.department_id),
    );
    const organizations = directory.organizations.filter(
      (o) => (!parent || parent === o) && matches(o, search),
    );
    const departments = directory.departments.filter(
      (d) =>
        (!parent || d.organization === parent || (d.parent_id && parents.has(d.parent_id))) &&
        [d.department_id, d.department_name, d.organization ?? ""].some((v) => matches(v, search)),
    );
    return {
      organizations: organizations.slice(0, cap),
      departments: departments.slice(0, cap),
      truncated: organizations.length > cap || departments.length > cap,
    };
  }
  const sources = dimensions ? visibleSources(ctx) : [];
  const results = [];
  for (const item of dimensions ?? []) {
    const { column, org_scope, search } = item;
    const source_ids =
      item.sources ??
      sources
        .filter(
          (s) =>
            s.role !== "entity_survival" &&
            s.columns.some(
              (c) => c.name === column && !c.identity && ["string", "boolean"].includes(c.scalar),
            ) &&
            (s.privacy_tier !== "strict_anonymous" || s.safe_slice_dimensions?.includes(column)),
        )
        .map((s) => s.id);
    const all = source_ids.length
      ? await service.listDimensionValues(
          p,
          { source_ids, column, org_override: org_scope },
          { uncapped: true },
        )
      : [];
    const matched = all.filter((v) => matches(v, search));
    const values = matched.slice(0, Math.min(100, item.limit ?? 50));
    results.push({
      column,
      values,
      total_matched: matched.length,
      ...(!source_ids.length && {
        note: "该列在当前账号可见数据源中无可用维度取值，请用 catalog({ inspect: { sources } }) 核对字段名或权限",
      }),
      truncated: matched.length > values.length,
    });
  }
  return {
    ...(orgs && { orgs: orgResults(await service.getOrgDirectory(p), orgs) }),
    ...(dimensions && { dimensions: results }),
  };
}
