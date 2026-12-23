import assert from "node:assert/strict";
import { cp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { describeKernelError } from "../src/kernel/errors.ts";
import { signWidgetToken, verifyWidgetToken } from "../src/kernel/mcp.ts";
import { PublicationManager } from "../src/kernel/publication_manager.ts";
import { manageBoard } from "../src/kernel/board_actions.ts";
import { KernelService } from "../src/kernel/service.ts";
import { sharedToolSurface } from "../src/kernel/tools.ts";
import { ForbiddenError, UnauthorizedError } from "../src/platform/errors.ts";
import type { Principal } from "../src/platform/principal.ts";
import {
  CATALOG,
  filteredHeadcount,
  HEADCOUNT_UNIT,
  PRINCIPALS,
  seal,
  VINTAGE_1,
  VINTAGE_2,
  withKernel,
} from "./kernel_fixture.ts";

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
      const switched = await Promise.all(Array.from({ length: 8 }, () => publications.snapshot()));
      const second = switched[0]!;
      assert.equal(new Set(switched).size, 1, "concurrent callers share one load of the switch");
      assert.notEqual(first, second);
      assert.equal(second.manifest.vintage, VINTAGE_2);

      const pinned = [1, 2, 3].map(() => publications.snapshotForVintage(VINTAGE_1));
      assert.equal(new Set(pinned).size, 1, "concurrent callers of a vintage share one resolution");
      const replay = await pinned[0]!;
      assert.equal(replay.manifest.vintage, VINTAGE_1);
      const mislabeled = join(dataDir, "versions", "20261220T000000Z");
      await cp(join(dataDir, "versions", VINTAGE_1), mislabeled, { recursive: true });
      for (let attempt = 0; attempt < 2; attempt++)
        await assert.rejects(publications.snapshotForVintage("20261220T000000Z"), /拒绝重放/);
      assert.equal(await publications.snapshotForVintage(VINTAGE_1), replay);
      await writeFile(
        join(mislabeled, "manifest.json"),
        JSON.stringify({ ...replay.manifest, vintage: "20261220T000000Z" }),
      );
      assert.equal(
        (await publications.snapshotForVintage("20261220T000000Z")).manifest.vintage,
        "20261220T000000Z",
      );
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
      await service.catalog.listSources(admin);
      assert.equal(scans, 0);
      await service.metrics.listPersonalMetrics(admin);
      await service.metrics.listPersonalMetrics(admin);
      assert.equal(scans, 1);
      const created = await service.metrics.defineMetric(
        admin,
        filteredHeadcount("p5", "job_level = 'P5'", "P5 人数"),
      );
      assert.ok(created.ok);
      assert.equal((await service.metrics.listPersonalMetrics(admin))[0]?.id, created.metric_id);
      assert.equal(scans, 2);
      const inspected = await service.metrics.inspectMetric(admin, created.metric_id);
      assert.ok(inspected.caliber);
      assert.ok(inspected.upstream.some((ref) => ref.unit_id === "headcount_by_org"));
      assert.ok(
        (await service.metrics.inspectMetric(admin, "headcount_by_org")).downstream.some(
          (ref) => ref.id === created.metric_id,
        ),
      );
      assert.deepEqual(await service.metrics.listPersonalMetrics(analystA), []);
      // Assertions quote whole-organization figures, so a scoped reader gets none of them.
      const assertions = async (p: Principal) =>
        (await service.metrics.inspectMetric(p, "headcount_by_org")).assertions;
      assert.ok((await assertions({ ...analystA, orgScope: { kind: "all" } })).length > 0);
      assert.deepEqual(
        await assertions({ ...analystA, orgScope: { kind: "scoped", organizations: ["Org A"] } }),
        [],
      );
    } finally {
      service.close();
    }
  }));

test("card replay supports ranking, limit and comparison, and dimension probes union authorized sources", () =>
  withKernel(async ({ service }) => {
    const result = await service.queries.runAlgebraicQuery(admin, query);
    assert.ok(result.ok);
    const replay = await service.queries.rerunCard(admin, {
      run_id: result.payload.run_id,
      sort: "-headcount",
      limit: 1,
      compare_to: "mom",
    });
    assert.ok(replay.ok);
    assert.equal(replay.payload.rows.length, 1);
    assert.equal(replay.payload.comparison?.reference_row_count, 2);
    const dimensions = { source_ids: ["leavers", "staff"], column: "department_id" };
    assert.deepEqual((await service.queries.listDimensionValues(admin, dimensions)).values.sort(), [
      "D10",
      "D11",
      "D20",
    ]);
    assert.deepEqual(
      (await service.queries.listDimensionValues(analystA, dimensions)).values.sort(),
      ["D10", "D11"],
    );
    const values = async (source_ids: string[], column: string) =>
      (await service.queries.listDimensionValues(admin, { source_ids, column })).values;
    assert.deepEqual(await values(["pulse"], "dept_path"), []);
    const staffPaths = await values(["staff"], "dept_path");
    assert.ok(staffPaths.length > 0);
    assert.deepEqual(await values(["pulse", "staff"], "dept_path"), staffPaths);
    const staffLevels = await values(["staff"], "job_level");
    assert.ok(staffLevels.length > 0);
    assert.deepEqual(await values(["pulse", "staff"], "job_level"), staffLevels);
  }));

