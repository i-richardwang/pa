import { randomUUID } from "node:crypto";
import type { DuckDBInstance } from "@duckdb/node-api";
import {
  type AnalysisUnit,
  canonical,
  type ClockBinding,
  type ClockSpec,
  type ComposedView,
  diagnostic,
  executeUnit,
  graphOrgSources,
  isReservedMetricId,
  KernelError,
  narrowViewOrg,
  normalizePresentation,
  openingView,
  type PresentationPayload,
  type RelativeClockSpec,
  resolveArtifactClock,
  resolvePresentation,
  summarizePlotSpec,
  summarizeResolvedPlot,
  type TrustBadge,
  typeCheckAnalysis,
  type UnitRegistry,
  unwrapJsonInput,
  type ViewMetricRef,
  type ViewSpec,
} from "@pa/kernel";
import type { OrgScopeSource } from "@pa/kernel/protocol";
import type { z } from "zod";
import { ValidationError } from "../platform/errors.ts";
import { validateOrgSelection } from "../platform/governance.ts";
import type { Principal } from "../platform/principal.ts";
import type { ViewFollows, ViewOpening } from "../protocol/agent.ts";
import {
  type ArtifactPinModes,
  type ArtifactView,
  canFollowLogic,
  classifyPinIntent,
  isArtifactFullyLocked,
  type LogicPin,
  type PinModes,
  pinnedLogic,
  pinsForIntent,
  relativeClockOf,
  type ResolvedPins,
} from "../protocol/artifacts.ts";
import { type BoardSummary, suggestTileSize } from "../protocol/boards.ts";
import type { UnitOfWork } from "../storage/unit_of_work.ts";
import { type Audited, type AuditService, requestedId } from "./audit_service.ts";
import { type CardAccess, cardSources, type OpenCard } from "./card_access.ts";
import { comparedCard, projectRun } from "./card_projection.ts";
import { KernelRequestError, kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope, ExecutionGate } from "./execution.ts";
import { artifactRunInput, relativeClock, saveArtifactInput, saveViewInput } from "./inputs.ts";
import { localUnit } from "./metric_definition.ts";
import type { PublicationManager } from "./publication_manager.ts";
import { compareBusiness, prepareQueryView, referenceView, resolveFixedClock } from "./query.ts";
import type { KernelArtifactRecord } from "./records.ts";
import {
  archivedDepsOfRef,
  localUnitsOf,
  type RequestContext,
  type RequestContexts,
} from "./request_context.ts";
import type { KernelStore } from "./store.ts";
import type { UnitRepository } from "./unit_repository.ts";
import {
  artifactSpec,
  assertReplayableMetrics,
  frozenClock,
  executionDigest,
  metricPins,
  prepareView,
  viewDrift,
  visibleView,
} from "./views.ts";
import {
  commitWrite,
  type Guard,
  planWrite,
  type Wording,
  type WriteRequest,
} from "./write_plan.ts";

const TRAILING: Record<"latest" | "last_6_months" | "last_12_months", RelativeClockSpec> = {
  latest: { kind: "latest" },
  last_6_months: { kind: "trailing", count: 6, unit: "month" },
  last_12_months: { kind: "trailing", count: 12, unit: "month" },
};

function relativeClockFrom(raw: unknown): z.infer<typeof relativeClock> | undefined {
  if (raw === undefined) return undefined;
  const unwrapped = unwrapJsonInput(raw, "relative_clock");
  const parsed = relativeClock.safeParse(unwrapped);
  if (!parsed.success)
    throw kernelErrors.validation(
      'relative_clock 不合法，请传 {"kind":"latest"} 或 {"kind":"trailing","count":12,"unit":"month"}',
    );
  return parsed.data;
}

function savedClockPin(
  { clock_pin: pin }: Pick<KernelArtifactRecord, "clock_pin">,
  relative = pin.mode === "relative",
): ClockBinding {
  return relative
    ? { mode: "relative", spec: pin.relative ?? { kind: "latest" } }
    : { mode: "fixed", spec: frozenClock(pin.clock_spec, pin.resolved_points) };
}

/** Replays and edits both read the saved intention on the publication admitted for this run. */
function composeArtifact(
  ctx: RequestContext,
  artifact: ViewDraft,
  logic: "pinned" | "latest" | "upgrade" = artifact.logic_pin.mode === "follow"
    ? "latest"
    : "pinned",
) {
  const { registry, pkg } = ctx;
  const pin = savedClockPin(artifact);
  const spec = artifactSpec(ctx, artifact, logic);
  assertReplayableMetrics(ctx, spec.metrics);
  const composed = prepareView(ctx, spec, pin.mode === "fixed" ? pin.spec : { kind: "latest" });
  if (
    logic === "pinned" &&
    artifact.logic_pin.logic_digest !==
      executionDigest(composed.unit, registry, pkg.catalog, composed.view_spec)
  )
    throw kernelErrors.unreplayable("固定的口径已无法原样重算，升级到最新口径后才能查看");
  if (pin.mode === "fixed" || pin.spec.kind === "latest") return composed;
  const clock = resolveArtifactClock(pin, composed.unit, registry, pkg.manifest);
  return prepareView(ctx, composed.view_spec, clock);
}

type UnitRef = Pick<ViewMetricRef, "unit_id" | "version">;

function resolveForCopy(registry: UnitRegistry, ref: UnitRef) {
  const unit = registry.resolve(ref.unit_id, ref.version);
  if (!unit) throw kernelErrors.notFound("无法复制视图所引用的指标");
  return unit;
}

/**
 * A view as it will be stored, with every pin resolved. It names the metrics the card ran; storing
 * it puts the caller's own copies in place of those they do not own.
 */
export type ViewDraft = Pick<
  KernelArtifactRecord,
  "visibility" | "view_spec" | "logic_pin" | "vintage_pin" | "clock_pin"
>;

type ArtifactState = Pick<
  ArtifactView,
  | "id"
  | "title"
  | "description"
  | "visibility"
  | "view_spec"
  | "logic_pin"
  | "vintage_pin"
  | "clock_pin"
  | "updated_at"
>;

const publicPin = ({ mode, metrics, logic_digest }: LogicPin): LogicPin => ({
  mode,
  metrics,
  logic_digest,
});

