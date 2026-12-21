import { DuckDBInstance } from "@duckdb/node-api";
import { buildExploreGuide } from "@pa/kernel";
import type { OfficialViewSummary, OrgScope } from "@pa/kernel/protocol";
import type { z } from "zod";
import { validateOrgSelection } from "../platform/governance.ts";
import type { Principal } from "../platform/principal.ts";
import { AuditService } from "./audit_service.ts";
import { manageBoard } from "./board_actions.ts";
import type { KernelBoardService } from "./boards.ts";
import {
  browse,
  type CatalogDeps,
  filterBySearch,
  inspect,
  lookup,
  visibleSources,
} from "./discovery.ts";
import { DrilldownService } from "./drilldown.ts";
import { type ExecutionEnvelope, ExecutionGate } from "./execution.ts";
import { discoverInput, type KernelServiceOptions } from "./inputs.ts";
import { PublicationManager } from "./publication_manager.ts";
import { QueryExecutionService } from "./query_service.ts";
import { KernelStore } from "./store.ts";
import { type RequestContext, UnitRepository, workspaceUnit } from "./unit_repository.ts";
import { ViewService } from "./view_service.ts";
import type { KernelToolOutcome } from "./tools.ts";
import { policyForViewer } from "./viewer_adapter.ts";
import { viewSummary, visibleView } from "./views.ts";

export * from "./inputs.ts";
export type { RequestContext } from "./unit_repository.ts";
export class KernelService {
  private readonly publications: PublicationManager;
  private readonly units: UnitRepository;
  private readonly queries: QueryExecutionService;
  private readonly audit: AuditService;
  private readonly drilldown: DrilldownService;
  readonly views: ViewService;
  private readonly instance: DuckDBInstance;
  private constructor(options: KernelServiceOptions, instance: DuckDBInstance) {
    this.instance = instance;
    const now = options.now ?? (() => new Date());
    const gate = new ExecutionGate(options);
    const store = new KernelStore(options.db, now, () => this.publications.livePackage().units);
    this.audit = new AuditService(store, now, options.authDb);
    this.publications = new PublicationManager(options, instance);
    this.units = new UnitRepository(
      options.db,
      now,
      store,
      instance,
      this.publications,
      this.audit,
      gate,
    );
    this.views = new ViewService(store, this.units, this.publications, this.audit);
    this.queries = new QueryExecutionService(
      store,
      this.units,
      this.publications,
      this.audit,
      this.views,
      instance,
      gate,
      now,
      options.runTtlMs,
      options.maxResultRows,
    );
    this.drilldown = new DrilldownService(
      store,
      this.units,
      this.audit,
      this.views,
      instance,
      gate,
    );
  }
  static async open(options: KernelServiceOptions): Promise<KernelService> {
    const instance = await DuckDBInstance.create(":memory:", {
      threads: String(options.threads ?? 2),
      ...(options.memoryLimit && { memory_limit: options.memoryLimit }),
    });
    const service = new KernelService(options, instance);
    try {
      await service.ready();
      return service;
    } catch (error) {
      instance.closeSync();
      throw error;
    }
  }

  close(): void {
    this.instance.closeSync();
  }

  audited<T>(...args: Parameters<typeof this.audit.audited<T>>) {
    return this.audit.audited<T>(...args);
  }

  /** Records a tool call that crossed no audit boundary of its own, such as a refused one. */
  auditTool(
    principal: Principal,
    envelope: ExecutionEnvelope,
    tool: string,
    execute: () => Promise<KernelToolOutcome>,
  ) {
    const entry = { action: `tool.${tool}` };
    return this.audit.auditedUnlessClaimed(principal, envelope, entry, async () => {
      const value = await execute();
      return {
        value,
        audit: value.ok
          ? {
              run_id:
                typeof value.structured.run_id === "string" ? value.structured.run_id : undefined,
            }
          : { outcome: "error", error_code: value.error.code },
      };
    });
  }
  async browseCatalog(principal: Principal, input: unknown = {}, deps: CatalogDeps = {}) {
    const ctx = await this.units.context(principal);
    return browse(
      principal,
      ctx,
      this.workspace(principal, ctx, { include_instructions: false }),
      input,
      deps,
    );
  }