test("dimension probes read the whole history of process events", () =>
  withKernel(async ({ service, publish }) => {
    const catalog = structuredClone(CATALOG);
    Object.assign(catalog.sources.leavers, { role: "process_event" });
    await publish(VINTAGE_2, { catalog });
    assert.deepEqual(
      (
        await service.queries.listDimensionValues(admin, {
          source_ids: ["leavers"],
          column: "leave_type",
        })
      ).values.sort(),
      ["involuntary", "voluntary"],
    );
  }));

test("archived personal metrics are audited, closed to new use and still replay saved views", () =>
  withKernel(async ({ service }) => {
    const definition = filteredHeadcount("all_staff", "employee_type = 'regular'", "正式员工");
    const metric = await service.metrics.defineMetric(admin, definition);
    assert.ok(metric.ok);
    const run = await service.queries.runAlgebraicQuery(admin, {
      ...query,
      metrics: [metric.metric_id],
    });
    assert.ok(run.ok);
    const view = await service.views.saveArtifact(admin, { run_id: run.payload.run_id });
    await service.metrics.archivePersonalMetric(admin, metric.metric_id);
    const archives = service.audit
      .getAuditOverview(admin, { action: "metric_archive" })
      .recent.map((entry) => [entry.outcome, entry.unit_id]);
    assert.deepEqual(archives, [["ok", metric.metric_id]]);

    const archived = (result: { ok: boolean; diagnostics?: { message: string }[] }) =>
      !result.ok && /已归档/.test(result.diagnostics?.[0]?.message ?? "");
    assert.ok(
      archived(
        await service.queries.runAlgebraicQuery(admin, { ...query, metrics: [metric.metric_id] }),
      ),
    );
    assert.ok(
      archived(
        await service.metrics.defineMetric(admin, { ...definition, metric_id: metric.metric_id }),
      ),
    );
    assert.ok(
      archived(
        await service.metrics.defineMetric(admin, {
          title: "调用已归档指标",
          steps: [{ id: "ref", op: "call", unit_id: metric.metric_id }],
        }),
      ),
    );
    await assert.rejects(service.metrics.inspectMetric(admin, metric.metric_id), /已归档/);
    await assert.rejects(
      service.metrics.certifyMetric(admin, {
        metric_id: metric.metric_id,
        id: "certified_regular_staff",
        title: "正式员工",
        version: "1",
        primary_measure: "headcount",
        assertions: HEADCOUNT_UNIT.assertions,
      }),
      /已归档/,
    );
    assert.ok(
      archived(
        await service.metrics.crystallize(admin, {
          run_id: run.payload.run_id,
          id: "certified_regular_staff",
          title: "正式员工",
          version: "1",
          primary_measure: "headcount",
          assertions: HEADCOUNT_UNIT.assertions,
          validation_clock: "2026-10",
        }),
      ),
    );
    assert.deepEqual(await service.metrics.listPersonalMetrics(admin), []);

    const replay = await service.queries.runArtifactCard(admin, { artifact_id: view.id });
    assert.ok(replay.ok);
    assert.deepEqual(replay.payload.rows, run.payload.rows);
  }));

test("a shared view resolves the full call closure of its owner's personal metrics", () =>
  withKernel(async ({ service }) => {
    const base = await service.metrics.defineMetric(
      admin,
      filteredHeadcount("all_staff", "employee_type = 'regular'", "正式员工"),
    );
    assert.ok(base.ok);
    const calling = async (title: string, unit_id: string) => {
      const metric = await service.metrics.defineMetric(admin, {
        title,
        steps: [{ id: "ref", op: "call", unit_id }],
      });
      assert.ok(metric.ok);
      return metric.metric_id;
    };
    const top = await calling("二级封装", await calling("一级封装", base.metric_id));
    const run = await service.queries.runAlgebraicQuery(admin, { ...query, metrics: [top] });
    assert.ok(run.ok);
    const view = await service.views.saveArtifact(admin, {
      run_id: run.payload.run_id,
      visibility: "shared",
    });
    const shared = await service.queries.runArtifactCard(analystA, { artifact_id: view.id });
    assert.ok(shared.ok, JSON.stringify(shared));
    assert.deepEqual(
      shared.payload.rows.map((row) => row.org_name?.value),
      ["Org A"],
    );
    assert.deepEqual(await service.metrics.listPersonalMetrics(analystA), []);
  }));

