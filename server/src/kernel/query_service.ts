import { createHash, randomUUID } from "node:crypto";
import type { DuckDBInstance } from "@duckdb/node-api";
import {
  alignComparison,
  type BaselineComparison,
  type CheckedGraph,
  type ClockSpec,
  type ComposedView,
  type CrystalBoxPayload,
  CrystalBoxPayloadSchema,
  CSV_MIME_TYPE,
  type CsvExportResult,
  type DiffSummary,
  diagnostic,
  type ExecutionMeta,
  executeUnit,
  formatHybridUnit,
  KernelError,
  type KernelRow,
  OrgScopeSchema,
  type OutputColumn,
  parseUnit,
  pinUnitCalls,
  type QueryComparison,
  resultTooLarge,
  safeSliceDimensions,
  typeCheck,
  unwrapJsonInput,
  type ViewSpec,
} from "@pa/kernel";
import {
  type CardHostContext,
  canonical,
  cardContext,
  cardSourceIds,
  MAX_DIMENSION_CANDIDATES,
  type OrgScope,
  type Scalar,
} from "@pa/kernel/protocol";
import { activeOrgFilters, narrowPrincipal, type Principal } from "../platform/principal.ts";
import type { ArtifactDrift } from "../protocol/artifacts.ts";
import { type Audited, type AuditService, rejected, requestedId } from "./audit_service.ts";
import type { CardAccess } from "./card_access.ts";
import { crystalCsv, csvFilename } from "./card_actions.ts";
import {
  readable,
  requireMetric,
  visibleCertified,
  visiblePersonal,
  visibleSources,
} from "./discovery.ts";
import { canDrilldown } from "./drilldown.ts";
import { kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope, ExecutionGate } from "./execution.ts";
import {
  type ArtifactRunResult,
  type CardResult,
  cardDimensionValuesInput,
  dimensionValuesInput,
  queryInput,
  rerunCardInput,
  runIdInput,
  type UpgradeTarget,
} from "./inputs.ts";
import type { PublicationManager } from "./publication_manager.ts";
import {
  baselineView,
  comparePeriod,
  comparePinnedToLatest,
  evaluateQuery,
  type QueryOptions,
  type QueryResult,
  type QueryRuntime,
  replayedComparison,
  viewDerivedDiff,
} from "./query.ts";
import { type KernelArtifactRecord, savedOrgFilters } from "./records.ts";
import type { RequestContext, RequestContexts } from "./request_context.ts";
import type { KernelStore } from "./store.ts";
import type { ViewService } from "./view_service.ts";
import { policyForViewer } from "./viewer_adapter.ts";
import {
  executionDigest,
  isSyntheticViewId,
  prepareView,
  viewSummary,
  visibleView,
} from "./views.ts";

/** Part of every run's identity: raise it when `CrystalBoxPayload` changes what a run stores. */
const PAYLOAD_FORMAT_VERSION = 2;

function paramsFrom(raw: unknown): Record<string, unknown> | undefined {
  if (raw === undefined) return undefined;
  const value = unwrapJsonInput(raw, "params");
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new KernelError([
      diagnostic(
        "PARAM_INVALID",
        "",
        "params 必须是以参数名为键的对象",
        '写作 {"promo_year": 2025}',
      ),
    ]);
  return value as Record<string, unknown>;
}

function outputSensitivity(checked: CheckedGraph): string[] {
  const rel = checked.output.type;
  return [
    ...new Set([...rel.sensitivity, ...Object.values(rel.columns).flatMap((c) => c.sensitivity)]),
  ].sort();
}

const candidates = (values: readonly Scalar[]): Audited<Scalar[]> => {
  const value = values.slice(0, MAX_DIMENSION_CANDIDATES);
  return { value, audit: { row_count: value.length } };
};

type CardAudit = Audited<CardResult>["audit"];
type ArtifactComparison = Awaited<ReturnType<typeof comparePinnedToLatest>> & {
  /** How the pins lag at the time of the comparison. */
  drift: ArtifactDrift;
};

interface ArtifactRunOptions {
  org_override?: OrgScope;
  compare_to?: "yoy" | "mom";
}

interface QueryLimits {
  runTtlMs: number;
  maxResultRows: number;
}

