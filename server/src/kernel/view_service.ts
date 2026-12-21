import { randomBytes, randomUUID } from "node:crypto";
import {
  type AnalysisUnit,
  type ClockSpec,
  type CrystalBoxPayload,
  type DiffSummary,
  diffUnits,
  type GovernancePolicy,
  KernelError,
  pinsForIntent,
  policyMeet,
  type RelativeClockSpec,
  resolveArtifactClock,
  type SavedArtifactSpec,
  summarizeDiff,
  suppressionSubsumes,
  typeCheck,
  unwrapJsonInput,
  type ViewSpec,
} from "@pa/kernel";
import type { ArtifactView, LogicPin, ResolvedPins, ScopedOrgScope } from "@pa/kernel/protocol";
import { type BoardSummary, isArtifactFullyLocked } from "@pa/kernel/protocol";
import type { z } from "zod";
import { narrowPrincipal, type Principal } from "../platform/principal.ts";
import type { AuditService } from "./audit_service.ts";
import type { KernelPackage } from "./catalog_loader.ts";
import { KernelRequestError, kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope } from "./execution.ts";
import {
  type ArtifactRunResult,
  artifactRunInput,
  relativeClock,
  saveArtifactInput,
  saveViewInput,
} from "./inputs.ts";
import type { PublicationManager } from "./publication_manager.ts";
import { frozenClock, resolveFixedClock } from "./query.ts";
import type {
  KernelArtifactRecord,
  KernelRunRecord,
  KernelStore,
  RunGovernanceSnapshot,
} from "./store.ts";
import type { RequestContext, UnitRepository } from "./unit_repository.ts";
import { principalToViewer, viewerSubsumes, withoutDrilldown } from "./viewer_adapter.ts";
import {
  digestCurrent,
  executionDigest,
  prepareView,
  viewDrift,
  viewLogic,
  visibleView,
} from "./views.ts";

export function savedOrgFilters(governance?: RunGovernanceSnapshot): ScopedOrgScope[] {
  return [
    ...(governance?.org_filter ? [governance.org_filter] : []),
    ...(governance?.org_filters ?? []),
  ];
}

/** Historical package units supplemented with non-conflicting newer versions from `current`. */
export function mergedUnits(
  historical: readonly AnalysisUnit[],
  current: readonly AnalysisUnit[],
): AnalysisUnit[] {
  const seen = new Set(historical.map((u) => `${u.id}@${u.version}`));
  return [...historical, ...current.filter((u) => !seen.has(`${u.id}@${u.version}`))];
}
/**
 * Governance a publication is read under: its own, or for a historical publication the meet with
 * `current`'s, so a replay obeys both and never resurrects revoked access.
 */
export const effectivePolicy = (pkg: KernelPackage, current: KernelPackage): GovernancePolicy =>
  pkg === current ? pkg.policy : policyMeet(pkg.policy, current.policy);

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

function savedClockPin({ clock_pin: pin }: KernelArtifactRecord): SavedArtifactSpec["clock_pin"] {
  return pin.mode === "relative" && pin.relative
    ? { mode: "relative", spec: pin.relative }
    : { mode: "fixed", spec: frozenClock(pin.clock_spec, pin.resolved_points) };
}

export function personalId(base: string): string {
  return `${base.slice(0, 40)}_${randomBytes(4).toString("hex")}`;
}

export class ViewService {
  private readonly store: KernelStore;
  private readonly units: UnitRepository;
  private readonly publications: PublicationManager;
  private readonly audit: AuditService;
  constructor(
    store: KernelStore,
    units: UnitRepository,
    publications: PublicationManager,
    audit: AuditService,
  ) {
    this.store = store;
    this.units = units;
    this.publications = publications;
    this.audit = audit;
  }