/** A card its owner may save, and the view that saving it stores. */
interface PreparedSave {
  readonly card: OpenCard;
  readonly wording: Wording;
  readonly draft: ViewDraft;
  /** Exact replay payload under `draft`'s target pins, shared with `openingOf`. */
  readonly targetPayload?: PresentationPayload;
  /** Guards covering the source run, publication targets and resolved metric logic. */
  readonly guards: readonly Guard[];
  /** Stores the view; belongs in the transaction of the write that includes it. */
  save(): Audited<ArtifactView>;
}

/** How a view follows its data, as whoever approves it reads it. */
export function followsOf(
  { logic_pin, vintage_pin, clock_pin }: ArtifactPinModes,
  status: TrustBadge,
): ViewFollows {
  const modes: PinModes = {
    logic_mode: logic_pin.mode,
    vintage_mode: vintage_pin.mode,
    clock_mode: clock_pin.mode,
  };
  const follows = classifyPinIntent(modes, status);
  if (follows === "custom") return { follows, ...modes };
  return { follows: follows === "snapshot" ? "pinned" : follows };
}

/** How the view a run is saved as opens, as whoever approves it reads it. */
export function openingOf(
  { view_spec }: ViewDraft,
  { payload }: OpenCard,
  targetPayload?: PresentationPayload,
): { opens?: ViewOpening } {
  const { presentation } = view_spec;
  const view = openingView(presentation);
  if (!view) return {};
  const target =
    targetPayload ?? (view_spec.compare_to ? payload : { ...payload, comparison: undefined });
  if (view === "chart" && presentation?.plot) {
    const { verdict } = resolvePresentation(target, presentation);
    const summary =
      verdict.status === "ok" && verdict.mode === "chart"
        ? verdict.summary
        : verdict.status === "insufficient_data" && verdict.plot
          ? summarizeResolvedPlot(target, verdict.plot)
          : summarizePlotSpec(target.columns, presentation.plot);
    return { opens: { view, summary } };
  }
  return { opens: { view } };
}

/** The view `card` shows, under `modes`; a clock that moves follows `relative`. */
function draftOf(
  { run, ctx, payload }: OpenCard,
  visibility: ViewDraft["visibility"],
  { logic_mode, vintage_mode, clock_mode }: PinModes,
  relative?: RelativeClockSpec,
): ViewDraft {
  const { clock_points } = run.values.meta;
  return {
    visibility,
    view_spec: { ...payload.view_spec, space: visibility === "shared" ? "shared" : "personal" },
    logic_pin: logicPinOf({ run, ctx }, logic_mode),
    vintage_pin: {
      mode: vintage_mode,
      publication_version: run.publication_version,
      effective_watermarks: run.values.effective_watermarks,
    },
    clock_pin: {
      mode: clock_mode,
      clock_spec: relative ? run.clock : frozenClock(run.clock, clock_points),
      ...(relative && { relative }),
      resolved_points: clock_points,
    },
  };
}

/**
 * Drops a stored `presentation` only when it is structurally `invalid` on the exact
 * replay payload (e.g. a frozen report or upgraded metric whose structure no longer supports the
 * old plot), preserving valid and temporarily `insufficient_data` plots intact.
 */
function sanitizeDraftPresentation(payload: PresentationPayload, view_spec: ViewSpec): ViewSpec {
  if (!view_spec.presentation) return view_spec;
  const { verdict } = resolvePresentation(payload, view_spec.presentation);
  if (verdict.status !== "invalid") return view_spec;
  const { presentation: _, ...rest } = view_spec;
  return rest;
}

/** The view `card` shows with nothing left to move. */
export const lockedDraft = (card: OpenCard, visibility: ViewDraft["visibility"]): ViewDraft => {
  const draft = draftOf(card, visibility, pinsForIntent("snapshot", card.run.unit.status));
  return { ...draft, view_spec: sanitizeDraftPresentation(card.payload, draft.view_spec) };
};

/** The logic `card` ran: one pin per metric of its view and the run's digest. */
const logicPinOf = (
  { run, ctx }: Pick<OpenCard, "run" | "ctx">,
  mode: LogicPin["mode"],
): KernelArtifactRecord["logic_pin"] => ({
  mode,
  metrics: metricPins(ctx.registry, run.view_spec),
  params: run.params,
  logic_digest: run.governance.logic_digest,
});

/** Saved views: three independent pins over a run's view, their copies and their replays. */
export class ViewService {
  private readonly store: KernelStore;
  private readonly units: UnitRepository;
  private readonly contexts: RequestContexts;
  private readonly cards: CardAccess;
  private readonly publications: PublicationManager;
  private readonly audit: AuditService;
  private readonly work: UnitOfWork;
  private readonly instance: DuckDBInstance;
  private readonly gate: ExecutionGate;
  private readonly maxResultRows: number;
  constructor(
    store: KernelStore,
    units: UnitRepository,
    contexts: RequestContexts,
    cards: CardAccess,
    publications: PublicationManager,
    audit: AuditService,
    work: UnitOfWork,
    instance: DuckDBInstance,
    gate: ExecutionGate,
    maxResultRows: number,
  ) {
    this.store = store;
    this.units = units;
    this.contexts = contexts;
    this.cards = cards;
    this.publications = publications;
    this.audit = audit;
    this.work = work;
    this.instance = instance;
    this.gate = gate;
    this.maxResultRows = maxResultRows;
  }

  private commit<T>(principal: Principal, envelope: ExecutionEnvelope, request: WriteRequest<T>) {
    return commitWrite({ audit: this.audit, work: this.work }, principal, envelope, request);
  }

  findArtifact(p: Principal, id: string) {
    return this.store.findArtifact(p, id);
  }

  /** The run a view is saved from, while its caller holds it and may read the view it replayed. */
  runGuard(principal: Principal, { id }: OpenCard["run"]): Guard<string> {
    return {
      planned: id,
      now: () => {
        const { artifact_id } = this.store.getRun(principal, id).governance;
        if (artifact_id) this.store.getArtifact(principal, artifact_id);
        return id;
      },
    };
  }

  /** A saved view's full editable and pinned state, catching even same-millisecond changes. */
  private artifactState(a: ArtifactState) {
    return {
      id: a.id,
      title: a.title,
      description: a.description ?? null,
      visibility: a.visibility,
      view_spec: a.view_spec,
      logic_pin: publicPin(a.logic_pin),
      vintage_pin: a.vintage_pin,
      clock_pin: a.clock_pin,
      updated_at: a.updated_at,
    };
  }

