import { createHash, randomUUID } from "node:crypto";
import type { DuckDBInstance } from "@duckdb/node-api";
import {
  alignComparison,
  ordersComparison,
  MAX_RESULT_ROWS,
  type AlignedComparison,
  type BaselineComparison,
  type MetricDefinitionDoc,
  type CheckedGraph,
  type ClockSpec,
  clausesWithin,
  columnSource,
  commonClosedDomain,
  type ComposedView,
  type CrystalBoxPayload,
  CrystalBoxPayloadSchema,
  CSV_MIME_TYPE,
  type CsvExportResult,
  diagnostic,
  type ExecutionMeta,
  executeUnit,
  filterSourceIds,
  graphOrgSources,
  orgScopeSources,
  isSyntheticViewId,
  type KernelDiagnostic,
  KernelError,
  type KernelRow,
  type OrgClause,
  type OutputColumn,
  parseUnit,
  pinUnitCalls,
  resultTooLarge,
  typeCheckAnalysis,
  unwrapJsonInput,
  type ViewMetricRef,
  type ViewPresentation,
  type ViewSpec,
} from "@pa/kernel";
import {
  ATTRIBUTION_SCOPE_CHANGED,
  type CardHostContext,
  canonical,
  projectResultTable,
  type DimensionValues,
  escapeCsvFormula,
  MAX_DIMENSION_CANDIDATES,
  normalizePresentation,
  orgScopeIssue,
  type OrgScopeSource,
  own,
  resolvePresentation,
  samePresentation,
  type Scalar,
} from "@pa/kernel/protocol";
import type { z } from "zod";
import type { ViewScope } from "../platform/access.ts";
import { ValidationError } from "../platform/errors.ts";
import { validateOrgSelection } from "../platform/governance.ts";
import { orgClauses, type Principal } from "../platform/principal.ts";
import { type ArtifactDrift, viewLogic } from "../protocol/artifacts.ts";
import type { AuditedView, AuditRequest } from "../protocol/audit.ts";
import {
  askedRequest,
  comparedRequest,
  composedRequest,
  requestedView,
  runRequest,
} from "./audit_request.ts";
import { type Audited, type AuditService, rejected, requestedId } from "./audit_service.ts";
import { type CardAccess, type OpenCard, cardSources } from "./card_access.ts";
import { crystalCsv, exportFilename } from "./card_actions.ts";
import {
  comparedCard,
  composedRun,
  projectRun,
  type ProjectedCard,
  capabilities,
} from "./card_projection.ts";
import {
  admitMetric,
  readable,
  requireMetric,
  visibleCertified,
  visiblePersonal,
  visibleSources,
} from "./discovery.ts";
import { overallViewSpec } from "./overall.ts";
import { kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope, ExecutionGate } from "./execution.ts";
import {
  type ArtifactRunResult,
  type CardResult,
  cardDimensionValuesInput,
  dimensionValuesInput,
  metricRecipeInput,
  queryInput,
  rerunCardInput,
  runIdInput,
  type UpgradeTarget,
} from "./inputs.ts";
import { authoredRecipe, referenceSql } from "./metric_reading.ts";
import type { PublicationManager } from "./publication_manager.ts";
import {
  baselineView,
  compareBusiness,
  comparePinnedToLatest,
  evaluateQuery,
  type QueryOptions,
  type ExecutedCard,
  type QueryResult,
  type QueryRuntime,
  unavailablePeriod,
  replayedComparison,
} from "./query.ts";
import type { KernelArtifactRecord, KernelRunRecord, RunValues } from "./records.ts";
import { localUnitsOf, type RequestContext, type RequestContexts } from "./request_context.ts";
import { type KernelStore, RUN_FORMAT_VERSION } from "./store.ts";
import type { ViewService } from "./view_service.ts";
import { assertReplayableMetrics, executionDigest, prepareView, visibleView } from "./views.ts";

function withoutPresentation(view: ViewSpec): ViewSpec {
  if (view.presentation === undefined) return view;
  const { presentation: _, ...rest } = view;
  return rest;
}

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

function scopeDiagnostic(
  ctx: RequestContext,
  clauses: NonNullable<ViewSpec["org_scope"]>,
  sources: readonly OrgScopeSource[],
) {
  const directory = ctx.orgDirectory();
  for (const clause of clauses) {
    const issue = orgScopeIssue(clause, sources, directory);
    if (issue)
      return diagnostic(
        "PARAM_INVALID",
        "org_scope",
        issue,
        "请选择适用于所有指标的组织范围，或分别查询",
        "ask_user",
      );
  }
}

function accessedSourcesOf(checked: CheckedGraph): string[] {
  return Object.keys(checked.accessed_sources).sort();
}

/** The flag concerns either side. Displayed rows and cells still belong to the returned table. */
const auditedResult = (card: CrystalBoxPayload, reference?: CrystalBoxPayload) => ({
  suppressed_cell_count: card.meta.suppressed_cell_count,
  has_censored_samples: [card, reference].some(
    (side) =>
      side?.comparison?.reference_exclusions?.length ||
      side?.run_facts.gates.some((g) => g.kind === "censored"),
  ),
  row_count: card.rows.length + (card.comparison?.reference_only?.length ?? 0),
});

/** Governance audit facts for an opened card, covering both sides of a comparison. */
const cardGovernanceAudit = (
  payload: CrystalBoxPayload,
  card: Pick<OpenCard, "checked" | "reference">,
  request: AuditRequest,
) => ({
  ...viewLogic(payload.view_spec),
  publication_version: payload.publication_version,
  accessed_sources: cardSources(card),
  ...auditedResult(payload),
  request,
});

type CardAudit = Audited<CardResult>["audit"];
type ArtifactComparison = {
  latest: CrystalBoxPayload;
  pinned: CrystalBoxPayload;
  comparison: AlignedComparison;
  presentation?: ViewPresentation;
  /** How the pins lag at the time of the comparison. */
  drift: ArtifactDrift;
};

interface ArtifactRunOptions {
  /** Clauses the replay adds to the saved view's own, as a board viewport does. */
  org_scope?: ViewSpec["org_scope"];
  compare_to?: "yoy" | "mom";
  /** A write preview cannot silently substitute the original pin for a blocked revision. */
  upgradeLogic?: boolean;
}

