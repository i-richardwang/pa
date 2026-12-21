import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { describeKernelError } from "../src/kernel/errors.ts";
import { signWidgetToken, verifyWidgetToken } from "../src/kernel/mcp.ts";
import { PublicationManager } from "../src/kernel/publication_manager.ts";
import { KernelService } from "../src/kernel/service.ts";
import { sharedToolSurface } from "../src/kernel/tools.ts";
import { ForbiddenError, UnauthorizedError } from "../src/platform/errors.ts";
import { CATALOG, filteredHeadcount, PRINCIPALS, VINTAGE_2, withKernel } from "./kernel_fixture.ts";

const { admin, analystA } = PRINCIPALS;
const query = { metrics: ["headcount_by_org"], clock: "2026-10" };

test("authentication errors stop the model and widget grants expire at 24h per tool", () => {
  for (const e of [new UnauthorizedError(), new ForbiddenError()])
    assert.equal(describeKernelError(e).disposition, "stop_and_explain");
  const token = signWidgetToken("key", "a", "run", ["rerun_card"], 0);
  const valid = (scope: string, time = 1) =>
    verifyWidgetToken("key", "a", "run", token, scope, time);
  assert.ok(valid("rerun_card", 86399999));
  assert.ok(!valid("rerun_card", 86400000));
  assert.ok(!valid("export_csv"));
  assert.ok(!valid("inspect_records"));
});

test("publication identity is stable until metadata changes, then integrity is checked again", () =>
  withKernel(async ({ db, dir, publish }) => {
    const instance = await DuckDBInstance.create(":memory:");
    try {
      const dataDir = join(dir, "data");
      const publications = new PublicationManager(
        { db, packageDir: join(dir, "package"), dataDir },
        instance,
      );
      const first = await publications.snapshot();
      assert.equal(await publications.snapshot(), first);
      await publish(VINTAGE_2);
      const second = await publications.snapshot();
      assert.notEqual(first, second);
      assert.equal(second.manifest.vintage, VINTAGE_2);
      await writeFile(
        join(dataDir, "current", "manifest.json"),
        JSON.stringify({
          ...second.manifest,
          watermarks: { ...second.manifest.watermarks, staff: "2031-12" },
        }),
      );
      await assert.rejects(publications.snapshot());
    } finally {
      instance.closeSync();
    }
  }));

test("unit registries reuse parsed versions and refresh on a personal write without leaking across viewers", () =>
  withKernel(async ({ db, dir }) => {
    let scans = 0;
    const service = await KernelService.open({
      db: {
        exec: (s) => db.exec(s),
        close: () => {},
        prepare: (s) => {
          if (/FROM kernel_unit WHERE space/.test(s)) scans++;
          return db.prepare(s);
        },
      },
      packageDir: join(dir, "package"),
      dataDir: join(dir, "data"),
    });
    try {
      await service.listSources(admin);
      assert.equal(scans, 0);
      await service.listPersonalMetrics(admin);
      await service.listPersonalMetrics(admin);
      assert.equal(scans, 1);
      const created = await service.defineMetric(
        admin,
        filteredHeadcount("p5", "job_level = 'P5'", "P5 人数"),
      );
      assert.ok(created.ok);
      assert.equal((await service.listPersonalMetrics(admin))[0]?.id, created.metric_id);
      assert.equal(scans, 2);
      const inspected = await service.inspectMetric(admin, created.metric_id);
      assert.ok(inspected.caliber);
      assert.ok(inspected.upstream.some((ref) => ref.unit_id === "headcount_by_org"));
      assert.ok(
        (await service.inspectMetric(admin, "headcount_by_org")).downstream.some(
          (ref) => ref.id === created.metric_id,
        ),
      );
      assert.deepEqual(await service.listPersonalMetrics(analystA), []);
    } finally {
      service.close();
    }
  }));

