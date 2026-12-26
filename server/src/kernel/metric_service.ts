import type { DuckDBInstance } from "@duckdb/node-api";
import {
  analysisAccessSubsumes,
  type AnalysisUnit,
  analysisControls,
  buildDefinition,
  certify,
  columnSource,
  type ComposedView,
  type Definition,
  diagnostic,
  diffDefinitions,
  isLocalMetricRef,
  type KernelDiagnostic,
  KernelError,
  logicDigest,
  type OutputColumn,
  suppressionSubsumes,
  typeCheckAnalysis,
} from "@pa/kernel";
import type { Principal } from "../platform/principal.ts";
import type { WriteChange } from "../protocol/agent.ts";
import type { UnitOfWork } from "../storage/unit_of_work.ts";
import type {
  CertificationSource,
  CertifiedUnitView,
  MetricInspection,
} from "../protocol/workspace.ts";
import { compactDiff } from "./agent_format.ts";
import { type AuditService, requestedId } from "./audit_service.ts";
import type { CardAccess } from "./card_access.ts";
import {
  admitMetric,
  type AdmittedMetric,
  readable,
  renamed,
  requireMetric,
  visibleCertified,
  visiblePersonal,
  visibleSources,
  workspaceUnit,
} from "./discovery.ts";
import { kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope, ExecutionGate } from "./execution.ts";
import { type CertifyResult, certifyInput } from "./inputs.ts";
import { gatherEvidence, settledEvidence } from "./metric_certification.ts";
import { compileMetric, parseDefineInput } from "./metric_definition.ts";
import { authoredRecipe, diffOf, parentOf, refOf } from "./metric_reading.ts";
import type { KernelArtifactRecord } from "./records.ts";
import type { RequestContext, RequestContexts } from "./request_context.ts";
import type { KernelStore } from "./store.ts";
import type { UnitRepository } from "./unit_repository.ts";
import type { ViewService } from "./view_service.ts";
import { orgScopeWithin, WHOLE_GRANT } from "./viewer_adapter.ts";
import { viewSummary, visibleView } from "./views.ts";
import {
  commitWrite,
  type Guard,
  planWrite,
  type Wording,
  type WriteRequest,
} from "./write_plan.ts";

type CertifiedResult = Extract<CertifyResult, { ok: true }>;
type DefinitionResult = {
  ok: true;
  metric_id: string;
  /** Against the official metric it derives from. */
  diff?: ReturnType<typeof compactDiff>;
  columns: OutputColumn[];
  reading: Definition;
} & Pick<AnalysisUnit, "version" | "status" | "title" | "domain" | "primary_measure" | "params">;

/** What the kernel refuses comes back as a value to act on, once the audit has recorded it. */
async function diagnosable<T>(
  write: Promise<T>,
): Promise<T | { ok: false; diagnostics: KernelDiagnostic[] }> {
  try {
    return await write;
  } catch (error) {
    if (error instanceof KernelError) return { ok: false, diagnostics: error.diagnostics };
    throw error;
  }
}

function certifiersOnly(principal: Principal): void {
  if (principal.role !== "admin") throw kernelErrors.forbidden("只有管理员可以发布官方指标");
}

/** A stand-in official id free in `ctx`, so previewing a draft never collides with its own calls. */
function unusedPreviewId(ctx: RequestContext, subjectId: string): string {
  for (let i = 0; ; i++) {
    const candidate = i === 0 ? "certification_preview" : `certification_preview_${i}`;
    if (candidate !== subjectId && !ctx.registry.resolve(candidate)) return candidate;
  }
}

/** A metric without the words it goes by, which its wording holds. */
function split({ title, description, ...unit }: AnalysisUnit) {
  return { unit, wording: { title, ...(description && { description }) } };
}

/** `metric` under `wording`, and how each metric it stands beside differs from it then. */
function told(ctx: RequestContext, metric: AdmittedMetric, wording: Wording) {
  const { unit, graph } = renamed(metric, wording);
  return {
    head: authoredRecipe(ctx, unit),
    reading: buildDefinition(graph),
    against: (base: AdmittedMetric) => diffDefinitions(base.graph, graph, ctx.registry),
  };
}