/** A card probe repeats the run's recorded scope, including selections no longer offered. */
type CandidateScope = ViewScope & { replay?: true };

type ParsedQuery = z.output<typeof queryInput>;

/** Closed sum type normalizing every query request into either a cached card open or an evaluation. */
type QueryIntent =
  | {
      kind: "open_result";
      prior: KernelRunRecord;
      presentation?: ViewPresentation;
    }
  | {
      kind: "evaluate_analysis";
      source:
        | { kind: "fresh" }
        | { kind: "official_view"; view: ComposedView }
        | { kind: "saved_view"; artifact: KernelArtifactRecord }
        | { kind: "prior_run"; run: KernelRunRecord };
      input: ParsedQuery;
      presentation?: ViewPresentation;
      queryOptions: Omit<QueryOptions, "hostContext">;
    };

function hasComputeEdits(input: ParsedQuery, options: Omit<QueryOptions, "hostContext">): boolean {
  return (
    input.metrics !== undefined ||
    input.clock !== undefined ||
    input.group_by !== undefined ||
    input.filters !== undefined ||
    input.sort !== undefined ||
    input.limit !== undefined ||
    input.org_scope !== undefined ||
    input.compare_to !== undefined ||
    input.pin_mode !== undefined ||
    options.params !== undefined ||
    options.measure !== undefined ||
    options.title !== undefined ||
    options.certifiedOnly !== undefined
  );
}

interface QueryLimits {
  runTtlMs: number;
  maxResultRows: number;
}