export class QueryExecutionService {
  private readonly store: KernelStore;
  private readonly contexts: RequestContexts;
  private readonly cards: CardAccess;
  private readonly publications: PublicationManager;
  private readonly audit: AuditService;
  private readonly views: ViewService;
  private readonly instance: DuckDBInstance;
  private readonly gate: ExecutionGate;
  private readonly now: () => Date;
  private readonly limits: QueryLimits;
  constructor(
    store: KernelStore,
    contexts: RequestContexts,
    cards: CardAccess,
    publications: PublicationManager,
    audit: AuditService,
    views: ViewService,
    instance: DuckDBInstance,
    gate: ExecutionGate,
    now: () => Date,
    limits: QueryLimits,
  ) {
    this.store = store;
    this.contexts = contexts;
    this.cards = cards;
    this.publications = publications;
    this.audit = audit;
    this.views = views;
    this.instance = instance;
    this.gate = gate;
    this.now = now;
    this.limits = limits;
  }

  async runAlgebraicQuery(
    principal: Principal,
    raw: unknown,
    options?: QueryOptions,
    envelope: ExecutionEnvelope = {},
  ): Promise<QueryResult> {
    return this.audit.audited(principal, envelope, { action: "query" }, () =>
      this.evaluate(principal, raw, options, envelope),
    );
  }

  /** One query end to end; the caller's audit boundary records what it returns. */
  private async evaluate(
    principal: Principal,
    raw: unknown,
    options: QueryOptions | undefined,
    envelope: ExecutionEnvelope,
  ): Promise<Audited<QueryResult>> {
    const input = queryInput.parse(unwrapJsonInput(raw, "input"));
    const { from, present: _, ...overrides } = input;
    const { hostContext, ...queryOptions } = options ?? {};
    const ctx = await this.contexts.live(principal);
    const described = (payload: CrystalBoxPayload) =>
      hostContext ? { context: this.hostContext(principal, ctx, payload) } : {};
    const preset = from ? ctx.pkg.views.find((v) => v.id === from) : undefined;
    if (preset && !visibleView(ctx, preset)) throw kernelErrors.notFound("视图不存在或不可见");
    const saved = from && !preset ? this.store.findArtifact(principal, from) : undefined;
    if (saved?.archived_at) throw kernelErrors.notFound("视图不存在或不可见");
    const prior = from && !preset && !saved ? this.store.findRun(principal, from) : undefined;
    if (from && !preset && !saved && !prior) {
      const metric = ctx.registry.resolve(from);
      if (metric && readable(ctx, metric))
        return rejected([
          diagnostic(
            "PARAM_INVALID",
            "",
            `「${from}」是指标标识而非视图，请改用 metrics: ["${from}"]`,
            "请用 metrics 指定指标",
          ),
        ]);
      throw kernelErrors.notFound(
        `找不到视图或运行记录「${from}」，请用 catalog 核对可见视图与指标`,
      );
    }
    if (prior && !queryOptions.rerun) {
      const { payload } = await this.cards.resolveCard(principal, prior.id, ctx);
      if (Object.values({ ...overrides, ...queryOptions }).every((v) => v === undefined))
        return {
          value: { ok: true, payload, comparison: payload.comparison, ...described(payload) },
          audit: { run_id: payload.run_id },
        };
    }
    const official = preset ? { ...viewSummary(preset), space: "official" as const } : undefined;
    const resolve = async (p: Principal, latest: boolean) => {
      if (saved) return this.resolveSaved(p, saved, latest);
      if (prior) {
        const allowHistorical = !!queryOptions.rerun && !latest;
        return {
          ctx: await this.cards.contextOf(p, prior, ctx.pkg, { allowHistorical }),
          view: prior.view_spec,
        };
      }
      return { ctx: p === principal ? ctx : this.contexts.on(p, ctx.pkg, ctx.pkg), view: official };
    };
    const { runtime, auditOf, refused } = this.runtime(
      envelope,
      resolve,
      savedOrgFilters(prior?.governance),
    );
    try {
      const result = await evaluateQuery(runtime, principal, input, !!saved, queryOptions);
      if (!result.ok) return rejected(result.diagnostics, refused());
      const payload = this.compared(result.payload, result.comparison);
      return {
        value: { ok: true, payload, comparison: result.comparison, ...described(payload) },
        audit: { ...auditOf(result.payload.run_id), run_id: payload.run_id },
      };
    } catch (error) {
      if (error instanceof KernelError) return rejected(error.diagnostics, refused());
      throw error;
    }
  }

