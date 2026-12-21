import { randomUUID } from "node:crypto";
import type { DuckDBInstance } from "@duckdb/node-api";
import {
  type AnalysisUnit,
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
  diffUnits,
  type ExecutionMeta,
  executeUnit,
  formatHybridUnit,
  KernelError,
  type KernelRow,
  OrgScopeSchema,
  type OutputColumn,
  parseUnit,
  pinUnitCalls,
  safeSliceDimensions,
  summarizeDiff,
  unfold,
  unwrapJsonInput,
} from "@pa/kernel";
import type { OrgScope, Scalar } from "@pa/kernel/protocol";
import { activeOrgFilters, narrowPrincipal, type Principal } from "../platform/principal.ts";
import { type Audited, type AuditService, rejected, runIdOf } from "./audit_service.ts";
import { crystalCsv, csvFilename } from "./card_actions.ts";
import { readable, requireMetric } from "./discovery.ts";
import { canDrilldown } from "./drilldown.ts";
import { kernelErrors } from "./errors.ts";
import { toolSignal } from "./execution_signal.ts";
import {
  type ArtifactRunResult,
  type CardResult,
  DEFAULT_MAX_RESULT_ROWS,
  DEFAULT_RUN_TTL_MS,
  dimensionValuesInput,
  rerunCardInput,
  runIdInput,
} from "./inputs.ts";
import type { PublicationManager } from "./publication_manager.ts";
import {
  baselineView,
  evaluateQuery,
  type QueryOptions,
  type QueryResult,
  queryInput,
  standalone,
  viewDerivedDiff,
} from "./query.ts";
import type { KernelStore, RunGovernanceSnapshot, RunMode } from "./store.ts";
import type { RequestContext, UnitRepository } from "./unit_repository.ts";
import {
  effectivePolicy,
  mergedUnits,
  personalId,
  savedOrgFilters,
  type ViewService,
} from "./view_service.ts";
import { policyForViewer, principalToViewer, withoutDrilldown } from "./viewer_adapter.ts";
import { executionDigest, prepareView, viewSummary, visibleView } from "./views.ts";