/** The metrics `unit` calls when it runs. */
const callsOf = (unit: AnalysisUnit) =>
  unit.nodes.flatMap((n) =>
    n.op === "call" ? [{ unit_id: n.unit_id, ...(n.version && { version: n.version }) }] : [],
  );

/** Every source `unit` reads, itself or through the metrics it calls, however deep. */
function sourcesOf(ctx: RequestContext, unit: AnalysisUnit): string[] {
  const sources = new Set<string>();
  const reached = new Map([[`${unit.id}@${unit.version}`, unit]]);
  // Iterating a Map also visits what the loop adds to it.
  for (const reader of reached.values()) {
    for (const node of reader.nodes) {
      if ("source" in node) sources.add(node.source);
      if (node.op !== "call") continue;
      const callee = ctx.registry.resolve(node.unit_id, node.version);
      if (callee && readable(ctx, callee)) reached.set(`${callee.id}@${callee.version}`, callee);
    }
  }
  return [...sources];
}

/** Snapshot of an artifact's readability and definition state for extraction TOCTOU guards. */
function artifactExtractionState(a: KernelArtifactRecord) {
  return {
    id: a.id,
    visibility: a.visibility,
    updated_at: a.updated_at,
    view_spec: a.view_spec,
    local_units: a.local_units ?? [],
    logic_pin: a.logic_pin,
    vintage_pin: a.vintage_pin,
    clock_pin: a.clock_pin,
  };
}

/** Selects the single run-local unit to extract from `composed`, rejecting registered metrics. */
function selectLocalUnitForExtraction(
  composed: ComposedView,
  localUnits: ReadonlyMap<string, AnalysisUnit>,
  measure?: string,
): AnalysisUnit {
  if (measure !== undefined) {
    const source = columnSource(composed, measure);
    if (!source)
      throw new KernelError([
        diagnostic(
          "PARAM_INVALID",
          "",
          `没有指标列「${measure}」`,
          `可用指标列：${composed.reading.measures.map((m) => m.key).join("、") || "无"}`,
        ),
      ]);
    if (!isLocalMetricRef(source.ref))
      throw new KernelError([
        diagnostic(
          "LIFECYCLE_INVALID",
          "",
          `指标列「${measure}」属于已登记指标「${source.unit.title}」（${source.unit.id}），不能通过提取重复登记`,
          "只有查询中的临时局部指标才支持通过 from_run / from_view 提取；如需基于官方指标派生，请使用 steps 或 aggregate 并指定 based_on",
        ),
      ]);
    const local = localUnits.get(source.unit.id);
    if (!local)
      throw new KernelError([
        diagnostic(
          "REFERENCE_UNKNOWN",
          "",
          `找不到局部指标「${source.unit.id}」`,
          "请核对来源卡片或视图",
        ),
      ]);
    return local;
  }

  const localParts = composed.parts.filter((part) => isLocalMetricRef(part.ref));
  const distinct = new Map<string, AnalysisUnit>();
  for (const part of localParts) {
    const local = localUnits.get(part.unit.id);
    if (local) distinct.set(local.id, local);
  }
  if (distinct.size === 0)
    throw new KernelError([
      diagnostic(
        "PARAM_INVALID",
        "",
        "该卡片或视图不包含可提取的临时局部指标",
        "只有使用 inline 或 aggregate 产生的局部指标才能通过 from_run / from_view 提取",
      ),
    ]);
  if (distinct.size > 1) {
    const columns = localParts.flatMap((part) => part.measures.map((m) => m.key));
    throw new KernelError([
      diagnostic(
        "PARAM_INVALID",
        "",
        "该卡片或视图包含多个局部指标，请用 measure 指明要提取的指标列",
        `可选局部指标列：${columns.join("、")}`,
      ),
    ]);
  }
  const [unit] = distinct.values();
  return unit!;
}