test("card replay supports ranking, limit and comparison, and dimension probes union authorized sources", () =>
  withKernel(async ({ service }) => {
    const result = await service.runAlgebraicQuery(admin, query);
    assert.ok(result.ok);
    const replay = await service.rerunCard(admin, {
      run_id: result.payload.run_id,
      sort: "-headcount",
      limit: 1,
      compare_to: "mom",
    });
    assert.ok(replay.ok);
    assert.equal(replay.payload.rows.length, 1);
    assert.equal(replay.payload.comparison?.reference_row_count, 2);
    const dimensions = { source_ids: ["leavers", "staff"], column: "department_id" };
    assert.deepEqual((await service.listDimensionValues(admin, dimensions)).sort(), [
      "D10",
      "D11",
      "D20",
    ]);
    assert.deepEqual((await service.listDimensionValues(analystA, dimensions)).sort(), [
      "D10",
      "D11",
    ]);
    assert.deepEqual(
      await service.listDimensionValues(admin, {
        source_ids: ["pulse", "staff"],
        column: "dept_path",
      }),
      [],
    );
  }));

test("shared personal metrics resolve in governed drilldown with safe search, ordering and empty pages", () =>
  withKernel(async ({ service }) => {
    const metric = await service.defineMetric(
      admin,
      filteredHeadcount("all_staff", "employee_type = 'regular'", "正式员工"),
    );
    assert.ok(metric.ok);
    const run = await service.runAlgebraicQuery(admin, { ...query, metrics: [metric.metric_id] });
    assert.ok(run.ok);
    const view = await service.saveArtifact(admin, {
      run_id: run.payload.run_id,
      visibility: "shared",
    });
    assert.throws(() => service.archivePersonalMetric(analystA, metric.metric_id));
    assert.equal((await service.listPersonalMetrics(admin)).length, 1);
    service.archivePersonalMetric(admin, metric.metric_id);
    assert.deepEqual(await service.listPersonalMetrics(admin), []);
    assert.throws(() => service.archivePersonalMetric(admin, metric.metric_id));
    const user = { ...analystA, allowDrilldown: true };
    const shared = await service.runArtifactCard(user, { artifact_id: view.id });
    assert.ok(shared.ok);
    const input = {
      run_id: shared.payload.run_id,
      cell_coordinates: { org_name: "Org A" },
      search: "person 0",
      sort_by: "employee_name",
      sort_dir: "desc",
      limit: 2,
    };
    const page = await service.inspectRecords(user, input);
    assert.deepEqual(
      page.rows.map((r) => r.employee_id),
      ["E08", "E07"],
    );
    const empty = await service.inspectRecords(user, { ...input, offset: 10 });
    assert.equal(empty.total_matched, 6);
    assert.equal(empty.rows.length, 0);
    for (const sort_by of ["perf_rating", "unknown", "employee_name DESC"])
      await assert.rejects(service.inspectRecords(user, { ...input, sort_by }));
  }));

