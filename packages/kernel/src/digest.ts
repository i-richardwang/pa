import { createHash } from "node:crypto";
import type { Catalog } from "./catalog.ts";
import type { AnalysisUnit, UnitResolver } from "./ir.ts";
import { logicClosure } from "./lifecycle.ts";

/** SHA-256 of a unit's logic closure: unfolded graph, params and the specs of sources it reads. */
export function logicDigest(unit: AnalysisUnit, registry: UnitResolver, catalog: Catalog): string {
  return createHash("sha256")
    .update(logicClosure(unit, registry, catalog))
    .digest("hex");
}
