import { isDeepStrictEqual } from "node:util";
import {
  type AnalysisUnit,
  type AnalysisViewer,
  type CheckedGraph,
  type ComposedView,
  type DrilldownViewer,
  type GovernancePolicy,
  type KernelOrgDirectoryView,
  policyMeet,
  type UnitRegistry,
  type ViewSpec,
} from "@pa/kernel";
import type { CatalogProjection, EffectiveAccess, ViewScope } from "../platform/access.ts";
import type { Principal } from "../platform/principal.ts";
import type { KernelPackage } from "./catalog_loader.ts";
import { KernelRequestError } from "./errors.ts";
import type { PublicationManager } from "./publication_manager.ts";
import type { KernelArtifactRecord, QuarantinedUnit } from "./records.ts";
import type { UnitRepository } from "./unit_repository.ts";

/**
 * What one caller reads on one publication: its data, governance, compiled `EffectiveAccess` and
 * resolvable units. Every analysis read passes its view to `analysisFor`, and only controlled
 * drilldown calls `drilldownFor`.
 */
export interface RequestContext {
  readonly access: EffectiveAccess;
  analysisFor(view: ViewScope): AnalysisViewer;
  drilldownFor(view: ViewScope): DrilldownViewer;
  projectCatalog(): CatalogProjection;
  canDrilldownGraph(checked: CheckedGraph): boolean;
  /** Another owner's saved view whose private units `registry` also resolves. */
  artifactId?: string;
  sourceView?: { id: string; view: ComposedView };
  /** Run-local metric definitions that `registry` also resolves, keyed by `unit.id`. */
  localUnits: ReadonlyMap<string, AnalysisUnit>;
  /** Names always come from the live publication, including for a historical run. */
  orgDirectory: () => KernelOrgDirectoryView;
  /** Resolves department labels (including archived units) from the live publication. */
  departmentLabels: (ids: Iterable<string>) => Record<string, string>;
  pkg: KernelPackage;
  /** `pkg` is a pinned historical publication rather than `current`. */
  historical: boolean;
  /** Governance `pkg.catalog` is read under: see `RequestContexts.on`. */
  policy: GovernancePolicy;
  /** Package units `registry` starts from. */
  units: readonly AnalysisUnit[];
  /** Certified units plus only the caller's own personal units (never foreign shared private units). */
  ownRegistry: UnitRegistry;
  registry: UnitRegistry;
  quarantined: QuarantinedUnit[];
  /** The caller's personal metric ids whose every version is archived: replay-only, never new use. */
  archivedPersonal: ReadonlySet<string>;
}