  async inspectCatalog(principal: Principal, input: unknown, deps: CatalogDeps = {}) {
    return inspect(this, principal, await this.units.context(principal), input, deps);
  }

  async lookupEntities(principal: Principal, input: unknown, envelope: ExecutionEnvelope = {}) {
    return lookup(this, principal, await this.units.context(principal), input, envelope);
  }

  async discoverWorkspace(principal: Principal, rawOptions: unknown = {}) {
    const options = discoverInput.parse(rawOptions ?? {});
    return this.workspace(principal, await this.units.context(principal), options);
  }

  private workspace(
    principal: Principal,
    ctx: RequestContext,
    options: z.infer<typeof discoverInput>,
  ) {
    const { catalog, manifest } = ctx.pkg;
    const visible = policyForViewer(catalog, ctx.policy, ctx.analysis);
    const visibleWatermarks = Object.fromEntries(
      Object.entries(manifest.watermarks).filter(([id]) => Object.hasOwn(visible.sources, id)),
    );
    const allSources = visibleSources(ctx);
    const sources = filterBySearch(allSources, options.search, (s) => [
      s.id,
      s.title,
      ...s.columns.flatMap((c) => [c.name, c.title]),
    ]);
    const certified = filterBySearch(this.units.visibleCertified(ctx), options.search, (u) => [
      u.id,
      u.title,
      u.description,
      u.domain,
      u.primary_measure,
    ]);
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
        org_scope: ctx.viewer.org_clauses.length ? ctx.viewer.org_clauses : ("all" as const),
        sensitivities: ctx.viewer.capabilities.sensitivities,
        pii_drilldown: ctx.viewer.capabilities.pii_drilldown,
        visibility_note:
          "以下仅列出当前账号可见的组织范围、数据源与认证口径。若用户询问的业务域未在列表中出现，可能是尚未接入，也可能受当前账号敏感域授权限制；请中性提示用户核对权限或数据接入情况，不要断定公司未上传该数据，也不要建议用户手工上传。",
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
    return this.officialViews(await this.units.context(principal));
  }

  async manageBoardForAgent(
    principal: Principal,
    boards: KernelBoardService,
    raw: unknown,
    envelope: ExecutionEnvelope = {},
  ) {
    return manageBoard(this, principal, boards, raw, envelope);
  }

