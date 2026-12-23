import type { DuckDBInstance } from "@duckdb/node-api";
import {
  type AnalysisUnit,
  type ClockSpec,
  compileHybridUnit,
  crystallize as crystallizeUnit,
  diagnostic,
  diffUnits,
  type KernelDiagnostic,
  KernelError,
  narrateGraph,
  type RegressionAssertion,
  summarizeDiff,
  unwrapJsonInput,
  verifyAssertions,
} from "@pa/kernel";
import type { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import type { CertifiedUnitView } from "../protocol/workspace.ts";
import { type Audited, type AuditService, rejected } from "./audit_service.ts";
import {
  checkMetric,
  readable,
  rejectArchivedMetric,
  requireMetric,
  visibleCertified,
  visiblePersonal,
  workspaceUnit,
} from "./discovery.ts";
import { kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope, ExecutionGate } from "./execution.ts";
import { type CrystallizeResult, certifyInput, crystallizeInput } from "./inputs.ts";
import { compileMetric, type DefinitionResult } from "./metric_definition.ts";
import { resolveFixedClock } from "./query.ts";
import type { RequestContext, RequestContexts } from "./request_context.ts";
import type { KernelStore } from "./store.ts";
import type { UnitRepository } from "./unit_repository.ts";
import { sampleParams, WHOLE_GRANT } from "./viewer_adapter.ts";
import { viewSummary, visibleView } from "./views.ts";

function certifiersOnly(principal: Principal): void {
  if (principal.role !== "admin")
    throw kernelErrors.forbidden("只有管理员可以将分析认证为官方口径");
}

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

/** The life of a metric: defined as a personal draft, certified on evidence, inspected, archived. */
export class MetricService {
  private readonly store: KernelStore;
  private readonly units: UnitRepository;
  private readonly contexts: RequestContexts;
  private readonly audit: AuditService;
  private readonly instance: DuckDBInstance;
  private readonly gate: ExecutionGate;
  constructor(
    store: KernelStore,
    units: UnitRepository,
    contexts: RequestContexts,
    audit: AuditService,
    instance: DuckDBInstance,
    gate: ExecutionGate,
  ) {
    this.store = store;
    this.units = units;
    this.contexts = contexts;
    this.audit = audit;
    this.instance = instance;
    this.gate = gate;
  }

  /** Certified units the caller can see, with their sources, callees and regression coverage. */
  async listCertifiedUnits(principal: Principal): Promise<CertifiedUnitView[]> {
    return visibleCertified(await this.contexts.live(principal)).map((u) => ({
      ...workspaceUnit(u),
      sources: [...new Set(u.nodes.flatMap((n) => ("source" in n ? [n.source] : [])))],
      calls: u.nodes.flatMap((n) =>
        n.op === "call" ? [{ unit_id: n.unit_id, ...(n.version && { version: n.version }) }] : [],
      ),
      assertion_count: u.assertions?.length ?? 0,
    }));
  }

  async listPersonalMetrics(principal: Principal) {
    return visiblePersonal(await this.contexts.live(principal)).map((u) => ({
      ...workspaceUnit(u),
      status: u.status,
      lineage: u.lineage,
    }));
  }

  async defineMetric(principal: Principal, raw: unknown, envelope: ExecutionEnvelope = {}) {
    return this.audit.audited<DefinitionResult | { ok: false; diagnostics: KernelDiagnostic[] }>(
      principal,
      envelope,
      { action: "define_metric" },
      async () => {
        const ctx = await this.contexts.live(principal);
        try {
          const { unit, result } = compileMetric(ctx, raw, (hint) =>
            this.units.personalIdentity(principal.userId, ctx.units, hint),
          );
          this.units.registerUnit(principal.userId, unit, ctx.units);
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

  /** What `defineMetric` would register for the same definition; registers nothing. */
  async previewMetric(principal: Principal, raw: unknown) {
    const ctx = await this.contexts.live(principal);
    const compiled = compileMetric(ctx, raw, (hint) =>
      this.units.personalIdentity(principal.userId, ctx.units, hint),
    );
    return { ...compiled, revised: ctx.registry.resolve(compiled.unit.id) !== undefined };
  }

  /** Promotes one of the admin's personal metrics to an official version. */
  async certifyMetric(principal: Principal, raw: unknown, envelope: ExecutionEnvelope = {}) {
    const entry = { action: "crystallize" };
    return this.audit.audited<CrystallizeResult>(principal, envelope, entry, async () => {
      const { ctx, unit, input } = await this.certifiable(principal, raw);
      const { metric_id: _, version_to_certify: __, validation_clock, ...certification } = input;
      return this.seal(
        principal,
        ctx,
        { ...certification, query: unit, validation_clock: validation_clock ?? "latest" },
        envelope,
      );
    });
  }

  /** The personal metric a certification request names, for an admin who may certify it. */
  async certifiable(principal: Principal, raw: unknown) {
    certifiersOnly(principal);
    const input = certifyInput.parse(raw);
    const ctx = await this.contexts.live(principal);
    const unit = requireMetric(ctx, input.metric_id, input.version_to_certify);
    if (unit.space !== "personal") throw kernelErrors.validation("请指定个人草稿或派生指标");
    return { ctx, unit, input };
  }

  /** Promotes the metric of one of the admin's runs, or a submitted definition, the same way. */
  async crystallize(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<CrystallizeResult> {
    const entry = { action: "crystallize" };
    return this.audit.audited<CrystallizeResult>(principal, envelope, entry, async () => {
      certifiersOnly(principal);
      return this.seal(principal, await this.contexts.live(principal), rawInput, envelope);
    });
  }

  /** Registers an official version once every one of its assertions holds on the live publication. */
  private async seal(
    principal: Principal,
    ctx: RequestContext,
    rawInput: unknown,
    envelope: ExecutionEnvelope,
  ): Promise<Audited<CrystallizeResult>> {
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
            `标识「${input.id}」已经有版本 ${input.version}`,
            "官方版本发布后不能改动，请换一个更大的版本号",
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
        viewer: ctx.analysisFor(WHOLE_GRANT),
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
        viewer: ctx.analysisFor(WHOLE_GRANT),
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
            `校验用例「${o.id}」没有对上：期望 ${o.expected}，${o.detail ?? `实际${o.actual === undefined ? "没有对应的行" : ` ${String(o.actual)}`}`}`,
            "核对计算方法或期望值后再试",
          ),
        ),
        audit,
      );
      return { ...result, value: { ...result.value, assertion_outcomes: verified.outcomes } };
    }
    this.units.registerUnit(principal.userId, unit, ctx.units);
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
  }

  async archivePersonalMetric(p: Principal, id: string, envelope: ExecutionEnvelope = {}) {
    return this.audit.audited(p, envelope, { action: "metric_archive", unit_id: id }, async () => {
      if (!this.units.archivePersonal(p.userId, id))
        throw kernelErrors.notFound("个人指标不存在或已归档");
      return { value: { id } };
    });
  }

  /** A metric with its caliber, lineage in both directions and the views and boards showing it. */
  async inspectMetric(principal: Principal, unitId: string, version?: string) {
    const ctx = await this.contexts.live(principal);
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
    ].filter((u) => !ctx.archivedPersonal.has(u.id) && refs(u).some(refers) && readable(ctx, u));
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
      // Their wording quotes figures of whole organizations, which no scope filters.
      assertions:
        principal.orgScope.kind === "all" ? (unit.assertions?.map((a) => a.description) ?? []) : [],
      changes:
        parent && readable(ctx, parent)
          ? summarizeDiff(diffUnits(parent, unit, ctx.registry, ctx.pkg.catalog)).changes.map(
              (c) => c.description,
            )
          : [],
      metric: workspaceUnit(unit),
      caliber: narrateGraph(check.checked).caliber,
      sources: [...new Set(check.checked.nodes.flatMap((n) => (n.scan ? [n.scan.source.id] : [])))],
      upstream: refs(unit).flatMap((ref) => {
        const target = ctx.registry.resolve(ref.unit_id, ref.version);
        if (!target || !readable(ctx, target)) return [];
        return [{ ...ref, title: target.title, sources: sourcesOf(ctx, target) }];
      }),
      downstream: affected.map(workspaceUnit),
      official_views: views,
      /** `official_views`: the official views among the above whose saved copies put the metric on the board. */
      boards: [...boards.values()],
    };
  }
}
