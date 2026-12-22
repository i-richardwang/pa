import {
  type AnalysisUnit,
  type GovernancePolicy,
  policyMeet,
  type UnitRegistry,
} from "@pa/kernel";
import type { Principal } from "../platform/principal.ts";
import type { KernelPackage } from "./catalog_loader.ts";
import type { PublicationManager } from "./publication_manager.ts";
import type { KernelArtifactRecord, QuarantinedUnit } from "./records.ts";
import type { UnitRepository } from "./unit_repository.ts";
import { type Viewers, viewersOf } from "./viewer_adapter.ts";

/**
 * What one caller reads on one publication: its data, governance and resolvable units. It holds no
 * viewer of its own: `viewerFor` and `analysisFor` are the only way to one, and each takes the view
 * being read.
 */
export interface RequestContext extends Viewers {
  /** Another owner's saved view whose private units `registry` also resolves. */
  artifactId?: string;
  pkg: KernelPackage;
  /** `pkg` is a pinned historical publication rather than `current`. */
  historical: boolean;
  /** Governance `pkg.catalog` is read under: see `RequestContexts.on`. */
  policy: GovernancePolicy;
  /** Package units `registry` starts from. */
  units: readonly AnalysisUnit[];
  registry: UnitRegistry;
  quarantined: QuarantinedUnit[];
  /** The caller's personal metric ids whose every version is archived: replay-only, never new use. */
  archivedPersonal: ReadonlySet<string>;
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
    const seen = new Set(historical.map((u) => `${u.id}@${u.version}`));
    units = [...historical, ...current.filter((u) => !seen.has(`${u.id}@${u.version}`))];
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

  /**
   * The caller on `pkg` while `current` is live. A historical publication is read under the meet of
   * its own governance and the live one, so a replay obeys both and never resurrects revoked
   * access, and never offers drilldown. `artifact` adds the units a shared view brings along and
   * admits the archived metrics it already shows; `latestLogic` resolves units as `current` does.
   */
  on(
    principal: Principal,
    pkg: KernelPackage,
    current: KernelPackage,
    {
      artifact,
      latestLogic = false,
    }: { artifact?: KernelArtifactRecord; latestLogic?: boolean } = {},
  ): RequestContext {
    const historical = pkg !== current;
    const policy = historical ? policyMeet(pkg.policy, current.policy) : pkg.policy;
    const units =
      historical && !latestLogic ? mergedUnits(pkg.units, current.units) : current.units;
    const { registry, quarantined, archivedPersonal } = this.units.loadResolver(principal, units);
    const shown = new Set(artifact?.view_spec.metrics.map((m) => m.unit_id));
    return {
      pkg,
      historical,
      policy,
      ...viewersOf(principal, policy),
      units,
      registry: artifact ? this.units.resolverForArtifact(principal, artifact, units) : registry,
      quarantined,
      archivedPersonal: shown.size
        ? new Set([...archivedPersonal].filter((id) => !shown.has(id)))
        : archivedPersonal,
    };
  }
}
