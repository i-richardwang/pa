import {
  type AnalysisViewer,
  analysisControls,
  buildDefinition,
  buildExploreGuide,
  diagnostic,
  KernelError,
  orgScopeSources,
  unfold,
} from "@pa/kernel";
import {
  type KernelOrgDirectoryView,
  type OrgScopeSource,
  orgSupportsDepartments,
  orgSupportsStandalone,
} from "@pa/kernel/protocol";
import { z } from "zod";
import { collectKnownCatalogMembers } from "../platform/access.ts";
import type { GovernanceDirectory } from "../platform/governance.ts";
import type { Principal } from "../platform/principal.ts";
import { classifyPinIntent, pinnedStatus } from "../protocol/artifacts.ts";
import { boardReadingOrder, type BoardSummary, type BoardView } from "../protocol/boards.ts";
import type { BusinessTerm } from "../protocol/terms.ts";
import type {
  AdminCatalogMetric,
  LiveGovernanceInfo,
  OfficialViewSummary,
  WorkspaceUnit,
} from "../protocol/workspace.ts";
import { describeBoardForAgent, describeRunForAgent } from "./agent_format.ts";
import { boardParagraphs } from "./board_text.ts";
import type { CardAccess } from "./card_access.ts";
import type { KernelPackage } from "./catalog_loader.ts";
import {
  admitMetric,
  filterBySearch,
  requireMetric,
  unknownReference,
  visibleCertified,
  visiblePersonal,
  visibleSources,
  workspaceUnit,
} from "./discovery.ts";
import type { ExecutionEnvelope, ExecutionGate } from "./execution.ts";
import { discoverInput, orgScopeInput } from "./inputs.ts";
import { authoredRecipe } from "./metric_reading.ts";
import type { PublicationManager } from "./publication_manager.ts";
import type { QueryExecutionService } from "./query_service.ts";
import type { RequestContext, RequestContexts } from "./request_context.ts";
import type { UnitRepository } from "./unit_repository.ts";
import type { ViewService } from "./view_service.ts";
import { unitVisibleToViewer, WHOLE_GRANT } from "./viewer_adapter.ts";
import { hasDrift, viewSummary, visibleView } from "./views.ts";

/** What a catalog also lists when the runtime around the kernel provides it. */
export interface CatalogDeps {
  boards?: {
    list(principal: Principal): Promise<BoardSummary[]>;
    get(principal: Principal, id: string): Promise<BoardView>;
  };
  terms?: { listActive(): BusinessTerm[] };
}

const name = z.string().min(1).max(200);
const ids = z.array(name).max(100);
const search = z.string().max(200).optional();
export const catalogInput = z
  .strictObject({
    search: search.describe(
      "按关键词筛选目录项（同时匹配名称、说明、字段与业务术语）；不能与 inspect 同传",
    ),
    domain: name
      .optional()
      .describe("按业务域筛选指标与官方视图（对应目录中的 domain 字段）；不能与 inspect 同传"),
    include_guide: z
      .boolean()
      .optional()
      .describe("设为 true 返回自定义公式、指标定义与高级查询语法手册；单独传入时只返回手册"),
    inspect: z
      .strictObject({
        sources: ids
          .optional()
          .describe("数据源 ID 列表，返回字段清单、类型、可枚举性与匿名保护规则"),
        metrics: z
          .array(name.regex(/^[a-z][a-z0-9_]*(?:@[0-9A-Za-z][0-9A-Za-z.+-]*)?$/))
          .max(100)
          .optional()
          .describe(
            "指标 ID 或 id@version 列表，返回口径、作者配方、参数与可用维度（controls.dimensions 中 groupable 表示可分组）",
          ),
        unfold: z
          .union([z.boolean(), z.array(z.string().min(1)).min(1)])
          .optional()
          .describe(
            "配合 inspect.metrics 使用：true 展开可展开的调用，或传 call 步骤 ID / 无歧义的子指标 ID 数组仅展开指定调用一层",
          ),
        views: ids
          .optional()
          .describe("官方视图或已存视图 ID 列表，返回完整配置、锁定策略与漂移状态"),
        boards: ids
          .optional()
          .describe(
            "看板 ID 列表，返回完整布局与瓦片内容（本人看板的文本瓦片附带 paragraphs: [{ paragraph, line }] 供修订定位）",
          ),
        terms: search.describe('按关键词检索业务术语定义与关联成员；传 "" 返回全部可见术语'),
        run_id: name
          .optional()
          .describe("已有运行的 run_id，返回该次结果的口径、依据、对比摘要与可用维度"),
        measure: name
          .optional()
          .describe("配合 run_id 使用，传入该运行的指标列名，额外返回对应指标配方"),
      })
      .refine(
        ({ sources, metrics, views, boards, terms, run_id }) =>
          !!(
            sources?.length ||
            metrics?.length ||
            views?.length ||
            boards?.length ||
            terms !== undefined ||
            run_id
          ),
        "inspect 须指定要查看的对象",
      )
      .refine(({ run_id, measure }) => !measure || !!run_id, "measure 须与 run_id 同传")
      .optional()
      .describe("按 ID 查看对象详情（与 search、domain 互斥），至少指定一项"),
  })
  .refine(
    ({ inspect, search, domain }) => !inspect || (search === undefined && domain === undefined),
    "inspect 不能与 search 或 domain 同传",
  );