  /** A saved view as it stood when planned; nothing once it is archived or no longer readable. */
  artifactGuard(principal: Principal, artifact: ArtifactState) {
    const now = () => {
      const live = this.store.findArtifact(principal, artifact.id);
      return live && !live.archived_at ? this.artifactState(live) : null;
    };
    return { planned: this.artifactState(artifact), now } satisfies Guard;
  }

  /**
   * Stores `draft` as a view of the caller's own, keeping reachable run-local definitions embedded on
   * the view without registering them in `kernel_unit`. When saving from another owner's shared
   * view, any private metrics referenced directly or called inside local definitions are copied
   * into the caller's personal space so the saved view never depends on another owner's private
   * metrics.
   */
  insertDraft(
    principal: Principal,
    { run, ctx }: OpenCard,
    { view_spec, logic_pin, ...draft }: ViewDraft,
    { title, description }: Wording,
  ): KernelArtifactRecord {
    const reachableLocals = localUnitsOf(ctx, view_spec);
    if (!run.governance.artifact_id) {
      return this.store.insertArtifact({
        ...draft,
        id: randomUUID(),
        owner_id: principal.userId,
        title,
        ...(description && { description }),
        view_spec: {
          ...view_spec,
          title,
          description,
        },
        ...(reachableLocals.length && { local_units: reachableLocals }),
        logic_pin,
      });
    }
    const copyUnit = this.unitCopier(principal, ctx);
    const localIdMap = new Map<string, AnalysisUnit>();
    const copiedLocals: AnalysisUnit[] = [];
    for (const unit of reachableLocals) {
      let changed = false;
      const nodes = unit.nodes.map((node) => {
        if (node.op !== "call") return node;
        const copied = copyUnit(node);
        if (copied.unit_id === node.unit_id && copied.version === node.version) return node;
        changed = true;
        return {
          ...node,
          unit_id: copied.unit_id,
          ...(copied.version !== undefined && { version: copied.version }),
        };
      });
      const rewritten = changed ? localUnit({ ...unit, nodes }) : unit;
      localIdMap.set(unit.id, rewritten);
      copiedLocals.push(rewritten);
    }
    copiedLocals.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const owned = <R extends UnitRef>(refs: R[]) =>
      refs.map((ref) => {
        const local = localIdMap.get(ref.unit_id);
        if (local) return { ...ref, unit_id: local.id, version: local.version };
        return { ...ref, ...copyUnit(ref) };
      });
    return this.store.insertArtifact({
      ...draft,
      id: randomUUID(),
      owner_id: principal.userId,
      title,
      ...(description && { description }),
      view_spec: {
        ...view_spec,
        title,
        description,
        metrics: owned(view_spec.metrics),
      },
      ...(copiedLocals.length && { local_units: copiedLocals }),
      logic_pin: { ...logic_pin, metrics: owned(logic_pin.metrics) },
    });
  }

  /** Moves pins of `artifact`, or of the caller's copy of it, to what `card` ran; returns its id. */
  upgrade(
    principal: Principal,
    artifact: KernelArtifactRecord,
    card: OpenCard,
    board: Pick<BoardSummary, "visibility" | "preset">,
    { copyOnWrite, logic, vintage }: { copyOnWrite: boolean; logic: boolean; vintage: boolean },
  ): string {
    const { run } = card;
    // A dependency can be archived after the preview. Rebuild eligibility under the write lock
    // from the original artifact and check the exact revision that ran, even for board copies.
    const ctx = this.contexts.on(principal, card.ctx.pkg, card.live.pkg, {
      artifact,
      latestLogic: logic,
    });
    assertReplayableMetrics(ctx, card.payload.view_spec.metrics, () => {
      throw kernelErrors.conflict("升级所需的指标已归档，已保持原锁定，请刷新后重试");
    });
    const latest = draftOf(card, board.visibility, {
      logic_mode: artifact.logic_pin.mode,
      vintage_mode: artifact.vintage_pin.mode,
      clock_mode: artifact.clock_pin.mode,
    });
    const pins = {
      logic_pin:
        logic || copyOnWrite
          ? latest.logic_pin
          : { ...artifact.logic_pin, logic_digest: run.governance.logic_digest },
      vintage_pin: vintage ? latest.vintage_pin : artifact.vintage_pin,
      clock_pin: artifact.clock_pin,
    };
    if (board.preset === "report" && !isArtifactFullyLocked(pins))
      throw kernelErrors.conflict("定稿后的卡片必须保持逻辑、数据版本与观察时钟全部锁定");
    if (copyOnWrite) {
      const view_spec = sanitizeDraftPresentation(card.payload, latest.view_spec);
      return this.insertDraft(principal, card, { ...latest, view_spec, ...pins }, artifact).id;
    }
    const view_spec = sanitizeDraftPresentation(
      card.payload,
      logic ? card.payload.view_spec : artifact.view_spec,
    );
    const local_units = logic ? localUnitsOf(card.ctx, view_spec) : artifact.local_units;
    this.store.updateArtifactPins(principal.userId, {
      id: artifact.id,
      view_spec,
      ...(local_units?.length && { local_units }),
      ...pins,
    });
    return artifact.id;
  }

  /**
   * Copies another owner's uncertified units into the caller's personal space together with every
   * foreign uncertified unit they call, each once however many callers share it. Certified units
   * and units already owned by the caller are kept in place without duplicating.
   */
  private unitCopier(principal: Principal, ctx: RequestContext) {
    const copies = new Map<AnalysisUnit, UnitRef>();
    const own = (ref: UnitRef): UnitRef => {
      const unit = resolveForCopy(ctx.registry, ref);
      if (unit.status === "certified" || ctx.ownRegistry.resolve(unit.id, unit.version)) return ref;
      let copy = copies.get(unit);
      if (!copy) {
        const nodes = unit.nodes.map((node) => {
          if (node.op !== "call") return node;
          const { unit_id, version } = own(node);
          return { ...node, unit_id, ...(version !== undefined && { version }) };
        });
        const prefix = unit.id.slice(0, 40);
        const id = this.units.newPersonalId(
          ctx.units,
          isReservedMetricId(prefix) ? undefined : prefix,
        );
        this.units.registerUnit(
          principal.userId,
          { ...unit, id, space: "personal", nodes },
          ctx.units,
        );
        copy = { unit_id: id, version: unit.version };
        copies.set(unit, copy);
      }
      return copy;
    };
    return own;
  }