test("the unit resolver cache follows archives written outside the repository", () =>
  withKernel(async ({ db, service }) => {
    const metric = await service.metrics.defineMetric(
      admin,
      filteredHeadcount("all_staff", "employee_type = 'regular'", "正式员工"),
    );
    assert.ok(metric.ok);
    assert.equal((await service.metrics.listPersonalMetrics(admin)).length, 1);
    db.prepare("UPDATE kernel_unit SET archived_at = ? WHERE id = ?").run(
      "2026-12-01T00:00:00Z",
      metric.metric_id,
    );
    assert.deepEqual(await service.metrics.listPersonalMetrics(admin), []);
    const rerun = await service.queries.runAlgebraicQuery(admin, {
      ...query,
      metrics: [metric.metric_id],
    });
    assert.ok(!rerun.ok);
    db.prepare("UPDATE kernel_unit SET archived_at = NULL WHERE id = ?").run(metric.metric_id);
    assert.equal((await service.metrics.listPersonalMetrics(admin)).length, 1);
  }));

test("shared personal metrics resolve in governed drilldown with safe search, ordering and empty pages", () =>
  withKernel(async ({ service }) => {
    const metric = await service.metrics.defineMetric(
      admin,
      filteredHeadcount("all_staff", "employee_type = 'regular'", "正式员工"),
    );
    assert.ok(metric.ok);
    const run = await service.queries.runAlgebraicQuery(admin, {
      ...query,
      metrics: [metric.metric_id],
    });
    assert.ok(run.ok);
    const view = await service.views.saveArtifact(admin, {
      run_id: run.payload.run_id,
      visibility: "shared",
    });
    await assert.rejects(service.metrics.archivePersonalMetric(analystA, metric.metric_id));
    assert.equal((await service.metrics.listPersonalMetrics(admin)).length, 1);
    await service.metrics.archivePersonalMetric(admin, metric.metric_id);
    assert.deepEqual(await service.metrics.listPersonalMetrics(admin), []);
    await assert.rejects(service.metrics.archivePersonalMetric(admin, metric.metric_id));
    const user = { ...analystA, allowDrilldown: true };
    const shared = await service.queries.runArtifactCard(user, { artifact_id: view.id });
    assert.ok(shared.ok);
    const input = {
      run_id: shared.payload.run_id,
      cell_coordinates: { org_name: "Org A" },
      search: "person 0",
      sort_by: "employee_name",
      sort_dir: "desc",
      limit: 2,
    };
    const page = await service.drilldown.inspectRecords(user, input);
    assert.deepEqual(
      page.rows.map((r) => r.employee_id),
      ["E08", "E07"],
    );
    const empty = await service.drilldown.inspectRecords(user, { ...input, offset: 10 });
    assert.equal(empty.total_matched, 6);
    assert.equal(empty.rows.length, 0);
    for (const sort_by of ["perf_rating", "unknown", "employee_name DESC"])
      await assert.rejects(service.drilldown.inspectRecords(user, { ...input, sort_by }));
  }));

test("board clones have independent snapshots, revisions prevent lost edits and failed saves are atomic", () =>
  withKernel(async ({ db, service, publish }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const run = await service.queries.runAlgebraicQuery(admin, query);
    assert.ok(run.ok);
    const request = { action: "create", title: "运营", tiles: [{ run_id: run.payload.run_id }] };
    db.exec(
      "CREATE TRIGGER fail_create BEFORE INSERT ON kernel_board BEGIN SELECT RAISE(ABORT,'blocked'); END",
    );
    await assert.rejects(manageBoard(service, admin, boards, request), /blocked/);
    assert.equal(db.prepare("SELECT id FROM kernel_artifact").all().length, 0);
    db.exec("DROP TRIGGER fail_create");
    const board = await manageBoard(service, admin, boards, request);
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
      (await service.metrics.inspectMetric(admin, "headcount_by_org")).boards.some(
        (b) => b.id === board.id,
      ),
    );
    await publish(VINTAGE_2);
    await assert.rejects(
      service.queries.upgradeArtifact(admin, copy.artifact.id),
      /这个视图固定在看板里/,
    );
    const upgraded = await boards.batchUpgradeDrift(admin, clone.id);
    assert.equal(upgraded.summary.upgraded, 1);
    assert.equal((await boards.get(admin, clone.id)).revision, 2);
    await assert.rejects(boards.update(admin, clone.id, { revision: 1, title: "过期提交" }));
    await service.views.archiveArtifact(admin, tile.artifact.id);
    await manageBoard(service, admin, boards, {
      action: "add_tile",
      board_id: board.id,
      tiles: [{ markdown: "说明" }],
    });
    assert.equal((await boards.get(admin, board.id)).tiles.length, 2);
  }));

