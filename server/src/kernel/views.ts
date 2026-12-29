import { createHash, randomBytes } from "node:crypto";
import {
  composeView,
  diagnostic,
  isLocalMetricRef,
  isLocalUnitId,
  KernelError,
  logicDigest,
  resolveArtifactClock,
  typeCheckAnalysis,
  type AnalysisUnit,
  type Catalog,
  type ClockBinding,
  type ClockSpec,
  type ComposedView,
  type UnitRegistry,
  type ViewDefinition,
  type ViewMetricRef,
  type ViewSpec,
} from "@pa/kernel";
import {
  type ArtifactDrift,
  type ArtifactDriftReport,
  canFollowLogic,
  type MetricPin,
  pinnedLogic,
} from "../protocol/artifacts.ts";
import type { OfficialViewSummary } from "../protocol/workspace.ts";
import { type MetricReader, rejectArchivedMetric } from "./discovery.ts";
import { versionChanges } from "./metric_reading.ts";
import type { KernelArtifactRecord, QuarantinedUnit } from "./records.ts";
import {
  archivedDepsOfRef,
  assertArchivedReplayAllowed,
  type RequestContext,
} from "./request_context.ts";
import { FIRST_VERSION } from "./unit_repository.ts";
import { unitVisibleToViewer } from "./viewer_adapter.ts";

/** The id of a view nobody named, such as an ad-hoc query's; `isSyntheticViewId` recognizes it. */
export const newViewId = () => `view_${randomBytes(4).toString("hex")}`;

function findQuarantined(
  list: readonly QuarantinedUnit[],
  id: string,
  version?: string,
): QuarantinedUnit | undefined {
  const hits = list.filter((q) => q.id === id && (!version || q.version === version));
  return hits.at(-1);
}

interface ViewContext extends MetricReader {
  quarantined?: readonly QuarantinedUnit[];
  localUnits?: ReadonlyMap<string, AnalysisUnit>;
}

export function viewSummary({
  space: _space,
  assertions: _tests,
  invariants: _checks,
  ...summary
}: ViewDefinition): OfficialViewSummary {
  return summary;
}

export function visibleView(ctx: ViewContext, view: ViewSpec): ComposedView | undefined {
  const {
    registry,
    policy,
    pkg: { catalog, manifest },
  } = ctx;
  const viewer = ctx.analysisFor(view);
  try {
    for (const ref of view.metrics) {
      if (isLocalMetricRef(ref) && !ctx.localUnits?.has(ref.unit_id)) return undefined;
      const unit = registry.resolve(ref.unit_id, ref.version);
      if (!unit || !unitVisibleToViewer(unit, registry, catalog, policy, manifest, viewer))
        return undefined;
    }
    const clock = view.clock ?? { kind: "latest" };
    const composed = prepareView(ctx, view, clock);
    const verified = typeCheckAnalysis({
      unit: composed.unit,
      params: composed.params,
      registry,
      catalog,
      policy,
      manifest,
      viewer,
      clock,
      require_aggregated: true,
    });
    return verified.ok ? composed : undefined;
  } catch (error) {
    if (error instanceof KernelError) return undefined;
    throw error;
  }
}

function resolveMetric(
  registry: UnitRegistry,
  id: string,
  version?: string,
  quarantined?: readonly QuarantinedUnit[],
  local?: boolean,
) {
  const metric = registry.resolve(id, version);
  if (!metric && quarantined) {
    const isolated = findQuarantined(quarantined, id, version);
    if (isolated) throw new KernelError(isolated.diagnostics);
  }
  if (!metric)
    throw new KernelError([
      diagnostic(
        "REFERENCE_UNKNOWN",
        "",
        `找不到指标 ${id}`,
        local || isLocalUnitId(id)
          ? "临时局部指标未登记到指标目录，请用 from 引用其所属的 run_id 或 view_id，或在 metrics 中重新提交 inline / aggregate"
          : "请核对指标标识和版本",
      ),
    ]);
  return metric;
}

