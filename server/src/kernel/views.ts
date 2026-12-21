import { createHash } from "node:crypto";
import {
  composeView,
  diagnostic,
  diffUnits,
  KernelError,
  logicDigest,
  resolveArtifactClock,
  typeCheck,
  type AnalysisUnit,
  type ArtifactDriftReport,
  type Catalog,
  type ClockSpec,
  type ComposedView,
  type GovernancePolicy,
  type SavedArtifactSpec,
  type UnitRegistry,
  type ViewerContext,
  type ViewSpec,
} from "@pa/kernel";
import type { ArtifactDrift, LogicPin, MetricPin, OfficialViewSummary } from "@pa/kernel/protocol";
import type { KernelPackage } from "./catalog_loader.ts";
import type { KernelArtifactRecord, QuarantinedUnit } from "./store.ts";
import { unitVisibleToViewer } from "./viewer_adapter.ts";

export function findQuarantined(
  list: readonly QuarantinedUnit[],
  id: string,
  version?: string,
): QuarantinedUnit | undefined {
  const hits = list.filter((q) => q.id === id && (!version || q.version === version));
  return hits.at(-1);
}

interface ViewContext {
  quarantined?: readonly QuarantinedUnit[];
  pkg: KernelPackage;
  policy: GovernancePolicy;
  analysis: ViewerContext;
  registry: UnitRegistry;
}

export function viewSummary({
  space: _space,
  assertions: _tests,
  invariants: _checks,
  ...summary
}: ViewSpec): OfficialViewSummary {
  return summary;
}

export function visibleView(ctx: ViewContext, view: ViewSpec): boolean {
  const {
    registry,
    policy,
    analysis: viewer,
    pkg: { catalog, manifest },
  } = ctx;
  try {
    for (const ref of view.metrics) {
      const unit = registry.resolve(ref.unit_id, ref.version);
      if (!unit || !unitVisibleToViewer(unit, registry, catalog, policy, manifest, viewer))
        return false;
    }
    const { unit, params } = composeView({ view, registry, catalog, policy, manifest, viewer });
    return typeCheck({
      unit,
      params,
      registry,
      catalog,
      policy,
      manifest,
      viewer,
      clock: view.clock ?? { kind: "latest" },
      require_aggregated: true,
      plugin_ids: [],
    }).ok;
  } catch (error) {
    if (error instanceof KernelError) return false;
    throw error;
  }
}

function resolveMetric(
  registry: UnitRegistry,
  id: string,
  version?: string,
  quarantined?: readonly QuarantinedUnit[],
) {
  const metric = registry.resolve(id, version);
  if (!metric && quarantined) {
    const isolated = findQuarantined(quarantined, id, version);
    if (isolated) throw new KernelError(isolated.diagnostics);
  }
  if (!metric)
    throw new KernelError([
      diagnostic("REFERENCE_UNKNOWN", "", `找不到指标 ${id}`, "请核对指标标识和版本"),
    ]);
  return metric;
}

// Bind versions before execution, including filtered views whose graph contains no remaining calls.
export function prepareView(
  ctx: ViewContext,
  view: ViewSpec,
  clock: ClockSpec,
  latest = false,
): ComposedView {
  const {
    registry,
    policy,
    analysis: viewer,
    pkg: { catalog, manifest },
  } = ctx;
  const metrics = view.metrics.map((ref) => ({
    ...ref,
    version: resolveMetric(registry, ref.unit_id, latest ? undefined : ref.version, ctx.quarantined)
      .version,
  }));
  return composeView({
    view: { ...view, clock, metrics },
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
  view?: ViewSpec,
) {
  const digest = logicDigest(unit, registry, catalog);
  if (!view) return digest;
  const dependencies = view.metrics.map((ref) => {
    const metric = resolveMetric(registry, ref.unit_id, ref.version);
    // Private dependencies get new IDs on copy-on-write. Their version and logic stay fixed.
    return [
      metric.status === "certified" ? metric.id : null,
      metric.version,
      logicDigest(metric, registry, catalog),
    ];
  });
  return createHash("sha256")
    .update(JSON.stringify([digest, dependencies]))
    .digest("hex");
}

export function buildLogicPin(
  mode: LogicPin["mode"],
  unit: AnalysisUnit,
  params: Record<string, unknown>,
  logic_digest: string,
  registry: UnitRegistry,
  view?: ViewSpec,
): LogicPin {
  if (!view) {
    return {
      mode,
      unit_id: unit.id,
      unit_version: unit.version,
      unit_status: unit.status,
      params,
      logic_digest,
    };
  }
  const metrics: MetricPin[] = view.metrics.map((ref) => {
    const resolved = registry.resolve(ref.unit_id, ref.version);
    return {
      unit_id: ref.unit_id,
      version: ref.version ?? resolved?.version ?? "1",
      status: resolved?.status ?? "certified",
      ...(resolved?.title && { title: resolved.title }),
    };
  });
  const unit_id =
    metrics.length === 1
      ? metrics[0]!.unit_id
      : !/^view_[0-9a-f]{8}$/.test(view.id)
        ? view.id
        : metrics.map((m) => m.unit_id).join("+");
  const unit_version = metrics.map((m) => m.version).join("+");
  const unit_status = metrics.some((m) => m.status === "draft")
    ? "draft"
    : metrics.some((m) => m.status === "derived")
      ? "derived"
      : "certified";
  return {
    mode,
    unit_id,
    unit_version,
    unit_status,
    metrics,
    params,
    logic_digest,
  };
}

export function viewDrift(
  ctx: ViewContext,
  artifact: KernelArtifactRecord,
  view: ViewSpec,
  spec: SavedArtifactSpec,
): ArtifactDriftReport {
  const {
    registry,
    pkg: { manifest, catalog },
  } = ctx;
  const clock = spec.clock_pin.mode === "fixed" ? spec.clock_pin.spec : { kind: "latest" as const };
  const latest = prepareView(ctx, view, clock, true);
  const following = artifact.logic_pin.mode === "follow";
  const sameVersions = view.metrics.every(
    (m, i) => m.version === latest.view_spec.metrics[i]?.version,
  );
  const pinned = following || sameVersions ? latest : prepareView(ctx, view, clock);
  const versions = (v: ComposedView) => v.view_spec.metrics.map((m) => m.version).join("+");
  const resolved_version = versions(pinned);
  const latest_version = versions(latest);
  const logic = { unit_id: artifact.logic_pin.unit_id, resolved_version, latest_version };
  const recorded_digest = artifact.logic_pin.logic_digest;
  const current_digest = executionDigest(pinned.unit, registry, catalog, pinned.view_spec);
  const current_vintage = manifest.vintage;
  const live = spec.vintage_pin.mode === "latest";
  const resolved_vintage =
    spec.vintage_pin.mode === "latest" ? current_vintage : spec.vintage_pin.vintage;
  return {
    artifact_id: artifact.id,
    logic:
      !following && !sameVersions
        ? { ...logic, status: "drifted", diff: diffUnits(pinned.unit, latest.unit, registry) }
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
      mode: spec.clock_pin.mode,
      resolved: resolveArtifactClock(spec.clock_pin, latest.unit, registry, manifest),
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