function sameOrgClauses(a: readonly OrgClause[], b: readonly OrgClause[]): boolean {
  return clausesWithin(a, b) && clausesWithin(b, a);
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
    const { from, present: _, presentation: requestedPresentation } = input;
    const { hostContext, ...queryOptions } = options ?? {};
    const ctx = await this.contexts.live(principal);
    const described = (payload: CrystalBoxPayload) =>
      hostContext ? { context: this.hostContext(ctx, payload) } : {};
    const preset = from ? ctx.pkg.views.find((v) => v.id === from) : undefined;
    const official = preset && visibleView(ctx, preset);
    if (preset && !official) throw kernelErrors.notFound("视图不存在或不可见");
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

    const intent: QueryIntent =
      prior && !queryOptions.rerun && !hasComputeEdits(input, queryOptions)
        ? { kind: "open_result", prior, presentation: requestedPresentation }
        : {
            kind: "evaluate_analysis",
            source: official
              ? { kind: "official_view", view: official }
              : saved
                ? { kind: "saved_view", artifact: saved }
                : prior
                  ? { kind: "prior_run", run: prior }
                  : { kind: "fresh" },
            input,
            presentation: requestedPresentation,
            queryOptions,
          };

    if (intent.kind === "open_result") {
      const request = this.cards.requestOf(principal, intent.prior.id);
      this.audit.probing(envelope, request);
      const open = await this.cards.open(principal, intent.prior.id, { live: ctx, envelope });
      const { run, payload } = open;
      const baseAudit = {
        ...cardGovernanceAudit(payload, open, request),
        run_id: payload.run_id,
      };
      this.audit.recording(envelope, baseAudit);
      const max_rows = Math.min(
        envelope.maxRows ?? Infinity,
        this.limits.maxResultRows,
        MAX_RESULT_ROWS,
      );
      if (payload.rows.length > max_rows) {
        return rejected([resultTooLarge(open.checked.output.node.id, max_rows)], baseAudit);
      }
      const scopeChanged =
        !clausesWithin(open.checked.viewer.org_clauses, open.run.viewer.org_clauses) ||
        Boolean(
          open.reference &&
            !clausesWithin(
              open.reference.checked.viewer.org_clauses,
              open.reference.run.viewer.org_clauses,
            ),
        );
      if (intent.presentation === undefined) {
        this.lease(principal, run.id);
        return {
          value: {
            ok: true,
            payload,
            comparison: payload.comparison,
            ...(scopeChanged && { scope_changed: "preserved" as const }),
            ...described(payload),
          },
          audit: { ...baseAudit, run_id: payload.run_id },
        };
      }
      if (samePresentation(intent.presentation, payload.view_spec.presentation)) {
        const { capabilities, verdict } = resolvePresentation(payload, intent.presentation);
        if (verdict.status === "invalid") {
          this.lease(principal, intent.prior.id);
          throw kernelErrors.presentation(verdict, capabilities, intent.prior.id);
        }
        this.lease(principal, run.id);
        return {
          value: {
            ok: true,
            payload,
            comparison: payload.comparison,
            ...(scopeChanged && { scope_changed: "preserved" as const }),
            ...described(payload),
          },
          audit: { ...baseAudit, run_id: payload.run_id },
        };
      }
      const next = this.applyPresentation(
        principal,
        payload,
        run.run_id,
        run.comparison_id,
        intent.presentation,
        { explicit: true, reusableCardId: intent.prior.id },
      );
      return {
        value: {
          ok: true,
          payload: next,
          comparison: next.comparison,
          ...(scopeChanged && { scope_changed: "preserved" as const }),
          ...described(next),
        },
        audit: { ...baseAudit, run_id: next.run_id },
      };
    }

    const { source } = intent;
    if (source.kind === "prior_run") {
      this.audit.probing(envelope, this.cards.requestOf(principal, source.run.id));
    }
    const inheritedCompareTo =
      source.kind === "prior_run" &&
      intent.input.compare_to === undefined &&
      !source.run.view_spec.compare_to
        ? replayedComparison(source.run.comparison)
        : undefined;
    const effectiveInput =
      inheritedCompareTo === undefined
        ? intent.input
        : { ...intent.input, compare_to: inheritedCompareTo };
    const evalOptions: Omit<QueryOptions, "hostContext"> = {
      ...intent.queryOptions,
      ...(inheritedCompareTo !== undefined && { inheritedComparison: true }),
    };

    const resolve = async (latest: boolean) => {
      switch (source.kind) {
        case "saved_view":
          return this.resolveSaved(principal, source.artifact, latest);
        case "prior_run": {
          const runCtx = await this.cards.contextOf(principal, source.run, ctx.pkg, {
            allowHistorical: !latest,
          });
          const origin = source.run.governance.source_view_id;
          if (origin) {
            const view = this.views.sourceView(principal, runCtx, origin);
            if (view) runCtx.sourceView = { id: origin, view };
          }
          return { ctx: runCtx, view: composedRun(runCtx, source.run) };
        }
        case "official_view":
          return {
            ctx: { ...ctx, sourceView: { id: source.view.view_spec.id, view: source.view } },
            view: source.view,
          };
        case "fresh":
          return { ctx };
      }
    };
    // Held to the directory once the asked view is on record, so a refusal is audited as asked.
    const authoring = () => {
      const { org_scope, compare_to } = intent.input;
      this.authored(ctx, org_scope);
      if (compare_to && typeof compare_to === "object" && compare_to.org_scope !== undefined)
        this.authored(ctx, compare_to.org_scope);
    };
    const { runtime, served, refused } = this.runtime(principal, envelope, resolve, authoring);
    try {
      const result = await evaluateQuery(
        runtime,
        effectiveInput,
        source.kind === "saved_view",
        evalOptions,
      );
      if (!result.ok) return rejected(result.diagnostics, refused());
      const compared = this.compared(result);
      const comparisonId = result.comparison ? compared.run_id : undefined;
      const computedAudit = {
        ...served(result.payload, result.reference?.payload),
        ...auditedResult(compared, result.reference?.payload),
        run_id: compared.run_id,
      };
      this.audit.recording(envelope, computedAudit);
      const scopeChanged = this.priorRunScopeDrifted(
        principal,
        source,
        intent.input,
        compared,
        inheritedCompareTo,
      );
      const payload = this.applyPresentation(
        principal,
        compared,
        result.payload.run_id,
        comparisonId,
        intent.presentation !== undefined ? intent.presentation : result.presentation,
        {
          explicit: intent.presentation !== undefined,
          reusableCardId: compared.run_id,
          scopeChanged,
        },
      );
      return {
        value: {
          ok: true,
          payload,
          comparison: payload.comparison,
          ...(scopeChanged && { scope_changed: "recomputed" as const }),
          ...described(payload),
        },
        audit: { ...computedAudit, run_id: payload.run_id },
      };
    } catch (error) {
      if (error instanceof KernelError) return rejected(error.diagnostics, refused());
      throw error;
    }
  }

  /**
   * Checks whether either side of a prior-run follow-up silently recomputed under a different
   * effective org scope. An explicit main `org_scope` confirms main (and peers that inherit it),
   * never an independent reference slice whose own `org_scope` drifted.
   */
  private priorRunScopeDrifted(
    principal: Principal,
    source: Extract<QueryIntent, { kind: "evaluate_analysis" }>["source"],
    input: ParsedQuery,
    payload: CrystalBoxPayload,
    inheritedCompareTo: ParsedQuery["compare_to"],
  ): boolean {
    if (source.kind !== "prior_run") return false;
    const mainDrifted =
      input.org_scope === undefined &&
      !sameOrgClauses(
        source.run.viewer.org_clauses,
        orgClauses(principal.orgScope, payload.view_spec.org_scope),
      );
    if (mainDrifted) return true;
    const priorRefId = source.run.comparison?.reference_run_id;
    const nextRefId = payload.comparison?.reference_run_id;
    if (input.compare_to !== undefined || !priorRefId || !nextRefId) return false;
    const replayed = source.run.view_spec.compare_to ?? inheritedCompareTo;
    const independentRefScope =
      typeof replayed === "object" &&
      replayed !== null &&
      "org_scope" in replayed &&
      replayed.org_scope !== undefined;
    if (input.org_scope !== undefined && !independentRefScope) return false;
    return !sameOrgClauses(
      this.store.getRun(principal, priorRefId).viewer.org_clauses,
      this.store.getRun(principal, nextRefId).viewer.org_clauses,
    );
  }

  /**
   * An organization scope a caller writes names only what their directory shows. Replays never
   * come here: a saved scope the viewer cannot see admits no rows instead of failing.
   */
  private authored(ctx: RequestContext, scope: ViewSpec["org_scope"] | null) {
    if (!scope) return;
    const directory = ctx.orgDirectory();
    try {
      for (const clause of scope) validateOrgSelection(clause, directory);
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      throw new KernelError([
        diagnostic("PARAM_INVALID", "", error.message, "org_scope 只能选择当前可见的组织与部门"),
      ]);
    }
  }

  private hostContext(ctx: RequestContext, payload: CrystalBoxPayload): CardHostContext {
    return {
      ...(payload.controls ?? { dimensions: [], org_hierarchy: [], membership_only: false }),
      org_directory: ctx.orgDirectory(),
      available_metrics: [...visibleCertified(ctx), ...visiblePersonal(ctx)].map(
        ({ option }) => option,
      ),
    };
  }

  private async resolveSaved(p: Principal, saved: KernelArtifactRecord, latest: boolean) {
    const { runCtx, composed, diagnostics } = await this.views.resolveArtifact(p, {
      artifact_id: saved.id,
      pin_mode: latest ? "latest" : "pinned",
    });
    if (!composed) throw new KernelError(diagnostics);
    return { ctx: runCtx, view: composed };
  }

  /** `principal`'s query runtime, which keeps what each run adds to the action's audit entry. */
  private runtime(
    principal: Principal,
    envelope: ExecutionEnvelope,
    resolve: QueryRuntime["resolve"],
    authoring?: () => void,
  ) {
    const audits = new Map<string, CardAudit>();
    const refSources = new Map<string, string[]>();
    const requests = new Map<string, AuditedView>();
    let refused: CardAudit;
    const runtime: QueryRuntime = {
      resolve,
      asked: (ctx, view) => {
        this.audit.probing(envelope, { kind: "view", view: askedRequest(ctx, view) });
        authoring?.();
      },
      execute: async (ctx, composed, activeScope) => {
        const { value, audit } = await this.executeCard(principal, ctx, composed, envelope, {
          activeScope,
        });
        if (value.ok) audits.set(value.payload.run_id, audit);
        else refused = audit;
        return value;
      },
      reference: async (cardId) => {
        const run = this.store.getRun(principal, cardId);
        requests.set(run.run_id, runRequest(run));
        const open = await this.cards.open(principal, run.run_id, { envelope });
        refSources.set(open.payload.run_id, cardSources(open));
        this.lease(principal, run.run_id);
        return { payload: open.payload, targets: open.targets, refusal: open.refusal };
      },
    };
    const viewOf = (payload: CrystalBoxPayload) =>
      requestedView(audits.get(payload.run_id)?.request) ?? requests.get(payload.run_id);
    return {
      runtime,
      /** The audit of the run behind `payload`, asked for against `reference` when it compares. */
      served: (payload: CrystalBoxPayload, reference?: CrystalBoxPayload): CardAudit => {
        const view = viewOf(payload);
        const primary = audits.get(payload.run_id);
        const refAuditSources = reference
          ? audits.get(reference.run_id)?.accessed_sources
          : undefined;
        const refOpenSources = reference ? refSources.get(reference.run_id) : undefined;
        const accessed_sources =
          primary?.accessed_sources || refAuditSources || refOpenSources
            ? [
                ...new Set([
                  ...(primary?.accessed_sources ?? []),
                  ...(refAuditSources ?? []),
                  ...(refOpenSources ?? []),
                ]),
              ].sort()
            : undefined;
        return {
          ...primary,
          ...(accessed_sources && { accessed_sources }),
          ...(reference && auditedResult(payload, reference)),
          ...(view && { request: comparedRequest(view, reference && viewOf(reference)) }),
        };
      },
      refused: () => refused,
    };
  }

  private leaseEnd(): string {
    return new Date(this.now().getTime() + this.limits.runTtlMs).toISOString();
  }

  /** Extends the lease of a run that something new is made from. */
  lease(principal: Principal, runId: string): void {
    this.store.leaseRunById(principal.userId, runId, this.leaseEnd());
  }

  /** The card of a run: the run itself, or the recorded comparison of it against its reference. */
  private compared(
    current: ProjectedCard & { comparison?: AlignedComparison; reference?: ProjectedCard },
  ): CrystalBoxPayload {
    const { payload, comparison, reference } = current;
    if (!comparison || !reference) return payload;
    return {
      ...comparedCard(current, { comparison, reference }).payload,
      run_id: this.store.recordComparison(payload.run_id, {
        ...comparison,
        compare_to: payload.view_spec.compare_to,
      }),
    };
  }

  /**
   * Validates an explicit presentation and attaches an immutable presentation handle over the base
   * run (and optional comparison). When an explicit presentation is invalid, the already-computed
   * card stays leased and its handle is returned in the error so callers can fix presentation
   * without recomputing.
   */
  private applyPresentation(
    principal: Principal,
    payload: CrystalBoxPayload,
    baseRunId: string,
    comparisonId: string | undefined,
    presentation: ViewPresentation | undefined,
    {
      explicit,
      reusableCardId,
      scopeChanged,
    }: { explicit: boolean; reusableCardId: string; scopeChanged?: boolean },
  ): CrystalBoxPayload {
    if (explicit && presentation !== undefined) {
      const { capabilities, verdict } = resolvePresentation(payload, presentation);
      if (verdict.status === "invalid") {
        this.lease(principal, reusableCardId);
        throw kernelErrors.presentation(verdict, capabilities, reusableCardId, scopeChanged);
      }
    }
    const normalized = normalizePresentation(presentation);
    if (!normalized) {
      const baseCardId = comparisonId ?? baseRunId;
      this.lease(principal, baseCardId);
      const rawBase = this.store.findRun(principal, baseRunId);
      if (rawBase?.view_spec.presentation !== undefined) {
        const run_id = this.store.recordPresentation(
          baseRunId,
          { default_view: "auto" },
          comparisonId,
        );
        return {
          ...payload,
          run_id,
          view_spec: withoutPresentation(payload.view_spec),
        };
      }
      return {
        ...payload,
        run_id: baseCardId,
        view_spec: withoutPresentation(payload.view_spec),
      };
    }
    this.lease(principal, comparisonId ?? baseRunId);
    const run_id = this.store.recordPresentation(baseRunId, normalized, comparisonId);
    return {
      ...payload,
      run_id,
      view_spec: { ...payload.view_spec, presentation: normalized },
    };
  }

  /**
   * Identity of a run as a value: equal keys promise equal values, so the key covers everything the
   * values are computed from, the view's `org_scope` and all local definitions included. The
   * id of a view nobody named is random and stays out; presentation is decoupled into its own card
   * handle.
   */
  private contentKey(
    ctx: RequestContext,
    view: ViewSpec,
    checked: CheckedGraph,
    logicDigest: string,
    internalAttribution = false,
  ): string {
    const pure = withoutPresentation(view);
    return createHash("sha256")
      .update(
        canonical([
          RUN_FORMAT_VERSION,
          logicDigest,
          this.publications.identityOf(ctx.pkg),
          ctx.policy,
          ctx.historical,
          ctx.analysisFor(pure),
          ctx.artifactId ?? null,
          // A saved copy can have the same view id and wording as its source. Edits must
          // still restore from the one the caller opened.
          ...(ctx.sourceView ? [ctx.sourceView.id] : []),
          ...(internalAttribution ? ["internal_attribution"] : []),
          checked.params,
          // Archived definitions can gain a confirmed reading without changing their pinned
          // formula. Materialized columns carry that reading and must agree on a cache hit.
          checked.output_columns.map(({ value_unit }) => value_unit ?? null),
          checked.suppression,
          localUnitsOf(ctx, pure),
          { ...pure, id: isSyntheticViewId(pure.id) ? null : pure.id },
        ]),
      )
      .digest("hex");
  }

  /**
   * Runs a composed view as an immutable run of the caller. An equal run the caller already holds
   * is returned as is, without touching DuckDB. Either way the card is projected here and now. The
   * action that runs it records it.
   */
  async executeCard(
    principal: Principal,
    ctx: RequestContext,
    composed: ComposedView,
    envelope: ExecutionEnvelope,
    options?: { attributionSource?: ViewMetricRef; activeScope?: ViewSpec["org_scope"] },
  ): Promise<Audited<ExecutedCard>> {
    const { catalog, manifest } = ctx.pkg;
    const { unit, view_spec } = composed;
    // Attribution may replace a ratio with local companions or remove a column alias.
    assertReplayableMetrics(
      ctx,
      options?.attributionSource ? [options.attributionSource] : view_spec.metrics,
    );
    const clock = view_spec.clock ?? { kind: "latest" };
    const logic_digest = executionDigest(unit, ctx.registry, catalog, view_spec);
    const request: AuditRequest = {
      kind: "view",
      view: composedRequest(ctx, composed, logic_digest),
    };
    this.audit.probing(envelope, request);
    const unitAudit = {
      ...viewLogic(view_spec),
      publication_version: manifest.vintage,
      request,
    };
    const analysisViewer = ctx.analysisFor(view_spec);
    const frame = {
      unit,
      catalog,
      policy: ctx.policy,
      registry: ctx.registry,
      viewer: analysisViewer,
      clock,
      manifest,
      params: composed.params,
      require_aggregated: true,
    };
    const check = typeCheckAnalysis(frame);
    if (!check.ok) return rejected(check.diagnostics, unitAudit);
    const { checked } = check;
    if (options?.activeScope?.length) {
      const issue = scopeDiagnostic(ctx, options.activeScope, graphOrgSources([checked]));
      if (issue) return rejected([issue], unitAudit);
    }
    const sources = accessedSourcesOf(checked);
    const served = ({ payload, targets, refusal }: ProjectedCard): Audited<ExecutedCard> => {
      this.audit.recordAccessedSources(envelope, sources);
      if (compare_to) payload = { ...payload, view_spec: { ...payload.view_spec, compare_to } };
      return {
        value: { ok: true, payload, targets, refusal },
        audit: {
          ...unitAudit,
          run_id: payload.run_id,
          accessed_sources: sources,
          ...auditedResult(payload),
        },
      };
    };
    const internalAttribution = options?.attributionSource !== undefined;
    const { compare_to, ...single } = view_spec;
    const underlying = view_spec.sort?.some(ordersComparison) ? view_spec : single;
    const content_key = this.contentKey(
      ctx,
      underlying,
      checked,
      logic_digest,
      internalAttribution,
    );
    const max_rows = Math.min(
      envelope.maxRows ?? Infinity,
      this.limits.maxResultRows,
      MAX_RESULT_ROWS,
    );
    if ((this.store.storedRowCount(principal.userId, content_key) ?? 0) > max_rows) {
      this.audit.recordAccessedSources(envelope, sources);
      return rejected([resultTooLarge(checked.output.node.id, max_rows)], unitAudit);
    }
    const expires_at = this.leaseEnd();
    const held = this.store.leaseRun(principal.userId, content_key, expires_at);
    // An equal run may have been asked for otherwise: its card is its own view's, not this one's.
    if (held)
      return served(projectRun({ run: held, ctx, checked, composed: composedRun(ctx, held) }));
    const onDataRead = (readSources: readonly string[]) =>
      this.audit.recordAccessedSources(envelope, readSources);
    const run = await this.gate.run(envelope, async (signal) => {
      const executed = await executeUnit({
        ...frame,
        signal,
        instance: this.instance,
        reading: composed.reading,
        view_filters: composed.view_filters,
        max_rows,
        onDataRead,
      });
      if (!executed.ok) return executed;
      const { result } = executed;
      return {
        ok: true as const,
        result,
        overall_row: internalAttribution
          ? undefined
          : await this.computeOverallRow(ctx, composed, clock, result, signal, onDataRead),
      };
    });
    if (!run.ok) return rejected(run.diagnostics, unitAudit);
    const { result, overall_row } = run;
    const values: RunValues = {
      columns: result.columns,
      rows: result.rows,
      ...(overall_row && { overall_row }),
      meta: result.meta,
      run_facts: result.run_facts,
      effective_watermarks: result.meta.effective_watermarks,
    };
    const pureViewSpec = withoutPresentation(underlying);
    const pureComposed = { ...composed, view_spec: pureViewSpec };
    const local_units = localUnitsOf(ctx, pureViewSpec);
    const executed = {
      id: randomUUID(),
      content_key,
      user_id: principal.userId,
      view_spec: pureViewSpec,
      unit,
      ...(local_units.length && { local_units }),
      clock,
      params: result.checked.params,
      publication_version: manifest.vintage,
      values,
      // Only what the run actually read has to stay granted for it to stay readable.
      viewer: {
        viewer_id: analysisViewer.viewer_id,
        org_clauses: analysisViewer.org_clauses.map((c) => ({
          orgs: [...c.orgs],
          dept_ids: [...c.dept_ids],
        })),
        accessed_sources: result.checked.accessed_sources,
      },
      governance: {
        logic_digest,
        ...(ctx.artifactId && { artifact_id: ctx.artifactId }),
        ...(ctx.sourceView && { source_view_id: ctx.sourceView.id }),
        ...(internalAttribution && { internal_attribution: true as const }),
        suppression: result.checked.suppression,
      },
      expires_at,
    };
    const projection = projectRun({
      run: executed,
      ctx,
      checked: result.checked,
      composed: pureComposed,
    });
    // Held to the contract before it is stored; what is served is the projection every read gives.
    CrystalBoxPayloadSchema.parse(projection.payload);
    if (this.store.insertRun(executed)) return served(projection);
    // An equal run finished first while this one executed: both callers get that one value.
    const first = this.store.leaseRun(principal.userId, content_key, expires_at);
    return served(
      first
        ? projectRun({
            run: first,
            ctx,
            checked: result.checked,
            composed: composedRun(ctx, first),
          })
        : projection,
    );
  }

  /**
   * Removes the extra groups to compute an exact DuckDB benchmark (weighted rates, averages and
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
    onDataRead?: (sources: readonly string[]) => void,
  ): Promise<KernelRow | undefined> {
    const spec = overallViewSpec(composed, result);
    if (!spec) return;
    try {
      const overall = prepareView(ctx, spec, clock);
      const rollup = await executeUnit({
        signal,
        instance: this.instance,
        unit: overall.unit,
        catalog: ctx.pkg.catalog,
        policy: ctx.policy,
        registry: ctx.registry,
        viewer: ctx.analysisFor(overall.view_spec),
        clock,
        manifest: ctx.pkg.manifest,
        params: overall.params,
        require_aggregated: true,
        onDataRead,
      });
      if (
        !rollup.ok ||
        rollup.result.rows.length !== 1 ||
        rollup.result.meta.suppressed_cell_count > 0
      )
        return undefined;
      return rollup.result.rows[0];
    } catch (error) {
      // A benchmark governance refuses is simply not shown; anything else is a real failure.
      if (error instanceof KernelError && !signal.aborted) return undefined;
      throw error;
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
        const { run, ctx, stale, payload } = await this.openCard(principal, run_id, envelope);
        if (payload.trust_badge !== "derived")
          throw kernelErrors.validation("只有在官方指标上改出来的结果，才能对比官方指标");
        if (stale) throw kernelErrors.conflict("这张卡片用的是较早的数据，请先查看最新结果再对比");
        const view = baselineView(ctx, payload.view_spec);
        const composed = prepareView(ctx, view, run.clock);
        const ref = view.metrics[0]!;
        const parent =
          view.metrics.length === 1 ? requireMetric(ctx, ref.unit_id, ref.version) : composed.unit;
        const executed = await this.executeCard(principal, ctx, composed, envelope, {
          activeScope: view.org_scope,
        });
        if (!executed.value.ok)
          throw kernelErrors.diagnostics(
            "按你的权限，官方指标在这个范围里算不出结果",
            executed.value.diagnostics,
          );
        const baseline = executed.value.payload;
        return {
          value: {
            derived_run_id: run_id,
            baseline_run_id: baseline.run_id,
            parent: { id: parent.id, version: parent.version, title: parent.title },
            baseline,
            comparison: alignComparison(payload, baseline, {
              kind: "baseline",
              current_label: "当前结果",
              reference_label: `官方指标「${parent.title}」`,
              ...(payload.diffs && { diffs: payload.diffs }),
            }),
          },
          audit: {
            ...executed.audit,
            ...auditedResult(baseline, payload),
            run_id,
            request: comparedRequest(runRequest(run), requestedView(executed.audit?.request)),
          },
        };
      },
    );
  }

  /** Opens one of the caller's cards for an action whose audit entry keeps what the card asked. */
  private async openCard(principal: Principal, cardId: string, envelope: ExecutionEnvelope) {
    const request = this.cards.requestOf(principal, cardId);
    this.audit.probing(envelope, request);
    const opened = await this.cards.open(principal, cardId, { envelope });
    return { ...opened, request };
  }

  /**
   * The recipe of the metric that yields the column `measure` of one of the caller's cards, as its
   * author wrote it, with the versions its floating calls resolved to when the card ran.
   */
  async metricRecipe(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<MetricDefinitionDoc> {
    const { recipe, sql } = await this.inspectColumn(principal, rawInput, envelope);
    return { recipe, sql };
  }

  /** A run and its recipe share a single admission, even if the publication changes mid-request. */
  async inspectColumn(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope,
  ): Promise<{ payload: CrystalBoxPayload } & MetricDefinitionDoc> {
    return this.audit.audited(
      principal,
      envelope,
      { action: "metric_recipe", run_id: requestedId(rawInput, "run_id") },
      async () => {
        const { run_id, measure } = metricRecipeInput.parse(unwrapJsonInput(rawInput, "input"));
        const { ctx, composed, payload, request, run } = await this.openCard(
          principal,
          run_id,
          envelope,
        );
        const source = columnSource(composed, measure);
        if (!source)
          throw new KernelError([
            diagnostic(
              "PARAM_INVALID",
              "",
              `这张卡片没有指标列「${measure}」`,
              `measure 可填：${composed.reading.measures.map((m) => m.key).join("、") || "无"}`,
            ),
          ]);
        const { unit } = admitMetric(ctx, pinUnitCalls(source.unit, ctx.registry));
        return {
          value: {
            payload,
            recipe: authoredRecipe(ctx, unit),
            sql: referenceSql(ctx, source.checked, {
              payload,
              scoped: run.viewer.org_clauses.length > 0,
            }),
          },
          audit: {
            unit_id: unit.id,
            unit_version: unit.version,
            publication_version: ctx.pkg.manifest.vintage,
            request,
          },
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
        const { payload, request, ...card } = await this.openCard(principal, run_id, envelope);
        const table = projectResultTable(payload);
        return {
          value: {
            run_id,
            filename: exportFilename(payload, run_id),
            mime_type: CSV_MIME_TYPE,
            content: crystalCsv(table),
            row_count: table.rows.length,
          },
          audit: cardGovernanceAudit(payload, card, request),
        };
      },
    );
  }

  /**
   * What `exportCsv` would deliver for a card, without its content, so that a download can be
   * promised. The runs behind the card are kept until it happens.
   */
  async prepareExport(principal: Principal, cardId: string, envelope: ExecutionEnvelope = {}) {
    return this.audit.audited(
      principal,
      envelope,
      { action: "tool.create_export", run_id: cardId },
      async () => {
        const { payload, request, ...card } = await this.openCard(principal, cardId, envelope);
        const { run_id, comparison } = card.run;
        const table = projectResultTable(payload);
        for (const id of [run_id, comparison?.reference_run_id]) if (id) this.lease(principal, id);
        return {
          value: {
            payload,
            filename: exportFilename(payload, cardId),
            row_count: table.rows.length,
            overall_row: table.overall_row,
            columns: table.columns.map((column) => ({
              ...column,
              title: escapeCsvFormula(column.title),
            })),
          },
          audit: cardGovernanceAudit(payload, card, request),
        };
      },
    );
  }

  /**
   * Replays an artifact with each pin resolved independently: by default every pin follows its own
   * saved mode, `pin_mode: "latest"` moves logic and vintage to latest, each override wins, and a
   * trial `clock` replaces the clock pin for this run only. `compare_to` shows the card against the
   * same view one period earlier; when that period cannot run, the card says why instead.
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
    const { runCtx, resolved_pins, view, composed, diagnostics } = await this.views.resolveArtifact(
      principal,
      rawInput,
      options,
    );
    if (!composed) this.audit.probing(envelope, { kind: "view", view: askedRequest(runCtx, view) });
    const card = composed
      ? await this.replayedCard(principal, runCtx, composed, options, envelope)
      : rejected(diagnostics);
    return { ...card, value: { ...card.value, resolved_pins } };
  }

  private async replayedCard(
    principal: Principal,
    ctx: RequestContext,
    composed: ComposedView,
    { compare_to: compareTo, org_scope: activeScope }: ArtifactRunOptions,
    envelope: ExecutionEnvelope,
  ): Promise<Audited<CardResult>> {
    const execute = (view: ComposedView) =>
      this.executeCard(principal, ctx, view, envelope, { activeScope });
    const business = composed.view_spec.compare_to ?? compareTo;
    if (compareTo && !composed.view_spec.compare_to)
      composed = { ...composed, view_spec: { ...composed.view_spec, compare_to: compareTo } };
    const executed = await execute(composed);
    if (!executed.value.ok) return executed;
    const baseRunId = executed.value.payload.run_id;
    const presentation = composed.view_spec.presentation;
    if (!business) {
      const payload = this.applyPresentation(
        principal,
        executed.value.payload,
        baseRunId,
        undefined,
        presentation,
        { explicit: false, reusableCardId: baseRunId },
      );
      return {
        value: { ok: true, payload },
        audit: { ...executed.audit, run_id: payload.run_id },
      };
    }
    const view = requestedView(executed.audit?.request);
    let reference: AuditedView | undefined;
    try {
      const against = await compareBusiness(
        {
          execute: async (_ctx, view) => {
            const { value, audit } = await execute(view);
            reference = requestedView(audit?.request);
            return value;
          },
        },
        ctx,
        composed,
        executed.value.payload,
        business,
      );
      const compared = this.compared({ ...executed.value, ...against });
      const payload = this.applyPresentation(
        principal,
        compared,
        baseRunId,
        compared.run_id,
        presentation,
        { explicit: false, reusableCardId: compared.run_id },
      );
      return {
        value: { ok: true, payload },
        audit: {
          ...executed.audit,
          ...auditedResult(payload),
          run_id: payload.run_id,
          ...(view && { request: comparedRequest(view, reference) }),
        },
      };
    } catch (error) {
      if (!(error instanceof KernelError)) throw error;
      if (typeof business !== "string" || composed.view_spec.sort?.some(ordersComparison))
        return rejected(error.diagnostics, executed.audit);
      // The entry says what the card asked for, not the refused reference.
      if (view) this.audit.probing(envelope, { kind: "view", view });
      const payload = this.applyPresentation(
        principal,
        executed.value.payload,
        baseRunId,
        undefined,
        presentation,
        { explicit: false, reusableCardId: baseRunId },
      );
      const comparison = unavailablePeriod(payload, business, error);
      return {
        value: {
          ok: true,
          payload: capabilities({ ...payload, comparison }, new Map()),
        },
        audit: { ...executed.audit, run_id: payload.run_id },
      };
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
    const { value: result } = await this.replayArtifact(
      principal,
      {
        artifact_id: artifact.id,
        ...(vintage && { vintage_override: "latest" }),
      },
      { upgradeLogic: logic },
      envelope,
    );
    if (!result.ok)
      throw kernelErrors.diagnostics(
        "升级后的卡片无法在当前权限与治理策略下运行，已保持原锁定",
        result.diagnostics,
      );
    const { payload, resolved_pins } = result;
    const card = await this.cards.open(principal, payload.run_id, { envelope });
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
          ...viewLogic(payload.view_spec),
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
    const { runtime, served } = this.runtime(principal, envelope, (latest) =>
      this.resolveSaved(principal, saved, latest),
    );
    try {
      const compared = await comparePinnedToLatest(runtime);
      const { drift } = await this.views.getArtifact(principal, artifactId);
      const { latest, pinned, ...comparison } = compared;
      return {
        value: { ...comparison, latest: latest.payload, pinned: pinned.payload, drift },
        audit: served(latest.payload, pinned.payload),
      };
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
  ): Promise<DimensionValues> {
    const entry = { action: "list_dimension_values" };
    return this.audit.audited(principal, envelope, entry, async () => {
      const input = dimensionValuesInput.parse(unwrapJsonInput(rawInput, "input"));
      const ctx = await this.contexts.live(principal);
      return this.probed(ctx, input, input.source_ids, input.column, envelope);
    });
  }

  /** Opens a card once and pins dimension probing to its recorded org scope after live admission. */
  async openCardForProbe(principal: Principal, run_id: string, live?: RequestContext) {
    const opened = await this.cards.open(principal, run_id, { live });
    // Admission has proved the live grant covers the recorded scope; stay bound to the card's population.
    const scopedLive: RequestContext = {
      ...opened.live,
      analysisFor: (view) => ({
        ...opened.live.analysisFor(view),
        org_clauses: opened.run.viewer.org_clauses,
      }),
    };
    return {
      live: scopedLive,
      composed: opened.composed,
      scope: { org_scope: opened.run.view_spec.org_scope, replay: true as const },
    };
  }

  /** Resolves the governed sources for probing `column` on an already-opened card probe. */
  probeSourcesForColumn(
    probe: Awaited<ReturnType<QueryExecutionService["openCardForProbe"]>>,
    column: string,
  ) {
    return filterSourceIds(
      probe.composed.parts.map((p) => p.checked),
      visibleSources(probe.live),
      probe.composed.columns,
      column,
    );
  }

  /** Candidate values of `column` for a card, under the organization scope the card ran in. */
  async listCardDimensionValues(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<DimensionValues> {
    const entry = {
      action: "list_dimension_values",
      run_id: requestedId(rawInput, "run_id"),
    };
    return this.audit.audited(principal, envelope, entry, async () => {
      const { run_id, column } = cardDimensionValuesInput.parse(unwrapJsonInput(rawInput, "input"));
      const probe = await this.openCardForProbe(principal, run_id);
      const sources = this.probeSourcesForColumn(probe, column);
      return this.probed(probe.live, probe.scope, sources, column, envelope);
    });
  }

  /** `dimensionValues` as an action of its own, recorded with the column it probed. */
  private async probed(
    ctx: RequestContext,
    scope: CandidateScope,
    sources: readonly string[],
    column: string,
    envelope: ExecutionEnvelope,
  ): Promise<Audited<DimensionValues>> {
    const { org_scope } = scope;
    const request: AuditRequest = {
      kind: "dimension_values",
      column,
      sources: [...sources],
      ...(org_scope && { org_scope }),
    };
    this.audit.probing(envelope, request);
    const accessed = new Set<string>();
    const all = await this.dimensionValues(ctx, scope, sources, column, envelope, accessed);
    const values = all.slice(0, MAX_DIMENSION_CANDIDATES);
    return {
      value: { column, values, truncated: all.length > values.length },
      audit: { row_count: values.length, accessed_sources: [...accessed].sort(), request },
    };
  }

  /**
   * Every governed value of `column` that `scope` admits in `ctx`; the action that asks for them
   * records it.
   */
  async dimensionValues(
    ctx: RequestContext,
    scope: CandidateScope,
    sourceIds: readonly string[],
    column: string,
    envelope: ExecutionEnvelope,
    accessed?: Set<string>,
  ): Promise<Scalar[]> {
    if (!scope.replay) this.authored(ctx, scope.org_scope);
    const viewer = ctx.analysisFor(scope);
    const { catalog, manifest } = ctx.pkg;
    const projected = new Map(ctx.projectCatalog().sources.map((s) => [s.id, s]));
    const eligible = [...new Set(sourceIds)].flatMap((id) => {
      const spec = own(catalog.sources, id);
      const vis = projected.get(id);
      if (!spec || !vis) return [];
      const col = vis.columns.find((c) => c.name === column && c.enumerable);
      if (!col) return [];
      return [{ spec, vis, col }];
    });
    if (!eligible.length) return [];
    if (!scope.replay && scope.org_scope?.length) {
      const issue = scopeDiagnostic(
        ctx,
        scope.org_scope,
        orgScopeSources(eligible.map(({ spec }) => spec)),
      );
      if (issue) throw new KernelError([issue]);
    }
    const closedDomain = commonClosedDomain(eligible.map(({ col }) => col.ordered_values));
    if (closedDomain && !closedDomain.length) return [];
    if (
      closedDomain &&
      eligible.some(
        ({ col, vis }) => col.ordered_values?.length && vis.privacy_tier !== "strict_anonymous",
      )
    )
      return closedDomain;
    const allowed = closedDomain && new Set<Scalar>(closedDomain);
    const budgeted = this.gate.budgeted(envelope);
    const counts = new Map<Scalar, number>();
    let answered = false;
    let refusal: KernelDiagnostic[] | undefined;
    for (const { spec, vis } of eligible) {
      const anonymous = vis.privacy_tier === "strict_anonymous";
      // A card may look back to groups since dissolved, so every period offers its values. Anonymous
      // answers stay with the latest wave: pooled waves would lift a small group over the threshold.
      const time = anonymous
        ? ({ mode: "latest_on_or_before", point: { kind: "clock" } } as const)
        : ({ mode: "all_history" } as const);
      const unit = parseUnit(
        anonymous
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
                  source: spec.id,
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
                { id: "base", op: "scan", source: spec.id, time },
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
          viewer,
          clock: { kind: "latest" },
          manifest,
          require_aggregated: true,
          onDataRead: (readSources) => {
            this.audit.recordAccessedSources(envelope, readSources);
            for (const sourceId of readSources) accessed?.add(sourceId);
          },
        }),
      );
      if (!run.ok) {
        refusal ??= run.diagnostics;
        continue;
      }
      answered = true;
      for (const entry of run.result.rows.flatMap((row) => {
        const cell = row[column];
        const count = row.n;
        if (
          !cell ||
          cell.suppressed ||
          !count ||
          count.suppressed ||
          (typeof cell.value !== "string" && typeof cell.value !== "boolean") ||
          (allowed && !allowed.has(cell.value))
        )
          return [];
        return [{ value: cell.value, count: typeof count.value === "number" ? count.value : 0 }];
      }))
        counts.set(entry.value, (counts.get(entry.value) ?? 0) + entry.count);
    }
    if (refusal && !answered)
      throw kernelErrors.diagnostics("当前权限与治理策略下无法列出候选取值", refusal);
    if (closedDomain) return closedDomain.filter((v) => counts.has(v));
    return [...counts]
      .map(([value, count]) => ({ value, count }))
      .toSorted(
        (a, b) => b.count - a.count || String(a.value).localeCompare(String(b.value), "zh-CN"),
      )
      .map((entry) => entry.value);
  }

  /**
   * Always recomputes. Omitted `compare_to` replays business comparisons, baseline and metric slices.
   * One-off run and latest comparisons do not carry over. Explicit null clears any comparison.
   */
  async rerunCard(
    principal: Principal,
    raw: unknown,
    options?: { hostContext?: boolean },
    envelope: ExecutionEnvelope = {},
  ): Promise<QueryResult> {
    const entry = { action: "card_rerun", run_id: requestedId(raw, "run_id") };
    return this.audit.audited(principal, envelope, entry, async () => {
      const { run_id, params, measure, group_by, filters, require_same_org_scope, ...edits } =
        rerunCardInput.parse(unwrapJsonInput(raw, "input"));
      const run = this.store.getRun(principal, run_id);
      if (require_same_org_scope) {
        const effective = (scope: ViewSpec["org_scope"] | null) =>
          orgClauses(principal.orgScope, scope ?? undefined);
        const check = (side: KernelRunRecord, after: OrgClause[]) => {
          if (!sameOrgClauses(after, side.viewer.org_clauses))
            throw kernelErrors.conflict(ATTRIBUTION_SCOPE_CHANGED);
        };
        const scope = effective(
          edits.org_scope === undefined ? run.view_spec.org_scope : edits.org_scope,
        );
        check(run, scope);
        if (run.comparison) {
          const reference = this.store.getRun(principal, run.comparison.reference_run_id);
          const peer =
            edits.compare_to === undefined
              ? (run.view_spec.compare_to ?? replayedComparison(run.comparison))
              : edits.compare_to;
          if (!peer) check(reference, effective(reference.view_spec.org_scope));
          else if (typeof peer === "string" && !["mom", "yoy", "baseline", "latest"].includes(peer))
            check(reference, this.store.getRun(principal, peer).viewer.org_clauses);
          else if (typeof peer === "object" && "org_scope" in peer && peer.org_scope !== undefined)
            check(reference, effective(peer.org_scope));
          else check(reference, scope);
        }
      }
      return this.evaluate(
        principal,
        {
          ...edits,
          from: run_id,
          group_by: unwrapJsonInput(group_by, "group_by"),
          filters: unwrapJsonInput(filters, "filters"),
        },
        { params: paramsFrom(params), measure, rerun: true, hostContext: options?.hostContext },
        envelope,
      );
    });
  }
}
