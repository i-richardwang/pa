import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "bun:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { seedDemo, seedPresetAccessPacks } from "../src/cli/seed_demo.ts";
import { DEMO_DATA_DIR, DEMO_KERNEL_DIR as DEMO_PACKAGE_DIR, HAS_DEMO_DATA } from "./demo_paths.ts";
import { readConfig } from "../src/config.ts";
import { localAdmin } from "../src/core/auth.ts";
import { ConflictError, ValidationError } from "../src/platform/errors.ts";
import { openRuntime } from "../src/runtime.ts";

test.if(HAS_DEMO_DATA)(
  "seed_demo seeds shared cards, a live dashboard, a frozen report and public-member terms once",
  async () => {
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
        assert.equal(first.dashboard.tiles.length, 4);
        assert.ok(first.dashboard.tiles.every((tile) => tile.kind === "artifact"));
        assert.equal(first.dashboard.tiles[0]?.layout.y, 0);
        assert.equal(first.report.tiles.length, 4);

        const again = await seedDemo(runtime);
        assert.equal(again.dashboard.id, first.dashboard.id);
        assert.equal(again.report.id, first.report.id);

        const artifacts = await runtime.kernel.views.listArtifacts(localAdmin);
        assert.equal(artifacts.length, 6);
        assert.ok(artifacts.every((a) => a.visibility === "shared"));
        const headcount = artifacts.find((a) => a.title === "各组织在职人数");
        assert.deepEqual(headcount?.view_spec?.group_by, ["organization_name"]);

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
        const packs = runtime.accessPacks.list(localAdmin);
        assert.deepEqual(packs.map((p) => p.id).sort(), [
          "core_hr",
          "employee_drilldown",
          "headcount_plan",
        ]);
        const terms = runtime.terms.listAdmin(localAdmin);
        assert.equal(terms.length, 4);
        for (const term of terms)
          assert.ok(
            Object.values(term.member_status).every((status) => status === "active"),
            `${term.name} links only known non-PII catalog members`,
          );
        assert.ok(terms.find((t) => t.name === "编制达成")?.members.includes("planned_headcount"));
      } finally {
        await runtime.close();
      }
    } finally {
      await rm(state, { recursive: true, force: true });
    }
  },
);

test.if(HAS_DEMO_DATA)(
  "seedPresetAccessPacks prepares preset packs ahead of authenticated admin creation and seedDemo requires explicit pack grants",
  async () => {
    const state = await mkdtemp(join(tmpdir(), "pa-seed-auth-"));
    try {
      const runtime = await openRuntime(
        readConfig({
          PA_ALLOW_OPEN: "0",
          PA_AUTH_SECRET: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
          PA_SERVER_DATA_DIR: state,
          PA_SEMANTIC_PACKAGE_DIR: DEMO_PACKAGE_DIR,
          PA_SEMANTIC_DATA_DIR: DEMO_DATA_DIR,
        }),
      );
      try {
        const packs = await seedPresetAccessPacks(runtime);
        assert.deepEqual(packs.map((p) => p.id).sort(), [
          "core_hr",
          "employee_drilldown",
          "headcount_plan",
        ]);
        const created = await runtime.users.create(localAdmin, {
          email: "empty-admin@example.test",
          name: "无包管理员",
          role: "admin",
          password: "password-1234",
          orgScope: { kind: "all" },
          packIds: [],
        });
        await assert.rejects(
          () => seedDemo(runtime, created.email),
          /管理员账号尚未分配任何数据权限包/,
        );
        await runtime.users.updateAuthorization(localAdmin, created.id, {
          role: "admin",
          orgScope: { kind: "all" },
          packIds: packs.map((p) => p.id),
          revision: created.revision,
        });
        const seeded = await seedDemo(runtime, created.email);
        assert.equal(seeded.dashboard.tiles.length, 4);
        assert.equal(seeded.report.tiles.length, 4);
      } finally {
        await runtime.close();
      }
    } finally {
      await rm(state, { recursive: true, force: true });
    }
  },
);