const limit = z.number().int().positive().optional();
export const lookupInput = z.strictObject({
  orgs: z
    .strictObject({
      parent: name.optional().describe("组织名、部门名或 department_id；传入后只列其直属下级"),
      sources: ids
        .min(1)
        .optional()
        .describe(
          "数据源 ID 列表；仅保留这些数据源共同支持的组织或部门（若含仅组织级数据源，departments 为空）",
        ),
      search: search.describe("按组织名、部门名、编号或层级标签做关键字匹配"),
      limit: limit.describe("返回条数上限，默认 50，最大 100"),
    })
    .optional()
    .describe(
      "查找授权范围内可见的组织与部门，返回 organizations、departments（含 department_id 与层级）及 standalone 独立组织说明",
    ),
  dimensions: z
    .array(
      z
        .strictObject({
          column: name.describe(
            "要查取值的维度字段名（须为可枚举字段，可用 catalog.inspect 确认）",
          ),
          from: name
            .optional()
            .describe(
              "可选：基于已有 run_id 的数据源与组织范围查候选取值（与 sources、org_scope 互斥）",
            ),
          sources: ids
            .optional()
            .describe("限定在这些数据源中查找；省略时自动合并所有包含该字段的可见数据源"),
          org_scope: orgScopeInput.describe(
            "可选：限定在指定组织或部门内查取值，格式同 query.org_scope",
          ),
          search: search.describe("按关键字过滤候选取值"),
          limit: limit.describe("返回条数上限，默认 50，最大 100"),
        })
        .refine(
          (item) => !item.from || (item.sources === undefined && item.org_scope === undefined),
          "dimensions 中指定 from 时不能同时传 sources 或 org_scope",
        ),
    )
    .max(20)
    .optional()
    .describe("批量查找维度字段的合法筛选值，受隐私保护过滤"),
});

/** Full analysis viewer used strictly to enumerate published non-PII glossary targets. */
const ALL_CATALOG_VIEWER: AnalysisViewer = {
  mode: "analysis",
  viewer_id: "glossary_catalog",
  org_clauses: [],
  sources: "all",
};
/** Certified-only principal with empty userId so personal units are never loaded. */
const CERTIFIED_ONLY_PRINCIPAL: Principal = {
  userId: "",
  email: "",
  name: "",
  role: "user",
  orgScope: { kind: "all" },
  packIds: [],
};

function visibleMemberIds(ctx: RequestContext): ReadonlySet<string> {
  const projection = ctx.projectCatalog();
  return new Set([
    ...projection.sources.flatMap((s) => [s.id, ...s.columns.map((c) => c.name)]),
    ...visibleCertified(ctx).map(({ unit }) => unit.id),
  ]);
}

