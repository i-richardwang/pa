import { strict as assert } from "node:assert";
import { rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { CrystalBoxPayloadSchema, INSTRUCTION_LAYER_HEADINGS, type KernelRow } from "@pa/kernel";
import type { Principal } from "../src/engine/access_control.ts";
import { KernelRequestError } from "../src/kernel/errors.ts";
import { serveKernelMcp } from "../src/kernel/mcp_v3.ts";
import type { AnalyzeResult, AnalyzeSuccess, KernelService } from "../src/kernel/service.ts";
import { principalToViewer } from "../src/kernel/viewer_adapter.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { openSqlite, type SqliteDatabase } from "../src/storage/sqlite.ts";
import {
  CATALOG,
  DEPT_PATHS,
  PRINCIPALS,
  VINTAGE_1,
  VINTAGE_2,
  withKernel,
} from "./kernel_fixture.ts";

const { admin, analystA, detailD11, viewerB } = PRINCIPALS;
const catalog = CATALOG as unknown as Parameters<typeof principalToViewer>[1];

function ok(result: AnalyzeResult): AnalyzeSuccess {
  assert.ok(result.ok, JSON.stringify(!result.ok && result.diagnostics));
  return result;
}
const plain = (rows: KernelRow[]) =>
  rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, c]) => [k, c.value])));
const codes = (result: AnalyzeResult) => (result.ok ? [] : result.diagnostics.map((d) => d.code));

async function rejectsWith(promise: Promise<unknown>, status: number, code: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof KernelRequestError, String(error));
    assert.equal(error.code, code, error.message);
    assert.equal(error.status, status);
    return true;
  });
}

function auditRows(db: SqliteDatabase, action: string) {
  return (
    db
      .prepare(
        "SELECT user_id, outcome, error_code, run_id, row_count, sensitivity_tags_json FROM kernel_audit_log WHERE action = ? ORDER BY id",
      )
      .all(action) as Record<string, unknown>[]
  ).map((r) => ({ ...r }));
}

function persistedText(db: SqliteDatabase): string {
  const tables = ["kernel_unit", "kernel_artifact", "kernel_run", "kernel_audit_log"];
  return tables.map((t) => JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all())).join("\n");
}

const certified = (service: KernelService, p: Principal, clock: unknown = "2026-10") =>
  service.analyze(p, { mode: "certified", unit_id: "headcount_by_org", clock });

const byDepartment = {
  title: "部门在职人数",
  steps: [
    { id: "base", op: "scan", source: "staff", time: "at(clock)" },
    {
      id: "by_dept",
      op: "aggregate",
      from: "base",
      by: ["department_id"],
      measures: { headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" } },
    },
  ],
};

test("0007_kernel_v3 adds the kernel tables additively with CHECK and JSON constraints", async () => {
  const db = await openSqlite(":memory:");
  try {
    assert.deepEqual(await migrateDatabase(db), [1, 2, 3, 4, 5, 6, 7]);
    const tables = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'kernel_%' ORDER BY name",
        )
        .all() as { name: string }[]
    ).map((r) => r.name);
    assert.deepEqual(tables, ["kernel_artifact", "kernel_audit_log", "kernel_run", "kernel_unit"]);
    const insertUnit = (space: string, json: string) =>
      db
        .prepare(
          "INSERT INTO kernel_unit(id, version, space, status, owner_id, title, unit_json) VALUES ('u', ?, ?, 'draft', 'o', 't', ?)",
        )
        .run(space + json.length, space, json);
    assert.throws(() => insertUnit("global", "{}"));
    assert.throws(() => insertUnit("personal", "{not json"));
    insertUnit("personal", "{}");
    assert.throws(() =>
      db
        .prepare(
          "INSERT INTO kernel_run(id, user_id, mode, trust_badge, unit_id, unit_version, publication_version, unit_json, clock_json, payload_json, expires_at) VALUES ('r', 'u', 'adhoc', 'draft', 'u', '1', 'v', '{}', '{}', '{}', 'x')",
        )
        .run(),
    );
    assert.throws(() =>
      db
        .prepare(
          "INSERT INTO kernel_audit_log(user_id, action, outcome) VALUES ('u', 'a', 'maybe')",
        )
        .run(),
    );
    const indexes = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'kernel_%' ORDER BY name",
        )
        .all() as { name: string }[]
    ).map((r) => r.name);
    assert.deepEqual(indexes, [
      "kernel_artifact_owner",
      "kernel_artifact_visibility",
      "kernel_run_expiry",
      "kernel_run_user",
      "kernel_unit_owner",
      "kernel_unit_space",
    ]);
  } finally {
    db.close();
  }
});