  private hostContext(
    principal: Principal,
    ctx: RequestContext,
    payload: CrystalBoxPayload,
  ): CardHostContext {
    const sources = visibleSources(ctx);
    return {
      ...cardContext(payload, sources),
      org_directory: ctx.pkg.orgDirectory.visibleDirectory(
        principal,
        new Set(sources.map((s) => s.id)),
      ),
      available_metrics: [...visibleCertified(ctx), ...visiblePersonal(ctx)].map(
        ({ id, title }) => ({ id, title }),
      ),
    };
  }

  private async resolveSaved(p: Principal, saved: KernelArtifactRecord, latest: boolean) {
    const { runCtx, composed, diagnostics } = await this.views.resolveArtifact(p, {
      artifact_id: saved.id,
      pin_mode: latest ? "latest" : "pinned",
    });
    if (!composed) throw new KernelError(diagnostics);
    return { ctx: runCtx, view: composed.view_spec };
  }

  /** A query runtime that keeps what each run it executes adds to the action's audit entry. */
  private runtime(
    envelope: ExecutionEnvelope,
    resolve: QueryRuntime["resolve"],
    inherited: QueryRuntime["inherited"] = [],
    maxDeltas?: number,
  ) {
    const audits = new Map<string, CardAudit>();
    let refused: CardAudit;
    const runtime: QueryRuntime = {
      diffRuns: (...args) => this.views.diffRuns(...args),
      orgDirectory: (p) => this.publications.getOrgDirectory(p),
      inherited,
      resolve,
      maxDeltas,
      execute: async (p, ctx, composed, diff) => {
        const { value, audit } = await this.executeCard(p, ctx, composed, diff, envelope);
        if (value.ok) audits.set(value.payload.run_id, audit);
        else refused = audit;
        return value;
      },
      reference: async (p, cardId) => {
        const { run_id } = this.store.getRun(p, cardId);
        const payload = await this.cards.getCrystalPayload(p, run_id);
        this.store.leaseRunById(p.userId, run_id, this.leaseEnd());
        return payload;
      },
    };
    return { runtime, auditOf: (runId: string) => audits.get(runId), refused: () => refused };
  }

  private leaseEnd(): string {
    return new Date(this.now().getTime() + this.limits.runTtlMs).toISOString();
  }

  /** The card of a run: the run itself, or the recorded comparison of it against its reference. */
  private compared(payload: CrystalBoxPayload, comparison?: QueryComparison): CrystalBoxPayload {
    if (!comparison) return payload;
    return {
      ...payload,
      run_id: this.store.recordComparison(payload.run_id, comparison),
      comparison,
    };
  }

  /**
   * Identity of a run as a value: equal keys promise equal payloads, so the key covers everything a
   * payload is computed from. The id of a view nobody named is random and stays out.
   */
  private contentKey(
    principal: Principal,
    ctx: RequestContext,
    view: ViewSpec,
    checked: CheckedGraph,
    logicDigest: string,
  ): string {
    return createHash("sha256")
      .update(
        canonical([
          PAYLOAD_FORMAT_VERSION,
          logicDigest,
          this.publications.identityOf(ctx.pkg),
          ctx.policy,
          ctx.historical,
          ctx.viewer,
          activeOrgFilters(principal),
          ctx.artifactId ?? null,
          checked.params,
          checked.suppression,
          { ...view, id: isSyntheticViewId(view.id) ? null : view.id },
        ]),
      )
      .digest("hex");
  }