/** The life of a metric: defined as a personal draft, certified on evidence, inspected, archived. */
export class MetricService {
  private readonly store: KernelStore;
  private readonly units: UnitRepository;
  private readonly contexts: RequestContexts;
  private readonly cards: CardAccess;
  private readonly views: ViewService;
  private readonly audit: AuditService;
  private readonly instance: DuckDBInstance;
  private readonly gate: ExecutionGate;
  private readonly work: UnitOfWork;
  constructor(
    store: KernelStore,
    units: UnitRepository,
    contexts: RequestContexts,
    cards: CardAccess,
    views: ViewService,
    audit: AuditService,
    instance: DuckDBInstance,
    gate: ExecutionGate,
    work: UnitOfWork,
  ) {
    this.store = store;
    this.units = units;
    this.contexts = contexts;
    this.cards = cards;
    this.views = views;
    this.audit = audit;
    this.instance = instance;
    this.gate = gate;
    this.work = work;
  }

  private commit<T>(
    principal: Principal,
    envelope: ExecutionEnvelope,
    request: WriteRequest<T>,
    expect_digest?: string,
  ) {
    const host = { audit: this.audit, work: this.work };
    return diagnosable(commitWrite(host, principal, envelope, request, expect_digest));
  }

  /** Certified units the caller can see, with their sources and callees. */
  async listCertifiedUnits(principal: Principal): Promise<CertifiedUnitView[]> {
    return visibleCertified(await this.contexts.live(principal)).map(({ unit: u, option }) => ({
      ...workspaceUnit(u),
      ...option,
      sources: [...new Set(u.nodes.flatMap((n) => ("source" in n ? [n.source] : [])))],
      calls: callsOf(u),
    }));
  }

  async listPersonalMetrics(principal: Principal) {
    const ctx = await this.contexts.live(principal);
    return visiblePersonal(ctx).map(({ unit: u, option }) => {
      const parent = parentOf(ctx, u);
      return {
        ...workspaceUnit(u),
        ...option,
        status: u.status,
        ...(parent && { derived_from: refOf(parent) }),
      };
    });
  }

