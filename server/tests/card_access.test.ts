import { strict as assert } from "node:assert";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { defineCatalog, extractPolicy } from "@pa/kernel";
import { KernelRequestError } from "../src/kernel/errors.ts";
import { KernelService } from "../src/kernel/service.ts";
import type { Principal } from "../src/platform/principal.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import {
  CATALOG,
  defineAndQuery,
  filteredHeadcount,
  HEADCOUNT_UNIT,
  PRINCIPALS,
  seal,
  VINTAGE_1,
  VINTAGE_2,
  withKernel,
} from "./kernel_fixture.ts";

const { admin, analystA, viewerB } = PRINCIPALS;
const query = { metrics: ["headcount_by_org"], clock: "2026-10" };
const driller: Principal = { ...analystA, allowDrilldown: true };

type Row = Record<string, string | number | null>;
const all = (db: SqliteDatabase, sql: string, ...args: string[]) =>
  (db.prepare(sql).all(...args) as Row[]).map((row) => ({ ...row }));
const count = (db: SqliteDatabase, table: string) =>
  Number(all(db, `SELECT count(*) AS n FROM ${table}`)[0]!.n);

const refused = (status: number, code: string) => (error: unknown) => {
  assert.ok(error instanceof KernelRequestError, String(error));
  assert.deepEqual([error.status, error.code], [status, code], error.message);
  return true;
};

/** Every action the console and card widgets offer on a stored card. */
const actions = (service: KernelService, p: Principal, run_id: string) => ({
  open: () => service.cards.getCrystalPayload(p, run_id),
  save: () => service.views.saveArtifact(p, { run_id, visibility: "shared" }),
  drill: () =>
    service.drilldown.inspectRecords(p, { run_id, cell_coordinates: { org_name: "Org A" } }),
  values: () => service.queries.listCardDimensionValues(p, { run_id, column: "org_name" }),
  export: () => service.queries.exportCsv(p, { run_id }),
  baseline: () => service.queries.compareBaseline(p, { run_id }),
});

test("one boundary opens a card for every action on it and refuses them all alike", () =>
  withKernel(async ({ service, db, dir }) => {
    const derive = async () => {
      const run = await defineAndQuery(
        service,
        driller,
        filteredHeadcount("regulars", "employee_type = 'regular'", "正式员工"),
        "2026-10",
      );
      assert.ok(run.ok, JSON.stringify(run));
      return run.payload.run_id;
    };
    const run_id = await derive();
    for (const [name, act] of Object.entries(actions(service, driller, run_id)))
      await act().catch((error) => assert.fail(`${name}: ${error}`));

    const stored = () => [count(db, "kernel_artifact"), count(db, "kernel_unit")];
    const before = stored();
    const refusedEverywhere = async (p: Principal, id: string) => {
      for (const [name, act] of Object.entries(actions(service, p, id)))
        await assert.rejects(act(), refused(403, "FORBIDDEN"), name);
      assert.deepEqual(stored(), before);
    };
    await refusedEverywhere({ ...driller, orgScope: viewerB.orgScope }, run_id);

    const loosened = structuredClone(CATALOG);
    delete (loosened.sources.staff as { default_predicate?: unknown }).default_predicate;
    await writeFile(join(dir, "package", "catalog.json"), JSON.stringify(loosened));
    await refusedEverywhere(driller, run_id);
    assert.deepEqual(
      all(
        db,
        "SELECT DISTINCT action, error_code FROM kernel_audit_log WHERE outcome='error' ORDER BY action",
      ),
      [
        "artifact_save",
        "compare_baseline",
        "export_csv",
        "inspect_records",
        "list_dimension_values",
      ].map((action) => ({ action, error_code: "FORBIDDEN" })),
    );
  }));

test("a comparison card opens only while its reference run does", () =>
  withKernel(async ({ service, db }) => {
    const compared = await service.queries.runAlgebraicQuery(analystA, {
      ...query,
      compare_to: "mom",
    });
    assert.ok(compared.ok);
    const { run_id } = compared.payload;
    await service.queries.exportCsv(analystA, { run_id });
    // The reference now reads as recorded under a wider grant than its owner holds.
    db.prepare(
      "UPDATE kernel_run SET viewer_json=json_set(viewer_json,'$.org_clauses',json('[]')) WHERE id=?",
    ).run(compared.payload.comparison!.reference_run_id!);
    for (const act of [
      () => service.cards.getCrystalPayload(analystA, run_id),
      () => service.queries.exportCsv(analystA, { run_id }),
      () => service.views.saveArtifact(analystA, { run_id }),
    ])
      await assert.rejects(act(), refused(403, "FORBIDDEN"));
  }));