  requireArtifact(p: Principal, id: string) {
    return this.store.getArtifact(p, id);
  }
  freezeCopy(
    principal: Principal,
    artifact: KernelArtifactRecord,
    card: CrystalBoxPayload,
    board: Pick<BoardSummary, "visibility">,
  ) {
    const run = this.store.getRun(principal, card.run_id);
    const view_spec = this.copyRunView(principal, run, board.visibility);
    const logic_pin = this.logicPinForRun(principal, "pinned", run, view_spec);
    const frozen = this.store.insertArtifact({
      id: randomUUID(),
      owner_id: principal.userId,
      title: artifact.title,
      ...(artifact.description && { description: artifact.description }),
      visibility: board.visibility,
      view_spec,
      logic_pin,
      vintage_pin: {
        mode: "pinned",
        publication_version: card.publication_version,
        effective_watermarks: card.effective_watermarks,
      },
      clock_pin: {
        mode: "fixed",
        clock_spec: frozenClock(card.clock, card.meta.clock_points),
        resolved_points: card.meta.clock_points,
      },
    });
    return frozen;
  }
  upgrade(
    principal: Principal,
    artifact: KernelArtifactRecord,
    card: CrystalBoxPayload,
    board: Pick<BoardSummary, "visibility" | "preset">,
    copyOnWrite: boolean,
    logic: boolean,
    vintage: boolean,
  ) {
    const run = this.store.getRun(principal, card.run_id);
    let targetArtifactId = artifact.id;
    const copiedView = copyOnWrite ? this.copyRunView(principal, run, board.visibility) : undefined;
    const nextView = copiedView ?? (logic ? run.view_spec : artifact.view_spec);
    const nextLogicPin =
      logic || copiedView
        ? this.logicPinForRun(principal, artifact.logic_pin.mode, run, nextView, {
            ...artifact,
            view_spec: nextView,
          })
        : { ...artifact.logic_pin, logic_digest: run.governance!.logic_digest };
    const nextVintagePin = vintage
      ? {
          ...artifact.vintage_pin,
          publication_version: card.publication_version,
          effective_watermarks: card.effective_watermarks,
        }
      : artifact.vintage_pin;
    const nextClockPin = artifact.clock_pin;
    if (
      board.preset === "report" &&
      !isArtifactFullyLocked({
        logic_pin: nextLogicPin,
        vintage_pin: nextVintagePin,
        clock_pin: nextClockPin,
      })
    )
      throw kernelErrors.conflict("定稿汇报中的卡片必须保持逻辑、数据版本与观察时钟全部锁定");
    if (copyOnWrite) {
      const copied = this.store.insertArtifact({
        id: randomUUID(),
        owner_id: principal.userId,
        title: artifact.title,
        ...(artifact.description && { description: artifact.description }),
        visibility: board.visibility,
        view_spec: nextView,
        logic_pin: nextLogicPin,
        vintage_pin: nextVintagePin,
        clock_pin: nextClockPin,
      });
      targetArtifactId = copied.id;
    } else {
      this.store.updateArtifactPins(principal.userId, {
        id: artifact.id,
        view_spec: nextView,
        logic_pin: nextLogicPin,
        vintage_pin: nextVintagePin,
        clock_pin: nextClockPin,
      });
    }
    return targetArtifactId;
  }
  atomic<T>(write: () => T) {
    return this.units.atomic(write);
  }
  findArtifact(p: Principal, id: string) {
    return this.store.findArtifact(p, id);
  }
  private clonePersonalUnit(ownerId: string, unit: AnalysisUnit, version = "1"): AnalysisUnit {
    const copy: AnalysisUnit = {
      ...unit,
      id: personalId(unit.id),
      version,
      space: "personal",
    };
    this.units.registerUnit(ownerId, copy, this.publications.livePackage().units);
    return copy;
  }

  /** A copied view must remain runnable without access to the original owner's personal space. */
  private copyRunView(
    principal: Principal,
    run: KernelRunRecord,
    visibility: KernelArtifactRecord["visibility"],
  ): ViewSpec {
    const view: ViewSpec = {
      ...run.view_spec,
      space: visibility === "shared" ? "shared" : "personal",
    };
    const sourceId = run.governance?.artifact_id;
    if (!sourceId) return view;
    const source = this.store.getArtifact(principal, sourceId);
    const registry = this.units.resolverForArtifact(
      principal,
      source,
      this.publications.livePackage().units,
    );
    const copies = new Map<AnalysisUnit, AnalysisUnit>();
    view.metrics = view.metrics.map((ref) => {
      const metric = registry.resolve(ref.unit_id, ref.version);
      if (!metric) throw kernelErrors.notFound("无法复制视图所引用的指标");
      if (metric.status === "certified") return ref;
      const copy =
        copies.get(metric) ?? this.clonePersonalUnit(principal.userId, metric, metric.version);
      copies.set(metric, copy);
      return { ...ref, unit_id: copy.id, version: copy.version };
    });
    return view;
  }