  /** A definition submitted by its author, as a new personal metric or the next version of one. */
  definition(principal: Principal, raw: unknown): WriteRequest<DefinitionResult> {
    return {
      entry: { action: "define_metric" },
      plan: async (envelope) => {
        const parsed = parseDefineInput(raw);
        const ctx = await this.contexts.live(principal);
        const publicationTarget = ctx.pkg.publication_dir;
        let extracted: AnalysisUnit | undefined;
        let sourceCtx: RequestContext | undefined;
        const sourceGuards: Guard[] = [
          { planned: publicationTarget, now: () => this.contexts.livePublicationTarget() },
          {
            planned: ctx.access.grantSnapshot(),
            now: () => this.contexts.on(principal, ctx.pkg, ctx.pkg).access.grantSnapshot(),
          },
        ];
        if (parsed.from_run) {
          const { run_id, measure } = parsed.from_run;
          const opened = await this.cards.open(principal, run_id, {
            live: ctx,
            fallbackToCurrent: false,
            envelope,
          });
          if (opened.run.governance.internal_attribution) {
            throw new KernelError([
              diagnostic(
                "LIFECYCLE_INVALID",
                "",
                "不能提取服务端归因拆解的内部辅助指标",
                "请从原始查询卡片或已存视图中提取局部指标",
              ),
            ]);
          }
          sourceCtx = opened.ctx;
          extracted = selectLocalUnitForExtraction(opened.composed, opened.ctx.localUnits, measure);
          sourceGuards.push({
            planned: opened.run.id,
            now: () => this.store.findRun(principal, opened.run.id)?.id ?? null,
          });
          const sharedArtifactId = opened.run.governance.artifact_id;
          if (sharedArtifactId) {
            const shared = this.store.findArtifact(principal, sharedArtifactId);
            if (!shared || shared.archived_at)
              throw kernelErrors.notFound("已存视图不存在或无权访问");
            sourceGuards.push({
              planned: artifactExtractionState(shared),
              now: () => {
                const live = this.store.findArtifact(principal, shared.id);
                return live && !live.archived_at ? artifactExtractionState(live) : null;
              },
            });
          }
          if (opened.ctx.historical) {
            sourceGuards.push({
              planned: opened.ctx.pkg.publication_dir,
              now: () => this.contexts.vintageTarget(opened.run.publication_version),
            });
          }
        } else if (parsed.from_view) {
          const { view_id, measure } = parsed.from_view;
          const artifact = this.store.getArtifact(principal, view_id);
          if (artifact.archived_at) throw kernelErrors.notFound("已存视图不存在或无权访问");
          const resolved = await this.views.resolveArtifact(principal, { artifact_id: view_id });
          if (!resolved.composed) {
            if (
              resolved.diagnostics.some(
                (d) => d.code === "ACCESS_UNAUTHORIZED" || d.code === "PII_UNAUTHORIZED",
              )
            )
              throw kernelErrors.notFound("已存视图不存在或无权访问");
            throw new KernelError(resolved.diagnostics);
          }
          sourceCtx = resolved.runCtx;
          extracted = selectLocalUnitForExtraction(
            resolved.composed,
            resolved.runCtx.localUnits,
            measure,
          );
          sourceGuards.push({
            planned: artifactExtractionState(artifact),
            now: () => {
              const live = this.store.findArtifact(principal, artifact.id);
              return live && !live.archived_at ? artifactExtractionState(live) : null;
            },
          });
          if (resolved.runCtx.historical) {
            const vintage = resolved.runCtx.pkg.manifest.vintage;
            sourceGuards.push({
              planned: resolved.runCtx.pkg.publication_dir,
              now: () => this.contexts.vintageTarget(vintage),
            });
          }
        }
        const { unit, graph, columns, metric_id, revised, prev, parent } = compileMetric(
          ctx,
          parsed,
          (id) => this.units.nextVersion(principal.userId, id),
          extracted,
        );
        const targetDigest = this.digestIn(ctx, unit);
        if (extracted && sourceCtx && this.digestIn(sourceCtx, extracted) !== targetDigest) {
          throw new KernelError([
            diagnostic(
              "LIFECYCLE_INVALID",
              "",
              "局部指标在最新数据发布下的计算口径已与原卡片或视图不一致，不能直接提取",
              "请先在最新数据发布下重新运行并核对结果后再提取",
            ),
          ]);
        }
        const { wording } = split(unit);
        const [before, official] = [prev, parent].map((u) => u && admitMetric(ctx, u));
        return planWrite({
          kind: "metric.define",
          effect: "mutate",
          base: { unit: split(unit).unit, metric_id, logic_digest: targetDigest },
          guards: [
            ...sourceGuards,
            this.builtOn(principal, ctx, [
              ...(revised ? [{ unit_id: unit.id }] : []),
              ...(parent ? [{ unit_id: parent.id, version: parent.version }] : []),
              ...callsOf(unit),
            ]),
          ],
          wording,
          editable: ["title", "description"],
          describe: ({ title, description }) => {
            const { head, reading, against } = told(ctx, { unit, graph }, { title, description });
            return {
              revised,
              ...(revised && { metric_id: unit.id }),
              ...(unit.domain && { domain: unit.domain }),
              ...(description && { description }),
              head,
              reading,
              ...(before && { revision_diff: against(before) }),
              ...(official && { parent_diff: against(official) }),
            };
          },
          store: (base, wording) => {
            const id = revised ? unit.id : this.units.newPersonalId(ctx.units, metric_id);
            this.units.registerUnit(principal.userId, { ...base.unit, ...wording, id }, ctx.units);
            const { version, status, domain, primary_measure, params } = base.unit;
            const { reading, against } = told(ctx, { unit, graph }, wording);
            return {
              value: () => ({
                ok: true,
                metric_id: id,
                version,
                status,
                title: wording.title,
                domain,
                primary_measure,
                params,
                columns,
                reading,
                ...(official && { diff: compactDiff(against(official)) }),
              }),
              audit: {
                unit_id: id,
                unit_version: version,
                publication_version: ctx.pkg.manifest.vintage,
              },
            };
          },
        });
      },
    };
  }