test("principalToViewer narrows scope by intersection and fails closed", () => {
  const viewer = (p: Principal) => principalToViewer(p, catalog, DEPT_PATHS);
  assert.deepEqual(viewer(admin), {
    viewer_id: "admin",
    authorized_orgs: ["*"],
    authorized_dept_paths: [],
    capabilities: { pii_drilldown: true, sensitivities: ["restricted_perf"] },
  });
  assert.deepEqual(viewer(analystA).authorized_orgs, ["Org A"]);
  assert.equal(viewer(analystA).capabilities.pii_drilldown, false);
  assert.deepEqual(viewer(detailD11).authorized_dept_paths, ["/1/10/11/"]);
  assert.equal(viewer(detailD11).capabilities.pii_drilldown, true);
  assert.deepEqual(viewer(detailD11).capabilities.sensitivities, ["restricted_detail"]);
  const filtered = viewer({
    ...admin,
    orgFilter: { kind: "scoped", organizations: ["Org B"] },
  });
  assert.deepEqual([filtered.authorized_orgs, filtered.authorized_dept_paths], [["Org B"], []]);
  const widened = viewer({ ...analystA, orgFilter: { kind: "scoped", organizations: ["Org B"] } });
  assert.deepEqual([widened.authorized_orgs, widened.authorized_dept_paths], [[], []]);
  const nested = viewer({
    ...admin,
    orgScope: { kind: "scoped", department_ids: ["D10"] },
    orgFilter: { kind: "scoped", department_ids: ["D11", "D20"] },
  });
  assert.deepEqual(nested.authorized_dept_paths, ["/1/10/11/"]);
  const wildcard = viewer({ ...analystA, orgScope: { kind: "scoped", organizations: ["*"] } });
  assert.deepEqual(wildcard.authorized_orgs, []);
  const unindexed = principalToViewer(detailD11, catalog);
  assert.deepEqual([unindexed.authorized_orgs, unindexed.authorized_dept_paths], [[], []]);
});

test("discoverWorkspace scopes catalog, PII and sensitivities to the viewer", () =>
  withKernel(async ({ service }) => {
    const scoped = await service.discoverWorkspace(analystA, {});
    assert.equal(scoped.publication_version, VINTAGE_1);
    assert.deepEqual(scoped.viewer, {
      org_scope: { organizations: ["Org A"], dept_paths: [] },
      sensitivities: [],
      pii_drilldown: false,
    });
    const staff = scoped.sources.find((s) => s.id === "staff");
    assert.ok(staff);
    assert.deepEqual(staff.withheld_columns.toSorted(), ["employee_name", "perf_rating"]);
    assert.ok(!staff.columns.some((c) => c.name === "employee_name" || c.name === "perf_rating"));
    assert.equal(staff.watermark, "2026-11");
    assert.deepEqual(
      scoped.certified_units.map((u) => [u.id, u.version, u.node_ids.map((n) => n.id)]),
      [["headcount_by_org", "1", ["base", "by_org"]]],
    );
    assert.ok(scoped.instructions);
    for (const heading of INSTRUCTION_LAYER_HEADINGS)
      assert.ok(scoped.instructions.includes(heading));
    const full = await service.discoverWorkspace(admin, { include_instructions: false });
    assert.equal(full.instructions, undefined);
    assert.equal(full.viewer.org_scope, "all");
    assert.equal(full.viewer.pii_drilldown, true);
    const adminStaff = full.sources.find((s) => s.id === "staff");
    assert.ok(adminStaff?.columns.some((c) => c.name === "perf_rating"));
    assert.deepEqual(adminStaff?.withheld_columns, ["employee_name"]);
    const searched = await service.discoverWorkspace(analystA, { search: "编制" });
    assert.deepEqual(
      searched.sources.map((s) => s.id),
      ["hc_plan"],
    );
    assert.deepEqual(searched.certified_units, []);
  }));

test("analyze runs certified, fork and compose units with RLS, diff and JSON-string unwrap", () =>
  withKernel(async ({ service, db }) => {
    const all = ok(await certified(service, admin));
    assert.equal(all.trust_badge, "certified");
    assert.deepEqual(plain(all.rows), [
      { org_name: "Org A", headcount: 6 },
      { org_name: "Org B", headcount: 4 },
    ]);
    assert.equal(all.can_drilldown, true);
    assert.equal(all.truncated, false);
    const scoped = ok(await certified(service, analystA));
    assert.deepEqual(plain(scoped.rows), [{ org_name: "Org A", headcount: 6 }]);
    assert.equal(scoped.can_drilldown, false);
    const dept = ok(await certified(service, detailD11));
    assert.deepEqual(plain(dept.rows), [{ org_name: "Org A", headcount: 3 }]);

    const derived = ok(
      await service.analyze(admin, {
        mode: "fork",
        parent_id: "headcount_by_org",
        patches: JSON.stringify([
          { kind: "insert_filter", after: "base", id: "p5_only", where: "job_level = 'P5'" },
        ]),
        clock: JSON.stringify({ kind: "point", at: "2026-10" }),
      }),
    );
    assert.equal(derived.trust_badge, "derived");
    assert.deepEqual(plain(derived.rows), [
      { org_name: "Org A", headcount: 4 },
      { org_name: "Org B", headcount: 3 },
    ]);
    assert.ok(derived.diff?.changed);
    assert.equal(derived.diff?.changes.length, 1);
    assert.match(derived.diff?.summary ?? "", /基于《在职人数（按组织） v1》派生 · 仅变更 1 处/);

    const draft = ok(
      await service.analyze(
        admin,
        JSON.stringify({ mode: "compose", query: JSON.stringify(byDepartment), clock: "2026-10" }),
      ),
    );
    assert.equal(draft.trust_badge, "draft");
    assert.deepEqual(plain(draft.rows), [
      { department_id: "D10", headcount: 3 },
      { department_id: "D11", headcount: 3 },
      { department_id: "D20", headcount: 3 },
      { department_id: "D21", headcount: null },
    ]);
    assert.equal(draft.meta.suppressed_cell_count, 1);
    const stored = await service.getCrystalPayload(admin, draft.run_id);
    assert.equal(CrystalBoxPayloadSchema.parse(stored).hybrid_unit.steps.length, 2);
    await rejectsWith(service.getCrystalPayload(analystA, draft.run_id), 404, "NOT_FOUND");
    const audits = auditRows(db, "analyze");
    assert.equal(audits.length, 5);
    assert.ok(audits.every((a) => a.outcome === "ok" && a.run_id));
  }));