  private artifactContext(
    principal: Principal,
    a: KernelArtifactRecord,
    ctx: RequestContext,
  ): RequestContext {
    const localUnits = new Map(ctx.localUnits);
    for (const unit of a.local_units ?? []) localUnits.set(unit.id, unit);
    return {
      ...ctx,
      localUnits,
      registry: this.units.resolverForArtifact(principal, a, ctx.units),
    };
  }

  private readableArtifact(
    principal: Principal,
    a: KernelArtifactRecord,
    ctx: RequestContext,
  ): ArtifactView | undefined {
    const own = this.artifactContext(principal, a, ctx);
    return visibleView(own, a.view_spec) ? this.artifactView(principal, a, own) : undefined;
  }

  /** `ctx` resolves the units of `a`. */
  private artifactView(
    principal: Principal,
    a: KernelArtifactRecord,
    ctx: RequestContext,
  ): ArtifactView {
    let drift: ArtifactView["drift"];
    try {
      drift = viewDrift(ctx, a, savedClockPin(a));
    } catch (error) {
      drift = {
        status: "unavailable",
        message:
          error instanceof KernelError
            ? error.diagnostics.map((d) => d.message).join("；")
            : "无法解析视图引用的单元",
      };
    }
    return {
      id: a.id,
      title: a.title,
      ...(a.description && { description: a.description }),
      owner: a.owner_id === principal.userId ? "self" : "shared",
      visibility: a.visibility,
      view_spec: a.view_spec,
      logic_pin: publicPin(a.logic_pin),
      vintage_pin: a.vintage_pin,
      clock_pin: a.clock_pin,
      archived: a.archived_at !== null,
      updated_at: a.updated_at,
      drift,
    };
  }

  /** What a request by intent writes: a view to archive, or a run to save under its pins. */
  byIntent(principal: Principal, raw: unknown): WriteRequest<ArtifactView> {
    const {
      action,
      view_id,
      run_id,
      intent,
      trailing_window,
      advanced_pins,
      visibility,
      ...input
    } = saveViewInput.parse(raw);
    if (action === "archive") return this.archival(principal, view_id!);
    const { unit, values } = this.store.getRun(principal, run_id!);
    const resolvedIntent = intent ?? "live";
    const pins =
      resolvedIntent === "custom"
        ? advanced_pins!
        : pinsForIntent(
            resolvedIntent,
            unit.status,
            trailing_window ? TRAILING[trailing_window] : relativeClockOf(values),
          );
    return this.saving(principal, {
      ...input,
      run_id: run_id!,
      visibility: visibility ?? "private",
      ...pins,
    });
  }

  async saveViewByIntent(principal: Principal, raw: unknown, envelope: ExecutionEnvelope = {}) {
    return this.commit(principal, envelope, this.byIntent(principal, raw));
  }

  /** One of the caller's runs saved as a view under three independent pins. */
  saving(principal: Principal, raw: unknown): WriteRequest<ArtifactView> {
    return {
      entry: { action: "artifact_save", run_id: requestedId(raw, "run_id") },
      plan: async (envelope) => {
        const { run_id, ...input } = saveArtifactInput.parse(raw);
        const { card, wording, draft, targetPayload, guards } = await this.prepareSave(
          principal,
          { run_id, ...input },
          envelope,
        );
        const { run } = card;
        return planWrite({
          kind: "view.save",
          effect: "mutate",
          base: draft,
          guards,
          wording,
          editable: ["title", "description"],
          describe: ({ description }) => ({
            run_id,
            source_title: run.view_spec.title,
            ...(description && { description }),
            visibility: draft.visibility,
            ...(input.drop_comparison && { comparison_dropped: true as const }),
            ...followsOf(draft, run.unit.status),
            ...openingOf(draft, card, targetPayload),
          }),
          store: (base, words) => {
            const { value, audit } = this.keep(principal, card, base, words);
            return { value: () => value, audit };
          },
        });
      },
    };
  }