  /**
   * Runs a composed view as an immutable run of the caller. An equal run the caller already holds
   * is returned as is, without touching DuckDB. A view of one whole metric is described by that
   * metric: its identity, recipe and parameters under their own names.
   */
  private async executeCard(
    principal: Principal,
    ctx: RequestContext,
    composed: ComposedView,
    diff: DiffSummary | undefined,
    envelope: ExecutionEnvelope,
  ): Promise<Audited<CardResult>> {
    const { catalog, manifest } = ctx.pkg;
    const { unit, view_spec } = composed;
    const clock = view_spec.clock ?? { kind: "latest" };
    const metric = composed.metric?.unit;
    // The recipe shows the versions a floating `call` resolved to when this run executed.
    const shown = !metric
      ? unit
      : metric.status === "certified"
        ? metric
        : pinUnitCalls(metric, ctx.registry);
    const unitAudit = {
      unit_id: shown.id,
      unit_version: shown.version,
      publication_version: manifest.vintage,
    };
    const frame = {
      unit,
      catalog,
      policy: ctx.policy,
      registry: ctx.registry,
      viewer: ctx.analysis,
      clock,
      manifest,
      params: composed.params,
      require_aggregated: true,
    };
    const check = typeCheck(frame);
    if (!check.ok) return rejected(check.diagnostics, unitAudit);
    const { checked } = check;
    const served = (payload: CrystalBoxPayload): Audited<CardResult> => ({
      value: { ok: true, payload },
      audit: {
        ...unitAudit,
        run_id: payload.run_id,
        sensitivity_tags: outputSensitivity(checked),
        suppressed_cell_count: payload.meta.suppressed_cell_count,
        censored_count: payload.meta.censored_counts.reduce((n, c) => n + (c.count ?? 0), 0),
        row_count: payload.rows.length,
      },
    });
    const logic_digest = executionDigest(unit, ctx.registry, catalog, view_spec);
    const content_key = this.contentKey(principal, ctx, view_spec, checked, logic_digest);
    const max_rows = Math.min(envelope.maxRows ?? Infinity, this.limits.maxResultRows);
    if ((this.store.storedRowCount(principal.userId, content_key) ?? 0) > max_rows)
      return rejected([resultTooLarge(checked.output.node.id, max_rows)], unitAudit);
    const expires_at = this.leaseEnd();
    const held = this.store.leaseRun(principal.userId, content_key, expires_at);
    if (held) return served(held.payload);
    const run = await this.gate.run(envelope, async (signal) => {
      const executed = await executeUnit({
        ...frame,
        signal,
        instance: this.instance,
        metric_contexts: composed.metric_contexts,
        metric_formulas: composed.metric_formulas,
        diff_from_certified: composed.diff_from_certified,
        max_rows,
      });
      if (!executed.ok) return executed;
      const { result } = executed;
      return {
        ok: true as const,
        result,
        overall_row: await this.computeOverallRow(ctx, composed, clock, result, signal),
      };
    });
    if (!run.ok) return rejected(run.diagnostics, unitAudit);
    const { result, overall_row } = run;
    const runId = randomUUID();
    const canDrill =
      !ctx.historical && ctx.viewer.capabilities.pii_drilldown && canDrilldown(result.checked);
    const out = result.checked.output.type;
    const lineage = out.layer === "cohort" ? out.drill_source : undefined;
    const filters = activeOrgFilters(principal);
    const org_scope = filters.at(-1);
    const payload = CrystalBoxPayloadSchema.parse({
      run_id: runId,
      trust_badge: composed.trust_badge,
      view_spec,
      ...(shown.primary_measure && { primary_measure: shown.primary_measure }),
      unit_id: shown.id,
      unit_version: shown.version,
      title: view_spec.title,
      description: view_spec.description ?? shown.description,
      clock,
      ...(org_scope && { org_scope }),
      publication_version: manifest.vintage,
      effective_watermarks: result.meta.effective_watermarks,
      columns: result.columns,
      rows: result.rows,
      ...(overall_row && { overall_row }),
      meta: result.meta,
      narrative: result.narrative,
      ...(diff && { diff }),
      hybrid_unit: formatHybridUnit(shown, { include_assertions: false }),
      params: composed.metric?.params ?? result.checked.params,
      param_defs: shown.params,
      can_drilldown: canDrill,
      ...(canDrill && lineage && { drilldown_dimensions: Object.keys(lineage.output_to_group) }),
    } satisfies CrystalBoxPayload);
    const stored = this.store.insertRun({
      id: runId,
      content_key,
      user_id: principal.userId,
      view_spec,
      trust_badge: payload.trust_badge,
      unit,
      clock,
      params: result.checked.params,
      publication_version: manifest.vintage,
      payload,
      viewer: {
        ...ctx.viewer,
        capabilities: { ...ctx.viewer.capabilities, pii_drilldown: canDrill },
      },
      governance: {
        logic_digest,
        ...(ctx.artifactId && { artifact_id: ctx.artifactId }),
        suppression: result.checked.suppression,
        ...(filters[0] && { org_filter: filters[0] }),
        ...(filters.length > 1 && { org_filters: filters.slice(1) }),
      },
      expires_at,
    });
    // An equal run finished first while this one executed: both callers get that one value.
    const first = stored
      ? undefined
      : this.store.leaseRun(principal.userId, content_key, expires_at);
    return served(first?.payload ?? payload);
  }

