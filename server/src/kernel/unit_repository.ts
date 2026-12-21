import { randomBytes } from "node:crypto";
import type { DuckDBInstance } from "@duckdb/node-api";
import {
  type AnalysisUnit,
  type ClockSpec,
  compileHybridUnit,
  crystallize as crystallizeUnit,
  diffUnits,
  summarizeDiff,
  diagnostic,
  type GovernancePolicy,
  type KernelDiagnostic,
  KernelError,
  narrateGraph,
  type RegressionAssertion,
  UnitRegistry,
  unwrapJsonInput,
  type ViewerContext,
  verifyAssertions,
} from "@pa/kernel";
import type { CertifiedUnitView, WorkspaceUnit } from "@pa/kernel/protocol";
import type { z } from "zod";
import type { GovernanceDirectory } from "../platform/governance.ts";
import type { Principal } from "../platform/principal.ts";
import { type SqliteDatabase, transaction } from "../storage/sqlite.ts";
import { type AuditService, rejected } from "./audit_service.ts";
import type { KernelPackage } from "./catalog_loader.ts";
import { checkMetric, readable, rejectArchivedMetric, requireMetric } from "./discovery.ts";
import { kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope, ExecutionGate } from "./execution.ts";
import { type CrystallizeResult, certifyInput, crystallizeInput } from "./inputs.ts";
import { compileMetric, type DefinitionResult } from "./metric_definition.ts";
import type { PublicationManager } from "./publication_manager.ts";
import { resolveFixedClock } from "./query.ts";
import type { KernelArtifactRecord, KernelStore, QuarantinedUnit } from "./store.ts";
import {
  policyForViewer,
  sampleParams,
  recordedViewer,
  unitVisibleToViewer,
  viewerSubsumes,
} from "./viewer_adapter.ts";
import { viewSummary, visibleView } from "./views.ts";

type Row = Record<string, unknown>;
const exists = (row: unknown) => row != null;
function canReadSpace(principal: Principal, space: AnalysisUnit["space"], owner: string): boolean {
  if (space === "certified") return true;
  if (space === "project") return principal.role !== "viewer" || owner === principal.userId;
  return owner === principal.userId;
}

/** A viewer holding no org restriction, sensitivity grant or real-name access. */
const PUBLIC_VIEWER: ViewerContext = {
  viewer_id: "public",
  org_clauses: [],
  capabilities: { pii_drilldown: false, sensitivities: [] },
};
/** Reads certified units only: a viewer role owns no personal units and reads no project ones. */
const PUBLIC_PRINCIPAL: Principal = {
  userId: "",
  email: "",
  name: "",
  role: "viewer",
  orgScope: { kind: "all" },
  allowDrilldown: false,
  sensitiveScopes: [],
};

export interface RequestContext {
  artifactId?: string;
  /** The caller's personal metric ids whose every version is archived: replay-only, never new use. */
  archivedPersonal?: ReadonlySet<string>;
  pkg: KernelPackage;
  /** Governance `pkg.catalog` is read under: see `effectivePolicy`. */
  policy: GovernancePolicy;
  /** `pkg` is a pinned historical publication rather than `current`. */
  historical?: boolean;
  /** Drilldown-capable viewer derived from the principal. */
  viewer: ViewerContext;
  /** Viewer used for analysis; real-name columns never enter aggregate results or `kernel_run`. */
  analysis: ViewerContext;
  registry: UnitRegistry;
  quarantined: QuarantinedUnit[];
}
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

interface ResolverSnapshot {
  registry: UnitRegistry;
  quarantined: QuarantinedUnit[];
  archivedPersonal: ReadonlySet<string>;
}