test("analyze returns actionable governance diagnostics instead of executing", () =>
  withKernel(async ({ service, db }) => {
    const compose = (p: Principal, steps: unknown[]) =>
      service.analyze(p, { mode: "compose", query: { steps }, clock: "2026-10" });
    const scan = { id: "base", op: "scan", source: "staff", time: "at(clock)" };
    const countBy = (by: string[]) => ({
      id: "agg",
      op: "aggregate",
      from: "base",
      by,
      measures: { n: { op: "count" } },
    });
    assert.deepEqual(codes(await compose(admin, [scan, countBy(["employee_name"])])), [
      "PII_UNAUTHORIZED",
    ]);
    assert.deepEqual(codes(await compose(admin, [scan, countBy(["employee_id"])])), [
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      "IDENTITY_LEAK_FORBIDDEN",
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
    ]);
    assert.ok(
      codes(await compose(analystA, [scan, countBy(["perf_rating"])])).includes(
        "SENSITIVITY_UNAUTHORIZED",
      ),
    );
    assert.deepEqual(
      codes(
        await compose(admin, [
          { id: "base", op: "scan", source: "leavers", time: "all_history" },
          { id: "cols", op: "select", from: "base", cols: ["department_id", "leave_type"] },
        ]),
      ),
      ["K_ANONYMITY_ROW_OUTPUT_FORBIDDEN"],
    );
    assert.deepEqual(
      codes(
        await compose(admin, [
          scan,
          countBy(["department_id"]),
          { id: "raw_leaves", op: "scan", source: "leavers", time: "all_history" },
          {
            id: "raw_cols",
            op: "select",
            from: "raw_leaves",
            cols: ["department_id", "leave_type"],
          },
          {
            id: "joined",
            op: "left_join",
            left: "agg",
            right: "raw_cols",
            on: ["department_id"],
            org_attribution: "left",
          },
        ]),
      ),
      ["K_ANONYMITY_ROW_OUTPUT_FORBIDDEN"],
    );
    assert.ok(
      codes(
        await compose(admin, [
          { id: "base", op: "scan", source: "survival", time: "at(clock)" },
          { id: "agg", op: "aggregate", from: "base", by: [], measures: { n: { op: "count" } } },
        ]),
      ).includes("SURVIVAL_REQUIRES_SCOPED_ANCHOR"),
    );
    assert.deepEqual(
      codes(await service.analyze(admin, { mode: "compose", query: "{oops", clock: "2026-10" })),
      ["SYNTAX_ERROR"],
    );
    assert.deepEqual(
      codes(
        await service.analyze(admin, {
          mode: "certified",
          unit_id: "missing_unit",
          clock: "2026-10",
        }),
      ),
      ["REFERENCE_UNKNOWN"],
    );
    assert.deepEqual(codes(await certified(service, admin, { kind: "point", at: "Oct" })), [
      "CLOCK_INVALID",
    ]);
    const audits = auditRows(db, "analyze");
    assert.ok(audits.length >= 8 && audits.every((a) => a.outcome === "error" && a.error_code));
  }));