  private digestIn = (ctx: RequestContext, unit: AnalysisUnit) =>
    logicDigest(unit, ctx.registry, ctx.pkg.catalog);
  /**
   * The metrics a write builds on: the version each reference means, computing what it did, and
   * still in use. A reference without a version means the latest.
   */
  private builtOn(
    principal: Principal,
    ctx: RequestContext,
    refs: readonly { unit_id: string; version?: string }[],
  ): Guard {
    const state = (at: RequestContext) =>
      refs.map(({ unit_id, version }) => {
        const unit = at.registry.resolve(unit_id, version);
        if (!unit || at.archivedPersonal.has(unit_id)) return null;
        const logic_digest = readable(at, unit) && this.digestIn(at, unit);
        return { unit_id, version: unit.version, ...(logic_digest && { logic_digest }) };
      });
    return {
      planned: state(ctx),
      now: () => state(this.contexts.on(principal, ctx.pkg, ctx.pkg)),
    };
  }

  defineMetric(principal: Principal, raw: unknown, envelope: ExecutionEnvelope = {}) {
    return this.commit(principal, envelope, this.definition(principal, raw));
  }

  /**
   * The official version of a personal metric. It computes what its author wrote, to the step:
   * certifying pins its calls, names it and records what it was certified on. A `preview` is for
   * reading only: the id it goes by is a stand-in, so it may well be taken.
   */
  certification(
    principal: Principal,
    raw: unknown,
    { preview = false } = {},
  ): WriteRequest<CertifiedResult> {
    return {
      entry: {
        action: "certify",
        unit_id: requestedId(raw, "id"),
        unit_version: requestedId(raw, "version"),
      },
      plan: async (envelope) => {
        certifiersOnly(principal);
        const { checks, metric_id, version_to_certify, ...as } = certifyInput.parse(raw);
        const ctx = await this.contexts.live(principal);
        const publicationTarget = ctx.pkg.publication_dir;
        const { catalog, manifest } = ctx.pkg;
        const subject = requireMetric(ctx, metric_id, version_to_certify);
        if (subject.space !== "personal") throw kernelErrors.validation("请指定个人草稿或派生指标");
        const { id: requested, version, domain, title, description = subject.description } = as;
        const id = preview ? unusedPreviewId(ctx, subject.id) : requested;
        const sealed = certify(
          { ...subject, description: description?.trim() || undefined },
          {
            id,
            version,
            title,
            domain,
            validation: {
              catalog,
              policy: ctx.policy,
              registry: ctx.registry,
              viewer: ctx.analysisFor(WHOLE_GRANT),
              manifest,
            },
          },
        );
        if (!sealed.ok) throw new KernelError(sealed.diagnostics);
        const official = admitMetric(ctx, sealed.unit);
        if (!preview) this.units.requireFree(official.unit, ctx.units);
        const { orgScope: org_scope } = principal;
        const { evidence, governance: evidence_governance } = await this.gate.run(
          envelope,
          (signal) =>
            gatherEvidence(
              {
                ctx,
                ...official,
                org_scope,
                instance: this.instance,
                signal,
                onDataRead: (sources) => this.audit.recordAccessedSources(envelope, sources),
              },
              checks,
            ),
        );
        const origin = parentOf(ctx, official.unit);
        const parent = origin && admitMetric(ctx, origin);
        const { unit, wording } = split(official.unit);
        return planWrite({
          kind: "metric.certify",
          effect: "mutate",
          base: {
            unit,
            logic_digest: this.digestIn(ctx, official.unit),
            publication_version: manifest.vintage,
            org_scope,
            evidence,
            evidence_governance,
          },
          guards: [
            { planned: publicationTarget, now: () => this.contexts.livePublicationTarget() },
            this.builtOn(principal, ctx, [
              { unit_id: subject.id, version: version_to_certify },
              ...(origin ? [{ unit_id: origin.id, version: origin.version }] : []),
              ...callsOf(official.unit),
            ]),
          ],
          wording,
          editable: ["title", "description"],
          settled: (base) => ({ ...base, evidence: base.evidence.map(settledEvidence) }),
          describe: (words) => {
            const { head, reading, against } = told(ctx, official, words);
            return {
              subject: refOf(subject),
              as: { id, version, ...words, ...(unit.domain && { domain: unit.domain }) },
              head,
              reading,
              ...(parent && { diff: against(parent) }),
              evidence,
            };
          },
          store: ({ unit, ...record }, words) => {
            const { publication_version } = record;
            this.units.registerCertified(
              principal.userId,
              { ...unit, ...words },
              ctx.units,
              record,
            );
            const { params } = unit;
            return {
              value: () => ({
                ok: true,
                unit_id: id,
                version,
                title: words.title,
                params,
                evidence,
              }),
              audit: { unit_id: id, unit_version: version, publication_version },
            };
          },
        });
      },
    };
  }