export class UnitRepository {
  private cache = new WeakMap<readonly AnalysisUnit[], Map<string, ResolverSnapshot>>();
  atomic<T>(write: () => T) {
    try {
      return transaction(this.db, write);
    } catch (error) {
      this.invalidate();
      throw error;
    }
  }
  private stamp = "";
  invalidate() {
    this.cache = new WeakMap();
  }
  private readonly db: SqliteDatabase;
  private readonly now: () => Date;
  private readonly store: KernelStore;
  private readonly instance: DuckDBInstance;
  private readonly publications: PublicationManager;
  private readonly audit: AuditService;
  private readonly gate: ExecutionGate;
  constructor(
    db: SqliteDatabase,
    now: () => Date,
    store: KernelStore,
    instance: DuckDBInstance,
    publications: PublicationManager,
    audit: AuditService,
    gate: ExecutionGate,
  ) {
    this.db = db;
    this.now = now;
    this.store = store;
    this.instance = instance;
    this.publications = publications;
    this.audit = audit;
    this.gate = gate;
  }
  /**
   * Loads the principal's unit registry while isolating invalid database rows (such as certified
   * units with unpinned calls) so database upgrades never break discovery.
   */
  loadResolver(principal: Principal, baseUnits: readonly AnalysisUnit[]): ResolverSnapshot {
    // `data_version` moves when another connection commits; the row fingerprint covers appends
    // and archives made through this one.
    const stamp = JSON.stringify([
      this.db.prepare("PRAGMA data_version").get(),
      this.db
        .prepare(
          "SELECT coalesce(max(rowid),0) AS latest, count(*) AS total, count(archived_at) AS archived FROM kernel_unit",
        )
        .get(),
    ]);
    if (this.stamp !== stamp) {
      this.invalidate();
      this.stamp = stamp;
    }
    const key = JSON.stringify([principal.userId, principal.role]);
    let entries = this.cache.get(baseUnits);
    if (!entries) {
      entries = new Map();
      this.cache.set(baseUnits, entries);
    }
    const hit = entries.get(key);
    if (hit) return hit;
    const registry = new UnitRegistry();
    const quarantined: QuarantinedUnit[] = [];
    for (const unit of baseUnits) registry.register(unit);
    const rows = this.db
      .prepare(
        "SELECT id, version, title, space, owner_id, unit_json, archived_at FROM kernel_unit WHERE space = 'certified' OR space = 'project' OR owner_id = ? ORDER BY created_at, rowid",
      )
      .all(principal.userId) as Row[];
    const live = new Set<string>();
    const archivedPersonal = new Set<string>();
    for (const row of rows) {
      const space = row.space as AnalysisUnit["space"];
      if (!canReadSpace(principal, space, String(row.owner_id))) continue;
      if (space === "personal") (row.archived_at ? archivedPersonal : live).add(String(row.id));
      try {
        registry.register(JSON.parse(String(row.unit_json)));
      } catch (error) {
        if (!(error instanceof KernelError)) throw error;
        quarantined.push({
          id: String(row.id),
          version: String(row.version),
          title: String(row.title),
          diagnostics: error.diagnostics,
        });
      }
    }
    for (const id of live) archivedPersonal.delete(id);
    const result = { registry, quarantined, archivedPersonal };
    if (entries.size >= 128) entries.delete(entries.keys().next().value!);
    entries.set(key, result);
    return result;
  }

  /**
   * Resolver over the units the principal may read: certified units (package then database),
   * project units for analysts and admins, and only the principal's own personal units.
   */
  resolverFor(principal: Principal, baseUnits: readonly AnalysisUnit[]): UnitRegistry {
    return this.loadResolver(principal, baseUnits).registry;
  }

