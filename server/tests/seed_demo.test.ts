import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { seedDemo } from "../src/cli/seed_demo.ts";
import { readConfig } from "../src/config.ts";
import { localAdmin } from "../src/core/auth.ts";
import { openRuntime } from "../src/runtime.ts";

const DEMO_PACKAGE_DIR = fileURLToPath(new URL("../../demo", import.meta.url));
const DEMO_DATA_DIR = fileURLToPath(new URL("../../data/demo_semantic_data", import.meta.url));
const HAS_DEMO_DATA = existsSync(join(DEMO_DATA_DIR, "current", "manifest.json"));

test("seed_demo seeds shared cards, a live dashboard, a frozen report and public-member terms once", {
  skip: !HAS_DEMO_DATA,
}, async () => {
  const state = await mkdtemp(join(tmpdir(), "pa-seed-demo-"));
  try {
    const runtime = await openRuntime(
      readConfig({
        PA_ALLOW_OPEN: "1",
        PA_SERVER_DATA_DIR: state,
        PA_SEMANTIC_PACKAGE_DIR: DEMO_PACKAGE_DIR,
        PA_SEMANTIC_DATA_DIR: DEMO_DATA_DIR,
      }),
    );
    try {
      const first = await seedDemo(runtime);
      assert.equal(first.dashboard.preset, "dashboard");
      assert.equal(first.report.preset, "report");
      assert.equal(first.dashboard.tiles.length, 5);
      assert.equal(first.report.tiles.length, 3);

      const again = await seedDemo(runtime);
      assert.equal(again.dashboard.id, first.dashboard.id);
      assert.equal(again.report.id, first.report.id);

      const artifacts = await runtime.kernel.views.listArtifacts(localAdmin);
      assert.equal(artifacts.length, 6);
      assert.ok(artifacts.every((a) => a.visibility === "shared"));

      assert.ok(artifacts.every((a) => a.view_spec?.metrics.every((m) => m.version === "1")));
      assert.ok(artifacts.some((a) => a.view_spec?.id === "org_health_snapshot"));
      const lineage = await runtime.kernel.metrics.inspectMetric(localAdmin, "ytd_avg_headcount");
      assert.ok(lineage.official_views.some((v) => v.id === "org_health_snapshot"));
      assert.ok(
        lineage.boards.some((b) => b.official_views.includes("org_health_snapshot")),
        "a board showing the metric through a saved official view names that view",
      );
      assert.ok(
        lineage.boards.every((b) =>
          b.official_views.every((id) => lineage.official_views.some((v) => v.id === id)),
        ),
      );
      assert.equal(
        (
          runtime.db
            .prepare("select count(*) as n from kernel_unit where space='certified'")
            .get() as { n: number }
        ).n,
        0,
      );
      const terms = runtime.terms.listAdmin(localAdmin);
      assert.equal(terms.length, 4);
      for (const term of terms)
        assert.ok(
          Object.values(term.member_status).every((status) => status === "active"),
          `${term.name} links only members a viewer without grants can see`,
        );
    } finally {
      await runtime.close();
    }
  } finally {
    await rm(state, { recursive: true, force: true });
  }
});