  /** Certifies what was asked for, or nothing when that is not what `expect_digest` was taken of. */
  certifyMetric(
    principal: Principal,
    raw: unknown,
    envelope: ExecutionEnvelope = {},
    expect_digest?: string,
  ) {
    return this.commit(principal, envelope, this.certification(principal, raw), expect_digest);
  }

  /**
   * What `certifyMetric` would put on record for the same request, down to the figure it computes
   * itself. Its digest holds `certifyMetric` to it, unless it is a `preview` under a stand-in id.
   * Stores nothing; what the kernel refuses throws with its diagnostics.
   */
  async planCertification(
    principal: Principal,
    raw: unknown,
    envelope: ExecutionEnvelope = {},
    options: { preview?: boolean } = {},
  ): Promise<WriteChange> {
    const request = this.certification(principal, raw, options);
    return this.audit.audited(
      principal,
      envelope,
      { ...request.entry, action: "certification_plan" },
      async () => ({ value: (await request.plan(envelope)).change }),
    );
  }

  /** What stands behind an official version, for administrators with live data access covering it. */
  async getCertificationRecord(
    principal: Principal,
    unitId: string,
    version: string,
    envelope: ExecutionEnvelope = {},
  ): Promise<CertificationSource> {
    return this.audit.audited<CertificationSource>(
      principal,
      envelope,
      { action: "certification_record", unit_id: unitId, unit_version: version },
      async () => {
        if (principal.role !== "admin") throw kernelErrors.forbidden("只有管理员可以查看认证记录");
        const ctx = await this.contexts.live(principal);
        if (ctx.units.some((u) => u.id === unitId && u.version === version))
          return { value: { source: "package" } };
        if (!this.units.isCertified(unitId, version))
          throw kernelErrors.notFound("这个官方指标版本不存在");
        const stored = this.units.certificationOf(unitId, version);
        if (!stored) return { value: { source: "certified" } };
        const { record, governance } = stored;
        if (!orgScopeWithin(record.org_scope, principal.orgScope))
          throw kernelErrors.forbidden("认证记录包含授权范围以外的组织，无法查看");
        if (!governance || governance.length !== record.evidence.length)
          throw kernelErrors.forbidden("当前账号的数据权限或治理政策无法查看该认证记录");
        const readCtx = await this.contexts.forVintage(
          principal,
          record.publication_version,
          ctx.pkg,
          { fallbackToCurrent: true },
        );
        const unit = readCtx.registry.resolve(unitId, version);
        if (!unit) throw kernelErrors.forbidden("当前账号的数据权限或治理政策无法查看该认证记录");
        try {
          if (this.digestIn(readCtx, unit) !== record.logic_digest)
            throw kernelErrors.forbidden("当前账号的数据权限或治理政策无法查看该认证记录");
          admitMetric(readCtx, unit);
        } catch (error) {
          if (error instanceof KernelError)
            throw kernelErrors.forbidden(
              "当前账号的数据权限或治理政策无法查看该认证记录",
              error.diagnostics,
            );
          throw error;
        }
        const viewer = readCtx.analysisFor(WHOLE_GRANT);
        const accessed = new Set<string>(sourcesOf(readCtx, unit));
        for (let i = 0; i < record.evidence.length; i++) {
          const item = record.evidence[i]!;
          const recordedGov = governance[i]!;
          if (!orgScopeWithin(item.figure.org_scope, principal.orgScope))
            throw kernelErrors.forbidden("认证记录包含授权范围以外的组织，无法查看");
          if (
            !analysisAccessSubsumes(
              viewer,
              { org_clauses: viewer.org_clauses, accessed_sources: recordedGov.accessed_sources },
              readCtx.pkg.catalog,
            )
          ) {
            throw kernelErrors.forbidden("当前账号的数据权限或治理政策无法查看该认证记录");
          }
          const check = typeCheckAnalysis({
            unit,
            catalog: readCtx.pkg.catalog,
            policy: readCtx.policy,
            registry: readCtx.registry,
            viewer,
            clock: item.figure.clock,
            manifest: readCtx.pkg.manifest,
            params: item.figure.params,
            group_by: item.figure.group_by,
            require_aggregated: true,
          });
          if (!check.ok)
            throw kernelErrors.forbidden(
              "当前账号的数据权限或治理政策无法查看该认证记录",
              check.diagnostics,
            );
          if (!suppressionSubsumes(check.checked.suppression, recordedGov.suppression))
            throw kernelErrors.forbidden("当前账号的数据权限或治理政策无法查看该认证记录");
          const visibleCols = new Set(check.checked.output_columns.map((c) => c.key));
          if (
            !visibleCols.has(item.figure.column) ||
            Object.keys(item.figure.row_where ?? {}).some((key) => !visibleCols.has(key))
          ) {
            throw kernelErrors.forbidden("当前账号的数据权限或治理政策无法查看该认证记录");
          }
          for (const sourceId of Object.keys(recordedGov.accessed_sources)) accessed.add(sourceId);
          for (const sourceId of Object.keys(check.checked.accessed_sources))
            accessed.add(sourceId);
        }
        return {
          value: { source: "certified", record },
          audit: {
            publication_version: record.publication_version,
            accessed_sources: [...accessed].sort(),
          },
        };
      },
    );
  }