test("seedDemo and seedPresetAccessPacks validate whole seed.json before writing and commit packs & terms atomically", async () => {
  const root = await mkdtemp(join(tmpdir(), "pa-seed-atomic-"));
  const pkgDir = join(root, "pkg");
  const dataDir = join(root, "data");
  const versionDir = join(dataDir, "versions", "v1");
  const stateDir = join(root, "state");
  await mkdir(join(pkgDir, "units"), { recursive: true });
  await mkdir(join(pkgDir, "views"), { recursive: true });
  await mkdir(versionDir, { recursive: true });

  await writeFile(
    join(pkgDir, "catalog.json"),
    JSON.stringify({
      sources: {
        staff: {
          id: "staff",
          title: "员工快照",
          role: "entity_state",
          table_ref: "staff.parquet",
          privacy_tier: "governed_business",
          entity: "employee",
          time_column: "period_month",
          time_grain: "month",
          org_scope: {
            org_column: "org_name",
            dept_id_column: "department_id",
            dept_path_column: "dept_path",
            dept_label_column: "department_name",
            context_label: "在职组织",
          },
          columns: {
            period_month: { scalar: "date", title: "月份" },
            employee_id: {
              scalar: "string",
              title: "员工编号",
              identity: { entity: "employee", class: "entity_key", person_entity: true },
            },
            employee_name: { scalar: "string", title: "员工姓名", pii: true },
            org_name: { scalar: "string", title: "事业部" },
            department_id: { scalar: "string", title: "部门编码" },
            dept_path: { scalar: "string", title: "部门路径" },
            department_name: { scalar: "string", title: "部门" },
          },
        },
      },
    }),
  );
  await writeFile(
    join(pkgDir, "units", "headcount.json"),
    JSON.stringify({
      id: "headcount",
      title: "在职人数",
      version: "1",
      status: "certified",
      space: "certified",
      params: [],
      steps: [
        { id: "base", op: "scan", source: "staff", time: "at(clock)" },
        {
          id: "agg",
          op: "aggregate",
          from: "base",
          by: ["group_by"],
          measures: { headcount: { op: "count_distinct", column: "employee_id", title: "人数" } },
        },
      ],
    }),
  );
  await writeFile(
    join(pkgDir, "views", "hc_view.json"),
    JSON.stringify({
      id: "hc_view",
      title: "在职概览",
      space: "official",
      metrics: [{ unit_id: "headcount" }],
    }),
  );

  const staffPath = join(versionDir, "staff.parquet");
  const duck = await DuckDBInstance.create(":memory:");
  try {
    const conn = await duck.connect();
    try {
      await conn.run(
        `COPY (SELECT DATE '2026-10-01' AS period_month, 'E1' AS employee_id, '张三' AS employee_name, '研发部' AS org_name, 'D1' AS department_id, '/1/D1/' AS dept_path, '平台组' AS department_name) TO '${staffPath.replaceAll("'", "''")}' (FORMAT parquet)`,
      );
    } finally {
      conn.closeSync();
    }
  } finally {
    duck.closeSync();
  }
  const sha = createHash("sha256")
    .update(await readFile(staffPath))
    .digest("hex");
  await writeFile(
    join(versionDir, "manifest.json"),
    JSON.stringify({
      schema_version: 3,
      vintage: "v1",
      published_at: "2026-10-31T00:00:00Z",
      watermarks: { staff: "2026-10" },
      files: { "staff.parquet": { sha256: sha } },
    }),
  );
  await symlink(join("versions", "v1"), join(dataDir, "current"));

  const validSeed = () => ({
    access_packs: [
      { id: "pack_1", name: "基础包", sources: { staff: { columns: ["org_name"] } } },
      {
        id: "pack_2",
        name: "下钻包",
        sources: {
          staff: {
            columns: ["org_name"],
            drilldown: true,
            drilldown_pii_columns: ["employee_name"],
          },
        },
      },
    ],
    dashboard: {
      title: "看板",
      description: "说明",
      narrative: "# 概览",
      artifacts: [{ title: "在职", unit_id: "headcount" }],
    },
    report: {
      title: "汇报",
      description: "说明",
      narrative: "# 定稿",
      artifacts: [{ title: "概览", view_id: "hc_view" }],
    },
    terms: [{ name: "在职人数", definition: "月末人数", members: ["headcount", "staff"] }],
  });

  try {
    const runtime = await openRuntime(
      readConfig({
        PA_ALLOW_OPEN: "1",
        PA_SERVER_DATA_DIR: stateDir,
        PA_SEMANTIC_PACKAGE_DIR: pkgDir,
        PA_SEMANTIC_DATA_DIR: dataDir,
      }),
    );
    try {
      const invalidCases: [string, (s: ReturnType<typeof validSeed>) => void, RegExp][] = [
        [
          "duplicate pack id",
          (s) => {
            s.access_packs[1]!.id = "pack_1";
          },
          /id「pack_1」重复/,
        ],
        [
          "duplicate pack name",
          (s) => {
            s.access_packs[1]!.name = "基础包";
          },
          /名称「基础包」重复/,
        ],
        [
          "invalid column in pack #2 leaves zero partial packs",
          (s) => {
            s.access_packs[1]!.sources.staff!.columns.push("ghost_col");
          },
          /不存在列「ghost_col」/,
        ],
        [
          "invalid term member leaves zero partial packs or terms",
          (s) => {
            s.terms[0]!.members = ["employee_name"];
          },
          /成员「employee_name」/,
        ],
        [
          "unknown board unit_id leaves zero partial packs or terms",
          (s) => {
            s.dashboard.artifacts[0]!.unit_id = "missing_unit";
          },
          /认证指标「missing_unit」/,
        ],
        [
          "an official view keeps its own grouping",
          (s) => {
            Object.assign(s.report.artifacts[0]!, { group_by: [] });
          },
          /分组由视图声明/,
        ],
        [
          "a seeded metric rejects duplicate group keys",
          (s) => {
            Object.assign(s.dashboard.artifacts[0]!, { group_by: ["dept", "dept"] });
          },
          /分组维度不能重复/,
        ],
      ];

      for (const [label, mutate, pattern] of invalidCases) {
        const doc = validSeed();
        mutate(doc);
        await writeFile(join(pkgDir, "seed.json"), JSON.stringify(doc));
        await assert.rejects(
          () => seedPresetAccessPacks(runtime),
          (err) => err instanceof ValidationError && pattern.test(err.message),
          `packs-only: ${label}`,
        );
        await assert.rejects(
          () => seedDemo(runtime),
          (err) => err instanceof ValidationError && pattern.test(err.message),
          `seedDemo: ${label}`,
        );
        assert.equal(
          runtime.accessPacks.list(localAdmin).length,
          0,
          `${label}: zero packs written`,
        );
        assert.equal(runtime.terms.listAdmin(localAdmin).length, 0, `${label}: zero terms written`);
      }

      // Valid seed commits all packs + terms atomically and is idempotent on re-run.
      await writeFile(join(pkgDir, "seed.json"), JSON.stringify(validSeed()));
      const seeded = await seedDemo(runtime);
      assert.equal(seeded.access_packs.length, 2);
      assert.equal(runtime.terms.listAdmin(localAdmin).length, 1);
      // Admin edit to seeded pack survives idempotent re-run.
      const pack1 = runtime.accessPacks.get(localAdmin, "pack_1");
      const editedPack1 = await runtime.accessPacks.update(localAdmin, "pack_1", {
        description: "管理员定制",
        revision: pack1.revision,
      });
      await seedDemo(runtime);
      assert.equal(runtime.accessPacks.get(localAdmin, "pack_1").description, "管理员定制");

      // Deleting and re-seeding a freshly seeded rev=1 pack advances revision to 2 so stale rev=1 409s.
      const pack2 = runtime.accessPacks.get(localAdmin, "pack_2");
      assert.equal(pack2.revision, 1);
      await runtime.accessPacks.delete(localAdmin, "pack_2", { revision: 1 });
      await seedPresetAccessPacks(runtime);
      const reseededPack2 = runtime.accessPacks.get(localAdmin, "pack_2");
      assert.equal(reseededPack2.revision, 2);
      await assert.rejects(
        () =>
          runtime.accessPacks.update(localAdmin, "pack_2", {
            name: "过期rev1覆盖",
            revision: 1,
          }),
        (err) => err instanceof ConflictError,
      );

      // Deleting and re-seeding the same pack id advances revision monotonically so stale edits 409.
      const staleRevision = editedPack1.revision;
      await runtime.accessPacks.delete(localAdmin, "pack_1", { revision: staleRevision });
      await seedPresetAccessPacks(runtime);
      const reseeded = runtime.accessPacks.get(localAdmin, "pack_1");
      assert.equal(reseeded.revision, staleRevision + 1);
      await assert.rejects(
        () =>
          runtime.accessPacks.update(localAdmin, "pack_1", {
            name: "过期覆盖",
            revision: staleRevision,
          }),
        (err) => err instanceof ConflictError,
      );

      // A second delete + re-seed cycle keeps climbing above the deleted revision.
      const updated = await runtime.accessPacks.update(localAdmin, "pack_1", {
        description: "再次更新",
        revision: reseeded.revision,
      });
      assert.equal(updated.revision, staleRevision + 2);
      await runtime.accessPacks.delete(localAdmin, "pack_1", { revision: updated.revision });
      await seedPresetAccessPacks(runtime);
      assert.equal(runtime.accessPacks.get(localAdmin, "pack_1").revision, updated.revision + 1);
    } finally {
      await runtime.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