test("a shared view replayed on a pinned publication opens and copies with units only newer packages hold", () =>
  withKernel(async ({ service, db, dir, publish }) => {
    const pinnedVintage = "2026-10-snap";
    await publish(pinnedVintage, { catalog: CATALOG });
    const metric = await service.metrics.defineMetric(
      admin,
      filteredHeadcount("regulars", "employee_type = 'regular'", "正式员工"),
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

    await writeFile(
      join(dir, "package", "units", "headcount_total.json"),
      JSON.stringify({ ...HEADCOUNT_UNIT, id: "headcount_total", title: "在职人数（新口径）" }),
    );
    await publish(VINTAGE_2);
    const next = await service.metrics.defineMetric(admin, {
      metric_id: metric.metric_id,
      title: "正式员工",
      steps: [
        { id: "ref", op: "call", unit_id: "headcount_total" },
        { id: "some", op: "filter", from: "ref", where: "headcount > 0" },
      ],
    });
    assert.ok(next.ok, JSON.stringify(next));

    const replay = await service.queries.runArtifactCard(analystA, {
      artifact_id: view.id,
      logic_override: "latest",
    });
    assert.ok(replay.ok, JSON.stringify(replay));
    assert.equal(replay.payload.publication_version, pinnedVintage);
    const { run_id } = replay.payload;
    const opened = await service.cards.resolveCard(analystA, run_id);
    assert.deepEqual([opened.stale, opened.payload.run_id], [true, run_id]);
    assert.ok(await service.queries.exportCsv(analystA, { run_id }));

    const copy = await service.views.saveArtifact(analystA, { run_id });
    const own = copy.view_spec.metrics[0]!.unit_id;
    assert.deepEqual(all(db, "SELECT owner_id, space FROM kernel_unit WHERE id=?", own), [
      { owner_id: analystA.userId, space: "personal" },
    ]);
    const copied = await service.queries.runArtifactCard(analystA, { artifact_id: copy.id });
    assert.ok(copied.ok, JSON.stringify(copied));
    assert.deepEqual(copied.payload.rows, replay.payload.rows);
  }));

test("opening a historical card again reuses the resolver of its two packages", () =>
  withKernel(async ({ db, dir, publish }) => {
    let scans = 0;
    const service = await KernelService.open({
      db: {
        exec: (sql) => db.exec(sql),
        close: () => {},
        prepare: (sql) => {
          if (/FROM kernel_unit WHERE space/.test(sql)) scans++;
          return db.prepare(sql);
        },
      },
      packageDir: join(dir, "package"),
      dataDir: join(dir, "data"),
    });
    try {
      const run = await service.queries.runAlgebraicQuery(analystA, query);
      assert.ok(run.ok);
      await publish(VINTAGE_2);
      const open = () => service.cards.resolveCard(analystA, run.payload.run_id);
      assert.equal((await open()).stale, true);
      const cold = scans;
      await open();
      await service.queries.exportCsv(analystA, { run_id: run.payload.run_id });
      assert.equal(scans, cold);
    } finally {
      service.close();
    }
  }));

test("an archived personal metric is closed to queries from its old cards but not to its saved views", () =>
  withKernel(async ({ service }) => {
    const metric = await service.metrics.defineMetric(
      analystA,
      filteredHeadcount("regulars", "employee_type = 'regular'", "正式员工"),
    );
    assert.ok(metric.ok);
    const run = await service.queries.runAlgebraicQuery(analystA, {
      ...query,
      metrics: [metric.metric_id],
    });
    assert.ok(run.ok);
    const { run_id } = run.payload;
    const view = await service.views.saveArtifact(analystA, { run_id });
    await service.metrics.archivePersonalMetric(analystA, metric.metric_id);

    for (const refusedQuery of [
      await service.queries.runAlgebraicQuery(analystA, { from: run_id, clock: "2026-11" }),
      await service.queries.rerunCard(analystA, { run_id, clock: "2026-11" }),
    ]) {
      assert.ok(!refusedQuery.ok);
      assert.match(refusedQuery.diagnostics[0]!.message, /已归档/);
    }
    // A stored card stays readable, and the saved view replays on any clock.
    assert.equal((await service.cards.getCrystalPayload(analystA, run_id)).run_id, run_id);
    for (const clock of [undefined, "2026-11"]) {
      const replay = await service.queries.runArtifactCard(analystA, {
        artifact_id: view.id,
        clock,
      });
      assert.ok(replay.ok, JSON.stringify(replay));
      const queried = await service.queries.runAlgebraicQuery(analystA, { from: view.id, clock });
      assert.ok(queried.ok, JSON.stringify(queried));
    }
  }));

test("candidate values say so when governance refuses every source, and list what the others allow", () =>
  withKernel(async ({ service, publish }) => {
    const personal = { entity: "employee", class: "reference_key", person_entity: true } as const;
    const policy = extractPolicy(defineCatalog(CATALOG));
    policy.sources.staff!.columns.job_level!.personal_identity = personal;
    policy.sources.leavers!.columns.department_id!.personal_identity = personal;
    await publish(VINTAGE_2, { catalog: CATALOG, policy });
    const list = (source_ids: string[], column: string) =>
      service.queries.listDimensionValues(admin, { source_ids, column });
    await assert.rejects(list(["staff"], "job_level"), (error: KernelRequestError) => {
      refused(422, "KERNEL_DIAGNOSTICS")(error);
      assert.match(error.message, /无法列出候选取值/);
      assert.ok(error.diagnostics?.length);
      return true;
    });
    await assert.rejects(list(["leavers"], "department_id"), refused(422, "KERNEL_DIAGNOSTICS"));
    assert.deepEqual((await list(["leavers", "staff"], "department_id")).values, [
      "D10",
      "D11",
      "D20",
    ]);
  }));

test("candidate values reach groups that no longer exist, still under the sample threshold", () =>
  withKernel(async ({ service, dir }) => {
    const version = join(dir, "data", "versions", VINTAGE_1);
    const staff = join(version, "staff.parquet");
    const duck = await DuckDBInstance.create(":memory:");
    const conn = await duck.connect();
    const once = (department: string, ids: string) =>
      `SELECT * REPLACE ('${department}' AS department_id, '/1/${department}/' AS dept_path)
       FROM read_parquet('${staff}') WHERE snapshot_month = DATE '2026-10-01' AND employee_id IN (${ids})`;
    try {
      await conn.run(
        `COPY (SELECT * FROM read_parquet('${staff}') WHERE snapshot_month <> DATE '2026-09-01'
         UNION ALL SELECT * REPLACE (DATE '2026-09-01' AS snapshot_month)
         FROM (${once("D90", "'E01','E02','E03'")} UNION ALL ${once("D91", "'E06'")}))
         TO '${staff}.next' (FORMAT parquet)`,
      );
    } finally {
      conn.closeSync();
      duck.closeSync();
    }
    await rename(`${staff}.next`, staff);
    await seal(version);
    const { values } = await service.queries.listDimensionValues(admin, {
      source_ids: ["staff"],
      column: "department_id",
    });
    assert.ok(values.includes("D90"), JSON.stringify(values));
    assert.ok(!values.includes("D91"), JSON.stringify(values));
  }));

test("candidate values are recorded against the card or query that asked for them", () =>
  withKernel(async ({ service, db }) => {
    const run = await service.queries.runAlgebraicQuery(analystA, query);
    assert.ok(run.ok);
    const { run_id } = run.payload;
    assert.deepEqual(
      await service.queries.listCardDimensionValues(analystA, { run_id, column: "org_name" }),
      { column: "org_name", values: ["Org A"], truncated: false },
    );
    const { values } = await service.queries.listDimensionValues(admin, {
      source_ids: ["staff"],
      column: "org_name",
    });
    await assert.rejects(service.queries.listCardDimensionValues(analystA, { run_id: "gone" }));
    assert.deepEqual(
      all(
        db,
        "SELECT user_id, run_id, row_count, outcome FROM kernel_audit_log WHERE action='list_dimension_values' ORDER BY id",
      ),
      [
        { user_id: analystA.userId, run_id, row_count: 1, outcome: "ok" },
        { user_id: admin.userId, run_id: null, row_count: values.length, outcome: "ok" },
        { user_id: analystA.userId, run_id: "gone", row_count: null, outcome: "error" },
      ],
    );
  }));