/** Already bound slots, without the user-authored substitutions checked by queryView. */
export function assertReplayableMetrics(
  ctx: RequestContext,
  metrics: readonly ViewMetricRef[],
  onArchived: (id: string) => void = (id) => rejectArchivedMetric(ctx, id),
) {
  if (!ctx.archivedPersonal.size) return;
  assertArchivedReplayAllowed(
    ctx,
    metrics.map((ref) => ({ ref, retainedFromSource: true })),
    onArchived,
  );
}

/** Resolve top-level upgrades outside the registry that also holds private dependencies. */
export function artifactSpec(
  ctx: RequestContext,
  {
    view_spec,
    visibility,
    logic_pin,
  }: Pick<KernelArtifactRecord, "view_spec" | "visibility" | "logic_pin">,
  logic: "pinned" | "latest" | "upgrade",
): ViewSpec {
  const { ownRegistry, archivedPersonal } = ctx;
  return {
    ...view_spec,
    metrics: view_spec.metrics.map((ref, i) => {
      const pin = logic_pin.metrics[i];
      if (!pin || pin.unit_id !== ref.unit_id)
        throw new KernelError([
          diagnostic("REFERENCE_UNKNOWN", "", "视图的指标与版本锁定记录不一致", "请重新保存视图"),
        ]);
      // Only a private view can compare the owner's live personal revisions on explicit request.
      const mayUpgrade =
        canFollowLogic(pin.status) || (visibility === "private" && logic_pin.mode === "pinned");
      const candidate =
        logic !== "pinned" && mayUpgrade && !isLocalMetricRef(ref)
          ? ownRegistry.resolve(ref.unit_id)
          : undefined;
      if (candidate && candidate.version !== pin.version) {
        const [blocked] = archivedDepsOfRef(ownRegistry, archivedPersonal, {
          unit_id: ref.unit_id,
          version: candidate.version,
        });
        if (blocked) {
          // A latest read can keep its pin. An explicit upgrade must report a blocked revision.
          if (logic === "upgrade") rejectArchivedMetric(ctx, blocked);
          return { ...ref, version: pin.version };
        }
      }
      return { ...ref, version: candidate?.version ?? pin.version };
    }),
  };
}

// Bind versions before execution, including filtered views whose graph contains no remaining calls.
export function prepareView(
  ctx: ViewContext,
  view: ViewSpec,
  clock: ClockSpec,
  { inherit }: { inherit?: Parameters<typeof composeView>[0]["inherit"] } = {},
): ComposedView {
  const {
    registry,
    policy,
    pkg: { catalog, manifest },
  } = ctx;
  const viewer = ctx.analysisFor(view);
  const metrics = view.metrics.map((ref) => {
    const isLocal = isLocalMetricRef(ref) || Boolean(ctx.localUnits?.has(ref.unit_id));
    if (isLocal && !ctx.localUnits?.has(ref.unit_id)) {
      throw new KernelError([
        diagnostic(
          "REFERENCE_UNKNOWN",
          "",
          `找不到局部指标 ${ref.unit_id}`,
          "临时局部指标仅在所属运行或视图上下文中有效，请用 from 引用其所属的 run_id 或 view_id，或在 metrics 中重新提交 inline / aggregate",
        ),
      ]);
    }
    const unit = resolveMetric(registry, ref.unit_id, ref.version, ctx.quarantined, isLocal);
    return {
      ...ref,
      version: unit.version,
      ...(isLocal && { local: true as const }),
    };
  });
  return composeView({
    view: { ...view, clock, metrics },
    inherit,
    registry,
    policy,
    viewer,
    catalog,
    manifest,
  });
}

