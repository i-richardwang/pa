import {
  type AnalysisUnit,
  type AnalysisViewer,
  type Catalog,
  checkDefinition,
  type GovernancePolicy,
  orgScopeWithin,
  type Publication,
  type UnitResolver,
} from "@pa/kernel";
import { type ViewScope, WHOLE_GRANT } from "../platform/access.ts";

export { orgScopeWithin, type ViewScope, WHOLE_GRANT };

/**
 * Checks a unit on its own for one viewer, from nothing but its definition: no clock, no argument
 * and none of the tests declared beside it has a say in who finds it or how it reads.
 */
export function checkStanding(
  unit: AnalysisUnit,
  registry: UnitResolver,
  catalog: Catalog,
  policy: GovernancePolicy,
  manifest: Publication,
  viewer: AnalysisViewer,
) {
  return checkDefinition({
    unit,
    catalog,
    policy,
    registry,
    viewer,
    manifest,
    require_aggregated: true,
  });
}

/**
 * A certified unit is listed exactly when its definition is admissible for the viewer: the checks
 * execution, cards and replays make too, less those that take a clock or an argument.
 */
export const unitVisibleToViewer = (...check: Parameters<typeof checkStanding>): boolean =>
  checkStanding(...check).ok;