  /** The logic pin of `view` as `run` executed it: one pin per metric and the run's digest. */
  private logicPinForRun(
    principal: Principal,
    mode: LogicPin["mode"],
    run: KernelRunRecord,
    view: ViewSpec,
    artifact?: Pick<KernelArtifactRecord, "id" | "owner_id" | "visibility" | "view_spec">,
  ): LogicPin {
    const units = this.publications.livePackage().units;
    const registry = artifact
      ? this.units.resolverForArtifact(principal, artifact, units)
      : this.units.resolverFor(principal, units);
    return {
      mode,
      ...viewLogic(registry, view),
      params: run.params,
      logic_digest: run.governance!.logic_digest,
    };
  }

  /** The verified payload of one of the caller's cards; see `resolveCard`. */
  async getCrystalPayload(principal: Principal, cardId: string): Promise<CrystalBoxPayload> {
    return (await this.resolveCard(principal, cardId)).payload;
  }

  /**
   * Resolves one of the caller's retained cards on two independent questions. Authorization: every
   * run behind the card must still be covered, or the card is refused. Freshness: a card whose run
   * predates the current publication stays readable and is reported `stale`.
   */
  async resolveCard(
    principal: Principal,
    cardId: string,
    ctx?: RequestContext,
  ): Promise<{ payload: CrystalBoxPayload; stale: boolean }> {
    const live = ctx ?? (await this.units.context(principal));
    const card = this.store.getRun(principal, cardId);
    await this.authorize(principal, live, card);
    if (card.reference_run_id)
      await this.authorize(principal, live, this.store.getRun(principal, card.reference_run_id));
    return {
      payload: card.payload,
      stale: card.publication_version !== live.pkg.manifest.vintage,
    };
  }

  /**
   * A stored payload is served only while the caller's current scope covers the one it was
   * produced under, the unit still passes the single admissibility boundary (`typeCheck`) under
   * the meet of its own publication's governance and the current one, and that check enforces no
   * suppression the run did not apply. On the run's own publication the logic closure must also be
   * unchanged: an in-place edit of a vintage, such as a rewritten `default_predicate`, voids its
   * runs. Once that publication is cleaned up the run is checked against the current one alone.
   */
  private async authorize(principal: Principal, ctx: RequestContext, run: KernelRunRecord) {
    let pkg = ctx.pkg;
    if (run.publication_version !== pkg.manifest.vintage)
      try {
        pkg = await this.publications.snapshotForVintage(run.publication_version);
      } catch (error) {
        if (!(error instanceof KernelRequestError && error.code === "CONFLICT")) throw error;
      }
    const filters = savedOrgFilters(run.governance);
    const scopedPrincipal = narrowPrincipal(principal, filters);
    const policy = effectivePolicy(pkg, ctx.pkg);
    const viewer =
      !filters.length && pkg === ctx.pkg ? ctx.viewer : principalToViewer(scopedPrincipal, policy);
    const units = pkg === ctx.pkg ? pkg.units : mergedUnits(pkg.units, ctx.pkg.units);
    const registry = run.governance?.artifact_id
      ? this.units.resolverForArtifact(
          scopedPrincipal,
          this.store.getArtifact(scopedPrincipal, run.governance.artifact_id),
          units,
        )
      : pkg === ctx.pkg
        ? ctx.registry
        : this.units.resolverFor(scopedPrincipal, units);
    const { viewer: recordedViewer, governance } = run;
    if (!recordedViewer || !governance?.suppression || !viewerSubsumes(viewer, recordedViewer))
      throw kernelErrors.forbidden("当前账号权限或治理政策已变更，请重新运行分析");
    const check = typeCheck({
      unit: run.unit,
      catalog: pkg.catalog,
      policy,
      registry,
      viewer: withoutDrilldown(viewer),
      clock: run.clock,
      manifest: pkg.manifest,
      params: run.params,
      require_aggregated: true,
    });
    if (!check.ok)
      throw kernelErrors.forbidden(
        "当前账号权限或治理政策已变更，请重新运行分析",
        check.diagnostics,
      );
    const ownPublication = pkg.manifest.vintage === run.publication_version;
    if (
      (ownPublication &&
        !digestCurrent(governance.logic_digest, run.unit, registry, pkg.catalog, run.view_spec)) ||
      !suppressionSubsumes(check.checked.suppression, governance.suppression)
    )
      throw kernelErrors.forbidden("当前账号权限或治理政策已变更，请重新运行分析");
  }
  readableArtifact(
    principal: Principal,
    a: KernelArtifactRecord,
    ctx: RequestContext,
  ): ArtifactView | undefined {
    const registry = this.units.resolverForArtifact(principal, a, ctx.pkg.units);
    if (!visibleView({ ...ctx, registry }, a.view_spec)) return undefined;
    return this.artifactView(principal, a, ctx, registry);
  }