test("a department sits at the latest path its reader can see, under the configured label", () =>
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
        `COPY (SELECT DATE '2026-12-01' AS plan_month,'Org B' AS org_name,'D10' AS department_id,'/2/D10/' AS dept_path,8 AS planned_headcount,'New Team' AS team_label) TO '${file}' (FORMAT PARQUET)`,
      );
      await seal(join(dir, "data", "current"));
    } finally {
      conn.closeSync();
      instance.closeSync();
    }
    const current = (await service.publications.getOrgDirectory(admin)).departments.find(
      (d) => d.department_id === "D10",
    );
    assert.equal(current?.department_id_path, "/2/D10/");
    assert.equal(current.department_name, "New Team");
    // The move and the new label sit in rows analyst A cannot read, so neither may show.
    const outside = (await service.publications.getOrgDirectory(analystA)).departments.find(
      (d) => d.department_id === "D10",
    );
    assert.deepEqual(outside, {
      department_id: "D10",
      department_name: "D10",
      department_id_path: "/1/D10/",
      organization: "Org A",
      parent_id: null,
    });
    const pkg = await service.publications.snapshot();
    const planless = pkg.orgDirectory
      .visibleDirectory(admin, new Set(["staff", "leavers"]))
      .departments.find((d) => d.department_id === "D10");
    assert.equal(planless?.department_id_path, "/1/D10/", "an unreadable source moves nothing");
  }, {}));

test("the shared tool surface audits each model tool and a cancelled query cannot persist a run", () =>
  withKernel(async ({ service, db }) => {
    const surface = sharedToolSurface({ kernel: service });
    assert.equal(sharedToolSurface({ kernel: service }), surface);
    const tools = surface.modelToolsFor(admin);
    assert.ok(tools.length >= 6);
    for (const tool of tools) {
      const signal = AbortSignal.abort();
      await assert.rejects(tool.execute(admin, tool.name === "query" ? query : {}, { signal }), {
        name: "AbortError",
      });
      const rows = service.audit.getAuditOverview(admin, {
        action: `tool.${tool.name}`,
        user_id: admin.userId,
      });
      assert.equal(rows.recent.length, 1);
      assert.equal(rows.recent[0]?.outcome, "error");
      assert.equal(rows.recent[0]?.error_code, "ABORTED");
    }
    assert.equal(db.prepare("SELECT id FROM kernel_run").all().length, 0);
  }));