function termsFor(ctx: RequestContext, deps: CatalogDeps, query?: string) {
  const visible = visibleMemberIds(ctx);
  const cropped = (deps.terms?.listActive() ?? []).map((t) => ({
    ...t,
    members: t.members.filter((m) => visible.has(m)),
  }));
  return filterBySearch(cropped, query, (t) => [
    t.name,
    ...t.aliases,
    t.definition,
    t.context ?? undefined,
    ...t.members,
  ]).map(({ name, aliases, definition, context, members }) => ({
    name,
    aliases,
    definition,
    ...(context && { context }),
    members,
  }));
}

const DESCRIPTION_CAP = 160;
/** A description as a listing shows it; `inspect` returns it whole. */
const brief = (description: string) =>
  description.length > DESCRIPTION_CAP ? `${description.slice(0, DESCRIPTION_CAP)}…` : description;

function metricIndexItem({
  id,
  version,
  title,
  domain,
  description,
  primary_measure,
  params,
  supports_group_by,
}: WorkspaceUnit) {
  const names = params.map((p) => p.name);
  return {
    id,
    version,
    title,
    domain,
    ...(description && { description: brief(description) }),
    primary_measure: primary_measure === id ? undefined : primary_measure,
    supports_group_by,
    ...(names.length && { params: names }),
  };
}

const matches = (value: unknown, search = "") =>
  !search || (value != null && String(value).toLowerCase().includes(search.toLowerCase()));

function orgResults(
  directory: KernelOrgDirectoryView,
  input: NonNullable<z.output<typeof lookupInput>["orgs"]>,
  sources: readonly OrgScopeSource[],
) {
  const { parent, search } = input;
  const cap = Math.min(100, input.limit ?? 50);
  const byId = parent && directory.departments.find((d) => d.department_id === parent);
  const roots = byId
    ? [byId]
    : !parent
      ? []
      : directory.departments.filter(
          (d) => d.department_name === parent || d.represents_org === parent,
        );
  const parents = new Set(roots.map((d) => d.department_id));
  const represented = new Set(roots.map((d) => d.represents_org));
  const metadata = new Map(directory.standalone?.map((item) => [item.name, item]));
  const organizations = directory.organizations.filter((o) => {
    if ((parent && parent !== o && !represented.has(o)) || !matches(o, search)) return false;
    const item = metadata.get(o);
    return !item || orgSupportsStandalone(item, sources);
  });
  const departments = orgSupportsDepartments(sources)
    ? directory.departments.filter(
        (d) =>
          (!parent ||
            (d.parent_id !== null && parents.has(d.parent_id)) ||
            (!parents.size && d.parent_id === null && d.organization === parent)) &&
          [d.department_id, d.department_name, d.represents_org, d.tier_label].some((v) =>
            matches(v, search),
          ),
      )
    : [];
  const names = organizations.slice(0, cap);
  const standalone = names.flatMap((name) => metadata.get(name) ?? []);
  return {
    found: {
      organizations: names,
      ...(standalone.length > 0 && { standalone }),
      departments: departments.slice(0, cap),
      truncated: organizations.length > cap || departments.length > cap,
    },
    matched: organizations.length + departments.length,
  };
}

/** How many entries of any kind a browsed catalog lists. */
export const catalogSize = (found: Awaited<ReturnType<CatalogService["browseCatalog"]>>) =>
  [
    found.official_views,
    found.metrics,
    found.sources,
    found.terms,
    found.personal_metrics,
    found.saved_views,
    found.boards,
  ].reduce((n, entries) => n + (entries?.length ?? 0), 0);

/** What the caller can find: metrics, views, sources, organizations and candidate values. */
export class CatalogService {
  private readonly contexts: RequestContexts;
  private readonly publications: PublicationManager;
  private readonly units: UnitRepository;
  private readonly cards: CardAccess;
  private readonly views: ViewService;
  private readonly queries: QueryExecutionService;
  private readonly gate: ExecutionGate;
  constructor(
    contexts: RequestContexts,
    publications: PublicationManager,
    units: UnitRepository,
    cards: CardAccess,
    views: ViewService,
    queries: QueryExecutionService,
    gate: ExecutionGate,
  ) {
    this.contexts = contexts;
    this.publications = publications;
    this.units = units;
    this.cards = cards;
    this.views = views;
    this.queries = queries;
    this.gate = gate;
  }