const MODE_BY_STATUS: Record<AnalysisUnit["status"], RunMode> = {
  certified: "certified",
  derived: "compose",
  draft: "compose",
};
function paramsFrom(raw: unknown): Record<string, unknown> {
  if (raw === undefined) return {};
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

export class QueryExecutionService {
  private readonly store: KernelStore;
  private readonly units: UnitRepository;
  private readonly publications: PublicationManager;
  private readonly audit: AuditService;
  private readonly views: ViewService;
  private readonly instance: DuckDBInstance;
  private readonly now: () => Date;
  private readonly runTtlMs: number;
  private readonly maxResultRows: number;
  constructor(
    store: KernelStore,
    units: UnitRepository,
    publications: PublicationManager,
    audit: AuditService,
    views: ViewService,
    instance: DuckDBInstance,
    now: () => Date,
    runTtlMs = DEFAULT_RUN_TTL_MS,
    maxResultRows = DEFAULT_MAX_RESULT_ROWS,
  ) {
    this.store = store;
    this.units = units;
    this.publications = publications;
    this.audit = audit;
    this.views = views;
    this.instance = instance;
    this.now = now;
    this.runTtlMs = runTtlMs;
    this.maxResultRows = maxResultRows;
  }
  getCrystalPayload(...args: Parameters<typeof this.views.getCrystalPayload>) {
    return this.views.getCrystalPayload(...args);
  }
  diffArtifactRuns(...args: Parameters<typeof this.views.diffArtifactRuns>) {
    return this.views.diffArtifactRuns(...args);
  }
  getOrgDirectory(...args: Parameters<typeof this.publications.getOrgDirectory>) {
    return this.publications.getOrgDirectory(...args);
  }
  async runAlgebraicQuery(
    principal: Principal,
    raw: unknown,
    options?: QueryOptions,
  ): Promise<QueryResult> {
    const input = queryInput.parse(unwrapJsonInput(raw, "input"));
    const { from, present: _, ...overrides } = input;
    const ctx = await this.units.context(principal);
    const preset = from ? ctx.pkg.views.find((v) => v.id === from) : undefined;
    if (preset && !visibleView(ctx, preset)) throw kernelErrors.notFound("视图不存在或不可见");
    const saved = from && !preset ? this.views.findArtifact(principal, from) : undefined;
    if (saved?.archived_at) throw kernelErrors.notFound("视图不存在或不可见");
    const prior = from && !preset && !saved ? this.store.findRun(principal, from) : undefined;
    if (from && !preset && !saved && !prior) {
      const metric = ctx.registry.resolve(from);
      if (metric && readable(ctx, metric))
        return {
          ok: false,
          diagnostics: [
            diagnostic(
              "PARAM_INVALID",
              "",
              `「${from}」是指标标识而非视图，请改用 metrics: ["${from}"]`,
              "请用 metrics 指定指标",
            ),
          ],
        };
      throw kernelErrors.notFound(
        `找不到视图或运行记录「${from}」，请用 catalog 核对可见视图与指标`,
      );
    }
    if (prior && !options?.rerun) {
      const payload = await this.getCrystalPayload(principal, prior.id);
      if (Object.values({ ...overrides, ...options }).every((v) => v === undefined))
        return { ok: true, payload, comparison: payload.comparison };
    }
    // A console draft may exist only in kernel_run. Inline its graph on replay rather than
    // creating a new personal metric or persisting a reference to a request-local registry.
    const inline =
      prior && !prior.view_spec && prior.unit.status !== "certified"
        ? { ...prior.unit, id: personalId("inline") }
        : undefined;
    const resolve = async (p: Principal, latest: boolean) => {
      if (saved) {
        const { runCtx, composed, unit, logic, clock } = await this.views.resolveArtifact(p, {
          artifact_id: saved.id,
          pin_mode: latest ? "latest" : "pinned",
        });
        return { ctx: runCtx, view: composed?.view_spec ?? standalone(unit, logic.params, clock) };
      }
      const current = p === principal ? { ...ctx } : await this.units.context(p);
      if (options?.rerun && prior && prior.publication_version !== current.pkg.manifest.vintage) {
        const pkg = await this.publications.snapshotForVintage(prior.publication_version);
        const policy = effectivePolicy(pkg, current.pkg);
        const viewer = principalToViewer(
          p,
          policy,
          this.publications.deptPaths(current.pkg),
          current.pkg.orgDirectory.orgsByDeptPath,
        );
        Object.assign(current, {
          pkg,
          policy,
          viewer,
          analysis: withoutDrilldown(viewer),
          historical: true,
          ...this.units.loadResolver(p, mergedUnits(pkg.units, current.pkg.units)),
        });
      }
      if (prior?.governance?.artifact_id) {
        current.artifactId = prior.governance.artifact_id;
        current.registry = this.units.resolverForArtifact(
          p,
          this.views.requireArtifact(p, current.artifactId),
          current.pkg.units,
        );
      }
      if (prior && !prior.view_spec) {
        if (inline) {
          current.registry = current.registry.clone();
          current.registry.register(inline);
        }
        return { ctx: current, view: standalone(inline ?? prior.unit, prior.params, prior.clock) };
      }
      const official = preset ? { ...viewSummary(preset), space: "official" as const } : undefined;
      return { ctx: current, view: prior?.view_spec ?? official };
    };
    let executed = false;
    try {
      const result = await evaluateQuery(
        {
          service: this,
          inherited: savedOrgFilters(prior?.governance),
          resolve,
          execute: (p, c, v, diff) => {
            executed = true;
            return this.audit.audited(p, { action: "query" }, () =>
              inline && v.view_spec.metrics.some((m) => m.unit_id === inline.id)
                ? this.executeCard(
                    p,
                    c,
                    unfold(v.unit, c.registry),
                    v.view_spec.clock!,
                    v.params,
                    diff,
                  )
                : this.executeCard(p, c, v.unit, v.view_spec.clock!, v.params, diff, v),
            );
          },
        },
        principal,
        input,
        saved?.id,
        options,
      );
      if (!result.ok || !result.comparison) return result;
      const { payload, comparison } = result;
      this.store.attachComparison(principal.userId, payload.run_id, comparison);
      return { ...result, payload: { ...payload, comparison } };
    } catch (error) {
      if (error instanceof KernelError) {
        if (!executed)
          return this.audit.audited(principal, { action: "query" }, async () =>
            rejected(error.diagnostics),
          );
        return { ok: false, diagnostics: error.diagnostics };
      }
      throw error;
    }
  }

  private async executeCard(
    principal: Principal,
    ctx: RequestContext,
    unit: AnalysisUnit,
    clock: ClockSpec,
    params: Record<string, unknown>,
    diff?: DiffSummary,
    composed?: ComposedView,
  ): Promise<Audited<CardResult>> {
    const { catalog, manifest } = ctx.pkg;
    const unitAudit = {
      unit_id: unit.id,
      unit_version: unit.version,
      publication_version: manifest.vintage,
    };
    // Freeze floating `call` versions at execution time so saved runs and artifacts never drift.
    const executedUnit = unit.status === "certified" ? unit : pinUnitCalls(unit, ctx.registry);
    const run = await executeUnit({
      signal: toolSignal.getStore(),
      instance: this.instance,
      metric_contexts: composed?.metric_contexts,
      metric_formulas: composed?.metric_formulas,
      diff_from_certified: composed?.diff_from_certified,
      unit: executedUnit,
      catalog,
      policy: ctx.policy,
      registry: ctx.registry,
      viewer: ctx.analysis,
      clock,
      manifest,
      params,
      require_aggregated: true,
      max_rows: this.maxResultRows,
    });
    if (!run.ok) return rejected(run.diagnostics, unitAudit);
    const { result } = run;
    const runId = randomUUID();
    const canDrill =
      !ctx.historical && ctx.viewer.capabilities.pii_drilldown && canDrilldown(result.checked);
    const out = result.checked.output.type;
    const lineage = out.layer === "cohort" ? out.drill_source : undefined;
    const overall_row = await this.computeOverallRow(
      ctx,
      executedUnit,
      clock,
      params,
      result,
      composed,
    );
    const payload = CrystalBoxPayloadSchema.parse({
      run_id: runId,
      trust_badge: composed?.trust_badge ?? executedUnit.status,
      ...(composed && { view_spec: composed.view_spec }),
      ...(executedUnit.primary_measure && { primary_measure: executedUnit.primary_measure }),
      unit_id: executedUnit.id,
      unit_version: executedUnit.version,
      title: composed?.view_spec.title ?? executedUnit.title,
      description: composed?.view_spec.description ?? executedUnit.description,
      clock,
      publication_version: manifest.vintage,
      effective_watermarks: result.meta.effective_watermarks,
      columns: result.columns,
      rows: result.rows,
      ...(overall_row && { overall_row }),
      meta: result.meta,
      narrative: result.narrative,
      ...(diff && { diff }),
      hybrid_unit: formatHybridUnit(executedUnit, { include_assertions: false }),
      params: result.checked.params,
      param_defs: executedUnit.params,
      can_drilldown: canDrill,
      ...(canDrill && lineage && { drilldown_dimensions: Object.keys(lineage.output_to_group) }),
    } satisfies CrystalBoxPayload);
    const filters = activeOrgFilters(principal);
    const governance: RunGovernanceSnapshot &
      Required<Pick<RunGovernanceSnapshot, "logic_digest" | "suppression">> = {
      logic_digest: executionDigest(executedUnit, ctx.registry, catalog, composed?.view_spec),
      ...(ctx.artifactId && { artifact_id: ctx.artifactId }),
      suppression: result.checked.suppression,
      ...(filters[0] && { org_filter: filters[0] }),
      ...(filters.length > 1 && { org_filters: filters.slice(1) }),
    };
    this.store.insertRun({
      id: runId,
      user_id: principal.userId,
      mode: composed ? "view" : MODE_BY_STATUS[executedUnit.status],
      view_spec: composed?.view_spec,
      trust_badge: payload.trust_badge,
      unit: executedUnit,
      clock,
      params: result.checked.params,
      publication_version: manifest.vintage,
      payload,
      viewer: {
        ...ctx.viewer,
        capabilities: { ...ctx.viewer.capabilities, pii_drilldown: canDrill },
      },
      governance,
      expires_at: new Date(this.now().getTime() + this.runTtlMs).toISOString(),
    });
    return {
      value: { ok: true, payload },
      audit: {
        ...unitAudit,
        run_id: runId,
        sensitivity_tags: outputSensitivity(result.checked),
        suppressed_cell_count: result.meta.suppressed_cell_count,
        censored_count: result.meta.censored_counts.reduce((n, c) => n + (c.count ?? 0), 0),
        row_count: result.rows.length,
      },
    };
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
    executedUnit: AnalysisUnit,
    clock: ClockSpec,
    params: Record<string, unknown>,
    result: {
      columns: OutputColumn[];
      rows: KernelRow[];
      meta: ExecutionMeta;
      checked: CheckedGraph;
    },
    composed?: ComposedView,
  ): Promise<KernelRow | undefined> {
    const limited = composed?.view_spec.limit !== undefined;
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
    let rollupUnit: AnalysisUnit;
    let rollupParams: Record<string, unknown>;
    try {
      if (composed) {
        const overall = prepareView(
          ctx,
          { ...composed.view_spec, group_by: [], sort: undefined, limit: undefined },
          clock,
        );
        rollupUnit = overall.unit;
        rollupParams = overall.params;
      } else {
        const dimParam = executedUnit.params.find((p) => p.type === "dimensions");
        if (!dimParam) return undefined;
        rollupUnit = executedUnit;
        rollupParams = { ...params, [dimParam.name]: [] };
      }
      const rollup = await executeUnit({
        signal: toolSignal.getStore(),
        instance: this.instance,
        unit: rollupUnit,
        catalog: ctx.pkg.catalog,
        policy: ctx.policy,
        registry: ctx.registry,
        viewer: ctx.analysis,
        clock,
        manifest: ctx.pkg.manifest,
        params: rollupParams,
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
      if (toolSignal.getStore()?.aborted) throw error;
      return undefined;
    }
  }

  /**
   * Runs a derived run's certified parent under the same clock and the params the parent declares,
   * then aligns both cards. Both sides pass the live admissibility gates.
   */
  async compareBaseline(principal: Principal, rawInput: unknown): Promise<BaselineComparison> {
    return this.audit.audited(
      principal,
      { action: "compare_baseline", run_id: runIdOf(rawInput) },
      async () => {
        const { run_id } = runIdInput.parse(unwrapJsonInput(rawInput, "input"));
        const run = this.store.getRun(principal, run_id);
        if (run.trust_badge !== "derived")
          throw kernelErrors.validation("只有基于官方口径派生的结果可以对比官方基线");
        const scopedPrincipal = narrowPrincipal(principal, savedOrgFilters(run.governance));
        const derived = await this.getCrystalPayload(principal, run_id);
        const ctx = await this.units.context(scopedPrincipal);
        if (run.publication_version !== ctx.pkg.manifest.vintage)
          throw kernelErrors.conflict("该派生结果基于历史数据版本，请重新运行后再对比官方基线");
        let parent: AnalysisUnit;
        let executed: Audited<CardResult>;
        if (run.view_spec) {
          if (run.governance?.artifact_id) {
            ctx.artifactId = run.governance.artifact_id;
            ctx.registry = this.units.resolverForArtifact(
              principal,
              this.views.requireArtifact(principal, ctx.artifactId),
              ctx.pkg.units,
            );
          }
          const { view } = baselineView(ctx, run.view_spec);
          const baseline = prepareView(ctx, view, run.clock);
          const ref = view.metrics[0]!;
          parent =
            view.metrics.length === 1
              ? requireMetric(ctx, ref.unit_id, ref.version)
              : baseline.unit;
          executed = await this.executeCard(
            scopedPrincipal,
            ctx,
            baseline.unit,
            run.clock,
            baseline.params,
            undefined,
            baseline,
          );
        } else {
          const lineage = run.unit.lineage;
          if (!lineage) throw kernelErrors.validation("派生卡片缺少官方基线");
          parent = requireMetric(ctx, lineage.parent_id, lineage.parent_version);
          if (parent.status !== "certified") throw kernelErrors.notFound("官方基线不可用");
          const declared = new Set(parent.params.map((p) => p.name));
          const params = Object.fromEntries(
            Object.entries(run.params).filter(([name]) => declared.has(name)),
          );
          executed = await this.executeCard(scopedPrincipal, ctx, parent, run.clock, params);
        }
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
              derived,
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
  async exportCsv(principal: Principal, rawInput: unknown): Promise<CsvExportResult> {
    return this.audit.audited(
      principal,
      { action: "export_csv", run_id: runIdOf(rawInput) },
      async () => {
        const { run_id } = runIdInput.parse(unwrapJsonInput(rawInput, "input"));
        const payload = await this.getCrystalPayload(principal, run_id);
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
   * trial `clock` replaces the clock pin for this run only.
   */
  async runArtifactCard(
    principal: Principal,
    rawInput: unknown,
    options?: { org_override?: OrgScope },
  ): Promise<ArtifactRunResult> {
    const override =
      options?.org_override !== undefined ? OrgScopeSchema.parse(options.org_override) : undefined;
    const effective =
      override?.kind === "scoped" ? narrowPrincipal(principal, override) : principal;
    return this.runArtifactCardScoped(effective, rawInput);
  }

  private async runArtifactCardScoped(
    principal: Principal,
    rawInput: unknown,
  ): Promise<ArtifactRunResult> {
    const {
      runCtx,
      composed,
      unit,
      clock,
      logic,
      registry,
      latestLogic,
      latestVintage,
      trialClock,
      relativeClock,
      pkg,
    } = await this.views.resolveArtifact(principal, rawInput);
    let diff = composed ? viewDerivedDiff(runCtx, composed.view_spec) : undefined;
    if (!composed && unit.status === "derived" && unit.lineage) {
      const parent = registry.resolve(unit.lineage.parent_id, unit.lineage.parent_version);
      if (parent) diff = summarizeDiff(diffUnits(parent, unit, registry));
    }
    const card = await this.audit.audited(principal, { action: "artifact_run" }, () =>
      this.executeCard(
        principal,
        runCtx,
        composed?.unit ?? unit,
        clock,
        composed?.params ?? logic.params,
        diff,
        composed,
      ),
    );
    return {
      ...card,
      resolved_pins: {
        logic: {
          mode: latestLogic ? "follow" : "pinned",
          unit_id: unit.id,
          unit_version: unit.version,
        },
        vintage: {
          mode: latestVintage ? "latest" : "pinned",
          publication_version: pkg.manifest.vintage,
        },
        clock: {
          mode: trialClock ? "trial" : relativeClock ? "relative" : "fixed",
          clock_spec: clock,
        },
      },
    };
  }

  /**
   * Governed candidate values for a filterable dimension across `source_ids`.
   * Executes through the single `@pa/kernel` pipeline so RLS, `default_predicate`,
   * `safe_slice_dimensions` and k-anonymity suppression are never bypassed.
   */
  async listDimensionValues(
    principal: Principal,
    rawInput: unknown,
    options?: { uncapped: boolean },
  ): Promise<Scalar[]> {
    const input = dimensionValuesInput.parse(unwrapJsonInput(rawInput, "input"));
    const viewerPrincipal =
      input.org_override?.kind === "scoped"
        ? narrowPrincipal(principal, input.org_override)
        : principal;
    const ctx = await this.units.context(viewerPrincipal);
    const { catalog, manifest } = ctx.pkg;
    const visible = policyForViewer(catalog, ctx.policy, ctx.analysis);
    const granted = new Set(ctx.viewer.capabilities.sensitivities);
    const sources = [...new Set(input.source_ids)]
      .map((id) => ({ id, spec: catalog.sources[id], vis: visible.sources[id] }))
      .filter((entry) => entry.spec?.role !== "entity_survival");
    if (!sources.length) return [];
    const counts = new Map<Scalar, number>();
    const ordered = new Set<string>();
    for (const { id, spec, vis } of sources) {
      if (!spec || !vis || !Object.hasOwn(catalog.sources, id)) continue;
      const col = spec.columns[input.column];
      const colPolicy = vis.columns[input.column];
      if (
        !col ||
        !colPolicy ||
        col.pii ||
        colPolicy.pii ||
        col.identity ||
        (col.scalar !== "string" && col.scalar !== "boolean") ||
        colPolicy.sensitivity.some((tag) => !granted.has(tag)) ||
        (vis.privacy_tier === "strict_anonymous" &&
          !safeSliceDimensions(spec, vis).includes(input.column))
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
                  group_by: [input.column],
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
                  group_by: [input.column],
                  measures: { n: { op: "count", title: "计数" } },
                },
              ],
              output: "agg",
            },
      );
      const run = await executeUnit({
        signal: toolSignal.getStore(),
        instance: this.instance,
        unit,
        catalog,
        policy: ctx.policy,
        registry: ctx.registry,
        viewer: ctx.analysis,
        clock: { kind: "latest" },
        manifest,
        require_aggregated: true,
      });
      if (!run.ok) continue;
      for (const entry of run.result.rows.flatMap((row) => {
        const cell = row[input.column];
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
    const all = [
      ...ordered,
      ...[...counts]
        .filter(([v]) => typeof v !== "string" || !ordered.has(v))
        .map(([value, count]) => ({ value, count }))
        .toSorted(
          (a, b) => b.count - a.count || String(a.value).localeCompare(String(b.value), "zh-CN"),
        )
        .map((entry) => entry.value),
    ];
    return all.slice(0, options?.uncapped ? undefined : 100);
  }

  async rerunCard(
    principal: Principal,
    raw: unknown,
    options?: { org_override?: OrgScope },
  ): Promise<CardResult> {
    const { run_id, params, org_override, group_by, filters, ...edits } = rerunCardInput.parse(
      unwrapJsonInput(raw, "input"),
    );
    return this.audit.audited<CardResult>(principal, { action: "card_rerun", run_id }, async () => {
      this.store.getRun(principal, run_id);
      const result = await this.runAlgebraicQuery(
        principal,
        {
          ...edits,
          from: run_id,
          org_scope: options?.org_override ?? org_override,
          group_by: unwrapJsonInput(group_by, "group_by"),
          filters: unwrapJsonInput(filters, "filters"),
        },
        { params: paramsFrom(params), rerun: true },
      );
      return result.ok ? { value: result } : rejected(result.diagnostics);
    });
  }
}
