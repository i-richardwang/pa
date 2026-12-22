import { createHash, randomBytes } from "node:crypto";
import {
  composeView,
  diagnostic,
  diffUnits,
  KernelError,
  logicDigest,
  resolveArtifactClock,
  typeCheck,
  type AnalysisUnit,
  type Catalog,
  type ClockBinding,
  type ClockSpec,
  type ComposedView,
  type GovernancePolicy,
  type UnitRegistry,
  type ViewerContext,
  type ViewDefinition,
  type ViewSpec,
} from "@pa/kernel";
import type {
  ArtifactDrift,
  ArtifactDriftReport,
  LogicPin,
  MetricPin,
} from "../protocol/artifacts.ts";
import type { OfficialViewSummary } from "../protocol/workspace.ts";
import type { KernelPackage } from "./catalog_loader.ts";
import type { KernelArtifactRecord, QuarantinedUnit } from "./records.ts";
import { unitVisibleToViewer } from "./viewer_adapter.ts";

/** The id of a view nobody named, such as an ad-hoc query's. */
export const newViewId = () => `view_${randomBytes(4).toString("hex")}`;
export const isSyntheticViewId = (id: string) => /^view_[0-9a-f]{8}$/.test(id);

function findQuarantined(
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
}: ViewDefinition): OfficialViewSummary {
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

/** The view that shows one metric whole under `params`, grouping by its dimensions parameter. */
export function metricView(
  id: string,
  unit: Pick<AnalysisUnit, "id" | "version" | "title" | "params">,
  params: Record<string, unknown>,
  clock?: ClockSpec,
): ViewSpec {
  const dim = unit.params.find((p) => p.type === "dimensions")?.name;
  const { [dim ?? ""]: group_by, ...rest } = params;
  return {
    id,
    title: unit.title,
    space: "personal",
    ...(clock && { clock }),
    metrics: [{ unit_id: unit.id, version: unit.version, params: rest }],
    ...(Array.isArray(group_by) && { group_by: group_by.map(String) }),
  };
}

export function executionDigest(
  unit: AnalysisUnit,
  registry: UnitRegistry,
  catalog: Catalog,
  view: ViewSpec,
) {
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
    .update(JSON.stringify([logicDigest(unit, registry, catalog), dependencies]))
    .digest("hex");
}

/**
 * Whether `recorded` still pins the logic `unit` executes for `view`. A digest recorded for a view
 * of one metric under its own name may cover other graphs of the same logic, which stay valid: the
 * metric itself, with or without the dependency list, when the view adds no filter, order or
 * limit, and otherwise the view composed over the metric's primary measure alone.
 */
export function digestCurrent(
  recorded: string,
  unit: AnalysisUnit,
  registry: UnitRegistry,
  catalog: Catalog,
  view: ViewSpec,
): boolean {
  const accepted = (u: AnalysisUnit) =>
    recorded === logicDigest(u, registry, catalog) ||
    recorded === executionDigest(u, registry, catalog, view);
  if (accepted(unit)) return true;
  const [ref] = view.metrics;
  if (view.metrics.length !== 1 || ref!.as || ref!.measures) return false;
  const plain = !view.filters?.length && !view.sort?.length && view.limit === undefined;
  try {
    const recordedAs = plain
      ? registry.resolve(ref!.unit_id, ref!.version)
      : composeView({
          view: { ...view, metrics: [{ ...ref!, measures: "primary" }] },
          registry,
          catalog,
        }).unit;
    return !!recordedAs && accepted(recordedAs);
  } catch (error) {
    if (error instanceof KernelError) return false;
    throw error;
  }
}

/** How pins and audits name the logic of a view: its one metric, its own id, or its metrics joined. */
export function viewLogic(
  registry: UnitRegistry,
  view: ViewSpec,
): Pick<LogicPin, "unit_id" | "unit_version" | "unit_status" | "metrics"> {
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
      : isSyntheticViewId(view.id)
        ? metrics.map((m) => m.unit_id).join("+")
        : view.id;
  const unit_version = metrics.map((m) => m.version).join("+");
  const unit_status = metrics.some((m) => m.status === "draft")
    ? "draft"
    : metrics.some((m) => m.status === "derived")
      ? "derived"
      : "certified";
  return { unit_id, unit_version, unit_status, metrics };
}

export function viewDrift(
  ctx: ViewContext,
  artifact: KernelArtifactRecord,
  clockPin: ClockBinding,
): ArtifactDriftReport {
  const {
    registry,
    pkg: { manifest, catalog },
  } = ctx;
  const view = artifact.view_spec;
  const clock = clockPin.mode === "fixed" ? clockPin.spec : { kind: "latest" as const };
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
  const live = artifact.vintage_pin.mode === "latest";
  const resolved_vintage = live ? current_vintage : artifact.vintage_pin.publication_version;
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
        status: digestCurrent(recorded_digest, pinned.unit, registry, catalog, pinned.view_spec)
          ? ("current" as const)
          : ("drifted" as const),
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