  saveArtifact(
    principal: Principal,
    raw: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<ArtifactView> {
    return this.commit(principal, envelope, this.saving(principal, raw));
  }

  /**
   * Validates replayability under `draft`'s target pins via `composeArtifact` + `typeCheck`, and
   * when `needPayload` is true returns the exact payload for presentation validation
   * and proposal summary (reusing the source card only when vintage, logic digest, clock labels,
   * viewer org scope, params, suppression and row cap match).
   */
  private async resolveReplayTarget(
    principal: Principal,
    card: OpenCard,
    draft: ViewDraft,
    envelope: ExecutionEnvelope = {},
    options: { needPayload: boolean } = { needPayload: true },
  ): Promise<{ targetPayload?: PresentationPayload; guards: readonly Guard[] }> {
    envelope.signal?.throwIfAborted();
    const liveCtx = await this.contexts.live(principal);
    const publicationTarget = liveCtx.pkg.publication_dir;
    const latestLogic = draft.logic_pin.mode === "follow";
    const latestVintage = draft.vintage_pin.mode === "latest";
    const pkg = latestVintage
      ? liveCtx.pkg
      : await this.publications.snapshotForVintage(draft.vintage_pin.publication_version);
    envelope.signal?.throwIfAborted();
    const buildReplayContext = () => {
      const origin = card.run.governance.artifact_id
        ? this.store.findArtifact(principal, card.run.governance.artifact_id)
        : undefined;
      return this.contexts.on(principal, pkg, liveCtx.pkg, {
        ...(origin && { artifact: origin }),
        ...(card.run.local_units?.length && { localUnits: card.run.local_units }),
        latestLogic,
      });
    };
    const runCtx = buildReplayContext();
    const { presentation: _, ...targetView } = draft.view_spec;
    let composed: ComposedView;
    try {
      composed = composeArtifact(runCtx, { ...draft, view_spec: targetView });
    } catch (error) {
      if (error instanceof KernelError) {
        throw kernelErrors.diagnostics("目标视图在保存后的口径或时点下无法执行", error.diagnostics);
      }
      throw error;
    }
    const captureLogic = (ctx: RequestContext, resolved?: ComposedView) => {
      const current = resolved ?? composeArtifact(ctx, { ...draft, view_spec: targetView });
      return {
        logic_digest: executionDigest(
          current.unit,
          ctx.registry,
          ctx.pkg.catalog,
          current.view_spec,
        ),
        metrics: metricPins(ctx.registry, current.view_spec),
        columns: current.columns,
        measures: current.reading.measures.map(({ key, title, value_unit }) => ({
          key,
          title,
          ...(value_unit && { value_unit }),
        })),
        archived: current.view_spec.metrics.flatMap((m) =>
          archivedDepsOfRef(ctx.registry, ctx.archivedPersonal, m),
        ),
      };
    };
    const plannedLogic = captureLogic(runCtx, composed);
    const guards: Guard[] = [
      { planned: publicationTarget, now: () => this.contexts.livePublicationTarget() },
      ...(!latestVintage
        ? [
            {
              planned: pkg.publication_dir,
              now: () => this.publications.vintageTarget(draft.vintage_pin.publication_version),
            },
          ]
        : []),
      {
        planned: plannedLogic,
        now: () => {
          try {
            return captureLogic(buildReplayContext());
          } catch {
            return null;
          }
        },
      },
    ];
    const clock = composed.view_spec.clock ?? { kind: "latest" };
    const logicDigest = plannedLogic.logic_digest;
    const frame = {
      unit: composed.unit,
      catalog: pkg.catalog,
      policy: runCtx.policy,
      registry: runCtx.registry,
      viewer: runCtx.analysisFor(composed.view_spec),
      clock,
      manifest: pkg.manifest,
      params: composed.params,
      require_aggregated: true,
    };
    const check = typeCheckAnalysis(frame);
    if (!check.ok) {
      throw kernelErrors.diagnostics("目标视图在保存后的口径或时点下无法执行", check.diagnostics);
    }
    const business = composed.view_spec.compare_to;
    if (business) {
      try {
        const ref = referenceView(
          runCtx,
          composed,
          check.checked.clock.points.map((p) => p.label),
          business,
        ).composed;
        const verified = typeCheckAnalysis({
          ...frame,
          unit: ref.unit,
          clock: ref.view_spec.clock!,
          params: ref.params,
          viewer: runCtx.analysisFor(ref.view_spec),
        });
        if (!verified.ok) throw new KernelError(verified.diagnostics);
      } catch (error) {
        if (error instanceof KernelError)
          throw kernelErrors.diagnostics(
            "对照视图在保存后的口径或时点下无法执行",
            error.diagnostics,
          );
        throw error;
      }
    }
    if (!options.needPayload) {
      return { guards };
    }
    const maxRows = Math.min(envelope.maxRows ?? Infinity, this.maxResultRows);
    const targetClockLabels = check.checked.clock.points.map((p) => p.label);
    if (
      pkg.manifest.vintage === card.run.publication_version &&
      logicDigest === card.run.governance.logic_digest &&
      canonical(plannedLogic.metrics) === canonical(draft.logic_pin.metrics) &&
      canonical(targetClockLabels) === canonical(card.payload.meta.clock_points) &&
      canonical(frame.viewer.org_clauses) === canonical(card.run.viewer.org_clauses) &&
      canonical(check.checked.params) === canonical(card.run.params) &&
      canonical(check.checked.suppression) === canonical(card.run.governance.suppression) &&
      card.payload.rows.length <= maxRows
    ) {
      return {
        targetPayload: composed.view_spec.compare_to
          ? card.payload
          : { ...card.payload, comparison: undefined },
        guards,
      };
    }
    const execute = async (_ctx: RequestContext, side: ComposedView) => {
      const at = side.view_spec.clock!;
      const executed = await this.gate.run(envelope, (signal) =>
        executeUnit({
          ...frame,
          unit: side.unit,
          params: side.params,
          clock: at,
          viewer: runCtx.analysisFor(side.view_spec),
          signal,
          instance: this.instance,
          reading: side.reading,
          view_filters: side.view_filters,
          max_rows: maxRows,
          onDataRead: (sources) =>
            this.audit.recordAccessedSources(envelope, [...cardSources(card), ...sources]),
        }),
      );
      if (!executed.ok)
        throw kernelErrors.diagnostics(
          "目标视图在保存后的口径或时点下无法执行",
          executed.diagnostics,
        );
      const { result } = executed;
      const projection = projectRun({
        run: {
          id: card.run.id,
          view_spec: side.view_spec,
          clock: at,
          publication_version: pkg.manifest.vintage,
          values: {
            columns: result.columns,
            rows: result.rows,
            meta: result.meta,
            run_facts: result.run_facts,
            effective_watermarks: result.meta.effective_watermarks,
          },
        },
        ctx: runCtx,
        checked: result.checked,
        composed: side,
      });
      return { ok: true as const, ...projection };
    };
    const current = await execute(runCtx, composed);
    const targetPayload = business
      ? comparedCard(
          current,
          await compareBusiness({ execute }, runCtx, composed, current.payload, business),
        ).payload
      : current.payload;
    return { guards, targetPayload };
  }

  /** Authorizes the save of one of the caller's cards, down to the pins it stores. */
  async prepareSave(
    principal: Principal,
    input: z.output<typeof saveArtifactInput>,
    envelope: ExecutionEnvelope = {},
  ): Promise<PreparedSave> {
    envelope.signal?.throwIfAborted();
    const card = await this.cards.open(principal, input.run_id, { fallbackToCurrent: false });
    envelope.signal?.throwIfAborted();
    this.validateAddedOrgScope(principal, card);
    if (input.logic_mode === "follow" && !canFollowLogic(card.payload.trust_badge))
      throw kernelErrors.validation(
        "只有全部使用官方指标的视图才能跟随口径升级，请将 logic_mode 设为 pinned",
      );
    const relative =
      input.clock_mode === "relative"
        ? (relativeClockFrom(input.relative_clock) ?? relativeClockOf(card.run.values))
        : undefined;
    const {
      title = card.payload.title,
      description = card.payload.view_spec.description,
      presentation,
    } = input;
    const pinned = draftOf(card, input.visibility, input, relative);
    const effectivePresentation =
      presentation !== undefined ? presentation : card.payload.view_spec.presentation;
    const { targetPayload, guards: replayGuards } = await this.resolveReplayTarget(
      principal,
      card,
      pinned,
      envelope,
      { needPayload: effectivePresentation !== undefined },
    );
    this.audit.recordAccessedSources(envelope, cardSources(card));
    if (effectivePresentation !== undefined && targetPayload) {
      const { capabilities, verdict } = resolvePresentation(targetPayload, effectivePresentation);
      if (verdict.status === "invalid") {
        if (verdict.code === "DELTA_UNAVAILABLE" && card.payload.comparison) {
          throw kernelErrors.presentation(
            {
              ...verdict,
              message:
                "该诊断对比无法作为业务对照重放，无法以差值排行作为默认展示方式，请改用当前值排行或其他展示方式",
              suggestion:
                '请传 presentation 将 plot.value 改为 "current"（或省略），或改用表格、趋势图等不依赖对照的展示方式后再保存',
            },
            capabilities,
          );
        }
        throw kernelErrors.presentation(verdict, capabilities);
      }
    }
    const diagnosticComparison = Boolean(
      card.payload.comparison && !card.payload.view_spec.compare_to,
    );
    if (diagnosticComparison && !input.drop_comparison) {
      throw new KernelError([
        diagnostic(
          "PARAM_INVALID",
          "drop_comparison",
          "该卡片包含一次性诊断对比（无法随视图持久化重放），直接保存只会保留当前侧主结果并丢弃对比",
          "请先征得用户同意：若确认仅保存当前侧主结果，调用 save_view 并传 drop_comparison: true（加入看板请先保存视图再传 view_id）；若需持久化对比，请先用 query 的同比/环比/时间偏移或筛选切片重新对比后再保存",
          "ask_user",
        ),
      ]);
    }
    if (!diagnosticComparison && input.drop_comparison) {
      throw kernelErrors.validation(
        "当前卡片不包含需要丢弃的一次性诊断对比，无需传 drop_comparison",
      );
    }
    const normalized = presentation !== undefined ? normalizePresentation(presentation) : undefined;
    const wording = { title, ...(description?.trim() && { description: description.trim() }) };
    let view_spec = pinned.view_spec;
    if (presentation !== undefined) {
      if (normalized) {
        view_spec = { ...view_spec, presentation: normalized };
      } else {
        const { presentation: _, ...rest } = view_spec;
        view_spec = rest;
      }
    }
    const draft = { ...pinned, view_spec };
    const guards: readonly Guard[] = [this.runGuard(principal, card.run), ...replayGuards];
    return {
      card,
      wording,
      draft,
      guards,
      ...(targetPayload && { targetPayload }),
      save: () => {
        if (canonical(guards.map((g) => g.now())) !== canonical(guards.map((g) => g.planned))) {
          throw kernelErrors.conflict("状态已变化，请确认最新内容后再提交");
        }
        return this.keep(principal, card, draft, wording);
      },
    };
  }

  /**
   * Checks any `org_scope` clause not already inherited from the run's source view against the
   * caller's live org directory so viewport-narrowed replays cannot persist archived or
   * top-level-representative department ids as a new saved view.
   */
  private validateAddedOrgScope(principal: Principal, card: OpenCard) {
    const selections = (spec?: ViewSpec) => {
      const peer = spec?.compare_to;
      return {
        current: spec?.org_scope ?? [],
        reference: typeof peer === "object" && "org_scope" in peer ? (peer.org_scope ?? []) : [],
      };
    };
    const clauses = selections(card.payload.view_spec);
    if (!clauses.current.length && !clauses.reference.length) return;
    const sourceId = card.run.governance.source_view_id;
    const inherited = sourceId
      ? (this.store.findArtifact(principal, sourceId)?.view_spec ??
        card.ctx.pkg.views.find((v) => v.id === sourceId) ??
        card.live.pkg.views.find((v) => v.id === sourceId))
      : undefined;
    const previous = selections(inherited);
    const added = (["current", "reference"] as const).flatMap((side) => {
      const inheritedKeys = new Set(previous[side].map((clause) => canonical(clause)));
      return clauses[side].filter((clause) => !inheritedKeys.has(canonical(clause)));
    });
    if (!added.length) return;
    const directory = card.live.orgDirectory();
    try {
      for (const clause of added) validateOrgSelection(clause, directory);
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      throw kernelErrors.validation(error.message);
    }
  }

  private keep(
    principal: Principal,
    card: OpenCard,
    draft: ViewDraft,
    wording: Wording,
  ): Audited<ArtifactView> {
    const { live } = card;
    const artifact = this.insertDraft(principal, card, draft, wording);
    const { unit_id, unit_version } = pinnedLogic(artifact.logic_pin.metrics, artifact.view_spec);
    return {
      value: this.artifactView(
        principal,
        artifact,
        this.artifactContext(principal, artifact, live),
      ),
      audit: { target_id: artifact.id, unit_id, unit_version },
    };
  }

  /**
   * The save behind a board tile, its pins following the board's preset unless `intent` says
   * otherwise, and the room it takes.
   */
  async prepareTile(
    principal: Principal,
    {
      intent,
      ...input
    }: Pick<
      z.output<typeof saveViewInput>,
      "title" | "description" | "visibility" | "presentation"
    > & { run_id: string; intent?: "live" | "snapshot" },
    preset: BoardSummary["preset"],
    envelope: ExecutionEnvelope = {},
  ) {
    const { unit, values } = this.store.getRun(principal, input.run_id);
    const prepared = await this.prepareSave(
      principal,
      saveArtifactInput.parse({
        ...input,
        ...pinsForIntent(
          intent ?? (preset === "dashboard" ? "live" : "snapshot"),
          unit.status,
          relativeClockOf(values),
        ),
      }),
      envelope,
    );
    return { ...prepared, size: suggestTileSize(values) };
  }

  async listArtifacts(principal: Principal, search?: string): Promise<ArtifactView[]> {
    const ctx = await this.contexts.live(principal);
    return this.visibleArtifacts(principal, ctx, search);
  }
  visibleArtifacts(principal: Principal, ctx: RequestContext, search?: string) {
    return this.store
      .listArtifacts(principal, search)
      .flatMap((a) => this.readableArtifact(principal, a, ctx) ?? []);
  }

  async getArtifact(principal: Principal, artifactId: string): Promise<ArtifactView> {
    const ctx = await this.contexts.live(principal);
    const result = this.readableArtifact(
      principal,
      this.store.getArtifact(principal, artifactId),
      ctx,
    );
    if (!result) throw kernelErrors.notFound("已存视图不存在或无权访问");
    return result;
  }

  /** Renames, re-shares or restores the caller's own view. */
  async changeArtifact(
    p: Principal,
    id: string,
    patch: Parameters<KernelStore["changeArtifact"]>[2],
    envelope: ExecutionEnvelope = {},
  ): Promise<ArtifactView> {
    const action = "restore" in patch ? "artifact_restore" : "artifact_update";
    return this.audit.audited(p, envelope, { action, target_id: id }, async () => {
      const ctx = await this.contexts.live(p);
      return {
        value: this.work.atomic(() => {
          const live = this.ownedArtifact(p, id, "仅视图所有者可修改");
          if (!("restore" in patch)) {
            if (live.archived_at) throw kernelErrors.conflict("请先恢复已归档的视图");
            if (this.frozenOnBoard(live))
              throw kernelErrors.conflict("这个视图固定在看板里，请先从看板中移出再修改");
            if (
              live.visibility === "shared" &&
              patch.visibility === "private" &&
              this.store.liveBoardsShowing(id, { sharedOnly: true }).length
            )
              throw kernelErrors.conflict(
                "此视图正用于共享看板，不能改为仅自己可见；请先在对应看板中移除",
              );
          }
          const updated = this.store.changeArtifact(p, id, patch);
          return this.artifactView(p, updated, this.artifactContext(p, updated, ctx));
        }),
      };
    });
  }

  private ownedArtifact(p: Principal, id: string, refusal: string): KernelArtifactRecord {
    const artifact = this.store.getArtifact(p, id);
    if (artifact.owner_id !== p.userId) throw kernelErrors.forbidden(refusal);
    return artifact;
  }

  /**
   * A fully locked view shown on a live board is that board's frozen evidence: it changes only
   * through the board, which copies it first.
   */
  private frozenOnBoard(artifact: KernelArtifactRecord) {
    return isArtifactFullyLocked(artifact) && !!this.store.liveBoardsShowing(artifact.id).length;
  }

  /** The caller's own live view, as an in-place upgrade starts from it. */
  requireOwnedArtifact(p: Principal, id: string) {
    const artifact = this.ownedArtifact(p, id, "仅所有者可升级有效视图");
    if (artifact.archived_at) throw kernelErrors.forbidden("仅所有者可升级有效视图");
    return artifact;
  }

  /** Moves `artifact`'s pins to what `card` ran, unless it changed since `artifact` was read. */
  upgradeArtifact(
    p: Principal,
    {
      artifact,
      card,
      logic,
      vintage,
    }: { artifact: KernelArtifactRecord; card: OpenCard; logic: boolean; vintage: boolean },
  ) {
    return this.work.atomic(() => {
      const live = this.store.getArtifact(p, artifact.id);
      if (
        live.archived_at ||
        JSON.stringify(this.artifactState(live)) !== JSON.stringify(this.artifactState(artifact))
      )
        throw kernelErrors.conflict("视图已变化，请刷新");
      if (this.frozenOnBoard(live))
        throw kernelErrors.conflict("这个视图固定在看板里，请在那份看板中升级");
      return this.upgrade(
        p,
        artifact,
        card,
        { visibility: artifact.visibility, preset: "dashboard" },
        { copyOnWrite: false, logic, vintage },
      );
    });
  }

  /** The caller's own view leaving every list; boards that show it lose it. */
  archival(principal: Principal, id: string): WriteRequest<ArtifactView> {
    const archivable = () => {
      const artifact = this.ownedArtifact(principal, id, "只有视图所有者可以归档该视图");
      if (artifact.archived_at) throw kernelErrors.conflict("这个视图已归档");
      if (this.frozenOnBoard(artifact))
        throw kernelErrors.conflict("这个视图固定在看板里，请先从看板中移出再归档");
      return { ...artifact, boards: this.store.liveBoardsShowing(id) };
    };
    const state = (a = archivable()) => ({ ...this.artifactState(a), boards: a.boards });
    return {
      entry: { action: "artifact_archive", target_id: id },
      plan: async () => {
        const ctx = await this.contexts.live(principal);
        const artifact = archivable();
        const { title, boards } = artifact;
        const base = { target_kind: "view", target_id: id } as const;
        return planWrite({
          kind: "archive",
          effect: "destructive",
          base,
          guards: [{ planned: state(artifact), now: () => state() }],
          wording: { title },
          editable: [],
          describe: () => ({
            ...base,
            target_title: title,
            consequences: [
              "不再出现在列表里，也不能再添加到看板。",
              ...(boards.length ? ["正在展示它的看板会显示为视图不可用。"] : []),
            ],
          }),
          store: ({ target_id }) => {
            const archived = this.store.archiveArtifact(principal, target_id);
            return {
              value: () =>
                this.artifactView(
                  principal,
                  archived,
                  this.artifactContext(principal, archived, ctx),
                ),
            };
          },
        });
      },
    };
  }

  archiveArtifact(
    principal: Principal,
    id: string,
    envelope: ExecutionEnvelope = {},
  ): Promise<ArtifactView> {
    return this.commit(principal, envelope, this.archival(principal, id));
  }

  /** A source can supply wording only. It cannot add its owner's metrics to an edit's resolver. */
  sourceView(principal: Principal, ctx: RequestContext, id: string) {
    const preset = ctx.pkg.views.find((v) => v.id === id);
    if (preset) return visibleView(ctx, preset);
    const saved = this.store.findArtifact(principal, id);
    if (!saved || saved.archived_at) return;
    try {
      const wordingCtx = saved.local_units?.length
        ? {
            ...ctx,
            localUnits: new Map([
              ...ctx.localUnits,
              ...saved.local_units.map((u) => [u.id, u] as const),
            ]),
            registry: ctx.registry.overlay(saved.local_units),
          }
        : ctx;
      return composeArtifact(wordingCtx, saved);
    } catch (error) {
      if (
        error instanceof KernelError ||
        (error instanceof KernelRequestError && error.code === "CONFLICT")
      )
        return;
      throw error;
    }
  }

  /**
   * Resolves each pin of an artifact and composes its view under them, read through the caller's
   * extra clauses as well as its own `org_scope`. A view the caller's current governance no longer
   * admits comes back as diagnostics beside the pins it resolved to. Nothing here checks a clause
   * against the organization directory: a replay the viewer's grant does not reach reads no rows.
   */
  async resolveArtifact(
    principal: Principal,
    rawInput: unknown,
    { org_scope, upgradeLogic }: { org_scope?: ViewSpec["org_scope"]; upgradeLogic?: boolean } = {},
  ) {
    const input = artifactRunInput.parse(unwrapJsonInput(rawInput, "input"));
    let trialClock: ClockSpec | undefined;
    try {
      trialClock = input.clock === undefined ? undefined : resolveFixedClock(input.clock);
    } catch (error) {
      if (error instanceof KernelError)
        throw kernelErrors.diagnostics("观察时钟 clock 不合法", error.diagnostics);
      throw error;
    }
    const ctx = await this.contexts.live(principal);
    const artifact = this.store.getArtifact(principal, input.artifact_id);
    return this.resolveArtifactIn(
      principal,
      ctx,
      artifact,
      { ...input, upgradeLogic },
      org_scope,
      trialClock,
    );
  }

  private async resolveArtifactIn(
    principal: Principal,
    ctx: RequestContext,
    artifact: KernelArtifactRecord,
    input: Pick<
      z.output<typeof artifactRunInput>,
      "pin_mode" | "logic_override" | "vintage_override" | "clock_override"
    > & { upgradeLogic?: boolean },
    narrowing: ViewSpec["org_scope"] = [],
    trialClock?: ClockSpec,
  ) {
    const view = narrowing.reduce(narrowViewOrg, artifact.view_spec);
    const { logic_pin: logic, vintage_pin: vintage, clock_pin: clockPin } = artifact;
    const logicMode = input.upgradeLogic
      ? "upgrade"
      : (input.logic_override ??
        (input.pin_mode === "latest" || logic.mode === "follow" ? "latest" : "pinned"));
    const latestLogic = logicMode !== "pinned";
    const latestVintage = input.vintage_override
      ? input.vintage_override === "latest"
      : input.pin_mode === "latest" || vintage.mode === "latest";
    const relativeClock = input.clock_override
      ? input.clock_override === "relative"
      : clockPin.mode === "relative";
    const pkg =
      latestVintage || vintage.publication_version === ctx.pkg.manifest.vintage
        ? ctx.pkg
        : await this.publications.snapshotForVintage(vintage.publication_version);
    const runCtx = this.contexts.on(principal, pkg, ctx.pkg, { artifact, latestLogic });
    const { registry } = runCtx;
    const pin: ClockBinding = trialClock
      ? { mode: "fixed", spec: trialClock }
      : savedClockPin(artifact, relativeClock);
    const pins = (metrics: LogicPin["metrics"], clock_spec: ClockSpec): ResolvedPins => {
      const { unit_id, unit_version } = pinnedLogic(metrics, view);
      return {
        logic: { mode: latestLogic ? "follow" : "pinned", unit_id, unit_version },
        vintage: {
          mode: latestVintage ? "latest" : "pinned",
          publication_version: pkg.manifest.vintage,
        },
        clock: { mode: trialClock ? "trial" : relativeClock ? "relative" : "fixed", clock_spec },
      };
    };
    try {
      const source = composeArtifact(runCtx, artifact, logicMode);
      if (artifact.owner_id !== principal.userId && source.trust_badge !== "certified")
        runCtx.artifactId = artifact.id;
      runCtx.sourceView = { id: artifact.id, view: source };
      const clock =
        trialClock ??
        (input.clock_override
          ? resolveArtifactClock(pin, source.unit, registry, pkg.manifest)
          : source.view_spec.clock!);
      const composed =
        trialClock || input.clock_override || narrowing.length
          ? prepareQueryView(
              runCtx,
              { clock, org_scope: view.org_scope, compare_to: view.compare_to },
              source,
            )
          : source;
      const resolved_pins = pins(metricPins(registry, composed.view_spec), clock);
      return { runCtx, resolved_pins, view, composed };
    } catch (error) {
      if (!(error instanceof KernelError)) throw error;
      const resolved_pins = pins(
        logic.metrics,
        pin.mode === "fixed" ? pin.spec : clockPin.clock_spec,
      );
      return { runCtx, resolved_pins, view, diagnostics: error.diagnostics };
    }
  }

  private *readableArtifacts(principal: Principal, ids: readonly string[], ctx: RequestContext) {
    for (const id of new Set(ids)) {
      const record = this.store.findArtifact(principal, id);
      if (!record || record.archived_at) continue;
      const view = this.readableArtifact(principal, record, ctx);
      if (view) yield { record, view };
    }
  }

  /** Views (pins and live drift) of the artifacts the caller may read; the rest are omitted. */
  async describeArtifacts(
    principal: Principal,
    ids: readonly string[],
  ): Promise<Map<string, ArtifactView>> {
    const ctx = await this.contexts.live(principal);
    const views = new Map<string, ArtifactView>();
    for (const { view } of this.readableArtifacts(principal, ids, ctx)) views.set(view.id, view);
    return views;
  }

  /** Resolve the same analyses as runTile before a viewport is chosen, without running them. */
  async describeBoardArtifacts(principal: Principal, ids: readonly string[]) {
    const ctx = await this.contexts.live(principal);
    const artifacts = new Map<string, ArtifactView>();
    const sources = async (artifact: KernelArtifactRecord, vintage_override?: "latest") => {
      try {
        const { composed } = await this.resolveArtifactIn(principal, ctx, artifact, {
          pin_mode: "pinned",
          vintage_override,
        });
        return composed ? graphOrgSources(composed.parts.map((p) => p.checked)) : null;
      } catch (error) {
        if (error instanceof KernelRequestError) return null;
        throw error;
      }
    };
    const pinned = [];
    const latest = [];
    const visible = [...this.readableArtifacts(principal, ids, ctx)];
    for (const { record, view } of visible) {
      artifacts.set(view.id, view);
      const current = await sources(record);
      pinned.push(current);
      latest.push(
        record.vintage_pin.mode === "pinned" &&
          record.vintage_pin.publication_version !== ctx.pkg.manifest.vintage
          ? await sources(record, "latest")
          : current,
      );
    }
    return {
      artifacts,
      org_sources: boardSources(pinned),
      latest_org_sources: boardSources(latest),
    };
  }
}

function boardSources(groups: (OrgScopeSource[] | null)[]): OrgScopeSource[] | null {
  const sources = new Map<string, OrgScopeSource>();
  for (const group of groups) {
    if (!group) return null;
    for (const source of group) {
      // The same source can have a coarser grain in a pinned vintage.
      if (sources.get(source.id)?.level !== "organization") sources.set(source.id, source);
    }
  }
  return [...sources.values()];
}