  /** Effective visible source, non-PII column, and certified metric ids for `principal`. */
  async visibleMemberIdsFor(principal: Principal): Promise<ReadonlySet<string>> {
    return visibleMemberIds(await this.contexts.live(principal));
  }

  async browseCatalog(principal: Principal, raw: unknown = {}, deps: CatalogDeps = {}) {
    const ctx = await this.contexts.live(principal);
    const { search, domain, include_guide } = catalogInput.parse(raw);
    const terms = termsFor(ctx, deps, search);
    const members = new Set(terms.flatMap((t) => t.members));
    function select<T extends { id: string; title: string; domain?: string; description?: string }>(
      items: T[],
      extra: (i: T) => string[] = () => [],
      byDomain = false,
    ) {
      const scoped = items.filter(
        (i) => !byDomain || !domain || i.domain?.toLowerCase() === domain.toLowerCase(),
      );
      const hits = new Set(
        filterBySearch(scoped, search, (i) => [
          i.id,
          i.title,
          i.description,
          i.domain,
          ...extra(i),
        ]),
      );
      return scoped.filter(
        (i) => hits.has(i) || members.has(i.id) || extra(i).some((k) => members.has(k)),
      );
    }
    const workspace = this.workspace(principal, ctx, { include_instructions: false });
    const { publication_version, published_at, viewer, watermarks } = workspace;
    const metricKeys = (u: { primary_measure?: string }) =>
      u.primary_measure ? [u.primary_measure] : [];
    const personal_metrics = select(
      visiblePersonal(ctx).map(({ unit }) => unit),
      metricKeys,
      true,
    ).map((u) => ({
      ...metricIndexItem(workspaceUnit(u)),
      status: u.status,
    }));
    // Published content leads and the caller's own follows, so equal grants share a prompt prefix.
    return {
      ...(include_guide && { guide: buildExploreGuide() }),
      publication_version,
      published_at,
      watermarks,
      official_views: select(
        workspace.official_views,
        (v) => v.metrics.map((m) => m.unit_id),
        true,
      ).map(({ id, title, domain, metrics, group_by }) => ({
        id,
        title,
        domain,
        metrics: metrics.map((m) => m.unit_id),
        default_group_by: group_by,
      })),
      metrics: select(workspace.certified_units, metricKeys, true).map(metricIndexItem),
      sources: select(workspace.sources, (s) => s.columns.flatMap((c) => [c.name, c.title])).map(
        ({ id, title, description, role, privacy_tier, org_scope_level }) => ({
          ...(org_scope_level && { org_scope_level }),
          id,
          title,
          ...(description !== undefined && { description }),
          role,
          privacy_tier,
        }),
      ),
      ...(terms.length && { terms }),
      viewer: {
        ...viewer,
        visibility_note:
          !principal.openMode && !principal.packIds.length
            ? principal.role === "admin"
              ? "管理员账号尚未分配业务数据权限包。可在「成员与权限」为账号分配权限包。"
              : "当前账号尚未分配业务数据权限包，请联系管理员。"
            : "仅列可见项。缺项请核对权限或接入情况，勿推断未上传或要求上传。",
      },
      ...(personal_metrics.length && { personal_metrics }),
      saved_views: select(workspace.artifacts).map(
        ({ id, title, visibility, logic_pin: l, vintage_pin: v, clock_pin: c, drift }) => ({
          id,
          title,
          visibility,
          has_drift: hasDrift(drift),
          intent: classifyPinIntent(
            { logic_mode: l.mode, vintage_mode: v.mode, clock_mode: c.mode },
            pinnedStatus(l.metrics),
          ),
        }),
      ),
      ...(deps.boards && {
        boards: select(await deps.boards.list(principal)).map(
          ({ id, title, preset, layout_mode, visibility, tile_count, has_drift }) => ({
            id,
            title,
            preset,
            layout_mode,
            visibility,
            tile_count,
            has_drift,
          }),
        ),
      }),
    };
  }