  async listSources(principal: Principal) {
    const ctx = await this.publications.viewerContext(principal);
    return { sources: visibleSources(ctx), publication_version: ctx.pkg.manifest.vintage };
  }
  ready(...args: Parameters<typeof this.publications.ready>) {
    return this.publications.ready(...args);
  }
  getOrgDirectory(...args: Parameters<typeof this.publications.getOrgDirectory>) {
    return this.publications.getOrgDirectory(...args);
  }
  async getLiveGovernanceInfo(p: Principal) {
    const info = await this.publications.getLiveGovernanceInfo(p);
    if (p.role !== "admin") return info;
    const ctx = await this.units.context(p);
    const metrics = ctx.registry.listCertified();
    const views = ctx.pkg.views;
    return {
      ...info,
      health: {
        metrics: metrics.length,
        views: views.length,
        assertions: [...metrics, ...views].reduce((n, u) => n + (u.assertions?.length ?? 0), 0),
        quarantined: ctx.quarantined.length,
      },
    };
  }
  archivePersonalMetric(...args: Parameters<typeof this.units.archivePersonalMetric>) {
    return this.units.archivePersonalMetric(...args);
  }
  listCertifiedUnits(...args: Parameters<typeof this.units.listCertifiedUnits>) {
    return this.units.listCertifiedUnits(...args);
  }
  listPersonalMetrics(...args: Parameters<typeof this.units.listPersonalMetrics>) {
    return this.units.listPersonalMetrics(...args);
  }
  inspectMetric(...args: Parameters<typeof this.units.inspectMetric>) {
    return this.units.inspectMetric(...args);
  }
  defineMetric(...args: Parameters<typeof this.units.defineMetric>) {
    return this.units.defineMetric(...args);
  }
  certifyMetric(...args: Parameters<typeof this.units.certifyMetric>) {
    return this.units.certifyMetric(...args);
  }
  crystallize(...args: Parameters<typeof this.units.crystallize>) {
    return this.units.crystallize(...args);
  }
  async agentContext(principal: Principal) {
    const ctx = await this.units.context(principal);
    return {
      viewer: ctx.viewer,
      resolveCard: (id: string, scope?: OrgScope) => {
        if (scope?.kind === "scoped") {
          const visible = policyForViewer(ctx.pkg.catalog, ctx.policy, ctx.analysis);
          const directory = ctx.pkg.orgDirectory.visibleDirectory(
            principal,
            new Set(Object.keys(visible.sources)),
          );
          validateOrgSelection(scope, directory);
        }
        return this.views.resolveCard(principal, id, ctx);
      },
      covers: (recorded: unknown) => this.units.viewerCovers(ctx, recorded),
    };
  }
  governance(...args: Parameters<typeof this.units.governance>) {
    return this.units.governance(...args);
  }
  getCrystalPayload(...args: Parameters<typeof this.views.getCrystalPayload>) {
    return this.views.getCrystalPayload(...args);
  }
  saveViewByIntent(...args: Parameters<typeof this.views.saveViewByIntent>) {
    return this.views.saveViewByIntent(...args);
  }
  saveArtifact(...args: Parameters<typeof this.views.saveArtifact>) {
    return this.views.saveArtifact(...args);
  }
  getArtifact(...args: Parameters<typeof this.views.getArtifact>) {
    return this.views.getArtifact(...args);
  }
  listArtifacts(...args: Parameters<typeof this.views.listArtifacts>) {
    return this.views.listArtifacts(...args);
  }
  archiveArtifact(...args: Parameters<typeof this.views.archiveArtifact>) {
    return this.views.archiveArtifact(...args);
  }
  describeArtifacts(...args: Parameters<typeof this.views.describeArtifacts>) {
    return this.views.describeArtifacts(...args);
  }
  diffArtifactRuns(...args: Parameters<typeof this.views.diffArtifactRuns>) {
    return this.views.diffArtifactRuns(...args);
  }
  runAlgebraicQuery(...args: Parameters<typeof this.queries.runAlgebraicQuery>) {
    return this.queries.runAlgebraicQuery(...args);
  }
  runArtifactCard(...args: Parameters<typeof this.queries.runArtifactCard>) {
    return this.queries.runArtifactCard(...args);
  }
  compareArtifactDrift(...args: Parameters<typeof this.queries.compareArtifactDrift>) {
    return this.queries.compareArtifactDrift(...args);
  }
  rerunCard(...args: Parameters<typeof this.queries.rerunCard>) {
    return this.queries.rerunCard(...args);
  }
  compareBaseline(...args: Parameters<typeof this.queries.compareBaseline>) {
    return this.queries.compareBaseline(...args);
  }
  exportCsv(...args: Parameters<typeof this.queries.exportCsv>) {
    return this.queries.exportCsv(...args);
  }
  listDimensionValues(...args: Parameters<typeof this.queries.listDimensionValues>) {
    return this.queries.listDimensionValues(...args);
  }
  listCardDimensionValues(...args: Parameters<typeof this.queries.listCardDimensionValues>) {
    return this.queries.listCardDimensionValues(...args);
  }
  inspectRecords(...args: Parameters<typeof this.drilldown.inspectRecords>) {
    return this.drilldown.inspectRecords(...args);
  }
  getAuditOverview(...args: Parameters<typeof this.audit.getAuditOverview>) {
    return this.audit.getAuditOverview(...args);
  }
  exportAuditEntries(...args: Parameters<typeof this.audit.exportAuditEntries>) {
    return this.audit.exportAuditEntries(...args);
  }
}