/** Reachable run-local definitions referenced by `view`, sorted by id for deterministic keys and storage. */
export function localUnitsOf(ctx: RequestContext, view: ViewSpec): AnalysisUnit[] {
  if (!ctx.localUnits.size) return [];
  const seen = new Map<string, AnalysisUnit>();
  const pending = view.metrics.map((m) => m.unit_id);
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (seen.has(id)) continue;
    const unit = ctx.localUnits.get(id);
    if (!unit) continue;
    seen.set(id, unit);
    for (const node of unit.nodes) {
      if (node.op === "call") pending.push(node.unit_id);
    }
  }
  return [...seen.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Returns a derived context with additional run-local definitions overlaid onto `registry`. */
export function withLocalUnits(
  ctx: RequestContext,
  added: readonly AnalysisUnit[],
): RequestContext {
  if (!added.length) return ctx;
  const localUnits = new Map(ctx.localUnits);
  for (const unit of added) localUnits.set(unit.id, unit);
  return {
    ...ctx,
    localUnits,
    registry: ctx.registry.overlay(added),
  };
}

// Regression checks can change independently of the archived definition they exercise.
function definition({ assertions: _tests, invariants: _checks, ...unit }: AnalysisUnit) {
  return unit;
}

const merged = new WeakMap<
  readonly AnalysisUnit[],
  WeakMap<readonly AnalysisUnit[], readonly AnalysisUnit[]>
>();
/**
 * Historical package units supplemented with non-conflicting newer versions from `current`. One
 * pair of packages yields one array, the identity `UnitRepository` caches its resolvers by.
 */
function mergedUnits(
  historical: readonly AnalysisUnit[],
  current: readonly AnalysisUnit[],
): readonly AnalysisUnit[] {
  let byCurrent = merged.get(historical);
  if (!byCurrent) {
    byCurrent = new WeakMap();
    merged.set(historical, byCurrent);
  }
  let units = byCurrent.get(current);
  if (!units) {
    const key = (unit: AnalysisUnit) => `${unit.id}@${unit.version}`;
    const available = new Map(current.map((unit) => [key(unit), unit]));
    const pinned = historical.map((unit) => {
      const match = available.get(key(unit));
      available.delete(key(unit));
      if (!match?.nodes.some((node) => node.legacy_unit)) return unit;
      // A later release can supply a missing unit for an unchanged archived definition.
      // A key alone does not prove that the formulas or their parameters still match.
      const original = match.nodes.map(({ legacy_unit: _, ...node }) => node);
      return isDeepStrictEqual({ ...definition(match), nodes: original }, definition(unit))
        ? { ...unit, nodes: match.nodes }
        : unit;
    });
    units = [...pinned, ...available.values()];
    byCurrent.set(current, units);
  }
  return units;
}

export class RequestContexts {
  private readonly publications: PublicationManager;
  private readonly units: UnitRepository;
  constructor(publications: PublicationManager, units: UnitRepository) {
    this.publications = publications;
    this.units = units;
  }

  /** The caller on the publication `current` resolves to now. */
  async live(principal: Principal): Promise<RequestContext> {
    const pkg = await this.publications.snapshot();
    return this.on(principal, pkg, pkg);
  }

  grantGuard(principal: Principal, ctx: RequestContext) {
    return this.publications.grantGuard(principal, ctx.pkg, ctx.access);
  }

  /** The immutable directory `current` points to right now, for synchronous transaction guards. */
  livePublicationTarget(): string | null {
    return this.publications.liveTarget();
  }

  /** The immutable directory a pinned vintage resolves to right now, for synchronous transaction guards. */
  vintageTarget(vintage: string): string | null {
    return this.publications.vintageTarget(vintage);
  }

  /**
   * The caller on `vintage` under the meet of its governance and `current`. When `fallbackToCurrent`
   * is set, a purged historical publication falls back to `current` instead of throwing CONFLICT.
   */
  async forVintage(
    principal: Principal,
    vintage: string,
    current: KernelPackage,
    { fallbackToCurrent = false } = {},
  ): Promise<RequestContext> {
    let pkg = current;
    if (vintage !== current.manifest.vintage) {
      try {
        pkg = await this.publications.snapshotForVintage(vintage);
      } catch (error) {
        if (
          !(fallbackToCurrent && error instanceof KernelRequestError && error.code === "CONFLICT")
        )
          throw error;
      }
    }
    return this.on(principal, pkg, current);
  }

  /**
   * The caller on `pkg` while `current` is live. A historical publication is read under the meet of
   * its own governance and the live one, so a replay obeys both and never resurrects revoked
   * access, and never offers drilldown. `artifact` adds the units a shared view brings along
   * (including its own `local_units`) and admits the archived metrics it already shows;
   * `localUnits` adds run-local definitions; `latestLogic` resolves units as `current` does.
   */
  on(
    principal: Principal,
    pkg: KernelPackage,
    current: KernelPackage,
    {
      artifact,
      localUnits: extraLocalUnits,
      latestLogic = false,
    }: {
      artifact?: KernelArtifactRecord;
      localUnits?: readonly AnalysisUnit[];
      latestLogic?: boolean;
    } = {},
  ): RequestContext {
    const historical = pkg !== current;
    const policy = historical ? policyMeet(pkg.policy, current.policy) : pkg.policy;
    const access = this.publications.accessFor(principal, pkg, policy);
    const units =
      historical && !latestLogic ? mergedUnits(pkg.units, current.units) : current.units;
    const { registry, quarantined, archivedPersonal } = this.units.loadResolver(principal, units);
    const resolvable = artifact
      ? this.units.resolverForArtifact(principal, artifact, units)
      : registry;
    const localMap = new Map<string, AnalysisUnit>();
    for (const unit of artifact?.local_units ?? []) localMap.set(unit.id, unit);
    for (const unit of extraLocalUnits ?? []) localMap.set(unit.id, unit);
    const shown = new Set(artifact?.view_spec.metrics.map((m) => m.unit_id));
    let directory: KernelOrgDirectoryView | undefined;
    return {
      access,
      analysisFor: (view) => access.analysisViewer(view),
      drilldownFor: (view) => access.drilldownViewer(view),
      projectCatalog: () => access.projectCatalog(),
      canDrilldownGraph: (checked) => access.canDrilldownGraph(checked),
      pkg,
      orgDirectory: () => (directory ??= this.publications.directoryFor(principal, current)),
      departmentLabels: (ids) => this.publications.departmentLabelsFor(principal, current, ids),
      historical,
      policy,
      units,
      ownRegistry: registry,
      registry: localMap.size ? resolvable.overlay([...localMap.values()]) : resolvable,
      localUnits: localMap,
      quarantined,
      archivedPersonal: shown.size
        ? new Set([...archivedPersonal].filter((id) => !shown.has(id)))
        : archivedPersonal,
    };
  }
}