  /**
   * Computes an exact DuckDB `group_by: []` benchmark row (true weighted rates, averages and
   * deduplicated totals). Under k-anonymity it is returned only when the grouped result showed
   * every cell (nothing suppressed, no `limit`) over public group keys, so the total cannot be
   * differenced against this result's own rows to recover a hidden cell. That is a heuristic gate,
   * not a proof: overlap between groups and differencing across separate queries are not checked.
   */
  private async computeOverallRow(
    ctx: RequestContext,
    composed: ComposedView,
    clock: ClockSpec,
    result: {
      columns: OutputColumn[];
      rows: KernelRow[];
      meta: ExecutionMeta;
      checked: CheckedGraph;
    },
    signal: AbortSignal,
  ): Promise<KernelRow | undefined> {
    const limited = composed.view_spec.limit !== undefined;
    if (result.rows.length < (limited ? 1 : 2) || result.meta.suppressed_cell_count > 0)
      return undefined;
    const out = result.checked.output.type;
    if (out.layer !== "cohort" || out.from_anonymous || (limited && out.k_anonymity > 1))
      return undefined;
    const singleClock =
      result.columns.every((c) => c.role !== "clock") || result.meta.clock_points.length <= 1;
    if (!singleClock) return undefined;
    const dims = result.columns.filter((c) => c.role === "dimension");
    if (dims.length === 0) return undefined;
    if (out.k_anonymity > 1 && !dims.every((d) => out.columns[d.key]?.public_group_key))
      return undefined;
    try {
      const overall = prepareView(
        ctx,
        { ...composed.view_spec, group_by: [], sort: undefined, limit: undefined },
        clock,
      );
      const rollup = await executeUnit({
        signal,
        instance: this.instance,
        unit: overall.unit,
        catalog: ctx.pkg.catalog,
        policy: ctx.policy,
        registry: ctx.registry,
        viewer: ctx.analysis,
        clock,
        manifest: ctx.pkg.manifest,
        params: overall.params,
        require_aggregated: true,
      });
      if (
        !rollup.ok ||
        rollup.result.rows.length !== 1 ||
        rollup.result.meta.suppressed_cell_count > 0
      )
        return undefined;
      return rollup.result.rows[0];
    } catch (error) {
      if (signal.aborted) throw error;
      return undefined;
    }
  }