  async inspectCatalog(
    principal: Principal,
    raw: unknown,
    deps: CatalogDeps = {},
    envelope: ExecutionEnvelope = {},
  ) {
    const ctx = await this.contexts.live(principal);
    const { inspect: i = {}, include_guide } = catalogInput.parse(raw);
    const result: Record<string, unknown> = {};
    const sources = i.sources || i.metrics ? visibleSources(ctx) : [];
    if (i.sources) {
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
      result.metrics = i.metrics.map((handle) => {
        const [id, version] = handle.split("@");
        const { unit, graph } = admitMetric(ctx, requireMetric(ctx, id!, version));
        const opened = Array.isArray(i.unfold) ? i.unfold : undefined;
        const recipe = i.unfold ? admitMetric(ctx, unfold(unit, ctx.registry, opened)).unit : unit;

        return {
          ...authoredRecipe(ctx, recipe),
          supports_group_by: graph.supports_group_by,
          required_group_by: [...graph.required_dimensions],
          reading: buildDefinition(graph),
          controls: analysisControls(
            [graph],
            sources,
            graph.output_columns,
            ctx.pkg.catalog.hierarchies,
          ),
        };
      });
    if (i.views) {
      const saved = await this.views.describeArtifacts(principal, i.views);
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
        i.boards.map(async (id) => {
          const board = describeBoardForAgent(
            await (deps.boards?.get(principal, id) ?? unknownReference()),
          );
          if (board.owner !== "self" || board.archived) return board;
          return {
            ...board,
            tiles: boardReadingOrder(board).map((tile) =>
              tile.kind === "markdown"
                ? { ...tile, paragraphs: boardParagraphs(tile.markdown_text) }
                : tile,
            ),
          };
        }),
      );
    if (i.terms !== undefined) result.terms = termsFor(ctx, deps, i.terms);
    if (i.run_id) {
      const { run_id, measure } = i;
      const { payload, recipe } = measure
        ? await this.queries.inspectColumn(principal, { run_id, measure }, envelope)
        : {
            payload: await this.cards.getCrystalPayload(principal, run_id, envelope),
            recipe: undefined,
          };
      result.run = {
        ...describeRunForAgent(payload),
        controls: payload.controls,
        ...(recipe && { recipe }),
      };
    }
    if (include_guide) result.guide = buildExploreGuide();
    return result;
  }

  /**
   * Organizations and filter values the caller may use, and how many matched before the limits; all
   * probes share one time budget.
   */
  async lookupEntities(principal: Principal, raw: unknown, envelope: ExecutionEnvelope = {}) {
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
    const ctx = await this.contexts.live(principal);
    const budgeted = this.gate.budgeted(envelope);
    const projected = dimensions || orgs?.sources ? ctx.projectCatalog().sources : [];
    const orgSources = orgScopeSources(
      (orgs?.sources ?? []).map((id) => {
        if (!projected.some((s) => s.id === id && s.org_scope_level)) unknownReference();
        return ctx.pkg.catalog.sources[id]!;
      }),
    );
    const accessed = new Set<string>();
    const openedCards = new Map<
      string,
      Awaited<ReturnType<QueryExecutionService["openCardForProbe"]>>
    >();
    const results = [];
    for (const item of dimensions ?? []) {
      const { column, from, org_scope, search } = item;
      if (from) {
        let probe = openedCards.get(from);
        if (!probe) {
          probe = await this.queries.openCardForProbe(principal, from, ctx);
          openedCards.set(from, probe);
        }
        const sources = this.queries.probeSourcesForColumn(probe, column);
        const all = await this.queries.dimensionValues(
          probe.live,
          probe.scope,
          sources,
          column,
          budgeted,
          accessed,
        );
        const matched = all.filter((v) => matches(v, search));
        const values = matched.slice(0, Math.min(100, item.limit ?? 50));
        results.push({
          column,
          from,
          values,
          total_matched: matched.length,
          ...(!sources.length && {
            note: "该列在指定 run_id 对应的数据源中无可用维度取值，请用 catalog({ inspect: { run_id } }) 核对 controls.dimensions",
          }),
          truncated: matched.length > values.length,
        });
        continue;
      }
      const containing = projected.filter(
        (s) =>
          (!item.sources || item.sources.includes(s.id)) &&
          s.columns.some((c) => c.name === column),
      );
      const survivalOnly =
        containing.length > 0 && containing.every((s) => s.role === "entity_survival");
      const source_ids = survivalOnly
        ? []
        : (item.sources ??
          containing
            .filter((s) => s.columns.some((c) => c.name === column && c.enumerable))
            .map((s) => s.id));
      const all = await this.queries.dimensionValues(
        ctx,
        { org_scope },
        source_ids,
        column,
        budgeted,
        accessed,
      );
      const matched = all.filter((v) => matches(v, search));
      const values = matched.slice(0, Math.min(100, item.limit ?? 50));
      results.push({
        column,
        values,
        total_matched: matched.length,
        ...(!source_ids.length && {
          note: survivalOnly
            ? "该列仅存在于全局存续流（entity_survival），仅经 attach_survival 关联，不支持直接枚举"
            : "该列在当前账号可见数据源中无可用维度取值，请用 catalog({ inspect: { sources } }) 核对字段名或权限",
        }),
        truncated: matched.length > values.length,
      });
    }
    const units = orgs && orgResults(ctx.orgDirectory(), orgs, orgSources);
    return {
      found: { ...(units && { orgs: units.found }), ...(dimensions && { dimensions: results }) },
      matched: results.reduce((n, r) => n + r.total_matched, units?.matched ?? 0),
      accessed_sources: [...accessed].sort(),
    };
  }

  async discoverWorkspace(principal: Principal, rawOptions: unknown = {}) {
    const options = discoverInput.parse(rawOptions ?? {});
    return this.workspace(principal, await this.contexts.live(principal), options);
  }

  private workspace(
    principal: Principal,
    ctx: RequestContext,
    options: z.infer<typeof discoverInput>,
  ) {
    const { manifest } = ctx.pkg;
    const viewer = ctx.analysisFor(WHOLE_GRANT);
    const readable = ctx.access.readableSourceIds();
    const visibleWatermarks = Object.fromEntries(
      Object.entries(manifest.watermarks).filter(([id]) => readable.has(id)),
    );
    const allSources = visibleSources(ctx);
    const sources = filterBySearch(allSources, options.search, (s) => [
      s.id,
      s.title,
      ...s.columns.flatMap((c) => [c.name, c.title]),
    ]);
    const certified = filterBySearch(
      visibleCertified(ctx).map(({ unit }) => unit),
      options.search,
      (u) => [u.id, u.title, u.description, u.domain, u.primary_measure],
    );
    const artifacts = filterBySearch(
      this.views.visibleArtifacts(principal, ctx),
      options.search,
      (a) => [a.id, a.title, a.description],
    );
    return {
      publication_version: manifest.vintage,
      published_at: manifest.published_at,
      watermarks: visibleWatermarks,
      viewer: {
        org_scope: viewer.org_clauses.length ? viewer.org_clauses : ("all" as const),
        readable_sources: [...readable].sort(),
        drilldown_sources: ctx.access.drilldownSourceIds(),
        visibility_note:
          "以下仅列出当前账号可见的组织范围、数据源与认证口径。若用户询问的业务域未在列表中出现，可能是尚未接入，也可能受当前账号数据权限包授权限制；请中性提示用户核对权限或数据接入情况，不要断定公司未上传该数据，也不要建议用户手工上传。",
      },
      sources,
      certified_units: certified.map(workspaceUnit),
      official_views: filterBySearch(this.officialViews(ctx), options.search, (v) => [
        v.id,
        v.title,
        v.description,
        v.domain,
        ...v.metrics.map((m) => m.unit_id),
      ]),
      artifacts,
      ...(principal.role === "admin" &&
        ctx.quarantined.length > 0 && {
          quarantined_units: ctx.quarantined.map((q) => ({
            id: q.id,
            version: q.version,
            title: q.title,
            reason: q.diagnostics.map((d) => d.message).join("；"),
          })),
        }),
      ...(options.include_instructions && {
        instructions: buildExploreGuide(),
      }),
    };
  }

  private officialViews(ctx: RequestContext): OfficialViewSummary[] {
    return ctx.pkg.views.filter((view) => visibleView(ctx, view)).map(viewSummary);
  }

  async listOfficialViews(principal: Principal): Promise<OfficialViewSummary[]> {
    return this.officialViews(await this.contexts.live(principal));
  }

  async listSources(principal: Principal) {
    const ctx = await this.publications.viewerContext(principal);
    return { sources: visibleSources(ctx), publication_version: ctx.pkg.manifest.vintage };
  }

  async getLiveGovernanceInfo(principal: Principal): Promise<LiveGovernanceInfo> {
    if (principal.role !== "admin") return this.publications.getLiveGovernanceInfo(principal);
    const ctx = await this.contexts.live(principal);
    const info = await this.publications.getLiveGovernanceInfo(principal, ctx.pkg);
    const metrics = ctx.registry.listCertified();
    const { views } = ctx.pkg;
    const controlPlane = this.resolveControlPlaneCatalog(ctx.pkg);
    return {
      ...info,
      catalog_metrics: [...controlPlane.metrics],
      health: {
        metrics: metrics.length,
        views: views.length,
        assertions: [...metrics, ...views].reduce(
          (n, u) => n + (u.assertions?.length ?? 0),
          this.units.certifiedFigureCount(),
        ),
        quarantined: ctx.quarantined.length,
      },
    };
  }

  /**
   * Governance vocabulary of the last loaded `current` publication, for account, access-pack and
   * glossary services: live catalog schema metadata, full admin org directory and all published
   * non-PII member ids.
   */
  governance(): GovernanceDirectory {
    return {
      adminCatalogSources: () => this.publications.adminCatalogSources(),
      adminOrgDirectory: () => this.publications.adminOrgDirectory(),
      governanceSnapshot: async () => {
        const pkg = await this.publications.snapshot();
        return {
          catalogSources: this.publications.adminCatalogSources(pkg),
          adminOrgDirectory: () => this.publications.adminOrgDirectoryFor(pkg),
          adminDepartmentLabels: (ids) =>
            pkg.orgDirectory.resolveDepartmentLabels({ kind: "all" }, ids),
        };
      },
      hasKnownMember: (id) => this.resolveControlPlaneCatalog().memberIds.has(id),
    };
  }

  /** Live control-plane catalog context used by whole-batch seed validation (no business rows). */
  controlPlaneContext() {
    const pkg = this.publications.livePackage();
    const { memberIds, metrics } = this.resolveControlPlaneCatalog(pkg);
    return {
      catalogSources: this.publications.adminCatalogSources(pkg),
      knownMembers: memberIds,
      unitIds: new Set(metrics.map((m) => m.id)),
      viewIds: new Set(pkg.views.map((v) => v.id)),
    };
  }

  private controlPlaneCatalog?: {
    pkg: KernelPackage;
    certified: number;
    memberIds: ReadonlySet<string>;
    metrics: readonly AdminCatalogMetric[];
  };

  private resolveControlPlaneCatalog(pkg: KernelPackage = this.publications.livePackage()) {
    const certified = this.units.certifiedUnitCount();
    if (this.controlPlaneCatalog?.pkg === pkg && this.controlPlaneCatalog.certified === certified)
      return this.controlPlaneCatalog;
    const { registry } = this.units.loadResolver(CERTIFIED_ONLY_PRINCIPAL, pkg.units);
    const metrics: AdminCatalogMetric[] = [];
    for (const u of registry.listCertified()) {
      if (
        !unitVisibleToViewer(u, registry, pkg.catalog, pkg.policy, pkg.manifest, ALL_CATALOG_VIEWER)
      )
        continue;
      metrics.push({
        id: u.id,
        title: u.title,
        ...(u.domain !== undefined && { domain: u.domain }),
        version: u.version,
      });
    }
    const memberIds = collectKnownCatalogMembers(
      pkg.catalog,
      pkg.policy,
      metrics.map((m) => m.id),
    );
    const entry = { pkg, certified, memberIds, metrics };
    if (pkg === this.publications.livePackage()) this.controlPlaneCatalog = entry;
    return entry;
  }
}
