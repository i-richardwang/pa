import assert from "node:assert/strict";
import { test } from "node:test";
import { checkUnitsInOrder, compilePackageUnit } from "../src/kernel/catalog_loader.ts";
import { HEADCOUNT_UNIT, withKernel } from "./kernel_fixture.ts";

test("validation, discovery and replay agree when the newest definition no longer calls a metric", async () => {
  await withKernel(async ({ service }) => {
    const { catalog, policy, manifest } = await service.publications.snapshot();
    const base = compilePackageUnit(HEADCOUNT_UNIT);
    const id = "reported_headcount";
    const newer = compilePackageUnit({ ...HEADCOUNT_UNIT, id, version: "10" });
    const older = compilePackageUnit({
      ...HEADCOUNT_UNIT,
      id,
      version: "2",
      steps: [{ id: "previous", op: "call", unit_id: base.id, version: base.version }],
    });
    const dangling = checkUnitsInOrder([base], catalog, policy, manifest, {
      legacyUnits: { "reported_headcount@2": "percent" },
    });
    assert.equal(dangling.legacyIssues[0]?.code, "REFERENCE_UNKNOWN");
    // The caller must register last, regardless of the order its file was read in.
    for (const units of [
      [older, base, newer],
      [newer, base, older],
    ]) {
      const result = checkUnitsInOrder(units, catalog, policy, manifest, { validateRelease: true });
      assert.deepEqual(result.rejected, []);
      assert.deepEqual(result.legacyIssues, []);
      assert.equal(result.registered.at(-1)?.version, "2");
      assert.equal(result.latest.get(id)?.version, "10");
      assert.equal(result.registry.resolve(id)?.version, "10");
      assert.equal(result.registry.listCertified().find((unit) => unit.id === id)?.version, "10");
      assert.deepEqual(result.registry.versions(id), ["2", "10"]);
      assert.equal(result.registry.resolve(id, "2")?.nodes[0]?.op, "call");
    }
  });
});