  /**
   * Resolver scoped to a single authorized artifact: includes the shared artifact's own
   * personal/project units and every unit they transitively `call`, without leaking other users'
   * personal units into general discovery.
   */
  resolverForArtifact(
    principal: Principal,
    artifact: Pick<KernelArtifactRecord, "owner_id" | "visibility" | "view_spec">,
    baseUnits: readonly AnalysisUnit[],
  ): UnitRegistry {
    const base = this.resolverFor(principal, baseUnits);
    if (artifact.visibility !== "shared" || artifact.owner_id === principal.userId) return base;
    const registry = base.clone();
    const versions = this.db.prepare(
      "SELECT unit_json FROM kernel_unit WHERE id = ? AND owner_id = ? AND space IN ('personal', 'project') ORDER BY created_at, rowid",
    );
    const pending = artifact.view_spec.metrics.map((m) => m.unit_id);
    const loaded = new Set<string>();
    for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
      if (loaded.has(id)) continue;
      loaded.add(id);
      for (const row of versions.all(id, artifact.owner_id) as Row[]) {
        try {
          const unit = registry.register(JSON.parse(String(row.unit_json)));
          for (const node of unit.nodes) if (node.op === "call") pending.push(node.unit_id);
        } catch (error) {
          if (!(error instanceof KernelError)) throw error;
        }
      }
    }
    return registry;
  }

  certifiedUnitCount(): number {
    const row = this.db
      .prepare("SELECT count(*) AS n FROM kernel_unit WHERE space = 'certified'")
      .get() as Row;
    return Number(row.n);
  }

  personalIdentity(owner: string, baseUnits: readonly AnalysisUnit[], hint?: string) {
    if (hint) {
      const own = this.db
        .prepare("SELECT version FROM kernel_unit WHERE owner_id=? AND id=? AND space='personal'")
        .all(owner, hint) as Row[];
      if (own.length) {
        const highest = own.reduce((max, row) => {
          const value = String(row.version);
          return /^\d+$/.test(value) && BigInt(value) > max ? BigInt(value) : max;
        }, 0n);
        return { id: hint, version: String(highest + 1n) };
      }
    }
    const used = this.db.prepare("SELECT 1 FROM kernel_unit WHERE id=? LIMIT 1");
    let id: string;
    do {
      id = hint
        ? `${hint}_${randomBytes(3).toString("hex")}`
        : `m_${randomBytes(4).toString("hex")}`;
    } while (baseUnits.some((u) => u.id === id) || exists(used.get(id)));
    return { id, version: "1" };
  }

  /** Registers an immutable unit version; a unit id keeps the space of its first version. */
  registerUnit(ownerId: string, unit: AnalysisUnit, baseUnits: readonly AnalysisUnit[]): void {
    const spaces = new Set([
      ...baseUnits.filter((u) => u.id === unit.id).map((u) => u.space),
      ...(
        this.db.prepare("SELECT DISTINCT space FROM kernel_unit WHERE id = ?").all(unit.id) as Row[]
      ).map((r) => String(r.space)),
    ]);
    if ([...spaces].some((s) => s !== unit.space))
      throw kernelErrors.conflict(`单元「${unit.id}」已登记在其他空间，请使用新的单元 ID`);
    const taken =
      baseUnits.some((u) => u.id === unit.id && u.version === unit.version) ||
      exists(
        this.db
          .prepare("SELECT 1 FROM kernel_unit WHERE id = ? AND version = ?")
          .get(unit.id, unit.version),
      );
    if (taken)
      throw kernelErrors.conflict(
        `单元「${unit.id}」的版本 ${unit.version} 已存在，已登记版本不可变`,
      );
    this.db
      .prepare(
        "INSERT INTO kernel_unit(id, version, space, status, owner_id, title, description, parent_id, parent_version, unit_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        unit.id,
        unit.version,
        unit.space,
        unit.status,
        ownerId,
        unit.title,
        unit.description ?? null,
        unit.lineage?.parent_id ?? null,
        unit.lineage?.parent_version ?? null,
        JSON.stringify(unit),
        this.now().toISOString(),
      );
    this.invalidate();
  }

  async context(principal: Principal): Promise<RequestContext> {
    const context = await this.publications.viewerContext(principal);
    return { ...context, ...this.loadResolver(principal, context.pkg.units) };
  }

  viewerCovers(ctx: RequestContext, recorded: unknown): boolean {
    const viewer = recordedViewer(recorded);
    return (
      viewer !== undefined &&
      viewer.viewer_id === ctx.viewer.viewer_id &&
      viewerSubsumes(ctx.viewer, viewer)
    );
  }

  private readonly visible = new WeakMap<UnitRegistry, Map<string, AnalysisUnit[]>>();
  /**
   * Certified units the current publication admits for the caller of `context(principal)`. One
   * registry is one publication, one state of the unit table and one account, so an answer holds
   * for that registry and the viewer scope it was computed under.
   */
  visibleCertified(ctx: RequestContext): AnalysisUnit[] {
    const { catalog, manifest } = ctx.pkg;
    let byViewer = this.visible.get(ctx.registry);
    if (!byViewer) {
      byViewer = new Map();
      this.visible.set(ctx.registry, byViewer);
    }
    const key = JSON.stringify(ctx.analysis);
    let units = byViewer.get(key);
    if (!units) {
      units = ctx.registry
        .listCertified()
        .filter((u) =>
          unitVisibleToViewer(u, ctx.registry, catalog, ctx.policy, manifest, ctx.analysis),
        );
      byViewer.set(key, units);
    }
    return units;
  }

  /** Certified units the caller can see, with their sources, callees and regression coverage. */
  async listCertifiedUnits(principal: Principal): Promise<CertifiedUnitView[]> {
    return this.visibleCertified(await this.context(principal)).map((u) => ({
      ...workspaceUnit(u),
      sources: [...new Set(u.nodes.flatMap((n) => ("source" in n ? [n.source] : [])))],
      calls: u.nodes.flatMap((n) =>
        n.op === "call" ? [{ unit_id: n.unit_id, ...(n.version && { version: n.version }) }] : [],
      ),
      assertion_count: u.assertions?.length ?? 0,
    }));
  }

  async defineMetric(principal: Principal, raw: unknown, envelope: ExecutionEnvelope = {}) {
    return this.audit.audited<DefinitionResult | { ok: false; diagnostics: KernelDiagnostic[] }>(
      principal,
      envelope,
      { action: "define_metric" },
      async () => {
        const ctx = await this.context(principal);
        try {
          const { unit, result } = compileMetric(ctx, raw, (hint) =>
            this.personalIdentity(principal.userId, ctx.pkg.units, hint),
          );
          this.registerUnit(principal.userId, unit, ctx.pkg.units);
          return {
            value: result,
            audit: {
              unit_id: unit.id,
              unit_version: unit.version,
              publication_version: ctx.pkg.manifest.vintage,
            },
          };
        } catch (error) {
          if (error instanceof KernelError) return rejected(error.diagnostics);
          throw error;
        }
      },
    );
  }

  async certifyMetric(principal: Principal, raw: unknown, envelope: ExecutionEnvelope = {}) {
    if (principal.role !== "admin") throw kernelErrors.forbidden("只有管理员可以认证指标");
    const { metric_id, version_to_certify, validation_clock, ...input } = certifyInput.parse(raw);
    const unit = requireMetric(await this.context(principal), metric_id, version_to_certify);
    if (unit.space !== "personal") throw kernelErrors.validation("请指定个人草稿或派生指标");
    return this.crystallize(
      principal,
      { ...input, query: unit, validation_clock: validation_clock ?? "latest" },
      envelope,
    );
  }

  async crystallize(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<CrystallizeResult> {
    const entry = { action: "crystallize" };
    return this.audit.audited<CrystallizeResult>(principal, envelope, entry, async () => {
      if (principal.role !== "admin")
        throw kernelErrors.forbidden("只有管理员可以将分析认证为官方口径");
      const ctx = await this.context(principal);
      let unit: AnalysisUnit;
      let validationClock: ClockSpec;
      let assertions: RegressionAssertion[];
      let input: z.infer<typeof crystallizeInput>;
      try {
        input = crystallizeInput.parse(unwrapJsonInput(rawInput, "input"));
        const view = input.run_id && this.store.getRun(principal, input.run_id).view_spec;
        const ref =
          view && view.metrics.length === 1 && !view.filters?.length ? view.metrics[0] : undefined;
        if (ref) rejectArchivedMetric(ctx, ref.unit_id);
        const underlying = ref ? ctx.registry.resolve(ref.unit_id, ref.version) : undefined;
        if (view && (underlying?.space !== "personal" || underlying.status === "certified"))
          return rejected([
            diagnostic(
              "LIFECYCLE_INVALID",
              "",
              "视图不能登记为认证指标",
              "请保存视图或提交独立指标定义",
            ),
          ]);
        unit = underlying ?? compileHybridUnit(input.query);
        validationClock = resolveFixedClock(input.validation_clock);
        assertions = input.assertions.map((a) => ({ ...a, clock: resolveFixedClock(a.clock) }));
      } catch (error) {
        if (error instanceof KernelError) return rejected(error.diagnostics);
        throw error;
      }
      const audit = {
        unit_id: input.id,
        unit_version: input.version,
        publication_version: ctx.pkg.manifest.vintage,
      };
      if (ctx.registry.resolve(input.id, input.version))
        return rejected(
          [
            diagnostic(
              "LIFECYCLE_INVALID",
              "",
              `单元「${input.id}」的版本 ${input.version} 已存在`,
              "已认证版本不可变，请递增版本号",
            ),
          ],
          audit,
        );
      const sealed = crystallizeUnit(unit, {
        id: input.id,
        title: input.title,
        ...(input.domain !== undefined && { domain: input.domain }),
        version: input.version,
        primary_measure: input.primary_measure,
        lift_params: input.lift_params,
        assertions,
        validation: {
          catalog: ctx.pkg.catalog,
          policy: ctx.policy,
          registry: ctx.registry,
          viewer: ctx.analysis,
          clock: validationClock,
          manifest: ctx.pkg.manifest,
          sample_params: input.sample_params,
        },
      });
      if (!sealed.ok) return rejected(sealed.diagnostics, audit);
      unit = {
        ...sealed.unit,
        ...(input.description !== undefined && { description: input.description }),
      };
      const verified = await this.gate.run(envelope, (signal) =>
        verifyAssertions({
          signal,
          instance: this.instance,
          unit,
          catalog: ctx.pkg.catalog,
          policy: ctx.policy,
          registry: ctx.registry,
          viewer: ctx.analysis,
          manifest: ctx.pkg.manifest,
          require_aggregated: true,
        }),
      );
      if (!verified.ok) return rejected(verified.diagnostics, audit);
      const failed = verified.outcomes.filter((o) => !o.passed);
      if (failed.length) {
        const result = rejected(
          failed.map((o) =>
            diagnostic(
              "LIFECYCLE_INVALID",
              "",
              `回归断言「${o.id}」未通过：期望 ${o.expected}，实际 ${o.actual === undefined ? "无匹配行" : String(o.actual)}`,
              "核对口径或断言期望值后再认证",
            ),
          ),
          audit,
        );
        return { ...result, value: { ...result.value, assertion_outcomes: verified.outcomes } };
      }
      this.registerUnit(principal.userId, unit, ctx.pkg.units);
      return {
        value: {
          ok: true,
          unit_id: unit.id,
          version: unit.version,
          title: unit.title,
          params: unit.params,
          assertion_outcomes: verified.outcomes,
        },
        audit,
      };
    });
  }

  /**
   * Governance vocabulary of the last loaded `current` publication, for account, grant and
   * glossary services: its sensitivity domains, and the sources, columns and certified units a
   * viewer holding no grants can see.
   */
  governance(): GovernanceDirectory {
    return {
      sensitiveDomains: () => this.publications.sensitiveDomains(),
      orgDirectory: () => this.publications.getOrgDirectory({ ...PUBLIC_PRINCIPAL, role: "admin" }),
      hasPublicMember: (id) => this.publicMemberIds().has(id),
    };
  }

  private publicMembers?: { pkg: KernelPackage; certified: number; ids: ReadonlySet<string> };
  private publicMemberIds(): ReadonlySet<string> {
    const pkg = this.publications.livePackage();
    const certified = this.certifiedUnitCount();
    if (this.publicMembers?.pkg === pkg && this.publicMembers.certified === certified)
      return this.publicMembers.ids;
    const visible = policyForViewer(pkg.catalog, pkg.policy, PUBLIC_VIEWER);
    const { registry } = this.loadResolver(PUBLIC_PRINCIPAL, pkg.units);
    const ids = new Set([
      ...Object.entries(visible.sources).flatMap(([id, source]) => [
        id,
        ...Object.entries(source.columns).flatMap(([name, c]) => (c.pii ? [] : [name])),
      ]),
      ...registry
        .listCertified()
        .filter((u) =>
          unitVisibleToViewer(u, registry, pkg.catalog, pkg.policy, pkg.manifest, PUBLIC_VIEWER),
        )
        .map((u) => u.id),
    ]);
    this.publicMembers = { pkg, certified, ids };
    return ids;
  }
  archivePersonalMetric(p: Principal, id: string, envelope: ExecutionEnvelope = {}) {
    const entry = { action: "metric_archive", unit_id: id };
    return this.audit.audited(p, envelope, entry, async () => {
      const row = this.db
        .prepare(
          "UPDATE kernel_unit SET archived_at=? WHERE id=? AND owner_id=? AND space='personal' AND archived_at IS NULL RETURNING id",
        )
        .get(this.now().toISOString(), id, p.userId);
      if (!row) throw kernelErrors.notFound("个人指标不存在或已归档");
      this.invalidate();
      return { value: { id } };
    });
  }
  visiblePersonal(ctx: RequestContext): AnalysisUnit[] {
    return ctx.registry
      .listSpace("personal")
      .filter((u) => !ctx.archivedPersonal?.has(u.id) && readable(ctx, u));
  }
  async listPersonalMetrics(principal: Principal) {
    return this.visiblePersonal(await this.context(principal)).map((u) => ({
      ...workspaceUnit(u),
      status: u.status,
      lineage: u.lineage,
    }));
  }
  async inspectMetric(principal: Principal, unitId: string, version?: string) {
    const ctx = await this.context(principal);
    const unit = requireMetric(ctx, unitId, version);
    const check = checkMetric(
      ctx,
      unit,
      sampleParams(unit, unit.assertions?.[0]?.params ?? {}, ctx.pkg.manifest),
    );
    if (!check.ok) throw kernelErrors.diagnostics("指标口径无法解析", check.diagnostics);
    const refs = (u: AnalysisUnit) => [
      ...u.nodes.flatMap((n) =>
        n.op === "call" ? [{ unit_id: n.unit_id, version: n.version }] : [],
      ),
      ...(u.lineage ? [{ unit_id: u.lineage.parent_id, version: u.lineage.parent_version }] : []),
    ];
    const refers = (r: { unit_id: string; version?: string }) =>
      r.unit_id === unitId && ctx.registry.resolve(r.unit_id, r.version)?.version === unit.version;
    const affected = [
      ...ctx.registry.listCertified(),
      ...ctx.registry.listSpace("personal"),
    ].filter((u) => !ctx.archivedPersonal?.has(u.id) && refs(u).some(refers) && readable(ctx, u));
    const views = ctx.pkg.views
      .filter((v) => v.metrics.some(refers) && visibleView(ctx, v))
      .map(viewSummary);
    const boards = new Map<string, { id: string; title: string; official_views: string[] }>();
    for (const { view_id, ...board } of this.store.metricBoards(
      principal,
      unit.id,
      unit.version,
      ctx.registry.resolve(unit.id)?.version === unit.version,
    )) {
      const entry = boards.get(board.id) ?? { ...board, official_views: [] };
      if (views.some((v) => v.id === view_id)) entry.official_views.push(view_id!);
      boards.set(board.id, entry);
    }
    const parent = unit.lineage
      ? ctx.registry.resolve(unit.lineage.parent_id, unit.lineage.parent_version)
      : undefined;
    return {
      assertions: unit.assertions?.map((a) => a.description) ?? [],
      changes:
        parent && readable(ctx, parent)
          ? summarizeDiff(diffUnits(parent, unit, ctx.registry)).changes.map((c) => c.description)
          : [],
      metric: workspaceUnit(unit),
      caliber: narrateGraph(check.checked).caliber,
      sources: [...new Set(check.checked.nodes.flatMap((n) => (n.scan ? [n.scan.source.id] : [])))],
      upstream: refs(unit).flatMap((ref) => {
        const target = ctx.registry.resolve(ref.unit_id, ref.version);
        if (!target || !readable(ctx, target)) return [];
        return [
          {
            ...ref,
            title: target.title,
            sources: [...new Set(target.nodes.flatMap((n) => ("source" in n ? [n.source] : [])))],
          },
        ];
      }),
      downstream: affected.map(workspaceUnit),
      official_views: views,
      /** `official_views`: the official views among the above whose saved copies put the metric on the board. */
      boards: [...boards.values()],
    };
  }
}