  /**
   * Runs a derived run's certified parent under the same clock and the params the parent declares,
   * then aligns both cards. Both sides pass the live admissibility gates.
   */
  async compareBaseline(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<BaselineComparison> {
    return this.audit.audited(
      principal,
      envelope,
      { action: "compare_baseline", run_id: requestedId(rawInput, "run_id") },
      async () => {
        const { run_id } = runIdInput.parse(unwrapJsonInput(rawInput, "input"));
        const { run, principal: scoped, ctx, stale } = await this.cards.open(principal, run_id);
        if (run.trust_badge !== "derived")
          throw kernelErrors.validation("只有基于官方口径派生的结果可以对比官方基线");
        if (stale)
          throw kernelErrors.conflict("该派生结果基于历史数据版本，请重新运行后再对比官方基线");
        const { view } = baselineView(ctx, run.view_spec);
        const composed = prepareView(ctx, view, run.clock);
        const ref = view.metrics[0]!;
        const parent =
          view.metrics.length === 1 ? requireMetric(ctx, ref.unit_id, ref.version) : composed.unit;
        const executed = await this.executeCard(scoped, ctx, composed, undefined, envelope);
        if (!executed.value.ok)
          throw kernelErrors.diagnostics(
            "官方基线无法在当前权限与治理策略下运行",
            executed.value.diagnostics,
          );
        const baseline = executed.value.payload;
        return {
          value: {
            derived_run_id: run_id,
            baseline_run_id: baseline.run_id,
            parent: { id: parent.id, version: parent.version, title: parent.title },
            baseline,
            comparison: alignComparison(
              run.payload,
              baseline,
              {
                kind: "baseline",
                current_label: "当前派生",
                reference_label: `官方 v${parent.version}《${parent.title}》`,
              },
              { maxDeltas: Infinity },
            ),
          },
          audit: { ...executed.audit, run_id },
        };
      },
    );
  }

  /** Aggregate CSV of a card the caller may still view; suppressed cells export as the mark. */
  async exportCsv(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<CsvExportResult> {
    return this.audit.audited(
      principal,
      envelope,
      { action: "export_csv", run_id: requestedId(rawInput, "run_id") },
      async () => {
        const { run_id } = runIdInput.parse(unwrapJsonInput(rawInput, "input"));
        const { run, checked } = await this.cards.open(principal, run_id);
        const { payload } = run;
        return {
          value: {
            run_id,
            filename: csvFilename(payload.title, run_id),
            mime_type: CSV_MIME_TYPE,
            content: crystalCsv(payload),
            row_count: payload.rows.length,
          },
          audit: {
            unit_id: payload.unit_id,
            unit_version: payload.unit_version,
            publication_version: payload.publication_version,
            sensitivity_tags: outputSensitivity(checked),
            suppressed_cell_count: payload.meta.suppressed_cell_count,
            row_count: payload.rows.length,
          },
        };
      },
    );
  }

  /**
   * Replays an artifact with each pin resolved independently: by default every pin follows its own
   * saved mode, `pin_mode: "latest"` moves logic and vintage to latest, each override wins, and a
   * trial `clock` replaces the clock pin for this run only. `compare_to` shows the card against the
   * same view one period earlier; a reference period that cannot run leaves the card uncompared.
   */
  async runArtifactCard(
    principal: Principal,
    rawInput: unknown,
    options: ArtifactRunOptions = {},
    envelope: ExecutionEnvelope = {},
  ): Promise<ArtifactRunResult> {
    const entry = { action: "artifact_run", target_id: requestedId(rawInput, "artifact_id") };
    return this.audit.audited(principal, envelope, entry, () =>
      this.replayArtifact(principal, rawInput, options, envelope),
    );
  }

  /** `runArtifactCard` within an action that records what the replay adds under its own entry. */
  async replayArtifact(
    principal: Principal,
    rawInput: unknown,
    options: ArtifactRunOptions,
    envelope: ExecutionEnvelope,
  ): Promise<Audited<ArtifactRunResult>> {
    const override =
      options.org_override !== undefined ? OrgScopeSchema.parse(options.org_override) : undefined;
    const viewer = override?.kind === "scoped" ? narrowPrincipal(principal, override) : principal;
    const { runCtx, resolved_pins, composed, diagnostics } = await this.views.resolveArtifact(
      viewer,
      rawInput,
    );
    const card = composed
      ? await this.replayedCard(viewer, runCtx, composed, options.compare_to, envelope)
      : rejected(diagnostics);
    return { ...card, value: { ...card.value, resolved_pins } };
  }

  private async replayedCard(
    viewer: Principal,
    ctx: RequestContext,
    composed: ComposedView,
    compareTo: ArtifactRunOptions["compare_to"],
    envelope: ExecutionEnvelope,
  ): Promise<Audited<CardResult>> {
    const execute = (view: ComposedView, diff?: DiffSummary) =>
      this.executeCard(viewer, ctx, view, diff, envelope);
    const executed = await execute(composed, viewDerivedDiff(ctx, composed.view_spec));
    if (!executed.value.ok || !compareTo) return executed;
    try {
      const { comparison } = await comparePeriod(
        { execute: async (_p, _ctx, view, diff) => (await execute(view, diff)).value },
        viewer,
        ctx,
        executed.value.payload,
        compareTo,
      );
      const payload = this.compared(executed.value.payload, comparison);
      return {
        value: { ok: true, payload },
        audit: { ...executed.audit, run_id: payload.run_id },
      };
    } catch (error) {
      if (error instanceof KernelError) return executed;
      throw error;
    }
  }

  /** Runs a saved view on the pins `target` moves to latest; the saved pins stay as they are. */
  async runUpgraded(
    principal: Principal,
    artifact: KernelArtifactRecord,
    target: UpgradeTarget,
    envelope: ExecutionEnvelope,
  ) {
    const logic = target !== "vintage";
    const vintage = target !== "logic";
    const result = await this.runArtifactCard(
      principal,
      {
        artifact_id: artifact.id,
        ...(logic && { logic_override: "latest" }),
        ...(vintage && { vintage_override: "latest" }),
      },
      {},
      envelope,
    );
    if (!result.ok)
      throw kernelErrors.diagnostics(
        "升级后的卡片无法在当前权限与治理策略下运行，已保持原锁定",
        result.diagnostics,
      );
    const { payload, resolved_pins } = result;
    const card = await this.cards.open(principal, payload.run_id);
    return { artifact, logic, vintage, card, payload, resolved_pins };
  }

  /** Moves the caller's saved view to the latest logic, the latest data, or both, once it ran there. */
  async upgradeArtifact(
    principal: Principal,
    id: string,
    target: UpgradeTarget = "both",
    envelope: ExecutionEnvelope = {},
  ) {
    const entry = { action: "artifact_upgrade", target_id: id };
    return this.audit.audited(principal, envelope, entry, async () => {
      const artifact = this.views.requireOwnedArtifact(principal, id);
      const upgrade = await this.runUpgraded(principal, artifact, target, envelope);
      const { payload } = upgrade;
      return {
        value: this.views.upgradeArtifact(principal, upgrade),
        audit: {
          run_id: payload.run_id,
          unit_id: payload.unit_id,
          unit_version: payload.unit_version,
          publication_version: payload.publication_version,
        },
      };
    });
  }

  /**
   * A saved view under its own pins against latest logic and data at the clock the pinned run
   * resolved to, with every delta kept.
   */
  async compareArtifactDrift(
    principal: Principal,
    artifactId: string,
    envelope: ExecutionEnvelope = {},
  ): Promise<ArtifactComparison> {
    const entry = { action: "artifact_drift", target_id: artifactId };
    return this.audit.audited(principal, envelope, entry, () =>
      this.driftArtifact(principal, artifactId, envelope),
    );
  }

  /** `compareArtifactDrift` within an action that records it under its own entry. */
  async driftArtifact(
    principal: Principal,
    artifactId: string,
    envelope: ExecutionEnvelope,
  ): Promise<Audited<ArtifactComparison>> {
    const saved = this.store.getArtifact(principal, artifactId);
    const { runtime, auditOf } = this.runtime(
      envelope,
      (p, latest) => this.resolveSaved(p, saved, latest),
      [],
      Infinity,
    );
    try {
      const compared = await comparePinnedToLatest(runtime, principal);
      const { drift } = await this.views.getArtifact(principal, artifactId);
      return { value: { ...compared, drift }, audit: auditOf(compared.latest.run_id) };
    } catch (error) {
      if (error instanceof KernelError)
        throw kernelErrors.diagnostics(
          "卡片无法在当前权限与治理策略下完成锁定版本与最新版本的对比",
          error.diagnostics,
        );
      throw error;
    }
  }

  /**
   * Governed candidate values for a filterable dimension across `source_ids`.
   * Executes through the single `@pa/kernel` pipeline so RLS, `default_predicate`,
   * `safe_slice_dimensions` and k-anonymity suppression are never bypassed.
   */
  async listDimensionValues(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<Scalar[]> {
    const entry = { action: "list_dimension_values" };
    return this.audit.audited(principal, envelope, entry, async () => {
      const input = dimensionValuesInput.parse(unwrapJsonInput(rawInput, "input"));
      const scope = input.org_override?.kind === "scoped" ? input.org_override : undefined;
      const ctx = await this.contexts.live(narrowPrincipal(principal, scope));
      return candidates(await this.dimensionValues(ctx, input.source_ids, input.column, envelope));
    });
  }

  /** Candidate values of `column` for a card, under the organization scope the card ran in. */
  async listCardDimensionValues(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<Scalar[]> {
    const entry = {
      action: "list_dimension_values",
      run_id: requestedId(rawInput, "run_id"),
    };
    return this.audit.audited(principal, envelope, entry, async () => {
      const { run_id, column } = cardDimensionValuesInput.parse(unwrapJsonInput(rawInput, "input"));
      const { run, principal: scoped, live } = await this.cards.open(principal, run_id);
      const ctx = this.contexts.on(scoped, live.pkg, live.pkg);
      const sources = cardSourceIds(run.payload, visibleSources(ctx));
      return candidates(await this.dimensionValues(ctx, sources, column, envelope));
    });
  }

  /** Every governed value of `column` in `ctx`; the action that asks for them records it. */
  async dimensionValues(
    ctx: RequestContext,
    sourceIds: readonly string[],
    column: string,
    envelope: ExecutionEnvelope,
  ): Promise<Scalar[]> {
    const { catalog, manifest } = ctx.pkg;
    const visible = policyForViewer(catalog, ctx.policy, ctx.analysis);
    const granted = new Set(ctx.viewer.capabilities.sensitivities);
    const sources = [...new Set(sourceIds)]
      .map((id) => ({ id, spec: catalog.sources[id], vis: visible.sources[id] }))
      .filter((entry) => entry.spec?.role !== "entity_survival");
    if (!sources.length) return [];
    const budgeted = this.gate.budgeted(envelope);
    const counts = new Map<Scalar, number>();
    const ordered = new Set<string>();
    for (const { id, spec, vis } of sources) {
      if (!spec || !vis || !Object.hasOwn(catalog.sources, id)) continue;
      const col = spec.columns[column];
      const colPolicy = vis.columns[column];
      if (
        !col ||
        !colPolicy ||
        col.pii ||
        colPolicy.pii ||
        col.identity ||
        (col.scalar !== "string" && col.scalar !== "boolean") ||
        colPolicy.sensitivity.some((tag) => !granted.has(tag)) ||
        (vis.privacy_tier === "strict_anonymous" &&
          !safeSliceDimensions(spec, vis).includes(column))
      )
        continue;
      if (col.ordered_values?.length && vis.privacy_tier !== "strict_anonymous") {
        for (const value of col.ordered_values) ordered.add(value);
        continue;
      }
      const probe = spec;
      const time =
        probe.role === "entity_event" || probe.role === "process_event"
          ? ({ mode: "all_history" } as const)
          : ({ mode: "latest_on_or_before", point: { kind: "clock" } } as const);
      const unit = parseUnit(
        vis.privacy_tier === "strict_anonymous"
          ? {
              id: "dim_values_probe",
              title: "维度候选取值",
              version: "1",
              status: "draft",
              space: "personal",
              params: [],
              nodes: [
                {
                  id: "agg",
                  op: "survey_summarize",
                  source: probe.id,
                  time,
                  group_by: [column],
                  measures: { n: { op: "count", title: "计数" } },
                },
              ],
              output: "agg",
            }
          : {
              id: "dim_values_probe",
              title: "维度候选取值",
              version: "1",
              status: "draft",
              space: "personal",
              params: [],
              nodes: [
                { id: "base", op: "scan", source: probe.id, time },
                {
                  id: "agg",
                  op: "aggregate",
                  input: "base",
                  group_by: [column],
                  measures: { n: { op: "count", title: "计数" } },
                },
              ],
              output: "agg",
            },
      );
      const run = await this.gate.run(budgeted, (signal) =>
        executeUnit({
          signal,
          instance: this.instance,
          unit,
          catalog,
          policy: ctx.policy,
          registry: ctx.registry,
          viewer: ctx.analysis,
          clock: { kind: "latest" },
          manifest,
          require_aggregated: true,
        }),
      );
      if (!run.ok) continue;
      for (const entry of run.result.rows.flatMap((row) => {
        const cell = row[column];
        const count = row.n;
        if (
          !cell ||
          cell.suppressed ||
          !count ||
          count.suppressed ||
          (typeof cell.value !== "string" && typeof cell.value !== "boolean")
        )
          return [];
        return [{ value: cell.value, count: typeof count.value === "number" ? count.value : 0 }];
      }))
        counts.set(entry.value, (counts.get(entry.value) ?? 0) + entry.count);
    }
    return [
      ...ordered,
      ...[...counts]
        .filter(([v]) => typeof v !== "string" || !ordered.has(v))
        .map(([value, count]) => ({ value, count }))
        .toSorted(
          (a, b) => b.count - a.count || String(a.value).localeCompare(String(b.value), "zh-CN"),
        )
        .map((entry) => entry.value),
    ];
  }

  /**
   * Applies an edit to a card's view and runs the result. An edit that leaves `compare_to` out
   * keeps the card compared the way it was; `null` drops the comparison.
   */
  async rerunCard(
    principal: Principal,
    raw: unknown,
    options?: { org_override?: OrgScope; hostContext?: boolean },
    envelope: ExecutionEnvelope = {},
  ): Promise<QueryResult> {
    const entry = { action: "card_rerun", run_id: requestedId(raw, "run_id") };
    return this.audit.audited(principal, envelope, entry, async () => {
      const { run_id, params, org_override, group_by, filters, compare_to, ...edits } =
        rerunCardInput.parse(unwrapJsonInput(raw, "input"));
      const source = this.store.getRun(principal, run_id);
      return this.evaluate(
        principal,
        {
          ...edits,
          compare_to:
            compare_to === undefined
              ? replayedComparison(source.payload.comparison)
              : (compare_to ?? undefined),
          from: run_id,
          org_scope: options?.org_override ?? org_override,
          group_by: unwrapJsonInput(group_by, "group_by"),
          filters: unwrapJsonInput(filters, "filters"),
        },
        { params: paramsFrom(params), rerun: true, hostContext: options?.hostContext },
        envelope,
      );
    });
  }
}