test("inspectRecords enforces every drilldown gate, RLS and cell filters without caching rows", () =>
  withKernel(async ({ service, db, publish }) => {
    const run = ok(await certified(service, admin));
    const page = await service.inspectRecords(admin, {
      run_id: run.run_id,
      cell_coordinates: { org_name: "Org A" },
      limit: 4,
    });
    assert.equal(page.total_matched, 6);
    assert.equal(page.has_more, true);
    assert.deepEqual(
      page.rows.map((r) => r.employee_id),
      ["E01", "E02", "E03", "E06"],
    );
    assert.ok(page.columns.some((c) => c.key === "employee_name"));
    assert.ok(page.columns.some((c) => c.key === "perf_rating"));
    const next = await service.inspectRecords(admin, {
      run_id: run.run_id,
      cell_coordinates: { org_name: "Org A" },
      limit: 4,
      offset: 4,
    });
    assert.deepEqual([next.rows.map((r) => r.employee_id), next.has_more], [["E07", "E08"], false]);

    const deptRun = ok(await certified(service, detailD11));
    const scoped = await service.inspectRecords(detailD11, {
      run_id: deptRun.run_id,
      cell_coordinates: { org_name: "Org A" },
    });
    assert.deepEqual(
      scoped.rows.map((r) => r.employee_id),
      ["E06", "E07", "E08"],
    );
    assert.ok(!scoped.columns.some((c) => c.key === "perf_rating"));
    await rejectsWith(
      service.inspectRecords(admin, {
        run_id: deptRun.run_id,
        cell_coordinates: { org_name: "Org A" },
      }),
      404,
      "NOT_FOUND",
    );
    const analystRun = ok(await certified(service, analystA));
    await rejectsWith(
      service.inspectRecords(analystA, {
        run_id: analystRun.run_id,
        cell_coordinates: { org_name: "Org A" },
      }),
      403,
      "PII_UNAUTHORIZED",
    );
    await rejectsWith(
      service.inspectRecords(admin, { run_id: run.run_id, cell_coordinates: { job_level: "P5" } }),
      400,
      "VALIDATION_ERROR",
    );
    await rejectsWith(
      service.inspectRecords(admin, { run_id: run.run_id, cell_coordinates: {} }),
      400,
      "VALIDATION_ERROR",
    );
    await rejectsWith(
      service.inspectRecords(admin, {
        run_id: run.run_id,
        cell_coordinates: { org_name: "Org Z" },
      }),
      404,
      "NOT_FOUND",
    );
    await rejectsWith(
      service.inspectRecords(admin, {
        run_id: run.run_id,
        cell_coordinates: { org_name: "Org A" },
        limit: 101,
      }),
      400,
      "VALIDATION_ERROR",
    );

    const deptCells = ok(
      await service.analyze(admin, { mode: "compose", query: byDepartment, clock: "2026-10" }),
    );
    await rejectsWith(
      service.inspectRecords(admin, {
        run_id: deptCells.run_id,
        cell_coordinates: { department_id: "D21" },
      }),
      403,
      "FORBIDDEN",
    );
    const renamedDept = ok(
      await service.analyze(admin, {
        mode: "compose",
        query: {
          title: "重命名部门在职人数",
          steps: [
            ...byDepartment.steps,
            {
              id: "out",
              op: "select",
              from: "by_dept",
              cols: ["department_id as dept", "headcount"],
            },
          ],
        },
        clock: "2026-10",
      }),
    );
    assert.equal(renamedDept.can_drilldown, true);
    await rejectsWith(
      service.inspectRecords(admin, {
        run_id: renamedDept.run_id,
        cell_coordinates: { dept: "D21" },
      }),
      403,
      "FORBIDDEN",
    );
    const renamedD10 = await service.inspectRecords(admin, {
      run_id: renamedDept.run_id,
      cell_coordinates: { dept: "D10" },
    });
    assert.equal(renamedD10.total_matched, 3);
    const filteredAfterAgg = ok(
      await service.analyze(admin, {
        mode: "compose",
        query: {
          title: "聚合后筛选",
          steps: [
            ...byDepartment.steps,
            { id: "big", op: "filter", from: "by_dept", where: "headcount >= 3" },
          ],
        },
        clock: "2026-10",
      }),
    );
    assert.equal(filteredAfterAgg.can_drilldown, false);
    await rejectsWith(
      service.inspectRecords(admin, {
        run_id: filteredAfterAgg.run_id,
        cell_coordinates: { department_id: "D10" },
      }),
      403,
      "FORBIDDEN",
    );
    const series = ok(
      await service.analyze(admin, {
        mode: "certified",
        unit_id: "headcount_by_org",
        clock: { kind: "range", from: "2026-09", to: "2026-11", grain: "month" },
      }),
    );
    await rejectsWith(
      service.inspectRecords(admin, {
        run_id: series.run_id,
        cell_coordinates: { org_name: "Org A" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    const september = await service.inspectRecords(admin, {
      run_id: series.run_id,
      cell_coordinates: { org_name: "Org A" },
      clock_label: "2026-09",
    });
    assert.deepEqual(
      september.rows.map((r) => r.employee_id),
      ["E01", "E02", "E03", "E04", "E06", "E07", "E08"],
    );

    const survey = ok(
      await service.analyze(admin, {
        mode: "compose",
        query: {
          steps: [
            {
              id: "agg",
              op: "survey_summarize",
              source: "pulse",
              time: "latest_on_or_before(clock)",
              by: ["org_name"],
              measures: { avg_score: { op: "avg", column: "score" } },
            },
          ],
        },
        clock: "2026-10",
      }),
    );
    assert.equal(survey.can_drilldown, false);
    await rejectsWith(
      service.inspectRecords(admin, {
        run_id: survey.run_id,
        cell_coordinates: { org_name: "Org A" },
      }),
      403,
      "FORBIDDEN",
    );
    const plan = ok(
      await service.analyze(admin, {
        mode: "compose",
        query: {
          steps: [
            { id: "base", op: "scan", source: "hc_plan", time: "at(end_of_year(clock))" },
            {
              id: "agg",
              op: "aggregate",
              from: "base",
              by: ["org_name"],
              measures: { planned: { op: "sum", column: "planned_headcount" } },
            },
          ],
        },
        clock: "2026-10",
      }),
    );
    assert.equal(plan.can_drilldown, false);
    await rejectsWith(
      service.inspectRecords(admin, {
        run_id: plan.run_id,
        cell_coordinates: { org_name: "Org A" },
      }),
      403,
      "FORBIDDEN",
    );

    await publish(VINTAGE_2);
    await rejectsWith(
      service.inspectRecords(admin, {
        run_id: run.run_id,
        cell_coordinates: { org_name: "Org A" },
      }),
      409,
      "STALE_PUBLICATION",
    );

    const persisted = persistedText(db);
    assert.ok(!persisted.includes("Person "), "employee names must never be persisted");
    assert.ok(!persisted.includes("E01"), "employee keys must never be persisted");
    const audits = auditRows(db, "inspect_records");
    assert.ok(audits.length >= 12);
    assert.deepEqual(audits[0], {
      user_id: "admin",
      outcome: "ok",
      error_code: null,
      run_id: run.run_id,
      row_count: 4,
      sensitivity_tags_json: '["restricted_perf"]',
    });
    assert.ok(audits.some((a) => a.error_code === "PII_UNAUTHORIZED"));
    assert.ok(audits.some((a) => a.error_code === "STALE_PUBLICATION"));
  }));

test("crystallize is admin-only, lifts params and gates promotion on live assertions", () =>
  withKernel(async ({ service, db }) => {
    const draftQuery = {
      title: "P5 在职人数",
      steps: [
        { id: "base", op: "scan", source: "staff", time: "at(clock)" },
        { id: "level", op: "filter", from: "base", where: "job_level = 'P5'" },
        {
          id: "agg",
          op: "aggregate",
          from: "level",
          by: ["org_name"],
          measures: { headcount: { op: "count_distinct", column: "employee_id" } },
        },
      ],
    };
    const draft = ok(
      await service.analyze(admin, { mode: "compose", query: draftQuery, clock: "2026-10" }),
    );
    const request = (expect: number, version = "1") => ({
      run_id: draft.run_id,
      id: "level_headcount",
      title: "职级在职人数",
      description: "按职级筛选的在职人数",
      version,
      lift_params: [{ name: "level", type: "string", title: "职级", value: "P5" }],
      assertions: [
        {
          id: "org_a_p5",
          description: "Org A P5 在职 4 人",
          clock: { kind: "point", at: "2026-10" },
          row_where: { org_name: "Org A" },
          column: "headcount",
          expect,
        },
      ],
      validation_clock: "2026-10",
    });
    await rejectsWith(service.crystallize(analystA, request(4)), 403, "FORBIDDEN");
    const failing = await service.crystallize(admin, request(99));
    assert.equal(failing.ok, false);
    assert.ok(!failing.ok && failing.assertion_outcomes?.[0]?.passed === false);
    assert.deepEqual(
      codes(
        await service.analyze(admin, {
          mode: "certified",
          unit_id: "level_headcount",
          clock: "2026-10",
        }),
      ),
      ["REFERENCE_UNKNOWN"],
    );
    const sealed = await service.crystallize(admin, request(4));
    assert.ok(sealed.ok, JSON.stringify(sealed));
    assert.deepEqual(
      sealed.params.map((p) => [p.name, p.type, p.default]),
      [["level", "string", "P5"]],
    );
    const duplicate = await service.crystallize(admin, request(4));
    assert.ok(!duplicate.ok && duplicate.diagnostics[0]?.code === "LIFECYCLE_INVALID");
    const p6 = ok(
      await service.analyze(viewerB, {
        mode: "certified",
        unit_id: "level_headcount",
        clock: "2026-10",
        params: { level: "P6" },
      }),
    );
    assert.equal(p6.trust_badge, "certified");
    assert.deepEqual(plain(p6.rows), [{ org_name: "Org B", headcount: null }]);
    const row = db
      .prepare(
        "SELECT space, status, owner_id, assertions_json FROM kernel_unit WHERE id = 'level_headcount'",
      )
      .get() as Record<string, unknown>;
    assert.deepEqual(
      { ...row, assertions_json: JSON.parse(String(row.assertions_json)).length },
      { space: "certified", status: "certified", owner_id: "admin", assertions_json: 1 },
    );
    assert.deepEqual(
      auditRows(db, "crystallize").map((a) => [a.outcome, a.error_code]),
      [
        ["error", "FORBIDDEN"],
        ["error", "LIFECYCLE_INVALID"],
        ["ok", null],
        ["error", "LIFECYCLE_INVALID"],
      ],
    );
  }));

test("manageArtifacts pins logic, vintage and clock independently and re-runs pinned vs latest", () =>
  withKernel(async ({ service, publish }) => {
    const run = ok(await certified(service, admin));
    const saved = (await service.manageArtifacts(admin, {
      action: "save",
      run_id: run.run_id,
      title: "组织在职人数",
      visibility: "shared",
    })) as {
      artifact: { id: string; logic_pin: unknown; vintage_pin: unknown; clock_pin: unknown };
    };
    const id = saved.artifact.id;
    assert.deepEqual(saved.artifact.logic_pin, {
      mode: "pinned",
      unit_id: "headcount_by_org",
      unit_version: "1",
      unit_status: "certified",
      params: {},
    });
    assert.deepEqual(saved.artifact.vintage_pin, {
      mode: "pinned",
      publication_version: VINTAGE_1,
      effective_watermarks: { staff: "2026-11" },
    });
    assert.deepEqual(saved.artifact.clock_pin, {
      mode: "fixed",
      clock_spec: { kind: "point", at: "2026-10" },
      resolved_points: ["2026-10"],
    });
    const drift = async () =>
      (
        (await service.manageArtifacts(admin, { action: "check_drift", artifact_id: id })) as {
          drift: { logic: { status: string }; vintage: { status: string } };
        }
      ).drift;
    assert.deepEqual(
      [(await drift()).logic.status, (await drift()).vintage.status],
      ["current", "current"],
    );

    const draft = ok(
      await service.analyze(admin, { mode: "compose", query: byDepartment, clock: "2026-10" }),
    );
    const personal = (await service.manageArtifacts(admin, {
      action: "save",
      run_id: draft.run_id,
    })) as {
      artifact: {
        id: string;
        logic_pin: { unit_id: string; unit_status: string };
        drift: { logic: { status: string } };
      };
    };
    assert.match(personal.artifact.logic_pin.unit_id, /^draft_query_[0-9a-f]{8}$/);
    assert.equal(personal.artifact.logic_pin.unit_status, "draft");
    assert.equal(personal.artifact.drift.logic.status, "current");

    const listed = (await service.manageArtifacts(analystA, { action: "list" })) as {
      artifacts: { id: string; owner: string }[];
    };
    assert.deepEqual(
      listed.artifacts.map((a) => [a.id, a.owner]),
      [[id, "shared"]],
    );
    await rejectsWith(
      service.manageArtifacts(analystA, { action: "get", artifact_id: personal.artifact.id }),
      404,
      "NOT_FOUND",
    );
    await rejectsWith(
      service.manageArtifacts(analystA, { action: "archive", artifact_id: id }),
      403,
      "FORBIDDEN",
    );
    const sharedRun = (await service.manageArtifacts(analystA, {
      action: "run",
      artifact_id: id,
    })) as AnalyzeResult;
    assert.deepEqual(plain(ok(sharedRun).rows), [{ org_name: "Org A", headcount: 6 }]);

    const v2 = await service.crystallize(admin, {
      query: { ...HEADCOUNT_V2 },
      id: "headcount_by_org",
      title: "在职人数（按组织）",
      version: "2",
      assertions: [
        {
          id: "org_a_october",
          description: "Org A 10 月 P5/P6 在职 6 人",
          clock: { kind: "point", at: "2026-10" },
          row_where: { org_name: "Org A" },
          column: "headcount",
          expect: 6,
        },
      ],
      validation_clock: "2026-10",
    });
    assert.ok(v2.ok, JSON.stringify(v2));
    assert.deepEqual(
      [(await drift()).logic.status, (await drift()).vintage.status],
      ["drifted", "current"],
    );
    const pinned = (await service.manageArtifacts(admin, {
      action: "run",
      artifact_id: id,
    })) as AnalyzeSuccess & {
      pin_mode: string;
    };
    const latest = (await service.manageArtifacts(admin, {
      action: "run",
      artifact_id: id,
      pin_mode: "latest",
    })) as AnalyzeSuccess;
    assert.deepEqual([pinned.unit_version, latest.unit_version], ["1", "2"]);
    assert.notEqual(pinned.run_id, run.run_id);

    await publish(VINTAGE_2);
    assert.deepEqual(
      [(await drift()).logic.status, (await drift()).vintage.status],
      ["drifted", "drifted"],
    );
    const replayed = (await service.manageArtifacts(admin, {
      action: "run",
      artifact_id: id,
    })) as AnalyzeSuccess;
    assert.deepEqual([replayed.unit_version, replayed.publication_version], ["1", VINTAGE_1]);
    const fresh = (await service.manageArtifacts(admin, {
      action: "run",
      artifact_id: id,
      pin_mode: "latest",
    })) as AnalyzeSuccess;
    assert.equal(fresh.publication_version, VINTAGE_2);

    const archived = (await service.manageArtifacts(admin, {
      action: "archive",
      artifact_id: id,
    })) as {
      artifact: { archived: boolean };
    };
    assert.equal(archived.artifact.archived, true);
    const after = (await service.manageArtifacts(analystA, { action: "list" })) as {
      artifacts: unknown[];
    };
    assert.deepEqual(after.artifacts, []);

    const forked = ok(
      await service.analyze(admin, {
        mode: "fork",
        parent_id: "headcount_by_org",
        parent_version: "1",
        patches: [
          { kind: "insert_filter", after: "base", id: "p5_only", where: "job_level = 'P5'" },
        ],
        clock: "2026-10",
      }),
    );
    const sharedDerived = (await service.manageArtifacts(admin, {
      action: "save",
      run_id: forked.run_id,
      title: "共享派生口径",
      visibility: "shared",
    })) as { artifact: { id: string } };
    const peerDrift = (await service.manageArtifacts(analystA, {
      action: "check_drift",
      artifact_id: sharedDerived.artifact.id,
    })) as { drift: { logic: { status: string } } };
    assert.equal(peerDrift.drift.logic.status, "current");
    const peerRun = ok(
      (await service.manageArtifacts(analystA, {
        action: "run",
        artifact_id: sharedDerived.artifact.id,
      })) as AnalyzeResult,
    );
    assert.equal(peerRun.trust_badge, "derived");
    assert.ok(peerRun.diff?.changed);
    assert.deepEqual(plain(peerRun.rows), [{ org_name: "Org A", headcount: 4 }]);
  }));

test("output grain and drill lineage are enforced statically and by a live support gate", () =>
  withKernel(async ({ service, db }) => {
    const runs = () =>
      (db.prepare("SELECT count(*) AS n FROM kernel_run").get() as { n: number }).n;
    const scan = { id: "base", op: "scan", source: "staff", time: "at(clock)" };
    const compose = (steps: unknown[]) =>
      service.analyze(admin, { mode: "compose", query: { steps }, clock: "2026-10" });
    const before = runs();
    assert.deepEqual(
      codes(
        await compose([
          scan,
          {
            id: "per_person",
            op: "aggregate",
            from: "base",
            by: ["employee_id", "department_id"],
            measures: { n: { op: "count" } },
          },
          { id: "out", op: "select", from: "per_person", cols: ["department_id", "n"] },
        ]),
      ),
      ["K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN"],
    );
    assert.deepEqual(
      [
        ...new Set(
          codes(
            await compose([
              scan,
              byDepartment.steps[1],
              { id: "raw", op: "scan", source: "staff", time: "at(clock)" },
              { id: "raw_cols", op: "select", from: "raw", cols: ["department_id", "job_level"] },
              {
                id: "joined",
                op: "left_join",
                left: "by_dept",
                right: "raw_cols",
                on: ["department_id"],
              },
            ]),
          ),
        ),
      ],
      ["K_ANONYMITY_ROW_OUTPUT_FORBIDDEN"],
    );
    assert.deepEqual(
      codes(
        await compose([
          scan,
          byDepartment.steps[1],
          { id: "raw_l", op: "scan", source: "leavers", time: "all_history" },
          { id: "raw_l_cols", op: "select", from: "raw_l", cols: ["department_id", "leave_type"] },
          {
            id: "joined_l",
            op: "left_join",
            left: "by_dept",
            right: "raw_l_cols",
            on: ["department_id"],
            org_attribution: "left",
          },
        ]),
      ),
      ["K_ANONYMITY_ROW_OUTPUT_FORBIDDEN"],
    );
    assert.equal(runs(), before, "statically rejected units never execute");

    const deptsOnly = ok(
      await compose([
        ...byDepartment.steps,
        { id: "out", op: "select", from: "by_dept", cols: ["department_id"] },
      ]),
    );
    assert.deepEqual(plain(deptsOnly.rows), [
      { department_id: "D10" },
      { department_id: "D11" },
      { department_id: "D20" },
      { department_id: "D21" },
    ]);
    assert.ok(deptsOnly.rows.every((r) => !r.department_id?.suppressed));
    assert.equal(deptsOnly.can_drilldown, true);
    await rejectsWith(
      service.inspectRecords(admin, {
        run_id: deptsOnly.run_id,
        cell_coordinates: { department_id: "D21" },
      }),
      403,
      "FORBIDDEN",
    );
    const d10 = await service.inspectRecords(admin, {
      run_id: deptsOnly.run_id,
      cell_coordinates: { department_id: "D10" },
    });
    assert.equal(d10.total_matched, 3);
    assert.ok(
      auditRows(db, "inspect_records").some(
        (a) => a.outcome === "error" && a.error_code === "FORBIDDEN",
      ),
    );
  }));

test("artifact pins resolve independently and replay historical vintages", () =>
  withKernel(async ({ service, dir, publish }) => {
    type Run = AnalyzeSuccess & {
      pin_mode: string;
      resolved_pins: {
        logic: { mode: string; unit_version: string };
        vintage: { mode: string; publication_version: string };
        clock: { mode: string; clock_spec: unknown };
      };
    };
    const runArtifact = async (artifact_id: string, extra: Record<string, unknown> = {}) =>
      (await service.manageArtifacts(admin, { action: "run", artifact_id, ...extra })) as Run;
    const orgA = (r: Run) => plain(r.rows).find((row) => row.org_name === "Org A")?.headcount;
    const save = async (extra: Record<string, unknown> = {}) => {
      const source = ok(await certified(service, admin));
      return (
        (await service.manageArtifacts(admin, {
          action: "save",
          run_id: source.run_id,
          ...extra,
        })) as { artifact: { id: string } }
      ).artifact.id;
    };
    const pinned = await save();
    const live = await save({
      logic_mode: "follow",
      vintage_mode: "latest",
      clock_mode: "relative",
      relative_clock: { kind: "latest" },
    });
    const v2 = await service.crystallize(admin, {
      query: { ...HEADCOUNT_V2 },
      id: "headcount_by_org",
      title: "在职人数（按组织）",
      version: "2",
      assertions: [
        {
          id: "org_a_october",
          description: "Org A 10 月 P5/P6 在职 6 人",
          clock: { kind: "point", at: "2026-10" },
          row_where: { org_name: "Org A" },
          column: "headcount",
          expect: 6,
        },
      ],
      validation_clock: "2026-10",
    });
    assert.ok(v2.ok, JSON.stringify(v2));

    await publish(VINTAGE_2);
    // The new publication drops E01, so each vintage yields a different Org A headcount.
    const staffV2 = join(dir, "data", "versions", VINTAGE_2, "staff.parquet");
    const rewritten = `${staffV2}.next`;
    const duck = await DuckDBInstance.create(":memory:");
    const conn = await duck.connect();
    try {
      await conn.run(
        `COPY (SELECT * FROM read_parquet('${staffV2}') WHERE employee_id <> 'E01') TO '${rewritten}' (FORMAT parquet)`,
      );
    } finally {
      conn.closeSync();
      duck.closeSync();
    }
    await rename(rewritten, staffV2);

    const replay = await runArtifact(pinned);
    assert.deepEqual(
      [replay.unit_version, replay.publication_version, orgA(replay)],
      ["1", VINTAGE_1, 6],
    );
    assert.equal(replay.can_drilldown, false);
    assert.deepEqual(replay.resolved_pins, {
      logic: { mode: "pinned", unit_id: "headcount_by_org", unit_version: "1" },
      vintage: { mode: "pinned", publication_version: VINTAGE_1 },
      clock: { mode: "fixed", clock_spec: { kind: "point", at: "2026-10" } },
    });
    const newLogicOldData = await runArtifact(pinned, {
      logic_override: "latest",
      vintage_override: "pinned",
    });
    assert.deepEqual(
      [newLogicOldData.unit_version, newLogicOldData.publication_version, orgA(newLogicOldData)],
      ["2", VINTAGE_1, 6],
    );
    const oldLogicNewData = await runArtifact(pinned, {
      logic_override: "pinned",
      vintage_override: "latest",
    });
    assert.deepEqual(
      [oldLogicNewData.unit_version, oldLogicNewData.publication_version, orgA(oldLogicNewData)],
      ["1", VINTAGE_2, 5],
    );
    const latest = await runArtifact(pinned, { pin_mode: "latest" });
    assert.deepEqual(
      [latest.unit_version, latest.publication_version, latest.meta.clock_points],
      ["2", VINTAGE_2, ["2026-10"]],
    );
    const relativeOnce = await runArtifact(pinned, { clock_override: "relative" });
    assert.deepEqual(
      [relativeOnce.publication_version, relativeOnce.meta.clock_points],
      [VINTAGE_1, ["2026-11"]],
    );

    const dashboard = await runArtifact(live);
    assert.deepEqual(
      [dashboard.unit_version, dashboard.publication_version, dashboard.meta.clock_points],
      ["2", VINTAGE_2, ["2026-11"]],
    );
    assert.deepEqual(dashboard.resolved_pins.clock, {
      mode: "relative",
      clock_spec: { kind: "latest" },
    });
    const frozen = await runArtifact(live, { clock_override: "fixed" });
    assert.deepEqual(frozen.meta.clock_points, ["2026-10"]);

    await rm(join(dir, "data", "versions", VINTAGE_1), { recursive: true, force: true });
    await rejectsWith(runArtifact(pinned), 409, "CONFLICT");
    const recovered = await runArtifact(pinned, { vintage_override: "latest" });
    assert.equal(recovered.publication_version, VINTAGE_2);
  }));

const HEADCOUNT_V2 = {
  title: "在职人数（按组织）",
  steps: [
    { id: "base", op: "scan", source: "staff", time: "at(clock)" },
    { id: "senior", op: "filter", from: "base", where: "job_level IN ('P5', 'P6')" },
    {
      id: "by_org",
      op: "aggregate",
      from: "senior",
      by: ["org_name"],
      measures: { headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" } },
    },
  ],
};

async function rpc(
  service: KernelService,
  p: Principal,
  webDir: string,
  method: string,
  params: unknown,
) {
  const response = await serveKernelMcp(
    new Request("http://127.0.0.1/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    p,
    service,
    false,
    webDir,
  );
  const body = await response.text();
  assert.equal(response.status, 200, body);
  const data = JSON.parse(
    body.startsWith("{")
      ? body
      : (body
          .split("\n")
          .find((l) => l.startsWith("data:"))
          ?.slice(5) ?? "{}"),
  );
  assert.ok(!data.error, JSON.stringify(data.error));
  return data.result;
}

test("serveKernelMcp exposes the five atomic tools and the Crystal card over JSON-RPC", () =>
  withKernel(async ({ service, webDir }) => {
    const call = (p: Principal, name: string, args: unknown) =>
      rpc(service, p, webDir, "tools/call", { name, arguments: args });
    const listed = await rpc(service, admin, webDir, "tools/list", {});
    const tools = new Map<string, Record<string, unknown>>(
      listed.tools.map((t: { name: string }) => [t.name, t]),
    );
    assert.deepEqual([...tools.keys()].sort(), [
      "analyze",
      "crystallize",
      "discover_workspace",
      "inspect_records",
      "manage_artifacts",
      "show_crystal_card",
    ]);
    for (const tool of tools.values())
      assert.equal((tool.inputSchema as { type: string }).type, "object");
    const inspectMeta = tools.get("inspect_records")?._meta as Record<string, unknown>;
    assert.equal(inspectMeta["openai/widgetAccessible"], true);
    assert.deepEqual(inspectMeta.ui, { visibility: ["app"] });
    const cardMeta = tools.get("show_crystal_card")?._meta as { ui: { resourceUri: string } };
    assert.equal(cardMeta.ui.resourceUri, "ui://pa/crystal.html");

    const discovered = await call(analystA, "discover_workspace", {});
    assert.equal(discovered.structuredContent.publication_version, VINTAGE_1);
    const analyzed = await call(admin, "analyze", {
      mode: "certified",
      unit_id: "headcount_by_org",
      clock: "2026-10",
    });
    assert.equal(analyzed.isError, undefined);
    const runId = analyzed.structuredContent.run_id as string;
    const failed = await call(admin, "analyze", {
      mode: "compose",
      query: "{bad",
      clock: "2026-10",
    });
    assert.equal(failed.isError, true);
    assert.equal(JSON.parse(failed.content[0].text).code, "KERNEL_DIAGNOSTICS");

    const card = await call(admin, "show_crystal_card", { run_id: runId });
    const payload = CrystalBoxPayloadSchema.parse(card._meta.payload);
    assert.equal(payload.trust_badge, "certified");
    assert.deepEqual(card.structuredContent, {
      run_id: runId,
      title: "在职人数（按组织）",
      trust_badge: "certified",
    });

    const records = await call(admin, "inspect_records", {
      run_id: runId,
      cell_coordinates: { org_name: "Org A" },
    });
    assert.equal(records._meta.payload.rows.length, 6);
    assert.equal(records._meta.payload.rows[0].employee_name, "Person 01");
    const visible = JSON.stringify([records.content, records.structuredContent]);
    assert.ok(!visible.includes("Person") && !visible.includes("E01"));
    assert.deepEqual(Object.keys(records.structuredContent).sort(), [
      "has_more",
      "limit",
      "offset",
      "publication_version",
      "run_id",
      "title",
      "total_matched",
    ]);
    const denied = await call(analystA, "inspect_records", {
      run_id: runId,
      cell_coordinates: { org_name: "Org A" },
    });
    assert.equal(denied.isError, true);
    assert.equal(JSON.parse(denied.content[0].text).code, "NOT_FOUND");

    const promoted = await call(admin, "crystallize", {
      run_id: runId,
      id: "headcount_copy",
      title: "在职人数副本",
      version: "1",
      assertions: [
        {
          id: "org_a",
          description: "Org A 6 人",
          clock: { kind: "point", at: "2026-10" },
          row_where: { org_name: "Org A" },
          column: "headcount",
          expect: 6,
        },
      ],
      validation_clock: "2026-10",
    });
    assert.equal(promoted.structuredContent.ok, true, JSON.stringify(promoted));
    const forbidden = await call(viewerB, "crystallize", {
      run_id: runId,
      id: "x_copy",
      title: "x",
      version: "1",
      assertions: [
        { id: "a", description: "a", clock: { kind: "latest" }, column: "x", expect: 1 },
      ],
      validation_clock: "2026-10",
    });
    assert.equal(JSON.parse(forbidden.content[0].text).code, "FORBIDDEN");
    const saved = await call(admin, "manage_artifacts", { action: "save", run_id: runId });
    assert.equal(saved.structuredContent.artifact.logic_pin.unit_id, "headcount_by_org");
    const resource = await rpc(service, admin, webDir, "resources/read", {
      uri: "ui://pa/crystal.html",
    });
    assert.equal(resource.contents[0].text, "<title>crystal</title>");
  }));