  async archivePersonalMetric(p: Principal, id: string, envelope: ExecutionEnvelope = {}) {
    return this.audit.audited(p, envelope, { action: "metric_archive", unit_id: id }, async () => {
      if (!this.units.archivePersonal(p.userId, id))
        throw kernelErrors.notFound("个人指标不存在或已归档");
      return { value: { id } };
    });
  }

  /**
   * A metric as its definition alone tells it. Where it came from is one thing and what it calls
   * when it runs another, so neither shows up as the other.
   */
  async inspectMetric(
    principal: Principal,
    unitId: string,
    version?: string,
  ): Promise<MetricInspection> {
    const ctx = await this.contexts.live(principal);
    const unit = requireMetric(ctx, unitId, version);
    const isThis = (r: { unit_id: string; version?: string }) =>
      r.unit_id === unitId && ctx.registry.resolve(r.unit_id, r.version)?.version === unit.version;
    const callers = [...ctx.registry.listCertified(), ...ctx.registry.listSpace("personal")].filter(
      (u) => !ctx.archivedPersonal.has(u.id) && callsOf(u).some(isThis) && readable(ctx, u),
    );
    const views = ctx.pkg.views
      .filter((v) => v.metrics.some(isThis) && visibleView(ctx, v))
      .map(viewSummary);
    const boards = new Map<string, MetricInspection["boards"][number]>();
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
    const parent = parentOf(ctx, unit);
    const { graph } = admitMetric(ctx, unit);
    const fixed = graph.output_columns
      .filter(
        (c) =>
          c.role === "dimension" &&
          (graph.fixed_dimensions.has(c.key) || graph.required_dimensions.has(c.key)),
      )
      .map(({ key, title, scalar }) => ({ key, title, scalar }));
    return {
      metric: { ...workspaceUnit(unit), status: unit.status, space: unit.space },
      reading: buildDefinition(graph),
      dimensions: analysisControls(
        [graph],
        visibleSources(ctx),
        graph.output_columns,
        ctx.pkg.catalog.hierarchies,
      ).dimensions,
      ...(fixed.length && { fixed_dimensions: fixed }),
      recipe: authoredRecipe(ctx, unit),
      ...(parent && { derived_from: refOf(parent), diff: diffOf(ctx, parent, unit) }),
      sources: sourcesOf(ctx, unit),
      calls: callsOf(unit).flatMap((ref) => {
        const callee = ctx.registry.resolve(ref.unit_id, ref.version);
        if (!callee || !readable(ctx, callee)) return [];
        return [{ ...ref, title: callee.title, sources: sourcesOf(ctx, callee) }];
      }),
      downstream: callers.map(workspaceUnit),
      official_views: views,
      boards: [...boards.values()],
    };
  }
}