  private artifactView(
    principal: Principal,
    a: KernelArtifactRecord,
    ctx: RequestContext,
    registry = this.units.resolverForArtifact(principal, a, ctx.pkg.units),
  ): ArtifactView {
    let drift: ArtifactView["drift"];
    try {
      drift = viewDrift({ ...ctx, registry }, a, savedClockPin(a));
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
    const { action, view_id, run_id, intent, trailing_window, advanced_pins, ...input } =
      saveViewInput.parse(raw);
    if (action === "archive") {
      if (run_id || intent || trailing_window || advanced_pins)
        throw kernelErrors.validation(
          "归档不能同时指定 run_id、intent、trailing_window 或 advanced_pins",
        );
      if (!view_id) throw kernelErrors.validation("归档须指定 view_id");
      return this.archiveArtifact(principal, view_id, envelope);
    }
    if (intent === "snapshot" && trailing_window)
      throw kernelErrors.validation("snapshot 使用固定时点，不能同时指定 trailing_window");
    if (!run_id) throw kernelErrors.validation("保存须指定 run_id");
    const payload = await this.getCrystalPayload(principal, run_id);
    const relative: RelativeClockSpec =
      trailing_window && trailing_window !== "latest"
        ? { kind: "trailing", unit: "month", count: trailing_window === "last_6_months" ? 6 : 12 }
        : { kind: "latest" };
    return this.saveArtifact(
      principal,
      {
        ...input,
        run_id,
        ...pinsForIntent(intent ?? "live", payload.trust_badge, relative),
        ...advanced_pins,
      },
      envelope,
    );
  }

  async saveArtifact(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<ArtifactView> {
    const input = saveArtifactInput.parse(rawInput);
    const entry = { action: "artifact_save", run_id: input.run_id };
    return this.audit.audited(principal, envelope, entry, async () => {
      const save = await this.prepareSave(principal, input);
      return this.units.atomic(save);
    });
  }
  async prepareSave(principal: Principal, input: z.output<typeof saveArtifactInput>) {
    const ctx = await this.units.context(principal);
    const run = this.store.getRun(principal, input.run_id);
    if (!run.governance)
      throw kernelErrors.conflict("历史运行记录缺少逻辑摘要快照，请重新运行后再保存视图");
    const runPkg =
      run.publication_version === ctx.pkg.manifest.vintage
        ? ctx.pkg
        : await this.publications.snapshotForVintage(run.publication_version);
    const baseUnits = runPkg === ctx.pkg ? ctx.pkg.units : mergedUnits(runPkg.units, ctx.pkg.units);
    const preRegistry = run.governance.artifact_id
      ? this.units.resolverForArtifact(
          principal,
          this.store.getArtifact(principal, run.governance.artifact_id),
          baseUnits,
        )
      : runPkg === ctx.pkg
        ? ctx.registry
        : this.units.resolverFor(principal, baseUnits);
    const governance = run.governance;
    const currentDigest = executionDigest(run.unit, preRegistry, runPkg.catalog, run.view_spec);
    if (
      input.logic_mode === "pinned" &&
      !digestCurrent(governance.logic_digest, run.unit, preRegistry, runPkg.catalog, run.view_spec)
    )
      throw kernelErrors.conflict(
        "分析运行后底层目录口径或依赖单元已发生变更，无法保存固定口径视图；请重新运行后再保存",
      );
    return () => {
      const view_spec = this.copyRunView(principal, run, input.visibility);
      const saved = { ...ctx, registry: this.units.resolverFor(principal, ctx.pkg.units) };
      const logic_pin: LogicPin = {
        mode: input.logic_mode,
        ...viewLogic(saved.registry, view_spec),
        params: run.params,
        logic_digest: input.logic_mode === "pinned" ? governance.logic_digest : currentDigest,
      };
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
      return {
        value: this.artifactView(principal, artifact, saved),
        audit: {
          target_id: artifact.id,
          unit_id: logic_pin.unit_id,
          unit_version: logic_pin.unit_version,
        },
      };
    };
  }
  async prepareTile(
    principal: Principal,
    run_id: string,
    visibility: KernelArtifactRecord["visibility"],
    preset: BoardSummary["preset"],
  ) {
    const payload = await this.getCrystalPayload(principal, run_id);
    const save = await this.prepareSave(
      principal,
      saveArtifactInput.parse({
        run_id,
        visibility,
        ...pinsForIntent(preset === "dashboard" ? "live" : "snapshot", payload.trust_badge),
      }),
    );
    return () => save().value.id;
  }
  async listArtifacts(principal: Principal, search?: string): Promise<ArtifactView[]> {
    const ctx = await this.units.context(principal);
    return this.visibleArtifacts(principal, ctx, search);
  }
  visibleArtifacts(principal: Principal, ctx: RequestContext, search?: string) {
    return this.store
      .listArtifacts(principal, search)
      .flatMap((a) => this.readableArtifact(principal, a, ctx) ?? []);
  }

  async getArtifact(principal: Principal, artifactId: string): Promise<ArtifactView> {
    const ctx = await this.units.context(principal);
    const result = this.readableArtifact(
      principal,
      this.store.getArtifact(principal, artifactId),
      ctx,
    );
    if (!result) throw kernelErrors.notFound("已存视图不存在或无权访问");
    return result;
  }

  async changeArtifact(
    p: Principal,
    id: string,
    patch: Parameters<KernelStore["changeArtifact"]>[2],
    envelope: ExecutionEnvelope = {},
  ) {
    const ctx = await this.units.context(p);
    const action = "restore" in patch ? "artifact_restore" : "artifact_update";
    return this.audit.audited(p, envelope, { action, target_id: id }, async () => ({
      value: this.atomic(() => this.artifactView(p, this.store.changeArtifact(p, id, patch), ctx)),
    }));
  }

  /**
   * A fully locked view shown on a live board is that board's frozen evidence: it changes only
   * through the board, which copies it first.
   */
  private frozenOnBoard(artifact: KernelArtifactRecord) {
    return isArtifactFullyLocked(artifact) && this.store.shownOnLiveBoard(artifact.id);
  }

  async upgradeArtifact(
    p: Principal,
    id: string,
    run: (id: string) => Promise<ArtifactRunResult>,
    envelope: ExecutionEnvelope = {},
  ) {
    const entry = { action: "artifact_upgrade", target_id: id };
    return this.audit.audited(p, envelope, entry, async () => {
      const a = this.requireArtifact(p, id);
      if (a.owner_id !== p.userId || a.archived_at)
        throw kernelErrors.forbidden("仅所有者可升级有效视图");
      const result = await run(id);
      if (!result.ok) throw kernelErrors.diagnostics("无法升级", result.diagnostics);
      const { payload } = result;
      const value = this.atomic(() => {
        const live = this.requireArtifact(p, id);
        if (live.updated_at !== a.updated_at || live.archived_at)
          throw kernelErrors.conflict("视图已变化，请刷新");
        if (this.frozenOnBoard(live))
          throw kernelErrors.conflict(
            "此视图已作为定格快照用于看板，请在对应看板中升级以保留其他看板的版本",
          );
        return this.upgrade(
          p,
          a,
          payload,
          { visibility: a.visibility, preset: "dashboard" },
          false,
          true,
          true,
        );
      });
      return {
        value,
        audit: {
          run_id: payload.run_id,
          unit_id: payload.unit_id,
          unit_version: payload.unit_version,
          publication_version: payload.publication_version,
        },
      };
    });
  }

  async archiveArtifact(
    principal: Principal,
    artifactId: string,
    envelope: ExecutionEnvelope = {},
  ): Promise<ArtifactView> {
    const ctx = await this.units.context(principal);
    const entry = { action: "artifact_archive", target_id: artifactId };
    return this.audit.audited(principal, envelope, entry, async () => ({
      value: this.atomic(() => {
        const live = this.requireArtifact(principal, artifactId);
        if (live.owner_id === principal.userId && !live.archived_at && this.frozenOnBoard(live))
          throw kernelErrors.conflict("此视图已作为定格快照用于看板，请先在对应看板中移除后再归档");
        return this.artifactView(principal, this.store.archiveArtifact(principal, artifactId), ctx);
      }),
    }));
  }

  /**
   * Resolves each pin of an artifact and composes its view under them. A view the caller's current
   * governance no longer admits comes back as diagnostics beside the pins it resolved to.
   */
  async resolveArtifact(principal: Principal, rawInput: unknown) {
    const input = artifactRunInput.parse(unwrapJsonInput(rawInput, "input"));
    let trialClock: ClockSpec | undefined;
    try {
      trialClock = input.clock === undefined ? undefined : resolveFixedClock(input.clock);
    } catch (error) {
      if (error instanceof KernelError)
        throw kernelErrors.diagnostics("观察时钟 clock 不合法", error.diagnostics);
      throw error;
    }
    const ctx = await this.units.context(principal);
    const artifact = this.store.getArtifact(principal, input.artifact_id);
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
    const registry = this.units.resolverForArtifact(
      principal,
      artifact,
      latestLogic
        ? ctx.pkg.units
        : pkg === ctx.pkg
          ? pkg.units
          : mergedUnits(pkg.units, ctx.pkg.units),
    );
    const historical = pkg !== ctx.pkg;
    const policy = effectivePolicy(pkg, ctx.pkg);
    const viewer = historical ? principalToViewer(principal, policy) : ctx.viewer;
    const runCtx: RequestContext = {
      pkg,
      policy,
      viewer,
      analysis: historical ? withoutDrilldown(viewer) : ctx.analysis,
      registry,
      quarantined: ctx.quarantined,
      historical,
    };
    const trialOrFixed =
      trialClock ??
      (relativeClock ? undefined : frozenClock(clockPin.clock_spec, clockPin.resolved_points));
    const pins = (
      resolved: Pick<LogicPin, "unit_id" | "unit_version">,
      clock_spec: ClockSpec,
    ): ResolvedPins => ({
      logic: {
        mode: latestLogic ? "follow" : "pinned",
        unit_id: resolved.unit_id,
        unit_version: resolved.unit_version,
      },
      vintage: {
        mode: latestVintage ? "latest" : "pinned",
        publication_version: pkg.manifest.vintage,
      },
      clock: { mode: trialClock ? "trial" : relativeClock ? "relative" : "fixed", clock_spec },
    });
    try {
      let composed = prepareView(
        runCtx,
        artifact.view_spec,
        trialOrFixed ?? { kind: "latest" },
        latestLogic,
      );
      if (
        !latestLogic &&
        logic.logic_digest &&
        !digestCurrent(logic.logic_digest, composed.unit, registry, pkg.catalog, composed.view_spec)
      )
        throw kernelErrors.conflict(
          '视图锁定的分析逻辑闭包已发生漂移，拒绝静默按新口径重放；请用 pin_mode: "latest" 重跑或在看板中升级',
        );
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
      const resolved_pins = pins(viewLogic(registry, composed.view_spec), clock);
      return { runCtx, resolved_pins, composed };
    } catch (error) {
      if (!(error instanceof KernelError)) throw error;
      const resolved_pins = pins(logic, trialOrFixed ?? clockPin.clock_spec);
      return { runCtx, resolved_pins, diagnostics: error.diagnostics };
    }
  }

  /** Views (pins and live drift) of the artifacts the caller may read; the rest are omitted. */
  async describeArtifacts(
    principal: Principal,
    ids: readonly string[],
  ): Promise<Map<string, ArtifactView>> {
    const ctx = await this.units.context(principal);
    const views = new Map<string, ArtifactView>();
    for (const id of new Set(ids)) {
      const record = this.store.findArtifact(principal, id);
      const view = record && !record.archived_at && this.readableArtifact(principal, record, ctx);
      if (view) views.set(id, view);
    }
    return views;
  }

  /** Structural diff from the unit one of the caller's runs of an artifact executed to another's. */
  async diffArtifactRuns(
    principal: Principal,
    artifactId: string,
    baseRunId: string,
    runId: string,
  ): Promise<DiffSummary> {
    const artifact = this.store.getArtifact(principal, artifactId);
    const pkg = await this.publications.snapshot();
    const registry = this.units.resolverForArtifact(principal, artifact, pkg.units);
    return summarizeDiff(
      diffUnits(
        this.store.getRun(principal, baseRunId).unit,
        this.store.getRun(principal, runId).unit,
        registry,
      ),
    );
  }
}
