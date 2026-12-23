import { randomBytes, randomUUID } from "node:crypto";
import {
  type AnalysisUnit,
  type ClockBinding,
  type ClockSpec,
  type DiffSummary,
  diffUnits,
  KernelError,
  narrowViewOrg,
  type RelativeClockSpec,
  resolveArtifactClock,
  summarizeDiff,
  type UnitRegistry,
  unwrapJsonInput,
  type ViewMetricRef,
  type ViewSpec,
} from "@pa/kernel";
import type { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import {
  type ArtifactView,
  isArtifactFullyLocked,
  type LogicPin,
  pinnedLogic,
  pinsForIntent,
  relativeClockOf,
  type ResolvedPins,
} from "../protocol/artifacts.ts";
import { type BoardSummary, suggestTileSize } from "../protocol/boards.ts";
import type { UnitOfWork } from "../storage/unit_of_work.ts";
import { type AuditService, requestedId } from "./audit_service.ts";
import type { CardAccess, OpenCard } from "./card_access.ts";
import { kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope } from "./execution.ts";
import { artifactRunInput, relativeClock, saveArtifactInput, saveViewInput } from "./inputs.ts";
import type { PublicationManager } from "./publication_manager.ts";
import { frozenClock, resolveFixedClock } from "./query.ts";
import type { KernelArtifactRecord } from "./records.ts";
import type { RequestContext, RequestContexts } from "./request_context.ts";
import type { KernelStore } from "./store.ts";
import type { UnitRepository } from "./unit_repository.ts";
import { executionDigest, metricPins, prepareView, viewDrift, visibleView } from "./views.ts";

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

function savedClockPin({ clock_pin: pin }: KernelArtifactRecord): ClockBinding {
  return pin.mode === "relative" && pin.relative
    ? { mode: "relative", spec: pin.relative }
    : { mode: "fixed", spec: frozenClock(pin.clock_spec, pin.resolved_points) };
}

type UnitRef = Pick<ViewMetricRef, "unit_id" | "version">;

function resolveForCopy(registry: UnitRegistry, ref: UnitRef) {
  const unit = registry.resolve(ref.unit_id, ref.version);
  if (!unit) throw kernelErrors.notFound("无法复制视图所引用的指标");
  return unit;
}

/** Saved views: three independent pins over a run's view, their copies and their replays. */
export class ViewService {
  private readonly store: KernelStore;
  private readonly units: UnitRepository;
  private readonly contexts: RequestContexts;
  private readonly cards: CardAccess;
  private readonly publications: PublicationManager;
  private readonly audit: AuditService;
  private readonly work: UnitOfWork;
  constructor(
    store: KernelStore,
    units: UnitRepository,
    contexts: RequestContexts,
    cards: CardAccess,
    publications: PublicationManager,
    audit: AuditService,
    work: UnitOfWork,
  ) {
    this.store = store;
    this.units = units;
    this.contexts = contexts;
    this.cards = cards;
    this.publications = publications;
    this.audit = audit;
    this.work = work;
  }

  findArtifact(p: Principal, id: string) {
    return this.store.findArtifact(p, id);
  }

  /** Stores the caller's own fully locked copy of `artifact` as `card` shows it. */
  freezeCopy(
    principal: Principal,
    artifact: KernelArtifactRecord,
    card: OpenCard,
    board: Pick<BoardSummary, "visibility">,
  ) {
    const { payload } = card.run;
    const view_spec = this.copyView(principal, card, board.visibility);
    return this.store.insertArtifact({
      id: randomUUID(),
      owner_id: principal.userId,
      title: artifact.title,
      ...(artifact.description && { description: artifact.description }),
      visibility: board.visibility,
      view_spec,
      logic_pin: this.logicPin(principal, "pinned", card, view_spec),
      vintage_pin: {
        mode: "pinned",
        publication_version: payload.publication_version,
        effective_watermarks: payload.effective_watermarks,
      },
      clock_pin: {
        mode: "fixed",
        clock_spec: frozenClock(payload.clock, payload.meta.clock_points),
        resolved_points: payload.meta.clock_points,
      },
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
    const copied = copyOnWrite ? this.copyView(principal, card, board.visibility) : undefined;
    const view_spec = copied ?? (logic ? run.view_spec : artifact.view_spec);
    const pins = {
      logic_pin:
        logic || copied
          ? this.logicPin(principal, artifact.logic_pin.mode, card, view_spec)
          : { ...artifact.logic_pin, logic_digest: run.governance.logic_digest },
      vintage_pin: vintage
        ? {
            ...artifact.vintage_pin,
            publication_version: run.publication_version,
            effective_watermarks: run.payload.effective_watermarks,
          }
        : artifact.vintage_pin,
      clock_pin: artifact.clock_pin,
    };
    if (board.preset === "report" && !isArtifactFullyLocked(pins))
      throw kernelErrors.conflict("定稿汇报中的卡片必须保持逻辑、数据版本与观察时钟全部锁定");
    if (!copyOnWrite) {
      this.store.updateArtifactPins(principal.userId, { id: artifact.id, view_spec, ...pins });
      return artifact.id;
    }
    return this.store.insertArtifact({
      id: randomUUID(),
      owner_id: principal.userId,
      title: artifact.title,
      ...(artifact.description && { description: artifact.description }),
      visibility: board.visibility,
      view_spec,
      ...pins,
    }).id;
  }

  /**
   * The view `card` ran, as the caller may keep it: over metrics of their own. A recipe nobody
   * named becomes a new personal metric. A card of another owner's shared view reads that owner's
   * private metrics; the copy takes its own of each, so it never depends on them.
   */
  private copyView(
    principal: Principal,
    { run, ctx }: OpenCard,
    visibility: KernelArtifactRecord["visibility"],
  ): ViewSpec {
    const view: ViewSpec = {
      ...run.view_spec,
      space: visibility === "shared" ? "shared" : "personal",
    };
    if (!run.recipe && !run.governance.artifact_id) return view;
    const own = run.recipe
      ? this.recipeNamer(principal, ctx, run.recipe)
      : this.unitCopier(principal, ctx);
    return { ...view, metrics: view.metrics.map((ref) => ({ ...ref, ...own(ref) })) };
  }

  /** Registers `recipe` as the first version of a new personal metric, which its references take. */
  private recipeNamer(principal: Principal, ctx: RequestContext, recipe: AnalysisUnit) {
    const { id, version } = this.units.personalIdentity(principal.userId, ctx.units);
    this.units.registerUnit(principal.userId, { ...recipe, id, version }, ctx.units);
    return (ref: UnitRef): UnitRef => (ref.unit_id === recipe.id ? { unit_id: id, version } : ref);
  }

  /**
   * Copies uncertified units into the caller's personal space together with every uncertified unit
   * they call, each once however many callers share it. A copy keeps its version, which pinned
   * logic digests cover.
   */
  private unitCopier(principal: Principal, ctx: RequestContext) {
    const copies = new Map<AnalysisUnit, UnitRef>();
    const own = (ref: UnitRef): UnitRef => {
      const unit = resolveForCopy(ctx.registry, ref);
      if (unit.status === "certified") return ref;
      let copy = copies.get(unit);
      if (!copy) {
        const nodes = unit.nodes.map((node) => {
          if (node.op !== "call") return node;
          const { unit_id, version } = own(node);
          return { ...node, unit_id, ...(version !== undefined && { version }) };
        });
        const id = `${unit.id.slice(0, 40)}_${randomBytes(4).toString("hex")}`;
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

  /** The logic pin of `view` as `card` ran it: one pin per metric and the run's digest. */
  private logicPin(
    principal: Principal,
    mode: LogicPin["mode"],
    { run, ctx }: OpenCard,
    view: ViewSpec,
  ): LogicPin {
    return {
      mode,
      metrics: metricPins(this.units.resolverFor(principal, ctx.units), view),
      params: run.params,
      logic_digest: run.governance.logic_digest,
    };
  }

  private readableArtifact(
    principal: Principal,
    a: KernelArtifactRecord,
    ctx: RequestContext,
  ): ArtifactView | undefined {
    const own = { ...ctx, registry: this.units.resolverForArtifact(principal, a, ctx.units) };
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
      logic_pin: a.logic_pin,
      vintage_pin: a.vintage_pin,
      clock_pin: a.clock_pin,
      archived: a.archived_at !== null,
      updated_at: a.updated_at,
      drift,
    };
  }

  /** Saves one of the caller's runs as an artifact under three independent pins. */
  async saveViewByIntent(principal: Principal, raw: unknown, envelope: ExecutionEnvelope = {}) {
    const change = this.viewChange(principal, raw);
    return change.action === "archive"
      ? this.archiveArtifact(principal, change.view_id, envelope)
      : this.saveArtifact(principal, change.input, envelope);
  }

  /** What a request by intent changes: a view to archive, or a run to save under its pins. */
  viewChange(principal: Principal, raw: unknown) {
    const { action, view_id, run_id, intent, trailing_window, advanced_pins, ...input } =
      saveViewInput.parse(raw);
    if (action === "archive") {
      if (run_id || intent || trailing_window || advanced_pins)
        throw kernelErrors.validation(
          "归档不能同时指定 run_id、intent、trailing_window 或 advanced_pins",
        );
      if (!view_id) throw kernelErrors.validation("归档须指定 view_id");
      return { action, view_id } as const;
    }
    if (intent === "snapshot" && trailing_window)
      throw kernelErrors.validation("snapshot 使用固定时点，不能同时指定 trailing_window");
    if (!run_id) throw kernelErrors.validation("保存须指定 run_id");
    const { trust_badge, payload } = this.store.getRun(principal, run_id);
    const relative = trailing_window ? TRAILING[trailing_window] : relativeClockOf(payload);
    return {
      action: "save",
      input: saveArtifactInput.parse({
        ...input,
        run_id,
        ...pinsForIntent(intent ?? "live", trust_badge, relative),
        ...advanced_pins,
      }),
    } as const;
  }

  async saveArtifact(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<ArtifactView> {
    const entry = { action: "artifact_save", run_id: requestedId(rawInput, "run_id") };
    return this.audit.audited(principal, envelope, entry, async () => {
      const save = await this.prepareSave(principal, saveArtifactInput.parse(rawInput));
      return this.work.atomic(save);
    });
  }

  /** Authorizes the save of one of the caller's cards; the returned write belongs in a transaction. */
  async prepareSave(principal: Principal, input: z.output<typeof saveArtifactInput>) {
    const card = await this.cards.open(principal, input.run_id, { fallbackToCurrent: false });
    const { run, live } = card;
    return () => {
      const view_spec = this.copyView(principal, card, input.visibility);
      const logic_pin = this.logicPin(principal, input.logic_mode, card, view_spec);
      const artifact = this.store.insertArtifact({
        id: randomUUID(),
        owner_id: principal.userId,
        title: input.title ?? run.payload.title,
        ...(input.description && { description: input.description }),
        visibility: input.visibility,
        view_spec,
        logic_pin,
        vintage_pin: {
          mode: input.vintage_mode,
          publication_version: run.publication_version,
          effective_watermarks: run.payload.effective_watermarks,
        },
        clock_pin: {
          mode: input.clock_mode,
          clock_spec:
            input.clock_mode === "fixed"
              ? frozenClock(run.clock, run.payload.meta.clock_points)
              : run.clock,
          ...(input.clock_mode === "relative" && {
            relative: relativeClockFrom(input.relative_clock) ?? { kind: "latest" as const },
          }),
          resolved_points: run.payload.meta.clock_points,
        },
      });
      const registry = this.units.resolverFor(principal, live.units);
      const { unit_id, unit_version } = pinnedLogic(logic_pin.metrics, view_spec);
      return {
        value: this.artifactView(principal, artifact, { ...live, registry }),
        audit: { target_id: artifact.id, unit_id, unit_version },
      };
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
    }: Pick<z.output<typeof saveViewInput>, "intent" | "title" | "description" | "visibility"> & {
      run_id: string;
    },
    preset: BoardSummary["preset"],
  ) {
    const { trust_badge, payload } = this.store.getRun(principal, input.run_id);
    const save = await this.prepareSave(
      principal,
      saveArtifactInput.parse({
        ...input,
        ...pinsForIntent(
          intent ?? (preset === "dashboard" ? "live" : "snapshot"),
          trust_badge,
          relativeClockOf(payload),
        ),
      }),
    );
    return {
      size: suggestTileSize(payload),
      save: () => save().value.id,
    };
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
              this.store.shownOnLiveBoard(id, { sharedOnly: true })
            )
              throw kernelErrors.conflict(
                "此视图正用于共享看板，不能改为仅自己可见；请先在对应看板中移除",
              );
          }
          return this.artifactView(p, this.store.changeArtifact(p, id, patch), ctx);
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
    return isArtifactFullyLocked(artifact) && this.store.shownOnLiveBoard(artifact.id);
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
      if (live.updated_at !== artifact.updated_at || live.archived_at)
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

  async archiveArtifact(
    principal: Principal,
    artifactId: string,
    envelope: ExecutionEnvelope = {},
  ): Promise<ArtifactView> {
    const entry = { action: "artifact_archive", target_id: artifactId };
    return this.audit.audited(principal, envelope, entry, async () => {
      const ctx = await this.contexts.live(principal);
      return {
        value: this.work.atomic(() => {
          const live = this.ownedArtifact(principal, artifactId, "只有视图所有者可以归档该视图");
          if (!live.archived_at && this.frozenOnBoard(live))
            throw kernelErrors.conflict("这个视图固定在看板里，请先从看板中移出再归档");
          const archived = this.store.archiveArtifact(principal, artifactId);
          return this.artifactView(principal, archived, ctx);
        }),
      };
    });
  }

  /**
   * Resolves each pin of an artifact and composes its view under them, read through each clause of
   * `narrowing` as well as its own `org_scope`. A view the caller's current governance no longer
   * admits comes back as diagnostics beside the pins it resolved to. Nothing here checks a clause
   * against the organization directory: a replay the viewer's grant does not reach reads no rows.
   */
  async resolveArtifact(
    principal: Principal,
    rawInput: unknown,
    narrowing: ViewSpec["org_scope"] = [],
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
    const view = narrowing.reduce(narrowViewOrg, artifact.view_spec);
    const { logic_pin: logic, vintage_pin: vintage, clock_pin: clockPin } = artifact;
    const latestLogic = input.logic_override
      ? input.logic_override === "latest"
      : input.pin_mode === "latest" || logic.mode === "follow";
    const latestVintage = input.vintage_override
      ? input.vintage_override === "latest"
      : input.pin_mode === "latest" || vintage.mode === "latest";
    const relativeClock = input.clock_override
      ? input.clock_override === "relative"
      : clockPin.mode === "relative";
    const pkg = latestVintage
      ? ctx.pkg
      : await this.publications.snapshotForVintage(vintage.publication_version);
    const runCtx = this.contexts.on(principal, pkg, ctx.pkg, { artifact, latestLogic });
    const { registry } = runCtx;
    const trialOrFixed =
      trialClock ??
      (relativeClock ? undefined : frozenClock(clockPin.clock_spec, clockPin.resolved_points));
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
      let composed = prepareView(runCtx, view, trialOrFixed ?? { kind: "latest" }, latestLogic);
      if (
        !latestLogic &&
        logic.logic_digest !==
          executionDigest(composed.unit, registry, pkg.catalog, composed.view_spec)
      )
        throw kernelErrors.unreplayable("固定的口径已无法原样重算，升级到最新口径后才能查看");
      const clock =
        trialOrFixed ??
        resolveArtifactClock(
          { mode: "relative", spec: clockPin.relative ?? { kind: "latest" } },
          composed.unit,
          registry,
          pkg.manifest,
        );
      if (artifact.owner_id !== principal.userId && composed.trust_badge !== "certified")
        runCtx.artifactId = artifact.id;
      if (!trialOrFixed && clock.kind !== "latest")
        composed = prepareView(runCtx, composed.view_spec, clock);
      const resolved_pins = pins(metricPins(registry, composed.view_spec), clock);
      return { runCtx, resolved_pins, view, composed };
    } catch (error) {
      if (!(error instanceof KernelError)) throw error;
      const resolved_pins = pins(logic.metrics, trialOrFixed ?? clockPin.clock_spec);
      return { runCtx, resolved_pins, view, diagnostics: error.diagnostics };
    }
  }

  /** Views (pins and live drift) of the artifacts the caller may read; the rest are omitted. */
  async describeArtifacts(
    principal: Principal,
    ids: readonly string[],
  ): Promise<Map<string, ArtifactView>> {
    const ctx = await this.contexts.live(principal);
    const views = new Map<string, ArtifactView>();
    for (const id of new Set(ids)) {
      const record = this.store.findArtifact(principal, id);
      const view = record && !record.archived_at && this.readableArtifact(principal, record, ctx);
      if (view) views.set(id, view);
    }
    return views;
  }

  /** Structural diff from the unit one of the caller's runs executed to another's. */
  async diffRuns(principal: Principal, baseRunId: string, runId: string): Promise<DiffSummary> {
    const base = this.store.getRun(principal, baseRunId);
    const pkg = await this.publications.snapshot();
    const { registry } = await this.cards.contextOf(principal, base, pkg);
    return summarizeDiff(
      diffUnits(base.unit, this.store.getRun(principal, runId).unit, registry, pkg.catalog),
    );
  }
}