test("a cancellation mid-query interrupts the run instead of reading as a service failure", () =>
  withKernel(async ({ service, db }) => {
    const tool = sharedToolSurface({ kernel: service })
      .modelToolsFor(admin)
      .find((t) => t.name === "query")!;
    const controller = new AbortController();
    const pending = tool.execute(admin, query, { signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(db.prepare("SELECT id FROM kernel_run").all().length, 0);
    const outcome = await tool.execute(admin, query, { signal: new AbortController().signal });
    assert.equal(outcome.ok, true);
  }));

test("the signal of a call's envelope cancels queries and drilldowns alike", () =>
  withKernel(async ({ service, db }) => {
    const ran = await service.queries.runAlgebraicQuery(admin, query);
    assert.ok(ran.ok);
    const drill = { run_id: ran.payload.run_id, cell_coordinates: { org_name: "Org A" } };
    const runs = () => db.prepare("SELECT id FROM kernel_run").all().length;
    const before = runs();

    const cancelled = AbortSignal.abort();
    await assert.rejects(
      service.queries.runAlgebraicQuery(admin, { ...query, clock: "2026-11" }, undefined, {
        signal: cancelled,
      }),
      { name: "AbortError" },
    );
    await assert.rejects(service.drilldown.inspectRecords(admin, drill, { signal: cancelled }), {
      name: "AbortError",
    });
    const controller = new AbortController();
    const pending = service.drilldown.inspectRecords(admin, drill, { signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(runs(), before);
    assert.deepEqual(
      service.audit
        .getAuditOverview(admin, { action: "inspect_records" })
        .recent.map((a) => a.error_code),
      ["ABORTED", "ABORTED"],
    );

    const page = await service.drilldown.inspectRecords(admin, drill, {
      signal: new AbortController().signal,
    });
    assert.equal(page.total_matched, 6);
  }));

test("a result over the row cap comes back as a repairable diagnostic", () =>
  withKernel(
    async ({ service, db }) => {
      const tool = sharedToolSurface({ kernel: service })
        .modelToolsFor(admin)
        .find((t) => t.name === "query")!;
      const outcome = await tool.execute(admin, query);
      assert.ok(!outcome.ok);
      assert.equal(outcome.error.code, "KERNEL_DIAGNOSTICS");
      assert.equal(outcome.error.disposition, "retry_with_fix");
      assert.deepEqual(
        outcome.error.diagnostics?.map((d) => [d.code, d.message]),
        [["RESULT_TOO_LARGE", "结果超过 1 行上限"]],
      );
      assert.match(outcome.error.diagnostics![0]!.suggestion, /筛选条件/);
      assert.equal(db.prepare("SELECT id FROM kernel_run").all().length, 0);
      const audits = service.audit.getAuditOverview(admin).recent;
      assert.deepEqual(
        audits.map((a) => [a.action, a.error_code]),
        [["query", "RESULT_TOO_LARGE"]],
      );
      const narrowed = await tool.execute(admin, { ...query, limit: 1 });
      assert.equal(narrowed.ok, true);
    },
    { maxResultRows: 1 },
  ));

test("audit export reads a whole scope in one bounded call instead of paging the overview", () =>
  withKernel(async ({ service, db }) => {
    const fill = (action: string, total: number, userId: string, outcome = "ok") =>
      db
        .prepare(
          `WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < ?2)
           INSERT INTO kernel_audit_log(user_id, action, sensitivity_tags_json, suppressed_cell_count, censored_count, outcome, created_at)
           SELECT ?3, ?1, '[]', 0, 0, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || i || ' seconds') FROM seq`,
        )
        .run(action, total, userId, outcome);
    fill("query", 450, admin.userId);
    fill("inspect_records", 30, analystA.userId, "error");

    const all = await service.audit.exportAuditEntries(admin, { days: 30 });
    assert.deepEqual([all.entries.length, all.total, all.truncated], [480, 480, false]);
    assert.deepEqual(
      all.entries.map((e) => e.created_at),
      all.entries.map((e) => e.created_at).toSorted((a, b) => b.localeCompare(a)),
    );
    assert.equal(new Set(all.entries.map((e) => e.id)).size, 480);
    assert.ok(all.entries.every((e) => e.user_name === "已注销用户" && e.user_email === ""));

    const pii = await service.audit.exportAuditEntries(admin, { action: "inspect_records" });
    assert.deepEqual([pii.entries.length, pii.total], [30, 30]);
    assert.ok(pii.entries.every((e) => e.action === "inspect_records" && e.outcome === "error"));
    const queried = await service.audit.exportAuditEntries(admin, {
      outcome: "ok",
      action: "query",
    });
    assert.equal(queried.total, 450);
    const nobody = await service.audit.exportAuditEntries(admin, { user_id: "nobody" });
    assert.equal(nobody.total, 0);

    fill("query", 10_000, admin.userId);
    const capped = await service.audit.exportAuditEntries(admin);
    assert.deepEqual(
      [capped.entries.length, capped.total, capped.truncated],
      [10_000, 10_484, true],
    );
    assert.equal(service.audit.getAuditOverview(admin, { limit: 200 }).recent_total, 10_485);

    await assert.rejects(service.audit.exportAuditEntries(analystA), /只有管理员/);
    await assert.rejects(
      service.audit.exportAuditEntries(admin, { limit: 5 }),
      /limit|Unrecognized/i,
    );
    assert.deepEqual(
      db
        .prepare(
          "SELECT user_id, outcome, error_code, row_count FROM kernel_audit_log WHERE action='audit_export' ORDER BY id",
        )
        .all()
        .map((r) => Object.values(r as Record<string, unknown>)),
      [
        [admin.userId, "ok", null, 480],
        [admin.userId, "ok", null, 30],
        [admin.userId, "ok", null, 450],
        [admin.userId, "ok", null, 0],
        [admin.userId, "ok", null, 10_000],
        [analystA.userId, "error", "FORBIDDEN", null],
        [admin.userId, "error", "VALIDATION_ERROR", null],
      ],
    );
  }));
