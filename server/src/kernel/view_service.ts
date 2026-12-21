import { randomBytes, randomUUID } from "node:crypto";
import {
  type AnalysisUnit,
  type ClockSpec,
  type CrystalBoxPayload,
  checkArtifactDrift,
  type DiffSummary,
  diffUnits,
  type GovernancePolicy,
  KernelError,
  logicDigest,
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
import type { ArtifactView, ScopedOrgScope } from "@pa/kernel/protocol";
import { type BoardSummary, isArtifactFullyLocked } from "@pa/kernel/protocol";
import type { z } from "zod";
import { narrowPrincipal, type Principal } from "../platform/principal.ts";
import type { AuditService } from "./audit_service.ts";
import type { KernelPackage } from "./catalog_loader.ts";
import { kernelErrors } from "./errors.ts";
import {
  type ArtifactRunResult,
  artifactRunInput,
  relativeClock,
  saveArtifactInput,
  saveViewInput,
} from "./inputs.ts";
import type { PublicationManager } from "./publication_manager.ts";
import { frozenClock, resolveFixedClock } from "./query.ts";
import {
  decodeCard,
  type KernelArtifactRecord,
  type KernelRunRecord,
  type KernelStore,
  type RunGovernanceSnapshot,
} from "./store.ts";
import type { RequestContext, UnitRepository } from "./unit_repository.ts";
import { principalToViewer, viewerSubsumes, withoutDrilldown } from "./viewer_adapter.ts";
import {
  buildLogicPin,
  executionDigest,
  findQuarantined,
  prepareView,
  viewDrift,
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

function driftSpec(a: KernelArtifactRecord): SavedArtifactSpec {
  const logic = a.logic_pin;
  return {
    id: a.id,
    title: a.title,
    logic_pin:
      logic.mode === "follow"
        ? { mode: "follow", unit_id: logic.unit_id }
        : {
            mode: "pinned",
            unit_id: logic.unit_id,
            version: logic.unit_version,
            logic_digest: logic.logic_digest,
          },
    vintage_pin:
      a.vintage_pin.mode === "latest"
        ? { mode: "latest" }
        : { mode: "pinned", vintage: a.vintage_pin.publication_version },
    clock_pin:
      a.clock_pin.mode === "relative" && a.clock_pin.relative
        ? { mode: "relative", spec: a.clock_pin.relative }
        : { mode: "fixed", spec: frozenClock(a.clock_pin.clock_spec, a.clock_pin.resolved_points) },
    params: logic.params,
  };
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
    const { unit, view_spec } =
      artifact.owner_id !== principal.userId || run.view_spec
        ? this.copyRunLogic(principal, run, board.visibility)
        : run;
    const frozen = this.store.insertArtifact({
      id: randomUUID(),
      owner_id: principal.userId,
      title: artifact.title,
      ...(artifact.description && { description: artifact.description }),
      visibility: board.visibility,
      view_spec,
      logic_pin: this.logicPinForRun(
        principal,
        "pinned",
        unit,
        run.params,
        run.governance!.logic_digest,
        view_spec,
      ),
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
    this.store.audit({
      user_id: principal.userId,
      action: "artifact_freeze",
      run_id: card.run_id,
      unit_id: unit.id,
      unit_version: unit.version,
      publication_version: card.publication_version,
      outcome: "ok",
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
    const copiedLogic =
      copyOnWrite && (artifact.owner_id !== principal.userId || run.view_spec)
        ? this.copyRunLogic(principal, run, board.visibility)
        : undefined;
    const unit = copiedLogic?.unit ?? run.unit;
    const nextView = copiedLogic?.view_spec ?? (logic ? run.view_spec : artifact.view_spec);
    const nextLogicPin =
      logic || copiedLogic
        ? this.logicPinForRun(
            principal,
            artifact.logic_pin.mode,
            unit,
            run.params,
            run.governance!.logic_digest,
            nextView,
            { ...artifact, view_spec: nextView },
          )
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
    this.store.audit({
      user_id: principal.userId,
      action: "artifact_upgrade",
      run_id: card.run_id,
      unit_id: unit.id,
      unit_version: unit.version,
      publication_version: card.publication_version,
      outcome: "ok",
    });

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
  copyRunLogic(
    principal: Principal,
    run: KernelRunRecord,
    visibility: KernelArtifactRecord["visibility"],
  ) {
    if (!run.view_spec)
      return {
        unit:
          run.unit.status === "certified"
            ? run.unit
            : this.clonePersonalUnit(principal.userId, run.unit),
        view_spec: undefined,
      };
    const view: ViewSpec = {
      ...run.view_spec,
      space: visibility === "shared" ? "shared" : "personal",
    };
    const sourceId = run.governance?.artifact_id;
    if (!sourceId) return { unit: run.unit, view_spec: view };
    const source = this.store.getArtifact(principal, sourceId);
    const registry = this.units.resolverForArtifact(
      principal,
      source,
      this.publications.livePackage().units,
    );
    const copies = new Map<AnalysisUnit, AnalysisUnit>();
    let root = run.unit;
    view.metrics = view.metrics.map((ref) => {
      const metric = registry.resolve(ref.unit_id, ref.version);
      if (!metric) throw kernelErrors.notFound("无法复制视图所引用的指标");
      if (metric.status === "certified") return ref;
      const copy =
        copies.get(metric) ?? this.clonePersonalUnit(principal.userId, metric, metric.version);
      copies.set(metric, copy);
      if (view.metrics.length === 1 && !view.filters?.length && !ref.as) root = copy;
      return { ...ref, unit_id: copy.id, version: copy.version };
    });
    return { unit: root, view_spec: view };
  }

  /** Builds a canonical LogicPin with first-class per-metric pins for View runs. */
  logicPinForRun(
    principal: Principal,
    mode: "pinned" | "follow",
    unit: AnalysisUnit,
    params: Record<string, unknown>,
    logicDigestValue: string,
    view?: ViewSpec,
    artifact?: Pick<
      KernelArtifactRecord,
      "id" | "owner_id" | "visibility" | "logic_pin" | "view_spec"
    >,
  ) {
    const units = this.publications.livePackage().units;
    const registry = artifact
      ? this.units.resolverForArtifact(principal, artifact as KernelArtifactRecord, units)
      : this.units.resolverFor(principal, units);
    return buildLogicPin(mode, unit, params, logicDigestValue, registry, view);
  }

  /**
   * Full gated payload of the caller's own unexpired run, for the Crystal-Box card. A cached
   * payload is served only while the caller's current scope covers the one it was produced under,
   * its logic closure is unchanged (an in-place edit of the vintage, such as a rewritten
   * `default_predicate`, voids it), the unit still passes the single admissibility boundary
   * (`typeCheck` under current governance) and that check enforces no suppression the recorded
   * run did not.
   */
  async getCrystalPayload(principal: Principal, runId: string) {
    return this.verifiedPayload(principal, runId, await this.units.context(principal));
  }

  async verifiedPayload(
    principal: Principal,
    runId: string,
    ctx: RequestContext,
    visited = new Set<string>(),
  ): Promise<CrystalBoxPayload> {
    if (visited.has(runId))
      throw kernelErrors.forbidden("对照运行记录存在循环引用，请重新运行分析");
    visited.add(runId);
    const run = this.store.getRun(principal, runId);
    const pkg =
      run.publication_version === ctx.pkg.manifest.vintage
        ? ctx.pkg
        : await this.publications.snapshotForVintage(run.publication_version);
    this.verifyCard(principal, ctx, pkg, run);
    const reference = run.payload.comparison?.reference_run_id;
    if (reference) await this.verifiedPayload(principal, reference, ctx, visited);
    return run.payload;
  }
  verifyConversationCard(
    principal: Principal,
    ctx: RequestContext,
    cards: ReadonlyMap<string, Record<string, unknown>>,
    runId: string,
    visited = new Set<string>(),
  ): CrystalBoxPayload {
    const row = cards.get(runId);
    const run = row && decodeCard(row);
    if (!run || visited.has(runId) || run.payload.run_id !== runId)
      throw kernelErrors.notFound("会话卡片不可用");
    visited.add(runId);
    this.verifyCard(principal, ctx, ctx.pkg, run);
    const ref = run.payload.comparison?.reference_run_id;
    if (ref) this.verifyConversationCard(principal, ctx, cards, ref, visited);
    return run.payload;
  }
  private verifyCard(
    principal: Principal,
    ctx: RequestContext,
    pkg: KernelPackage,
    run: import("./store.ts").StoredCard,
  ) {
    const filters = savedOrgFilters(run.governance);
    const scopedPrincipal = narrowPrincipal(principal, filters);
    const policy = effectivePolicy(pkg, ctx.pkg);
    const viewer =
      !filters.length && pkg === ctx.pkg
        ? ctx.viewer
        : principalToViewer(
            scopedPrincipal,
            policy,
            this.publications.deptPaths(ctx.pkg),
            ctx.pkg.orgDirectory.orgsByDeptPath,
          );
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
    if (
      !recordedViewer ||
      !governance?.suppression ||
      !viewerSubsumes(viewer, recordedViewer, pkg.orgDirectory.orgsByDeptPath)
    )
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
    if (
      executionDigest(run.unit, registry, pkg.catalog, run.view_spec) !== governance.logic_digest ||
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
    if (a.view_spec && !visibleView({ ...ctx, registry }, a.view_spec)) return undefined;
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
      drift = a.view_spec
        ? viewDrift({ ...ctx, registry }, a, a.view_spec, driftSpec(a))
        : checkArtifactDrift(driftSpec(a), registry, ctx.pkg.manifest, (unit) =>
            logicDigest(unit, registry, ctx.pkg.catalog),
          );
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
      ...(a.view_spec && !("status" in drift) && { view_spec: a.view_spec }),
      logic_pin: a.logic_pin,
      vintage_pin: a.vintage_pin,
      clock_pin: a.clock_pin,
      archived: a.archived_at !== null,
      updated_at: a.updated_at,
      drift,
    };
  }

  /** Saves one of the caller's runs as an artifact under three independent pins. */
  async saveViewByIntent(principal: Principal, raw: unknown) {
    const { action, view_id, run_id, intent, trailing_window, advanced_pins, ...input } =
      saveViewInput.parse(raw);
    if (action === "archive") {
      if (run_id || intent || trailing_window || advanced_pins)
        throw kernelErrors.validation(
          "归档不能同时指定 run_id、intent、trailing_window 或 advanced_pins",
        );
      if (!view_id) throw kernelErrors.validation("归档须指定 view_id");
      return this.archiveArtifact(principal, view_id);
    }
    if (intent === "snapshot" && trailing_window)
      throw kernelErrors.validation("snapshot 使用固定时点，不能同时指定 trailing_window");
    if (!run_id) throw kernelErrors.validation("保存须指定 run_id");
    const payload = await this.getCrystalPayload(principal, run_id);
    const relative: RelativeClockSpec =
      trailing_window && trailing_window !== "latest"
        ? { kind: "trailing", unit: "month", count: trailing_window === "last_6_months" ? 6 : 12 }
        : { kind: "latest" };
    return this.saveArtifact(principal, {
      ...input,
      run_id,
      ...pinsForIntent(intent ?? "live", payload.trust_badge, relative),
      ...advanced_pins,
    });
  }

  async saveArtifact(principal: Principal, rawInput: unknown): Promise<ArtifactView> {
    const input = saveArtifactInput.parse(rawInput);
    return this.audit.audited(
      principal,
      { action: "artifact_save", run_id: input.run_id },
      async () => {
        const save = await this.prepareSave(principal, input);
        return this.units.atomic(save);
      },
    );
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
    const currentDigest = executionDigest(run.unit, preRegistry, runPkg.catalog, run.view_spec);
    if (input.logic_mode === "pinned" && currentDigest !== run.governance.logic_digest)
      throw kernelErrors.conflict(
        "分析运行后底层目录口径或依赖单元已发生变更，无法保存固定口径视图；请重新运行后再保存",
      );
    const governance = run.governance;
    return () => {
      const { unit, view_spec } = this.copyRunLogic(principal, run, input.visibility);
      const saved = { ...ctx, registry: this.units.resolverFor(principal, ctx.pkg.units) };
      const digest = input.logic_mode === "pinned" ? governance.logic_digest : currentDigest;
      const artifact = this.store.insertArtifact({
        id: randomUUID(),
        owner_id: principal.userId,
        title: input.title ?? run.payload.title,
        ...(input.description && { description: input.description }),
        visibility: input.visibility,
        view_spec,
        logic_pin: buildLogicPin(
          input.logic_mode,
          unit,
          run.params,
          digest,
          saved.registry,
          view_spec,
        ),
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
        audit: { unit_id: unit.id, unit_version: unit.version },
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
    return () => {
      const { value, audit } = save();
      this.store.audit({
        user_id: principal.userId,
        action: "artifact_save",
        outcome: "ok",
        run_id,
        ...audit,
      });
      return value.id;
    };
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
  ) {
    const ctx = await this.units.context(p);
    return this.audit.audited(
      p,
      { action: "restore" in patch ? "artifact_restore" : "artifact_update" },
      async () => ({
        value: this.atomic(() =>
          this.artifactView(p, this.store.changeArtifact(p, id, patch), ctx),
        ),
      }),
    );
  }
  async upgradeArtifact(p: Principal, id: string, run: (id: string) => Promise<ArtifactRunResult>) {
    const a = this.requireArtifact(p, id);
    if (a.owner_id !== p.userId || a.archived_at)
      throw kernelErrors.forbidden("仅所有者可升级有效视图");
    const result = await run(id);
    if (!result.ok) throw kernelErrors.diagnostics("无法升级", result.diagnostics);
    return this.atomic(() => {
      const live = this.requireArtifact(p, id);
      if (live.updated_at !== a.updated_at || live.archived_at)
        throw kernelErrors.conflict("视图已变化，请刷新");
      if (this.store.referencedByReport(id))
        throw kernelErrors.conflict("此视图已用于定稿汇报，请在对应看板中升级以保留其他汇报的版本");
      return this.upgrade(
        p,
        a,
        result.payload,
        { visibility: a.visibility, preset: "dashboard" },
        false,
        true,
        true,
      );
    });
  }
  async archiveArtifact(principal: Principal, artifactId: string): Promise<ArtifactView> {
    const ctx = await this.units.context(principal);
    return this.audit.audited(principal, { action: "artifact_archive" }, async () => ({
      value: this.artifactView(principal, this.store.archiveArtifact(principal, artifactId), ctx),
    }));
  }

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
    const viewer = historical
      ? principalToViewer(
          principal,
          policy,
          this.publications.deptPaths(pkg),
          pkg.orgDirectory.orgsByDeptPath,
        )
      : ctx.viewer;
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
    let composed = artifact.view_spec
      ? prepareView(runCtx, artifact.view_spec, trialOrFixed ?? { kind: "latest" }, latestLogic)
      : undefined;
    const unit =
      composed?.unit ??
      (latestLogic
        ? registry.resolve(logic.unit_id)
        : registry.resolve(logic.unit_id, logic.unit_version));
    if (!unit) {
      const isolated = findQuarantined(
        ctx.quarantined,
        logic.unit_id,
        latestLogic ? undefined : logic.unit_version,
      );
      if (isolated)
        throw kernelErrors.conflict(isolated.diagnostics.map((d) => d.message).join("；"));
      throw kernelErrors.notFound("视图引用的分析单元不存在或对当前账号不可见");
    }
    if (!latestLogic && logic.logic_digest) {
      const currentDigest = executionDigest(unit, registry, pkg.catalog, composed?.view_spec);
      if (currentDigest !== logic.logic_digest)
        throw kernelErrors.conflict(
          '视图锁定的分析逻辑闭包已发生漂移，拒绝静默按新口径重放；请用 pin_mode: "latest" 重跑或在看板中升级',
        );
    }
    const clock =
      trialOrFixed ??
      resolveArtifactClock(
        { mode: "relative", spec: clockPin.relative ?? { kind: "latest" } },
        unit,
        registry,
        pkg.manifest,
      );
    if (composed) {
      if (artifact.owner_id !== principal.userId && composed.trust_badge !== "certified")
        runCtx.artifactId = artifact.id;
      if (!trialOrFixed && clock.kind !== "latest")
        composed = prepareView(runCtx, composed.view_spec, clock);
    }
    return {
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
    };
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
