import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { YAML } from "bun";
import { defineCatalog } from "../src/engine/catalog.ts";
import type { CheckedGraph } from "../src/engine/check_context.ts";
import { compileHybridUnit } from "../src/engine/hybrid.ts";
import { bindLegacyUnit, parseLegacyUnits, type AnalysisUnit } from "../src/engine/ir.ts";
import { UnitRegistry, type ValidationContext } from "../src/engine/lifecycle.ts";
import { extractPolicy, parsePolicy, policyMeet } from "../src/engine/policy.ts";
import { typeCheck } from "../src/engine/type_checker.ts";
import { KernelError } from "../src/protocol/types.ts";

const DEMO = join(import.meta.dirname, "../../../demo");
const read = (path: string): unknown => YAML.parse(readFileSync(join(DEMO, path), "utf8"));

const catalog = defineCatalog(read("catalog.yml"));
const legacyUnits = parseLegacyUnits(read("legacy_units.yml"));
const units = readdirSync(join(DEMO, "units"))
  .toSorted()
  .map((file) => bindLegacyUnit(compileHybridUnit(read(join("units", file))), legacyUnits));

/** The demo's official metrics, each registered once the ones it calls are. */
function registered(): UnitRegistry {
  const registry = new UnitRegistry();
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  function register(unit: AnalysisUnit) {
    if (registry.resolve(unit.id, unit.version)) return;
    for (const node of unit.nodes) if (node.op === "call") register(byId.get(node.unit_id)!);
    registry.register(unit);
  }
  for (const unit of units) register(unit);
  return registry;
}

const policy = policyMeet(extractPolicy(catalog), parsePolicy(read("policy.yml")));

/** The demo package as a viewer who may read everything checks it. */
export const demo = {
  units,
  catalog,
  policy,
  registry: registered(),
  viewer: {
    viewer_id: "demo",
    org_clauses: [],
    capabilities: { pii_drilldown: true, sensitivities: Object.keys(policy.sensitivity_domains!) },
  },
  clock: { kind: "point", at: "2026-11" },
  manifest: {
    vintage: "demo",
    published_at: "2026-12-01T00:00:00.000Z",
    watermarks: Object.fromEntries(Object.keys(catalog.sources).map((id) => [id, "2026-11-30"])),
  },
} satisfies ValidationContext & { units: AnalysisUnit[] };

export function checkDemo(unit: AnalysisUnit, params?: Record<string, unknown>): CheckedGraph {
  const result = typeCheck({ ...demo, unit, params });
  if (!result.ok) throw new KernelError(result.diagnostics);
  return result.checked;
}