export function executionDigest(
  unit: AnalysisUnit,
  registry: UnitRegistry,
  catalog: Catalog,
  view: ViewSpec,
) {
  const dependencies = view.metrics.map((ref) => {
    const metric = resolveMetric(
      registry,
      ref.unit_id,
      ref.version,
      undefined,
      isLocalMetricRef(ref),
    );
    // Private dependencies get new IDs on copy-on-write. Their version and logic stay fixed, and
    // a run-local metric normalizes to FIRST_VERSION so extracting it to a v1 personal metric
    // keeps the execution digest unchanged.
    return [
      metric.status === "certified" ? metric.id : null,
      isLocalMetricRef(ref) ? FIRST_VERSION : metric.version,
      logicDigest(metric, registry, catalog),
    ];
  });
  return createHash("sha256")
    .update(JSON.stringify([logicDigest(unit, registry, catalog), dependencies]))
    .digest("hex");
}

/** One pin per metric of `view`, in the view's order; a metric that does not resolve is an error. */
export function metricPins(registry: UnitRegistry, view: ViewSpec): MetricPin[] {
  return view.metrics.map((ref) => {
    const { version, status, title } = resolveMetric(registry, ref.unit_id, ref.version);
    return { unit_id: ref.unit_id, version, status, title };
  });
}

export function viewDrift(
  ctx: RequestContext,
  artifact: KernelArtifactRecord,
  clockPin: ClockBinding,
): ArtifactDriftReport {
  const {
    registry,
    pkg: { manifest, catalog },
  } = ctx;
  const view = artifactSpec(ctx, artifact, "pinned");
  const clock = clockPin.mode === "fixed" ? clockPin.spec : { kind: "latest" as const };
  const latest = prepareView(ctx, artifactSpec(ctx, artifact, "latest"), clock);
  const following = artifact.logic_pin.mode === "follow";
  const sameVersions = view.metrics.every(
    (m, i) => m.version === latest.view_spec.metrics[i]?.version,
  );
  const pinned = following || sameVersions ? latest : prepareView(ctx, view, clock);
  const versions = (v: ComposedView) => v.view_spec.metrics.map((m) => m.version).join("+");
  const resolved_version = versions(pinned);
  const latest_version = versions(latest);
  const { unit_id } = pinnedLogic(artifact.logic_pin.metrics, view);
  const logic = { unit_id, resolved_version, latest_version };
  const recorded_digest = artifact.logic_pin.logic_digest;
  const current_digest = executionDigest(pinned.unit, registry, catalog, pinned.view_spec);
  const current_vintage = manifest.vintage;
  const live = artifact.vintage_pin.mode === "latest";
  const resolved_vintage = live ? current_vintage : artifact.vintage_pin.publication_version;
  return {
    artifact_id: artifact.id,
    logic:
      !following && !sameVersions
        ? {
            ...logic,
            status: "drifted",
            diffs: versionChanges(ctx, pinned, latest),
          }
        : { ...logic, status: following ? "following" : "current" },
    ...(!following && {
      closure: {
        recorded_digest,
        current_digest,
        status: recorded_digest === current_digest ? ("current" as const) : ("drifted" as const),
      },
    }),
    vintage: {
      current_vintage,
      resolved_vintage,
      status: live ? "following" : resolved_vintage === current_vintage ? "current" : "drifted",
    },
    clock: {
      mode: clockPin.mode,
      resolved: resolveArtifactClock(clockPin, latest.unit, registry, manifest),
    },
  };
}

export function hasDrift(drift: ArtifactDrift): boolean {
  if ("status" in drift) return false;
  return (
    drift.logic.status === "drifted" ||
    drift.vintage.status === "drifted" ||
    drift.closure?.status === "drifted"
  );
}

/** A fixed clock is a concrete point or series; `latest` freezes to the points it resolved to. */
export function frozenClock(spec: ClockSpec, points: string[]): ClockSpec {
  if (spec.kind !== "latest") return spec;
  return points.length === 1 ? { kind: "point", at: points[0]! } : { kind: "series", points };
}