test("board clones have independent snapshots, revisions prevent lost edits and failed saves are atomic", () =>
  withKernel(async ({ db, service, publish }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const run = await service.runAlgebraicQuery(admin, query);
    assert.ok(run.ok);
    const request = { action: "create", title: "运营", tiles: [{ run_id: run.payload.run_id }] };
    db.exec(
      "CREATE TRIGGER fail_create BEFORE INSERT ON kernel_board BEGIN SELECT RAISE(ABORT,'blocked'); END",
    );
    await assert.rejects(service.manageBoardForAgent(admin, boards, request), /blocked/);
    assert.equal(db.prepare("SELECT id FROM kernel_artifact").all().length, 0);
    db.exec("DROP TRIGGER fail_create");
    const board = await service.manageBoardForAgent(admin, boards, request);
    assert.ok("tiles" in board);
    const clone = await boards.cloneFreeze(admin, board.id, { title: "复盘" });
    assert.equal(clone.preset, "report");
    assert.notEqual(clone.id, board.id);
    assert.deepEqual(await boards.get(admin, board.id), board);
    const tile = board.tiles[0]!,
      copy = clone.tiles[0]!;
    assert.ok(
      tile.kind === "artifact" && tile.available && copy.kind === "artifact" && copy.available,
    );
    assert.notEqual(tile.artifact.id, copy.artifact.id);
    assert.ok(
      (await service.inspectMetric(admin, "headcount_by_org")).boards.some(
        (b) => b.id === board.id,
      ),
    );
    await publish(VINTAGE_2);
    await assert.rejects(
      service.views.upgradeArtifact(admin, copy.artifact.id, (id) =>
        service.runArtifactCard(admin, { artifact_id: id, pin_mode: "latest" }),
      ),
      /已用于定稿汇报/,
    );
    const upgraded = await boards.batchUpgradeDrift(admin, clone.id);
    assert.equal(upgraded.summary.upgraded, 1);
    assert.equal((await boards.get(admin, clone.id)).revision, 2);
    await assert.rejects(boards.update(admin, clone.id, { revision: 1, title: "过期提交" }));
    await service.archiveArtifact(admin, tile.artifact.id);
    await service.manageBoardForAgent(admin, boards, {
      action: "add_tile",
      board_id: board.id,
      tiles: [{ markdown: "说明" }],
    });
    assert.equal((await boards.get(admin, board.id)).tiles.length, 2);
  }));

test("latest department path wins across transfers and the configured department label is used", () =>
  withKernel(async ({ service, dir, publish }) => {
    const plan = CATALOG.sources.hc_plan;
    const catalog = {
      sources: {
        ...CATALOG.sources,
        hc_plan: {
          ...plan,
          org_scope: {
            ...plan.org_scope,
            dept_id_column: "department_id",
            dept_label_column: "team_label",
          },
          columns: {
            ...plan.columns,
            department_id: plan.columns.org_name,
            team_label: plan.columns.org_name,
          },
        },
      },
    };
    await publish(VINTAGE_2, { catalog });
    const instance = await DuckDBInstance.create(":memory:");
    const conn = await instance.connect();
    try {
      const file = join(dir, "data", "current", "hc_plan.parquet").replaceAll("'", "''");
      await conn.run(
        `COPY (SELECT DATE '2026-12-01' AS plan_month,'Org B' AS org_name,'D10' AS department_id,'/2/10/' AS dept_path,8 AS planned_headcount,'New Team' AS team_label) TO '${file}' (FORMAT PARQUET)`,
      );
    } finally {
      conn.closeSync();
      instance.closeSync();
    }
    const current = (await service.getOrgDirectory(admin)).departments.find(
      (d) => d.department_id === "D10",
    );
    assert.equal(current?.department_id_path, "/2/10/");
    assert.equal(current.department_name, "New Team");
    assert.ok(
      !(await service.getOrgDirectory(analystA)).departments.some((d) => d.department_id === "D10"),
    );
  }, {}));

test("the shared tool surface audits each model tool and a cancelled query cannot persist a run", () =>
  withKernel(async ({ service, db }) => {
    const surface = sharedToolSurface(service);
    assert.equal(sharedToolSurface(service), surface);
    const tools = surface.modelToolsFor(admin);
    assert.ok(tools.length >= 6);
    for (const tool of tools) {
      const signal = AbortSignal.abort();
      const outcome = await tool.execute(admin, tool.name === "query" ? query : {}, signal);
      assert.equal(outcome.ok, false);
      const rows = service.getAuditOverview(admin, {
        action: `tool.${tool.name}`,
        user_id: admin.userId,
      });
      assert.equal(rows.recent.length, 1);
      assert.equal(rows.recent[0]?.outcome, "error");
    }
    assert.equal(db.prepare("SELECT id FROM kernel_run").all().length, 0);
  }));
