import { strict as assert } from "node:assert";
import { copyFile, mkdir, readdir, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "bun:test";
import { fileURLToPath } from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import {
  analysisAccessSubsumes,
  CrystalBoxPayloadSchema,
  defineCatalog,
  extractPolicy,
  INSTRUCTION_LAYER_HEADINGS,
  KernelError,
  type AnalysisViewer,
  type CrystalBoxPayload,
  type KernelRow,
  type OrgClause,
} from "@pa/kernel";
import { consoleRunUrl, hasDrilldown, type ScopedOrgScope } from "@pa/kernel/protocol";
import {
  compileEffectiveAccess,
  recordedRunViewer,
  type RecordedRunViewer,
} from "../src/platform/access.ts";
import type { Principal } from "../src/platform/principal.ts";
import { localAdmin } from "../src/core/auth.ts";
import { loadKernelPackage, publicationCacheKey } from "../src/kernel/catalog_loader.ts";
import { formatQueryForAgent } from "../src/kernel/agent_format.ts";
import { KernelRequestError } from "../src/kernel/errors.ts";
import { serveKernelMcp } from "../src/kernel/mcp.ts";
import { KernelService } from "../src/kernel/service.ts";
import { createKernelToolSurface } from "../src/kernel/tools.ts";
import type { CardResult, ArtifactRunResult } from "../src/kernel/inputs.ts";
import type { ArtifactDrift } from "../src/protocol/index.ts";
import { listAccessPacks, upsertAccessPack } from "../src/storage/access_packs.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { openSqlite, type SqliteDatabase } from "../src/storage/sqlite.ts";
import {
  CATALOG,
  certifyHeadcountV2,
  HEADCOUNT_UNIT,
  ORG_A_OCTOBER,
  PRINCIPALS,
  seal,
  seedFixtureAccessPacks,
  VINTAGE_1,
  VINTAGE_2,
  singleCall,
  withKernel,
  defineAndQuery,
  filteredHeadcount,
} from "./kernel_fixture.ts";

const { admin, analystA, detailD11, viewerB } = PRINCIPALS;
const catalogDef = defineCatalog(CATALOG);
const policy = extractPolicy(catalogDef);

function ok(
  result: ArtifactRunResult,
): CrystalBoxPayload & Pick<ArtifactRunResult, "resolved_pins">;
function ok(result: CardResult): CrystalBoxPayload;
function ok(result: CardResult | ArtifactRunResult) {
  assert.ok(result.ok, JSON.stringify(!result.ok && result.diagnostics));
  return "resolved_pins" in result
    ? { ...result.payload, resolved_pins: result.resolved_pins }
    : result.payload;
}
function availableDrift(drift: ArtifactDrift) {
  assert.ok("logic" in drift, JSON.stringify(drift));
  return drift;
}
const plain = (rows: KernelRow[]) =>
  rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, c]) => [k, c.value])));
const codes = (result: CardResult | ArtifactRunResult) =>
  result.ok ? [] : result.diagnostics.map((d) => d.code);

async function rejectsWith(
  promise: Promise<unknown>,
  status: number,
  code: string,
  message?: RegExp,
) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof KernelRequestError, String(error));
    assert.equal(error.code, code, error.message);
    assert.equal(error.status, status);
    if (message) assert.match(error.message, message);
    return true;
  });
}

function auditRows(db: SqliteDatabase, action: string) {
  return (
    db
      .prepare(
        "SELECT user_id, outcome, error_code, run_id, row_count, accessed_sources_json FROM kernel_audit_log WHERE action = ? ORDER BY id",
      )
      .all(action) as Record<string, unknown>[]
  ).map((r) => ({ ...r }));
}

function persistedText(db: SqliteDatabase): string {
  const tables = ["kernel_unit", "kernel_artifact", "kernel_run", "kernel_audit_log"];
  return tables.map((t) => JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all())).join("\n");
}

const certified = (service: KernelService, p: Principal, clock: unknown = "2026-10") =>
  service.queries.runAlgebraicQuery(p, { metrics: ["headcount_by_org"], clock });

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
  const db = openSqlite(":memory:");
  try {
    assert.deepEqual(
      await migrateDatabase(db),
      Array.from({ length: 31 }, (_, i) => i + 1),
    );
    const tables = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'kernel_%' ORDER BY name",
        )
        .all() as { name: string }[]
    ).map((r) => r.name);
    assert.deepEqual(tables, [
      "kernel_agent_proposal",
      "kernel_agent_session",
      "kernel_agent_turn",
      "kernel_agent_turn_run",
      "kernel_artifact",
      "kernel_attribution",
      "kernel_attribution_run",
      "kernel_audit_log",
      "kernel_board",
      "kernel_board_tile",
      "kernel_certification",
      "kernel_run",
      "kernel_run_comparison",
      "kernel_run_presentation",
      "kernel_unit",
    ]);
    const insertUnit = (space: string, json: string) =>
      db
        .prepare(
          "INSERT INTO kernel_unit(id, version, space, status, owner_id, title, unit_json) VALUES ('u', ?, ?, 'draft', 'o', 't', ?)",
        )
        .run(space + json.length, space, json);
    assert.throws(() => insertUnit("global", "{}"));
    assert.throws(() => insertUnit("personal", "{not json"));
    insertUnit("personal", "{}");
    assert.throws(
      () =>
        db
          .prepare(
            "INSERT INTO kernel_run(id, user_id, unit_id, unit_version, publication_version, unit_json, clock_json, values_json, viewer_json, governance_json, view_spec_json, expires_at) VALUES ('r', 'u', 'u', '1', 'v', '{}', '{}', '{not json', '{}', '{}', '{}', 'x')",
          )
          .run(),
      /CHECK/,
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
      "kernel_agent_proposal_turn",
      "kernel_agent_proposal_user",
      "kernel_agent_session_user",
      "kernel_agent_turn_idempotency",
      "kernel_agent_turn_one_running",
      "kernel_agent_turn_run_attribution",
      "kernel_agent_turn_run_card",
      "kernel_agent_turn_run_comparison",
      "kernel_agent_turn_run_presentation",
      "kernel_agent_turn_run_run",
      "kernel_agent_turn_session",
      "kernel_artifact_owner",
      "kernel_artifact_visibility",
      "kernel_attribution_base",
      "kernel_attribution_comparison",
      "kernel_attribution_content",
      "kernel_attribution_run_member",
      "kernel_attribution_run_run",
      "kernel_audit_log_action",
      "kernel_audit_log_created",
      "kernel_audit_log_user",
      "kernel_board_owner",
      "kernel_board_tile_artifact",
      "kernel_board_tile_board",
      "kernel_board_visibility",
      "kernel_run_comparison_base",
      "kernel_run_comparison_content",
      "kernel_run_comparison_reference",
      "kernel_run_content",
      "kernel_run_expiry",
      "kernel_run_presentation_base",
      "kernel_run_presentation_comparison",
      "kernel_run_presentation_content",
      "kernel_run_user",
      "kernel_unit_owner",
      "kernel_unit_space",
    ]);
  } finally {
    db.close();
  }
});

test("compileEffectiveAccess maps grants, packs and view clauses to CNF clauses and fails closed", async () => {
  const db = openSqlite(":memory:");
  try {
    await migrateDatabase(db);
    seedFixtureAccessPacks(db);
    const byId = new Map(listAccessPacks(db).map((pack) => [pack.id, pack]));
    const compile = (p: Principal) =>
      compileEffectiveAccess(
        p,
        p.packIds.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])),
        catalogDef,
        policy,
      );
    const viewer = (p: Principal, org_scope?: ScopedOrgScope[]) =>
      compile(p).analysisViewer({ org_scope });

    const adminAccess = compile(admin);
    assert.deepEqual(adminAccess.analysisViewer().org_clauses, []);
    assert.deepEqual(adminAccess.drilldownSourceIds(), ["leavers", "staff"]);
    assert.equal(adminAccess.canDrilldownSource("staff"), true);
    assert.equal(adminAccess.canDrilldownSource("pulse"), false);
    const adminSources = adminAccess.analysisViewer().sources;
    assert.ok(adminSources !== "all" && adminSources.staff?.includes("perf_rating"));

    assert.deepEqual(viewer(analystA).org_clauses, [{ orgs: ["Org A"], dept_ids: [] }]);
    assert.deepEqual(compile(analystA).drilldownSourceIds(), []);
    const analystASources = viewer(analystA).sources;
    assert.ok(analystASources !== "all" && !analystASources.staff?.includes("perf_rating"));
    assert.deepEqual(viewer(detailD11).org_clauses, [{ orgs: [], dept_ids: ["D11"] }]);
    assert.deepEqual(compile(detailD11).drilldownSourceIds(), ["leavers", "staff"]);
    // A view's scope never replaces the grant: every clause must admit a row.
    const widened = viewer(analystA, [{ kind: "scoped", organizations: ["Org B"] }]);
    assert.deepEqual(widened.org_clauses, [
      { orgs: ["Org A"], dept_ids: [] },
      { orgs: ["Org B"], dept_ids: [] },
    ]);
    const nested = viewer({ ...admin, orgScope: { kind: "scoped", department_ids: ["D10"] } }, [
      { kind: "scoped", department_ids: ["D11"] },
      { kind: "scoped", organizations: ["Org A"], department_ids: ["D20"] },
    ]);
    assert.deepEqual(nested.org_clauses, [
      { orgs: [], dept_ids: ["D10"] },
      { orgs: [], dept_ids: ["D11"] },
      { orgs: ["Org A"], dept_ids: ["D20"] },
    ]);
    // A scoped layer naming nothing, or only department paths, admits no row.
    const empty = viewer({ ...analystA, orgScope: { kind: "scoped" } });
    assert.deepEqual(empty.org_clauses, [{ orgs: [], dept_ids: [] }]);
    const malformed = viewer({
      ...analystA,
      orgScope: { kind: "scoped", department_ids: ["1/10", "/1/10/"] },
    });
    assert.deepEqual(malformed.org_clauses, [{ orgs: [], dept_ids: [] }]);
    assert.equal(JSON.stringify([nested, malformed]).includes("dept_paths"), false);
  } finally {
    db.close();
  }
});

test("the card takes column titles and arguments from the admitted uses on every read", () =>
  withKernel(async ({ service, db }) => {
    const original = ok(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [
          { unit_id: "headcount_by_org", as: "people" },
          { unit_id: "headcount_by_org", as: "staff" },
        ],
        clock: "2026-10",
      }),
    );
    assert.equal(original.title, "在职人数（按组织）");
    const index = original.columns.findIndex((column) => column.key === "people");
    assert.ok(index >= 0);
    db.prepare(
      "UPDATE kernel_run SET values_json=json_set(values_json, ?, 'people', '$.run_facts.bound_params.m_0_cohort', 2024) WHERE id=?",
    ).run(`$.columns[${index}].title`, original.run_id);

    const reopened = await service.cards.getCrystalPayload(admin, original.run_id);
    assert.equal(reopened.columns[index]!.title, "在职人数");
    assert.deepEqual(reopened.run_facts.bound_params, {});
    assert.doesNotMatch(JSON.stringify(formatQueryForAgent(reopened)), /m_0_cohort/);
  }));

test("a card's view carries its organization scope: edits replace it, null clears it, digests ignore it", () =>
  withKernel(async ({ service, db }) => {
    const orgA = [{ kind: "scoped" as const, organizations: ["Org A"] }];
    const wide = ok(await certified(service, admin));
    assert.equal(wide.view_spec.org_scope, undefined);
    assert.equal("org_scope" in wide, false, "the payload names its scope only inside its view");
    const rerun = async (run_id: string, extra: object) =>
      ok(await service.queries.rerunCard(admin, { run_id, ...extra }));

    const narrowed = await rerun(wide.run_id, { org_scope: orgA });
    assert.deepEqual(narrowed.view_spec.org_scope, orgA);
    assert.deepEqual(
      plain(narrowed.rows).map((r) => r.org_name),
      ["Org A"],
    );
    // An edit that says nothing about the organization keeps the scope, and null clears it.
    const kept = await rerun(narrowed.run_id, { limit: 1 });
    assert.deepEqual(kept.view_spec.org_scope, orgA);
    const cleared = await rerun(kept.run_id, { org_scope: null, limit: null });
    assert.equal(cleared.view_spec.org_scope, undefined);
    assert.deepEqual(plain(cleared.rows), plain(wide.rows));
    // An edit replaces the list as a whole; it never accumulates clauses.
    const orgB = [{ kind: "scoped" as const, organizations: ["Org B"] }];
    const replaced = await rerun(narrowed.run_id, { org_scope: orgB });
    assert.deepEqual(replaced.view_spec.org_scope, orgB);
    assert.deepEqual(
      plain(replaced.rows).map((r) => r.org_name),
      ["Org B"],
    );
    const compared = await rerun(narrowed.run_id, { compare_to: "mom" });
    assert.ok(compared.comparison);
    assert.deepEqual(compared.view_spec.org_scope, orgA);

    // The scope is what was asked, not how it is computed: one logic digest, distinct content.
    const recorded = [wide, narrowed, replaced].map(
      (card) =>
        db
          .prepare(
            "SELECT content_key, governance_json ->> '$.logic_digest' AS logic FROM kernel_run WHERE id = ?",
          )
          .get(card.run_id) as { content_key: string; logic: string },
    );
    assert.equal(new Set(recorded.map((run) => run.logic)).size, 1);
    assert.equal(new Set(recorded.map((run) => run.content_key)).size, 3);
    // Two views with equal rows are two runs, each naming its own scope.
    const own = ok(await certified(service, analystA));
    const same = ok(
      await service.queries.rerunCard(analystA, { run_id: own.run_id, org_scope: orgA }),
    );
    assert.deepEqual(plain(same.rows), plain(own.rows));
    assert.notEqual(same.run_id, own.run_id);
    assert.deepEqual([own.view_spec.org_scope, same.view_spec.org_scope], [undefined, orgA]);

    // Reopening reads the stored view; the governance snapshot holds no second copy of the scope.
    const reopened = await service.cards.getCrystalPayload(admin, narrowed.run_id);
    assert.deepEqual(reopened.view_spec.org_scope, orgA);
    assert.deepEqual(plain(reopened.rows), plain(narrowed.rows));
    const stored = db
      .prepare("SELECT governance_json, viewer_json FROM kernel_run WHERE id = ?")
      .get(narrowed.run_id) as { governance_json: string; viewer_json: string };
    assert.deepEqual(Object.keys(JSON.parse(stored.governance_json)).sort(), [
      "logic_digest",
      "suppression",
    ]);
    assert.deepEqual(JSON.parse(stored.viewer_json).org_clauses, [
      { orgs: ["Org A"], dept_ids: [] },
    ]);
  }));

test("analysisAccessSubsumes proves CNF org and column coverage and fails closed on anything unprovable", () => {
  const viewer = (...org_clauses: OrgClause[]): AnalysisViewer => ({
    mode: "analysis",
    viewer_id: "u",
    org_clauses,
    sources: { staff: ["org_name", "employee_id"] },
  });
  const record = (...org_clauses: OrgClause[]): RecordedRunViewer => ({
    viewer_id: "u",
    org_clauses,
    accessed_sources: { staff: ["employee_id", "org_name"] },
  });
  const orgA = { orgs: ["Org A"], dept_ids: [] };
  const d11 = { orgs: [], dept_ids: ["D11"] };
  const all = viewer();
  assert.equal(analysisAccessSubsumes(all, record(orgA)), true);
  assert.equal(analysisAccessSubsumes(viewer(orgA), record()), false);
  assert.equal(analysisAccessSubsumes(viewer(orgA), record(orgA, d11)), true);
  assert.equal(analysisAccessSubsumes(viewer(orgA, d11), record(orgA)), false);
  assert.equal(
    analysisAccessSubsumes(viewer({ orgs: ["Org A", "Org B"], dept_ids: [] }), record(orgA)),
    true,
  );
  assert.equal(
    analysisAccessSubsumes(viewer(orgA), record({ orgs: ["Org A", "Org B"], dept_ids: [] })),
    false,
  );
  // A department id cannot be proven inside an organization or another department.
  assert.equal(analysisAccessSubsumes(viewer(orgA), record(d11)), false);
  assert.equal(analysisAccessSubsumes(viewer({ orgs: [], dept_ids: ["D10"] }), record(d11)), false);
  // Missing an accessed column fails closed.
  assert.equal(
    analysisAccessSubsumes(viewer(), {
      org_clauses: [],
      accessed_sources: { staff: ["employee_id", "perf_rating"] },
    }),
    false,
  );
  // Snapshots recorded under legacy grant models are not valid recorded run viewers.
  assert.equal(
    recordedRunViewer(
      JSON.stringify({
        viewer_id: "u",
        org_clauses: [{ orgs: [], dept_ids: [], dept_paths: ["/1/"] }],
        accessed_sources: {},
      }),
    ),
    undefined,
  );
  assert.equal(
    recordedRunViewer(
      JSON.stringify({
        viewer_id: "u",
        authorized_orgs: ["*"],
        capabilities: { pii_drilldown: false, sensitivities: [] },
      }),
    ),
    undefined,
  );
  assert.deepEqual(recordedRunViewer(JSON.stringify(record(orgA))), record(orgA));
});

test("discoverWorkspace scopes catalog, PII and data packs to the viewer", () =>
  withKernel(async ({ service }) => {
    const scoped = await service.catalog.discoverWorkspace(analystA, {});
    assert.equal(scoped.publication_version, VINTAGE_1);
    assert.deepEqual(scoped.viewer.org_scope, [{ orgs: ["Org A"], dept_ids: [] }]);
    assert.deepEqual(scoped.viewer.drilldown_sources, []);
    assert.ok(scoped.viewer.readable_sources.includes("staff"));
    assert.ok(scoped.viewer.visibility_note.includes("权限"));
    const staff = scoped.sources.find((s) => s.id === "staff");
    assert.ok(staff);
    assert.equal("withheld_columns" in staff, false);
    assert.ok(!staff.columns.some((c) => c.name === "employee_name" || c.name === "perf_rating"));
    assert.equal(staff.watermark, "2026-11");
    assert.deepEqual(
      scoped.certified_units.map((u) => [u.id, u.version]),
      [["headcount_by_org", "1"]],
    );
    assert.ok(scoped.instructions);
    for (const heading of INSTRUCTION_LAYER_HEADINGS)
      assert.ok(scoped.instructions.includes(heading));
    const full = await service.catalog.discoverWorkspace(admin, { include_instructions: false });
    assert.equal(full.instructions, undefined);
    assert.equal(full.viewer.org_scope, "all");
    assert.deepEqual(full.viewer.drilldown_sources, ["leavers", "staff"]);
    const adminStaff = full.sources.find((s) => s.id === "staff");
    assert.ok(adminStaff?.columns.some((c) => c.name === "perf_rating"));
    assert.ok(!adminStaff?.columns.some((c) => c.name === "employee_name"));
    const searched = await service.catalog.discoverWorkspace(analystA, { search: "编制" });
    assert.deepEqual(
      searched.sources.map((s) => s.id),
      ["hc_plan"],
    );
    assert.deepEqual(searched.certified_units, []);
  }));

test("query runs certified, derived and draft metrics with RLS, diff and JSON-string unwrap", () =>
  withKernel(async ({ service, db }) => {
    const all = ok(await certified(service, admin));
    assert.equal(all.trust_badge, "certified");
    assert.deepEqual(plain(all.rows), [
      { org_name: "Org A", headcount: 6 },
      { org_name: "Org B", headcount: 4 },
    ]);
    assert.equal(hasDrilldown(all), true);
    assert.equal(formatQueryForAgent(all).truncated, false);
    const scoped = ok(await certified(service, analystA));
    assert.deepEqual(plain(scoped.rows), [{ org_name: "Org A", headcount: 6 }]);
    assert.equal(hasDrilldown(scoped), false);
    const dept = ok(await certified(service, detailD11));
    assert.deepEqual(plain(dept.rows), [{ org_name: "Org A", headcount: 3 }]);

    const p5 = filteredHeadcount("p5_only", "job_level = 'P5'", "P5 在职人数");
    const derived = ok(
      await defineAndQuery(
        service,
        admin,
        { ...p5, steps: JSON.stringify(p5.steps) },
        JSON.stringify({ kind: "point", at: "2026-10" }),
      ),
    );
    assert.equal(derived.trust_badge, "derived");
    assert.deepEqual(plain(derived.rows), [
      { org_name: "Org A", headcount: 4 },
      { org_name: "Org B", headcount: 3 },
    ]);
    const [change, ...others] = derived.diffs!;
    assert.deepEqual([change!.unit_id, others.length], [singleCall(derived).unit_id, 0]);
    assert.equal(change!.diff.base.title, "在职人数（按组织）");
    assert.equal(change!.diff.equivalence, "calculation");
    assert.deepEqual(
      change!.diff.changes.map((c) => [c.part, c.step?.step, "before" in c && !!c.before]),
      [["rows", "p5_only", false]],
    );

    const draft = ok(
      await defineAndQuery(
        service,
        admin,
        JSON.stringify({ ...byDepartment, steps: JSON.stringify(byDepartment.steps) }),
        "2026-10",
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
    const stored = await service.cards.getCrystalPayload(admin, draft.run_id);
    const call = singleCall(CrystalBoxPayloadSchema.parse(stored));
    const { recipe } = await service.queries.metricRecipe(admin, {
      run_id: stored.run_id,
      measure: call.key,
    });
    assert.equal(recipe.id, call.unit_id);
    assert.equal(recipe.steps.length, 2);
    await rejectsWith(service.cards.getCrystalPayload(analystA, draft.run_id), 404, "NOT_FOUND");
    const audits = auditRows(db, "query");
    assert.equal(audits.length, 5);
    assert.ok(audits.every((a) => a.outcome === "ok" && a.run_id));
  }));

test("metric definitions and queries return actionable governance diagnostics instead of executing", () =>
  withKernel(async ({ service, db }) => {
    const compose = (p: Principal, steps: unknown[]) =>
      defineAndQuery(service, p, { title: "测试指标", steps }, "2026-10");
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
        "ACCESS_UNAUTHORIZED",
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
    assert.deepEqual(codes(await defineAndQuery(service, admin, "{oops", "2026-10")), [
      "SYNTAX_ERROR",
    ]);
    assert.deepEqual(
      codes(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["missing_unit"],
          clock: "2026-10",
        }),
      ),
      ["REFERENCE_UNKNOWN"],
    );
    assert.deepEqual(codes(await certified(service, admin, { kind: "point", at: "Oct" })), [
      "CLOCK_INVALID",
    ]);
    const audits = [...auditRows(db, "define_metric"), ...auditRows(db, "query")];
    assert.ok(audits.length === 9 && audits.every((a) => a.outcome === "error" && a.error_code));
  }));

test("inspectRecords enforces every drilldown gate, RLS and cell filters without caching rows", () =>
  withKernel(async ({ service, db, publish }) => {
    const run = ok(await certified(service, admin));
    const page = await service.drilldown.inspectRecords(admin, {
      kind: "people",
      run_id: run.run_id,
      measure: "headcount",
      row: 0,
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
    const next = await service.drilldown.inspectRecords(admin, {
      kind: "people",
      run_id: run.run_id,
      measure: "headcount",
      row: 0,
      limit: 4,
      offset: 4,
    });
    assert.deepEqual([next.rows.map((r) => r.employee_id), next.has_more], [["E07", "E08"], false]);

    const deptRun = ok(await certified(service, detailD11));
    const scoped = await service.drilldown.inspectRecords(detailD11, {
      kind: "people",
      run_id: deptRun.run_id,
      measure: "headcount",
      row: 0,
    });
    assert.deepEqual(
      scoped.rows.map((r) => r.employee_id),
      ["E06", "E07", "E08"],
    );
    assert.ok(!scoped.columns.some((c) => c.key === "perf_rating"));
    await rejectsWith(
      service.drilldown.inspectRecords(admin, {
        kind: "people",
        run_id: deptRun.run_id,
        measure: "headcount",
        row: 0,
      }),
      404,
      "NOT_FOUND",
    );
    const analystRun = ok(await certified(service, analystA));
    await rejectsWith(
      service.drilldown.inspectRecords(analystA, {
        kind: "people",
        run_id: analystRun.run_id,
        measure: "headcount",
        row: 0,
      }),
      403,
      "PII_UNAUTHORIZED",
    );
    await rejectsWith(
      service.drilldown.inspectRecords(admin, {
        run_id: run.run_id,
        cell_coordinates: { job_level: "P5" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    await rejectsWith(
      service.drilldown.inspectRecords(admin, { run_id: run.run_id, cell_coordinates: {} }),
      400,
      "VALIDATION_ERROR",
    );
    await rejectsWith(
      service.drilldown.inspectRecords(admin, {
        kind: "people",
        run_id: run.run_id,
        measure: "headcount",
        row: 999,
      }),
      404,
      "NOT_FOUND",
    );
    await rejectsWith(
      service.drilldown.inspectRecords(admin, {
        kind: "people",
        run_id: run.run_id,
        measure: "headcount",
        row: 0,
        limit: 101,
      }),
      400,
      "VALIDATION_ERROR",
    );

    const deptCells = ok(await defineAndQuery(service, admin, byDepartment, "2026-10"));
    await rejectsWith(
      service.drilldown.inspectRecords(admin, {
        kind: "people",
        run_id: deptCells.run_id,
        measure: "headcount",
        row: deptCells.rows.findIndex((r) => r.department_id?.value === "D21"),
      }),
      403,
      "FORBIDDEN",
    );
    const renamedDept = ok(
      await defineAndQuery(
        service,
        admin,
        {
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
        "2026-10",
      ),
    );
    assert.equal(hasDrilldown(renamedDept), true);
    await rejectsWith(
      service.drilldown.inspectRecords(admin, {
        kind: "people",
        run_id: renamedDept.run_id,
        measure: "headcount",
        row: renamedDept.rows.findIndex((r) => r.dept?.value === "D21"),
      }),
      403,
      "FORBIDDEN",
    );
    const renamedD10 = await service.drilldown.inspectRecords(admin, {
      kind: "people",
      run_id: renamedDept.run_id,
      measure: "headcount",
      row: renamedDept.rows.findIndex((r) => r.dept?.value === "D10"),
    });
    assert.equal(renamedD10.total_matched, 3);
    const filteredAfterAgg = ok(
      await defineAndQuery(
        service,
        admin,
        {
          title: "聚合后筛选",
          steps: [
            ...byDepartment.steps,
            { id: "big", op: "filter", from: "by_dept", where: "headcount >= 3" },
          ],
        },
        "2026-10",
      ),
    );
    assert.equal(hasDrilldown(filteredAfterAgg), true);
    assert.equal(
      (
        await service.drilldown.inspectRecords(admin, {
          kind: "people",
          run_id: filteredAfterAgg.run_id,
          measure: "headcount",
          row: 0,
        })
      ).total_records,
      3,
    );
    const series = ok(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: ["headcount_by_org"],
        clock: { kind: "range", from: "2026-09", to: "2026-11", grain: "month" },
      }),
    );
    await rejectsWith(
      service.drilldown.inspectRecords(admin, {
        kind: "people",
        run_id: series.run_id,
        measure: "headcount",
        row: 0,
        clock_label: "2026-09",
      }),
      400,
      "VALIDATION_ERROR",
    );
    const september = await service.drilldown.inspectRecords(admin, {
      kind: "people",
      run_id: series.run_id,
      measure: "headcount",
      row: 0,
    });
    assert.deepEqual(
      september.rows.map((r) => r.employee_id),
      ["E01", "E02", "E03", "E04", "E06", "E07", "E08"],
    );

    const survey = ok(
      await defineAndQuery(
        service,
        admin,
        {
          title: "测试指标",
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
        "2026-10",
      ),
    );
    assert.equal(hasDrilldown(survey), false);
    await rejectsWith(
      service.drilldown.inspectRecords(admin, {
        kind: "records",
        run_id: survey.run_id,
        measure: "avg_score",
        row: 0,
      }),
      403,
      "FORBIDDEN",
    );
    const plan = ok(
      await defineAndQuery(
        service,
        admin,
        {
          title: "测试指标",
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
        "2026-10",
      ),
    );
    assert.equal(hasDrilldown(plan), false);
    await rejectsWith(
      service.drilldown.inspectRecords(admin, {
        kind: "people",
        run_id: plan.run_id,
        measure: "planned",
        row: 0,
      }),
      403,
      "FORBIDDEN",
    );

    await publish(VINTAGE_2);
    await rejectsWith(
      service.drilldown.inspectRecords(admin, {
        kind: "people",
        run_id: run.run_id,
        measure: "headcount",
        row: 0,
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
      accessed_sources_json: '["staff"]',
    });
    assert.ok(audits.some((a) => a.error_code === "PII_UNAUTHORIZED"));
    assert.ok(audits.some((a) => a.error_code === "STALE_PUBLICATION"));
  }));

test("certification is admin-only and gated on figures that hold on live data", () =>
  withKernel(async ({ service, db }) => {
    const metric = await service.metrics.defineMetric(admin, {
      title: "职级在职人数",
      params: [{ name: "level", type: "string", title: "职级", default: "P5" }],
      steps: [
        { id: "base", op: "scan", source: "staff", time: "at(clock)" },
        { id: "at_level", op: "filter", from: "base", where: "job_level = param(level)" },
        {
          id: "agg",
          op: "aggregate",
          from: "at_level",
          by: ["org_name"],
          measures: {
            headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" },
          },
        },
      ],
    });
    assert.ok(metric.ok, JSON.stringify(metric));
    const request = (expect: number) => ({
      metric_id: metric.metric_id,
      id: "level_headcount",
      description: "按职级筛选的在职人数",
      version: "1",
      checks: [
        {
          clock: "2026-10",
          row_where: { org_name: "Org A" },
          column: "headcount",
          expect,
          decimals: 0,
        },
      ],
    });
    await rejectsWith(service.metrics.certifyMetric(analystA, request(4)), 403, "FORBIDDEN");
    const failing = await service.metrics.certifyMetric(admin, request(99));
    assert.ok(!failing.ok);
    assert.deepEqual(
      failing.diagnostics.map((d) => [d.code, d.node_id]),
      [["LIFECYCLE_INVALID", "checks.0"]],
    );
    assert.match(failing.diagnostics[0]!.message, /期望 99，实际为 4/);
    assert.deepEqual(
      codes(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["level_headcount"],
          clock: "2026-10",
        }),
      ),
      ["REFERENCE_UNKNOWN"],
    );
    const sealed = await service.metrics.certifyMetric(admin, request(4));
    assert.ok(sealed.ok, JSON.stringify(sealed));
    assert.equal(sealed.title, "职级在职人数");
    assert.deepEqual(
      sealed.params.map((p) => [p.name, p.type, p.default]),
      [["level", "string", "P5"]],
    );
    await rejectsWith(
      service.metrics.certifyMetric(admin, request(4)),
      409,
      "CONFLICT",
      /已登记版本不可变/,
    );
    const p6 = ok(
      await service.queries.runAlgebraicQuery(
        viewerB,
        { metrics: ["level_headcount"], clock: "2026-10" },
        { params: { level: "P6" } },
      ),
    );
    assert.equal(p6.trust_badge, "certified");
    assert.deepEqual(plain(p6.rows), [{ org_name: "Org B", headcount: null }]);
    const row = db
      .prepare("SELECT space, status, owner_id FROM kernel_unit WHERE id = 'level_headcount'")
      .get() as Record<string, unknown>;
    assert.deepEqual({ ...row }, { space: "certified", status: "certified", owner_id: "admin" });
    assert.deepEqual(
      auditRows(db, "certify").map((a) => [a.outcome, a.error_code]),
      [
        ["error", "FORBIDDEN"],
        ["error", "LIFECYCLE_INVALID"],
        ["ok", null],
        ["error", "CONFLICT"],
      ],
    );
  }));

test("a called metric lists every source behind it, including those of the metrics it calls", () =>
  withKernel(async ({ service }) => {
    const wrap = async (title: string, unit_id: string, measure: string, next: string) => {
      const metric = await service.metrics.defineMetric(admin, {
        title,
        steps: [
          { id: "ref", op: "call", unit_id },
          { id: "out", op: "select", from: "ref", cols: ["org_name", `${measure} as ${next}`] },
        ],
      });
      assert.ok(metric.ok, JSON.stringify(metric));
      return metric.metric_id;
    };
    const composite = await wrap("在职人数封装", "headcount_by_org", "headcount", "wrapped");
    const root = await wrap("二次封装", composite, "wrapped", "twice");
    const inspected = await service.metrics.inspectMetric(admin, root);
    assert.deepEqual(inspected.sources, ["staff"]);
    assert.deepEqual(
      inspected.calls.map((metric) => [metric.unit_id, metric.sources]),
      [[composite, ["staff"]]],
    );
  }));

test("a view upgrades its logic pin, its vintage pin or both, and is compared under fresh drift", () =>
  withKernel(async ({ service, publish }) => {
    const save = async () => {
      const run = ok(await certified(service, admin));
      return (await service.views.saveArtifact(admin, { run_id: run.run_id })).id;
    };
    const ids = { logic: await save(), vintage: await save(), both: await save() };
    await certifyHeadcountV2(service, admin);
    await publish(VINTAGE_2);

    const after = { logic: ["2", VINTAGE_1], vintage: ["1", VINTAGE_2], both: ["2", VINTAGE_2] };
    for (const target of ["logic", "vintage", "both"] as const) {
      const id = ids[target];
      const statuses = async () => {
        const { drift } = await service.queries.compareArtifactDrift(admin, id);
        const { logic, vintage } = availableDrift(drift);
        return [logic.status, vintage.status];
      };
      assert.deepEqual(await statuses(), ["drifted", "drifted"]);
      await service.queries.upgradeArtifact(admin, id, target);
      const { logic_pin, vintage_pin } = await service.views.getArtifact(admin, id);
      assert.deepEqual(
        [logic_pin.metrics[0]!.version, vintage_pin.publication_version],
        after[target],
      );
      assert.deepEqual(await statuses(), [
        target === "vintage" ? "drifted" : "current",
        target === "logic" ? "drifted" : "current",
      ]);
    }
  }));

test("artifact storage pins logic, vintage and clock independently and re-runs pinned vs latest", () =>
  withKernel(async ({ service, publish }) => {
    const run = ok(await certified(service, admin));
    const saved = await service.views.saveArtifact(admin, {
      run_id: run.run_id,
      title: "组织在职人数",
      visibility: "shared",
    });
    const id = saved.id;
    const { logic_digest, ...logicPin } = saved.logic_pin;
    assert.match(logic_digest, /^[0-9a-f]{64}$/);
    assert.deepEqual(logicPin, {
      mode: "pinned",
      metrics: [
        {
          unit_id: "headcount_by_org",
          version: "1",
          title: HEADCOUNT_UNIT.title,
          status: "certified",
        },
      ],
    });
    assert.deepEqual(saved.vintage_pin, {
      mode: "pinned",
      publication_version: VINTAGE_1,
      effective_watermarks: { staff: "2026-11" },
    });
    assert.deepEqual(saved.clock_pin, {
      mode: "fixed",
      clock_spec: { kind: "point", at: "2026-10" },
      resolved_points: ["2026-10"],
    });
    const drift = async () => availableDrift((await service.views.getArtifact(admin, id)).drift);
    assert.deepEqual(
      [(await drift()).logic.status, (await drift()).vintage.status],
      ["current", "current"],
    );

    const draft = ok(await defineAndQuery(service, admin, byDepartment, "2026-10"));
    const personal = await service.views.saveArtifact(admin, {
      run_id: draft.run_id,
    });
    assert.deepEqual(
      personal.logic_pin.metrics.map((m) => [m.unit_id, m.status]),
      [[singleCall(draft).unit_id, "draft"]],
    );
    assert.match(singleCall(draft).unit_id, /^m_[0-9a-f]{8}$/);
    assert.equal(availableDrift(personal.drift).logic.status, "current");

    const listed = await service.views.listArtifacts(analystA);
    assert.deepEqual(
      listed.map((a) => [a.id, a.owner]),
      [[id, "shared"]],
    );
    await rejectsWith(service.views.getArtifact(analystA, personal.id), 404, "NOT_FOUND");
    await rejectsWith(service.views.archiveArtifact(analystA, id), 403, "FORBIDDEN");
    const sharedRun = await service.queries.runArtifactCard(analystA, {
      artifact_id: id,
    });
    assert.deepEqual(plain(ok(sharedRun).rows), [{ org_name: "Org A", headcount: 6 }]);

    await certifyHeadcountV2(service, admin);
    assert.deepEqual(
      [(await drift()).logic.status, (await drift()).vintage.status],
      ["drifted", "current"],
    );
    const pinned = ok(
      await service.queries.runArtifactCard(admin, {
        artifact_id: id,
      }),
    );
    const latest = ok(
      await service.queries.runArtifactCard(admin, {
        artifact_id: id,
        pin_mode: "latest",
      }),
    );
    assert.deepEqual([singleCall(pinned).version, singleCall(latest).version], ["1", "2"]);
    assert.notEqual(pinned.run_id, run.run_id);

    await publish(VINTAGE_2);
    assert.deepEqual(
      [(await drift()).logic.status, (await drift()).vintage.status],
      ["drifted", "drifted"],
    );
    const replayed = ok(
      await service.queries.runArtifactCard(admin, {
        artifact_id: id,
      }),
    );
    assert.deepEqual(
      [singleCall(replayed).version, replayed.publication_version],
      ["1", VINTAGE_1],
    );
    const fresh = ok(
      await service.queries.runArtifactCard(admin, {
        artifact_id: id,
        pin_mode: "latest",
      }),
    );
    assert.equal(fresh.publication_version, VINTAGE_2);

    const archived = await service.views.archiveArtifact(admin, id);
    assert.equal(archived.archived, true);
    const after = await service.views.listArtifacts(analystA);
    assert.deepEqual(after, []);

    const derivedRun = ok(
      await defineAndQuery(
        service,
        admin,
        {
          ...filteredHeadcount("p5_only", "job_level = 'P5'", "P5 在职人数"),
          based_on: { unit_id: "headcount_by_org", version: "1" },
        },
        "2026-10",
      ),
    );
    const sharedDerived = await service.views.saveArtifact(admin, {
      run_id: derivedRun.run_id,
      title: "共享派生口径",
      visibility: "shared",
    });
    const peerDrift = await service.views.getArtifact(analystA, sharedDerived.id);
    assert.equal(availableDrift(peerDrift.drift).logic.status, "current");
    const peerRun = ok(
      await service.queries.runArtifactCard(analystA, {
        artifact_id: sharedDerived.id,
      }),
    );
    assert.equal(peerRun.trust_badge, "derived");
    assert.equal(peerRun.diffs?.[0]?.diff.equivalence, "calculation");
    assert.deepEqual(plain(peerRun.rows), [{ org_name: "Org A", headcount: 4 }]);
  }));

test("output grain and drill lineage are enforced statically and by a live support gate", () =>
  withKernel(async ({ service, db }) => {
    const runs = () =>
      (db.prepare("SELECT count(*) AS n FROM kernel_run").get() as { n: number }).n;
    const scan = { id: "base", op: "scan", source: "staff", time: "at(clock)" };
    const compose = (steps: unknown[]) =>
      defineAndQuery(service, admin, { title: "测试指标", steps }, "2026-10");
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
    assert.equal(hasDrilldown(deptsOnly), false);
    await rejectsWith(
      service.drilldown.inspectRecords(admin, {
        kind: "people",
        run_id: deptsOnly.run_id,
        measure: "department_id",
        row: 0,
      }),
      403,
      "FORBIDDEN",
    );
    assert.ok(
      auditRows(db, "inspect_records").some(
        (a) => a.outcome === "error" && a.error_code === "FORBIDDEN",
      ),
    );
  }));

test("record defaults follow the target measure, filter and group without changing available fields", () =>
  withKernel(async ({ service, db }) => {
    const user: Principal = { ...admin, role: "user", userId: "reader", packIds: ["records"] };
    const grant = (name: boolean, identifier: boolean) => {
      const fields = ["perf_rating", "job_level", "org_name", "dept_path", "employee_type"];
      if (identifier) fields.push("employee_id");
      upsertAccessPack(db, "records", {
        name: "受控明细",
        sources: {
          staff: {
            columns: fields,
            record_columns: fields,
            ...(name && { drilldown_pii_columns: ["employee_name"] }),
          },
        },
      });
    };
    grant(true, true);
    const result = ok(
      await defineAndQuery(
        service,
        user,
        {
          title: "职级与绩效",
          steps: [
            HEADCOUNT_UNIT.steps[0],
            { id: "senior", op: "filter", from: "base", where: "job_level IN ('P5', 'P6')" },
            {
              id: "by_org",
              op: "aggregate",
              from: "senior",
              by: ["org_name"],
              measures: {
                everyone: { op: "count_distinct", column: "employee_id" },
                rated: {
                  op: "count_distinct",
                  column: "employee_id",
                  where: "perf_rating IN ('A', 'B', 'C')",
                },
              },
            },
          ],
        },
        "2026-10",
      ),
    );
    const inspect = async (measure: string, kind = "people") => {
      const page = await service.drilldown.inspectRecords(user, {
        kind,
        run_id: result.run_id,
        measure,
        row: 0,
      });
      return {
        initial: page.columns
          .filter((c) => c.recommended)
          .map((c) => c.key)
          .sort(),
        all: page.columns.map((c) => c.key),
      };
    };
    const everyone = await inspect("everyone");
    assert.deepEqual(everyone.initial, ["employee_name", "job_level", "org_name"]);
    for (const key of ["employee_id", "dept_path", "perf_rating", "employee_type"])
      assert.ok(everyone.all.includes(key));
    assert.deepEqual((await inspect("rated")).initial, [...everyone.initial, "perf_rating"]);
    grant(false, true);
    assert.deepEqual((await inspect("everyone")).initial, ["employee_id", "job_level", "org_name"]);
    grant(false, false);
    assert.deepEqual((await inspect("everyone", "records")).initial, ["job_level", "org_name"]);
  }));

test("each measure opens exactly its own records, including subset denominators", () =>
  withKernel(async ({ service }) => {
    const define = async (measures: Record<string, unknown>) =>
      ok(
        await defineAndQuery(
          service,
          admin,
          {
            title: "测试指标",
            steps: [
              HEADCOUNT_UNIT.steps[0],
              { id: "agg", op: "aggregate", from: "base", by: ["org_name"], measures },
            ],
          },
          "2026-10",
        ),
      );
    const ids = async (run_id: string, measure = "people") =>
      (
        await service.drilldown.inspectRecords(admin, {
          kind: measure === "p5_share" ? "denominator" : "people",
          run_id,
          measure,
          row: 0,
        })
      ).rows.map((r) => r.employee_id);
    const count = (where?: string) => ({
      op: "count_distinct",
      column: "employee_id",
      ...(where && { where }),
    });
    const p5 = "job_level = 'P5'";
    const everyone = ["E01", "E02", "E03", "E06", "E07", "E08"];
    const seniors = ["E01", "E02", "E06", "E07"];

    const filtered = await define({ people: count(p5), rows: { op: "count", where: p5 } });
    assert.deepEqual(plain(filtered.rows)[0]?.people, seniors.length);
    assert.deepEqual(await ids(filtered.run_id), seniors);

    const share = await define({
      p5_share: { op: "safe_ratio", numerator: count(p5), denominator: count() },
    });
    assert.deepEqual(await ids(share.run_id, "p5_share"), everyone);
    const mixed = await define({ people: count(), p5_people: count(p5) });
    assert.deepEqual(await ids(mixed.run_id), everyone);
    assert.deepEqual(await ids(mixed.run_id, "p5_people"), seniors);
    assert.equal(share.columns.find((c) => c.key === "p5_share")?.drilldown?.kind, "denominator");
    const unrelated = await define({
      ratio: { op: "safe_ratio", numerator: count(p5), denominator: count("job_level = 'P6'") },
    });
    assert.equal(hasDrilldown(unrelated), false);
  }));

test("a tightened threshold is enforced on the records of a filtered measure, not on its group", () =>
  withKernel(async ({ service, dir }) => {
    const run = ok(
      await defineAndQuery(
        service,
        admin,
        {
          title: "P5 人数",
          steps: [
            HEADCOUNT_UNIT.steps[0],
            {
              id: "agg",
              op: "aggregate",
              from: "base",
              by: ["org_name"],
              measures: {
                people: { op: "count_distinct", column: "employee_id", where: "job_level = 'P5'" },
              },
            },
          ],
        },
        "2026-10",
      ),
    );
    const at = { measure: "people", row: 0 };
    const drill = (run_id: string) =>
      service.drilldown.inspectRecords(admin, { kind: "people", run_id, ...at });
    const rerun = async () =>
      ok(await service.queries.rerunCard(admin, { run_id: run.run_id })).run_id;
    const { total_matched } = await drill(run.run_id);
    assert.equal(plain(run.rows)[0]?.people, total_matched);
    const enforce = (k_anonymity: number) =>
      writeFile(
        join(dir, "package", "catalog.json"),
        JSON.stringify({
          sources: { ...CATALOG.sources, staff: { ...CATALOG.sources.staff, k_anonymity } },
        }),
      );
    // Org A still has six people; only the counted P5 records fall below the new threshold.
    await enforce(total_matched + 1);
    assert.ok(total_matched + 1 <= 6);
    await rejectsWith(drill(run.run_id), 403, "FORBIDDEN");
    await rejectsWith(drill(await rerun()), 403, "FORBIDDEN");
    await enforce(total_matched);
    // The first card still shows cells the threshold it ran under let through.
    await rejectsWith(drill(run.run_id), 403, "FORBIDDEN");
    assert.equal((await drill(await rerun())).total_matched, total_matched);
  }));

test("artifact pins resolve independently and replay historical vintages", () =>
  withKernel(async ({ service, dir, publish }) => {
    const runArtifact = async (artifact_id: string, extra: Record<string, unknown> = {}) =>
      ok(await service.queries.runArtifactCard(admin, { artifact_id, ...extra }));
    const orgA = (r: { rows: KernelRow[] }) =>
      plain(r.rows).find((row) => row.org_name === "Org A")?.headcount;
    const save = async (extra: Record<string, unknown> = {}) => {
      const source = ok(await certified(service, admin));
      return (
        await service.views.saveArtifact(admin, {
          run_id: source.run_id,
          ...extra,
        })
      ).id;
    };
    const pinned = await save();
    const live = await save({
      logic_mode: "follow",
      vintage_mode: "latest",
      clock_mode: "relative",
      relative_clock: { kind: "latest" },
    });
    await certifyHeadcountV2(service, admin);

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
    await seal(join(dir, "data", "versions", VINTAGE_2));

    const replay = await runArtifact(pinned);
    assert.deepEqual(
      [singleCall(replay).version, replay.publication_version, orgA(replay)],
      ["1", VINTAGE_1, 6],
    );
    assert.equal(hasDrilldown(replay), false);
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
      [
        singleCall(newLogicOldData).version,
        newLogicOldData.publication_version,
        orgA(newLogicOldData),
      ],
      ["2", VINTAGE_1, 6],
    );
    const oldLogicNewData = await runArtifact(pinned, {
      logic_override: "pinned",
      vintage_override: "latest",
    });
    assert.deepEqual(
      [
        singleCall(oldLogicNewData).version,
        oldLogicNewData.publication_version,
        orgA(oldLogicNewData),
      ],
      ["1", VINTAGE_2, 5],
    );
    const latest = await runArtifact(pinned, { pin_mode: "latest" });
    assert.deepEqual(
      [singleCall(latest).version, latest.publication_version, latest.meta.clock_points],
      ["2", VINTAGE_2, ["2026-10"]],
    );
    const relativeOnce = await runArtifact(pinned, { clock_override: "relative" });
    assert.deepEqual(
      [relativeOnce.publication_version, relativeOnce.meta.clock_points],
      [VINTAGE_1, ["2026-11"]],
    );

    const dashboard = await runArtifact(live);
    assert.deepEqual(
      [singleCall(dashboard).version, dashboard.publication_version, dashboard.meta.clock_points],
      ["2", VINTAGE_2, ["2026-11"]],
    );
    assert.deepEqual(dashboard.resolved_pins.clock, {
      mode: "relative",
      clock_spec: { kind: "latest" },
    });
    const frozen = await runArtifact(live, { clock_override: "fixed" });
    assert.deepEqual(frozen.meta.clock_points, ["2026-10"]);

    await rm(join(dir, "data", "versions", VINTAGE_1), { recursive: true, force: true });
    await rejectsWith(runArtifact(pinned), 409, "CONFLICT", /历史数据已清理/);
    const recovered = await runArtifact(pinned, { vintage_override: "latest" });
    assert.equal(recovered.publication_version, VINTAGE_2);
  }));

async function rpcEnvelope(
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
    { kernel: service },
    false,
    webDir,
  );
  const body = await response.text();
  assert.equal(response.status, 200, body);
  return JSON.parse(
    body.startsWith("{")
      ? body
      : (body
          .split("\n")
          .find((l) => l.startsWith("data:"))
          ?.slice(5) ?? "{}"),
  );
}

async function rpc(
  service: KernelService,
  p: Principal,
  webDir: string,
  method: string,
  params: unknown,
) {
  const data = await rpcEnvelope(service, p, webDir, method, params);
  assert.ok(!data.error, JSON.stringify(data.error));
  return data.result;
}

test("serveKernelMcp exposes the model tools, aggregate app tools and the Crystal card over JSON-RPC", () =>
  withKernel(async ({ service, webDir }) => {
    const call = (p: Principal, name: string, args: unknown) =>
      rpc(service, p, webDir, "tools/call", { name, arguments: args });
    const listed = await rpc(service, admin, webDir, "tools/list", {});
    const tools = new Map<string, Record<string, unknown>>(
      listed.tools.map((t: { name: string }) => [t.name, t]),
    );
    assert.deepEqual([...tools.keys()].sort(), [
      "catalog",
      "certify_metric",
      "compare_baseline",
      "define_metric",
      "explain",
      "explain_card",
      "export_csv",
      "list_dimension_values",
      "lookup",
      "metric_recipe",
      "query",
      "rerun_card",
      "save_view",
    ]);
    assert.equal(tools.has("inspect_records"), false);
    for (const tool of tools.values())
      assert.equal((tool.inputSchema as { type: string }).type, "object");
    for (const name of [
      "rerun_card",
      "metric_recipe",
      "compare_baseline",
      "explain_card",
      "export_csv",
      "list_dimension_values",
    ]) {
      const meta = tools.get(name)?._meta as Record<string, unknown>;
      assert.equal(meta["openai/widgetAccessible"], true, name);
      assert.deepEqual(meta.ui, { visibility: ["app"] }, name);
    }
    for (const name of ["query", "explain"]) {
      const cardMeta = tools.get(name)?._meta as { ui: { resourceUri: string } };
      assert.equal(cardMeta.ui.resourceUri, "ui://pa-studio/crystal.html", name);
    }

    const discovered = await call(analystA, "catalog", {});
    assert.equal(discovered.structuredContent.publication_version, VINTAGE_1);
    const analyzed = await call(admin, "query", {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
    });
    assert.equal(analyzed.isError, undefined);
    const runId = analyzed.structuredContent.run_id as string;
    const failed = await call(admin, "query", {});
    assert.equal(failed.isError, true);
    assert.equal(JSON.parse(failed.content[0].text).code, "KERNEL_DIAGNOSTICS");

    const card = await call(admin, "query", { from: runId });
    const payload = CrystalBoxPayloadSchema.parse(card._meta.payload);
    assert.equal(payload.trust_badge, "certified");
    assert.equal(typeof card._meta.widget_token, "string");
    assert.deepEqual(card.structuredContent, analyzed.structuredContent);
    const drillAttempt = await rpcEnvelope(service, admin, webDir, "tools/call", {
      name: "inspect_records",
      arguments: { run_id: runId, measure: "headcount", row: 0 },
    });
    assert.ok(drillAttempt.error ?? drillAttempt.result?.isError);

    const lookup = { run_id: runId, measure: "headcount" };
    const definition = await call(admin, "metric_recipe", {
      ...lookup,
      widget_token: card._meta.widget_token,
    });
    assert.equal(definition.isError, undefined);
    assert.equal(definition._meta.payload.recipe.id, "headcount_by_org");
    assert.equal("recipe" in definition.structuredContent, false);
    assert.ok(definition._meta.payload.sql.blocks.length);
    assert.doesNotMatch(
      JSON.stringify([definition.content, definition.structuredContent]),
      /"sql"|SELECT /,
    );
    assert.doesNotMatch(JSON.stringify(definition.content), /employee_id/);
    const noGrant = await call(admin, "metric_recipe", lookup);
    assert.equal(JSON.parse(noGrant.content[0].text).code, "FORBIDDEN");
    const inspected = await call(admin, "catalog", { inspect: lookup });
    assert.deepEqual(inspected.structuredContent.run.recipe, definition._meta.payload.recipe);
    assert.doesNotMatch(JSON.stringify(inspected), /"sql"|SELECT /);
    const overview = await call(admin, "catalog", { inspect: { run_id: runId } });
    assert.equal("recipe" in overview.structuredContent.run, false);

    const noToken = await call(admin, "export_csv", { run_id: runId });
    assert.equal(noToken.isError, true);
    assert.equal(JSON.parse(noToken.content[0].text).code, "FORBIDDEN");
    const exported = await call(admin, "export_csv", {
      run_id: runId,
      widget_token: card._meta.widget_token,
    });
    assert.equal(exported.isError, undefined);
    assert.match(exported._meta.payload.content, /Org A,6/);
    const stolenToken = await call(analystA, "export_csv", {
      run_id: runId,
      widget_token: card._meta.widget_token,
    });
    assert.equal(stolenToken.isError, true);
    assert.equal(JSON.parse(stolenToken.content[0].text).code, "FORBIDDEN");

    const defined = await call(admin, "define_metric", {
      title: "人数副本",
      steps: HEADCOUNT_UNIT.steps,
    });
    const promoted = await call(admin, "certify_metric", {
      metric_id: defined.structuredContent.metric_id,
      id: "headcount_copy",
      title: "在职人数副本",
      version: "1",
      checks: [ORG_A_OCTOBER],
    });
    assert.equal(promoted.structuredContent.ok, true, JSON.stringify(promoted));
    assert.equal(
      (await service.metrics.listCertifiedUnits(admin)).find((u) => u.id === "headcount_copy")
        ?.primary_measure,
      "headcount",
    );
    const forbidden = await rpcEnvelope(service, viewerB, webDir, "tools/call", {
      name: "certify_metric",
      arguments: {},
    });
    assert.ok(forbidden.error ?? forbidden.result?.isError);
    const saved = await call(admin, "save_view", { action: "save", run_id: runId });
    assert.equal(saved.structuredContent.view.logic_pin.metrics[0].unit_id, "headcount_by_org");
    const resource = await rpc(service, admin, webDir, "resources/read", {
      uri: "ui://pa-studio/crystal.html",
    });
    assert.equal(resource.contents[0].text, "<title>crystal</title>");
  }));

test("发布推进后活视图同步移动前年对照，快照仍按原两期重放", () =>
  withKernel(async ({ service, publish }) => {
    const run = ok(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: ["headcount_by_org"],
        clock: "latest",
        compare_to: { shift: { years: -2 } },
      }),
    );
    const save = (intent: "live" | "snapshot") =>
      service.views.saveViewByIntent(admin, {
        run_id: run.run_id,
        intent,
        title: intent,
      });
    const live = await save("live");
    const snapshot = await save("snapshot");
    await publish(VINTAGE_2, { watermarks: { staff: "2026-12", survival: "2026-12" } });
    for (const [saved, current_label, reference_label] of [
      [live, "2026-12", "2024-12"],
      [snapshot, "2026-11", "2024-11"],
    ] as const) {
      const replay = ok(await service.queries.runArtifactCard(admin, { artifact_id: saved.id }));
      assert.deepEqual(replay.comparison?.point_pairs, [{ current_label, reference_label }]);
      assert.equal(
        replay.publication_version,
        saved === live ? VINTAGE_2 : run.publication_version,
      );
    }
  }));

test("a fixed clock saved from latest is frozen and never drifts across publications", () =>
  withKernel(async ({ service, publish }) => {
    const run = ok(await certified(service, admin, "latest"));
    assert.deepEqual(run.meta.clock_points, ["2026-11"]);
    const saved = await service.views.saveArtifact(admin, {
      run_id: run.run_id,
      vintage_mode: "latest",
    });
    assert.deepEqual(saved.clock_pin.clock_spec, { kind: "point", at: "2026-11" });
    await publish(VINTAGE_2, { watermarks: { staff: "2026-12", survival: "2026-12" } });
    assert.deepEqual(ok(await certified(service, admin, "latest")).meta.clock_points, ["2026-12"]);
    const replay = ok(
      await service.queries.runArtifactCard(admin, {
        artifact_id: saved.id,
      }),
    );
    assert.equal(replay.publication_version, VINTAGE_2);
    assert.deepEqual(replay.resolved_pins.clock.clock_spec, { kind: "point", at: "2026-11" });
    assert.deepEqual(replay.meta.clock_points, ["2026-11"]);
    assert.deepEqual(plain(replay.rows), plain(run.rows));
  }));

test("a cached Crystal payload is withheld once the caller's scope no longer covers it", () =>
  withKernel(async ({ service }) => {
    const run = ok(await certified(service, admin));
    const payload = await service.cards.getCrystalPayload(admin, run.run_id);
    assert.equal(payload.run_id, run.run_id);
    const demoted: Principal = {
      ...admin,
      role: "user",
      orgScope: { kind: "scoped", organizations: ["Org A"] },
    };
    await rejectsWith(service.cards.getCrystalPayload(demoted, run.run_id), 403, "FORBIDDEN");
    const scoped = ok(await certified(service, analystA));
    assert.ok(await service.cards.getCrystalPayload(analystA, scoped.run_id));
    const narrowed: Principal = {
      ...analystA,
      orgScope: { kind: "scoped", department_ids: ["D11"] },
    };
    await rejectsWith(service.cards.getCrystalPayload(narrowed, scoped.run_id), 403, "FORBIDDEN");
  }));

test("workspace guide contains no catalog data", () =>
  withKernel(async ({ service }) => {
    const full = await service.catalog.discoverWorkspace(admin, {});
    const scoped = await service.catalog.discoverWorkspace(analystA, {});
    assert.equal(full.instructions, scoped.instructions);
    assert.doesNotMatch(full.instructions ?? "", /perf_rating|restricted_perf/);
  }));

test("Crystal cards strip regression assertions and key drilldown by lineage dimensions", () =>
  withKernel(async ({ service }) => {
    const run = ok(await certified(service, admin));
    const card = await service.cards.getCrystalPayload(admin, run.run_id);
    assert.equal("hybrid_unit" in card, false);
    const { recipe } = await service.queries.metricRecipe(admin, {
      run_id: card.run_id,
      measure: singleCall(card).key,
    });
    assert.equal("assertions" in recipe, false);
    const labelled = ok(
      await defineAndQuery(
        service,
        admin,
        {
          title: "带标签的组织人数",
          steps: [
            { id: "base", op: "scan", source: "staff", time: "at(clock)" },
            {
              id: "by_org",
              op: "aggregate",
              from: "base",
              by: ["org_name"],
              measures: { headcount: { op: "count_distinct", column: "employee_id" } },
            },
            { id: "labelled", op: "derive", from: "by_org", cols: { org_label: "org_name" } },
          ],
        },
        "2026-10",
      ),
    );
    const payload = await service.cards.getCrystalPayload(admin, labelled.run_id);
    assert.ok(hasDrilldown(payload));
    assert.deepEqual(
      payload.columns.filter((c) => c.role === "dimension").map((c) => c.key),
      ["org_name", "org_label"],
    );
    assert.deepEqual(payload.columns.find((c) => c.drilldown)?.drilldown?.dimensions, ["org_name"]);
    const page = await service.drilldown.inspectRecords(admin, {
      kind: "people",
      run_id: labelled.run_id,
      measure: "headcount",
      row: 0,
    });
    assert.ok(page.rows.length > 0);
  }));

const SNAPSHOT_CATALOG = {
  sources: {
    ...CATALOG.sources,
    staff: {
      ...CATALOG.sources.staff,
      columns: {
        ...CATALOG.sources.staff.columns,
        org_name: { scalar: "string", title: "组织（发布快照）" },
      },
    },
  },
};
const VINTAGE_3 = "20261220T000000Z";

test("historical replays read the catalog snapshotted into their publication", () =>
  withKernel(async ({ service, publish }) => {
    await publish(VINTAGE_2, { catalog: SNAPSHOT_CATALOG });
    const title = (r: Pick<CrystalBoxPayload, "columns">) =>
      r.columns.find((c) => c.key === "org_name")?.title;
    const run = ok(await certified(service, admin));
    assert.equal(title(run), "组织（发布快照）");
    const saved = await service.views.saveArtifact(admin, {
      run_id: run.run_id,
    });
    await publish(VINTAGE_3);
    assert.equal(title(ok(await certified(service, admin))), "组织");
    const replay = ok(
      await service.queries.runArtifactCard(admin, {
        artifact_id: saved.id,
      }),
    );
    assert.equal(replay.publication_version, VINTAGE_2);
    assert.equal(title(replay), "组织（发布快照）");
  }));

test("artifact drift covers the logic closure: transitive callees and catalog rules", () =>
  withKernel(async ({ service, publish }) => {
    const drift = async (id: string) =>
      availableDrift((await service.views.getArtifact(admin, id)).drift);
    const save = async (result: CardResult) =>
      (await service.views.saveArtifact(admin, { run_id: ok(result).run_id })).id;
    const rooted = await save(await certified(service, admin));
    const caller = await save(
      await defineAndQuery(
        service,
        admin,
        {
          title: "调用在职人数",
          steps: [{ id: "hc", op: "call", unit_id: "headcount_by_org", args: {} }],
        },
        "2026-10",
      ),
    );
    for (const id of [rooted, caller])
      assert.deepEqual(
        [(await drift(id)).logic.status, (await drift(id)).closure?.status],
        ["current", "current"],
      );
    await certifyHeadcountV2(service, admin);
    // Pinned draft callers auto-pin callee version 1 at execution time and replay v1 identically.
    assert.deepEqual(
      [(await drift(caller)).logic.status, (await drift(caller)).closure?.status],
      ["current", "current"],
    );
    const replayedCaller = ok(
      await service.queries.runArtifactCard(admin, {
        artifact_id: caller,
      }),
    );
    assert.deepEqual(plain(replayedCaller.rows), [
      { org_name: "Org A", headcount: 6 },
      { org_name: "Org B", headcount: 4 },
    ]);
    assert.equal((await drift(rooted)).closure?.status, "current");
    const ruleChange = structuredClone(CATALOG);
    delete (ruleChange.sources.staff as { default_predicate?: unknown }).default_predicate;
    await publish(VINTAGE_2, { catalog: ruleChange });
    assert.equal((await drift(rooted)).closure?.status, "drifted");
    // Replaying pinned logic against a vintage whose catalog rule changed refuses silent drift.
    await rejectsWith(
      service.queries.runArtifactCard(admin, {
        artifact_id: rooted,
        vintage_override: "latest",
      }),
      409,
      "CONFLICT",
      /口径已无法原样重算/,
    );
  }));

test("current governance tightenings block historical cards and replays, and workspace hides unauthorized sources", () =>
  withKernel(async ({ service, db, publish }) => {
    const query = {
      title: "P5人数",
      steps: [
        { id: "base", op: "scan", source: "staff", time: "at(clock)" },
        { id: "p5", op: "filter", from: "base", where: "job_level = 'P5'" },
        {
          id: "m",
          op: "aggregate",
          from: "p5",
          by: ["org_name"],
          measures: { n: { op: "count" } },
        },
      ],
    };
    const v1Run = ok(await defineAndQuery(service, analystA, query, "2026-10"));
    const saved = await service.views.saveArtifact(analystA, {
      run_id: v1Run.run_id,
    });

    // V2 tightens job_level to PII so analysis packs no longer grant it.
    const tightened = structuredClone(CATALOG);
    (tightened.sources.staff.columns.job_level as { pii?: boolean }).pii = true;
    await publish(VINTAGE_2, { catalog: tightened });

    const current = await defineAndQuery(service, analystA, query, "2026-10");
    assert.equal(current.ok, false);
    await rejectsWith(service.cards.getCrystalPayload(analystA, v1Run.run_id), 403, "FORBIDDEN");
    const replay = await service.queries.runArtifactCard(analystA, {
      artifact_id: saved.id,
    });
    assert.equal(replay.ok, false);
    if (!replay.ok)
      assert.ok(
        replay.diagnostics.some(
          (d) => d.code === "PII_UNAUTHORIZED" || d.code === "ACCESS_UNAUTHORIZED",
        ),
      );

    // An account without staff in its packs sees neither staff's watermark nor its certified units.
    await publish(VINTAGE_3, { catalog: CATALOG });
    upsertAccessPack(db, "plan_only_pack", {
      name: "plan_only_pack",
      sources: {
        hc_plan: { columns: ["plan_month", "org_name", "dept_path", "planned_headcount"] },
      },
    });
    const planOnly: Principal = { ...analystA, packIds: ["plan_only_pack"] };
    const ws = (await service.catalog.discoverWorkspace(planOnly)) as {
      watermarks: Record<string, string>;
      sources: { id: string }[];
      certified_units: { id: string }[];
      instructions?: string;
    };
    assert.equal(ws.watermarks.staff, undefined);
    assert.ok(!ws.sources.some((s) => s.id === "staff"));
    assert.ok(!ws.certified_units.some((u) => u.id === "headcount_by_org"));
    assert.doesNotMatch(ws.instructions ?? "", /headcount_by_org|scan staff/);
  }));

test("0008_kernel_v33 upgrades existing 0007 databases additively and fails closed on legacy cached runs", () =>
  withKernel(async ({ dir, db, service }) => {
    // Build a real database using only migrations 0001..0007, then upgrade to 0008.
    const migSrc = fileURLToPath(new URL("../src/storage/migrations/", import.meta.url));
    const v0007Dir = join(dir, "mig_0007");
    await mkdir(v0007Dir, { recursive: true });
    for (const name of (await readdir(migSrc)).filter(
      (n) => n.endsWith(".sql") && Number(n.slice(0, 4)) <= 7,
    ))
      await copyFile(join(migSrc, name), join(v0007Dir, name));
    const legacyDb = openSqlite(":memory:");
    try {
      const applied0007 = await migrateDatabase(legacyDb, v0007Dir);
      assert.equal(applied0007.at(-1), 7);
      legacyDb
        .prepare(
          "INSERT INTO kernel_run(id, user_id, mode, trust_badge, unit_id, unit_version, publication_version, unit_json, clock_json, params_json, payload_json, created_at, expires_at) VALUES (?, ?, 'certified', 'certified', 'u', '1', ?, '{}', '{}', '{}', '{}', '2026-10-01T00:00:00Z', '2099-01-01T00:00:00Z')",
        )
        .run("legacy_run", admin.userId, VINTAGE_1);
      const upgraded = await migrateDatabase(legacyDb);
      assert.deepEqual(
        upgraded,
        [
          8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30,
          31,
        ],
      );
      // A cached run recorded without its viewer cannot be proven safe to reopen: 0016 drops it.
      assert.deepEqual(legacyDb.prepare("SELECT id FROM kernel_run").all(), []);
    } finally {
      legacyDb.close();
    }

    // A run always carries the viewer and governance it was computed under.
    const run = ok(await certified(service, admin));
    for (const column of ["viewer_json", "governance_json", "view_spec_json"])
      assert.throws(
        () => db.prepare(`UPDATE kernel_run SET ${column} = NULL WHERE id = ?`).run(run.run_id),
        /NOT NULL constraint failed/,
        column,
      );
    assert.equal((await service.cards.getCrystalPayload(admin, run.run_id)).run_id, run.run_id);
  }));

test("un-snapshotted k_anonymity raise blocks cached cards, and mid-flight catalog drift blocks pinned save", () =>
  withKernel(async ({ dir, service, publish }) => {
    const run = ok(await certified(service, analystA));
    assert.deepEqual(plain(run.rows), [{ org_name: "Org A", headcount: 6 }]);
    const savedBeforeDrift = await service.views.saveArtifact(analystA, {
      run_id: run.run_id,
    });

    // Raise k_anonymity from 3 to 7 in the live package catalog WITHOUT snapshotting V1 or V2.
    const raisedK = structuredClone(CATALOG);
    raisedK.sources.staff.k_anonymity = 7;
    await writeFile(join(dir, "package", "catalog.json"), JSON.stringify(raisedK));
    await publish(VINTAGE_2);

    const fresh = ok(await certified(service, analystA));
    assert.equal(fresh.rows[0]?.headcount?.suppressed, true);
    await rejectsWith(service.cards.getCrystalPayload(analystA, run.run_id), 403, "FORBIDDEN");
    await rejectsWith(
      service.queries.runArtifactCard(analystA, {
        artifact_id: savedBeforeDrift.id,
      }),
      409,
      "CONFLICT",
    );
    const latestReplay = ok(
      await service.queries.runArtifactCard(analystA, {
        artifact_id: savedBeforeDrift.id,
        logic_override: "latest",
      }),
    );
    assert.equal(latestReplay.rows[0]?.headcount?.suppressed, true);

    // Mutate default_predicate between execute and save on an un-snapshotted catalog: pinned save refuses drift.
    const restored = structuredClone(CATALOG);
    await writeFile(join(dir, "package", "catalog.json"), JSON.stringify(restored));
    await publish("2026-10-v3");
    const runBeforeRuleDrop = ok(await certified(service, analystA));
    assert.deepEqual(plain(runBeforeRuleDrop.rows), [{ org_name: "Org A", headcount: 6 }]);
    const droppedPred = structuredClone(CATALOG);
    delete (droppedPred.sources.staff as { default_predicate?: unknown }).default_predicate;
    await writeFile(join(dir, "package", "catalog.json"), JSON.stringify(droppedPred));
    await rejectsWith(
      service.views.saveArtifact(analystA, {
        run_id: runBeforeRuleDrop.run_id,
        logic_mode: "pinned",
      }),
      403,
      "FORBIDDEN",
    );
  }));

test("upgrading a 0007 database with legacy unpinned certified calls quarantines them instead of breaking discovery", () =>
  withKernel(async ({ dir }) => {
    const migSrc = fileURLToPath(new URL("../src/storage/migrations/", import.meta.url));
    const v0007Dir = join(dir, "mig_0007_legacy_unit");
    await mkdir(v0007Dir, { recursive: true });
    for (const name of (await readdir(migSrc)).filter(
      (n) => n.endsWith(".sql") && Number(n.slice(0, 4)) <= 7,
    ))
      await copyFile(join(migSrc, name), join(v0007Dir, name));
    const upgradedDb = openSqlite(":memory:");
    let upgradedService: KernelService | undefined;
    try {
      await migrateDatabase(upgradedDb, v0007Dir);
      const legacyUnit = {
        id: "legacy_unpinned_wrapper",
        version: "1",
        title: "旧版未锁版本调用",
        space: "certified",
        status: "certified",
        params: [],
        nodes: [{ id: "c", op: "call", unit_id: "headcount_by_org", args: {} }],
        output: "c",
      };
      upgradedDb
        .prepare(
          "INSERT INTO kernel_unit(id, version, space, status, owner_id, title, unit_json, assertions_json, created_at) VALUES (?, '1', 'certified', 'certified', 'admin', ?, ?, '[]', '2026-10-01T00:00:00Z')",
        )
        .run(legacyUnit.id, legacyUnit.title, JSON.stringify(legacyUnit));
      assert.deepEqual(
        await migrateDatabase(upgradedDb),
        [
          8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30,
          31,
        ],
      );
      seedFixtureAccessPacks(upgradedDb);
      upgradedService = await KernelService.open({
        db: upgradedDb,
        packageDir: join(dir, "package"),
        dataDir: join(dir, "data"),
      });
      const analystWs = (await upgradedService.catalog.discoverWorkspace(analystA)) as {
        certified_units: { id: string }[];
        quarantined_units?: unknown[];
      };
      assert.ok(analystWs.certified_units.some((u) => u.id === "headcount_by_org"));
      assert.ok(!analystWs.certified_units.some((u) => u.id === "legacy_unpinned_wrapper"));
      assert.equal(analystWs.quarantined_units, undefined);

      const adminWs = (await upgradedService.catalog.discoverWorkspace(admin)) as {
        quarantined_units?: { id: string; version: string; reason: string }[];
      };
      assert.equal(adminWs.quarantined_units?.length, 1);
      assert.equal(adminWs.quarantined_units?.[0]?.id, "legacy_unpinned_wrapper");

      const legacyRun = await upgradedService.queries.runAlgebraicQuery(admin, {
        metrics: ["legacy_unpinned_wrapper"],
        clock: "2026-10",
      });
      assert.equal(legacyRun.ok, false);
      assert.ok(codes(legacyRun).includes("LIFECYCLE_INVALID"));

      const healthy = ok(await certified(upgradedService, analystA));
      assert.deepEqual(plain(healthy.rows), [{ org_name: "Org A", headcount: 6 }]);
    } finally {
      await upgradedService?.close();
      upgradedDb.close();
    }
  }));

test("revoking anonymous slice dimensions, same-mtime catalog edits, table remapping and deleted restricted predicates are all enforced", () =>
  withKernel(async ({ dir, db, service, publish }) => {
    // 1. Revoking a survey safe_slice_dimension blocks new queries, cached cards, pinned replays and latest replays.
    const pulseByDept = {
      title: "部门问卷人数",
      steps: [
        {
          id: "s",
          op: "survey_summarize",
          source: "pulse",
          time: "all_history",
          by: ["department_id"],
          measures: { n: { op: "count_distinct", column: "response_id" } },
        },
      ],
    };
    const surveyRun = ok(await defineAndQuery(service, analystA, pulseByDept, "2026-10"));
    const surveyArt = await service.views.saveArtifact(analystA, {
      run_id: surveyRun.run_id,
    });
    const revokedSlice = structuredClone(CATALOG);
    revokedSlice.sources.pulse.safe_slice_dimensions = ["org_name"];
    await publish(VINTAGE_2, { catalog: revokedSlice });
    assert.ok(
      codes(await defineAndQuery(service, analystA, pulseByDept, "2026-10")).includes(
        "STRICT_ANONYMOUS_GROUP_FORBIDDEN",
      ),
    );
    await rejectsWith(
      service.cards.getCrystalPayload(analystA, surveyRun.run_id),
      403,
      "FORBIDDEN",
    );
    for (const extra of [{}, { logic_override: "latest" }]) {
      const replay = await service.queries.runArtifactCard(analystA, {
        artifact_id: surveyArt.id,
        ...extra,
      });
      assert.ok(codes(replay).includes("STRICT_ANONYMOUS_GROUP_FORBIDDEN"));
    }

    // 2. Content-addressed cache invalidation detects same-length, same-mtime catalog edits immediately.
    await publish("2026-10-v3");
    const catPath = join(dir, "package", "catalog.json");
    const fixedTime = 1_700_000_000;
    await utimes(catPath, fixedTime, fixedTime);
    const sameMtimeRun = ok(await certified(service, analystA));
    const raisedSameLen = structuredClone(CATALOG);
    raisedSameLen.sources.staff.k_anonymity = 7;
    await writeFile(catPath, JSON.stringify(raisedSameLen));
    await utimes(catPath, fixedTime, fixedTime);
    const suppressedNow = ok(await certified(service, analystA));
    assert.equal(suppressedNow.rows[0]?.headcount?.suppressed, true);
    await rejectsWith(
      service.cards.getCrystalPayload(analystA, sameMtimeRun.run_id),
      403,
      "FORBIDDEN",
    );

    // 3. Remapping table_ref inside the same vintage changes logicDigest and blocks silent pinned save/replay.
    await writeFile(catPath, JSON.stringify(CATALOG));
    const beforeRemap = ok(await certified(service, analystA));
    const savedBeforeRemap = await service.views.saveArtifact(analystA, {
      run_id: beforeRemap.run_id,
      logic_mode: "pinned",
    });
    await copyFile(
      join(dir, "data", "versions", "2026-10-v3", "staff.parquet"),
      join(dir, "data", "versions", "2026-10-v3", "staff_alt.parquet"),
    );
    await seal(join(dir, "data", "versions", "2026-10-v3"));
    const remapped = structuredClone(CATALOG);
    remapped.sources.staff.table_ref = "staff_alt.parquet";
    await writeFile(catPath, JSON.stringify(remapped));
    await rejectsWith(
      service.views.saveArtifact(analystA, {
        run_id: beforeRemap.run_id,
        logic_mode: "pinned",
      }),
      403,
      "FORBIDDEN",
    );
    await rejectsWith(
      service.queries.runArtifactCard(analystA, {
        artifact_id: savedBeforeRemap.id,
      }),
      409,
      "CONFLICT",
    );

    // 4. Deleting default_predicate while restricting its formerly-read column still blocks the cached card.
    await writeFile(catPath, JSON.stringify(CATALOG));
    const withDefaultPred = ok(await certified(service, analystA));
    assert.deepEqual(plain(withDefaultPred.rows), [{ org_name: "Org A", headcount: 6 }]);
    const restrictedDeletedPred = structuredClone(CATALOG);
    (restrictedDeletedPred.sources.staff.columns.employee_type as { pii?: boolean }).pii = true;
    delete (restrictedDeletedPred.sources.staff as { default_predicate?: unknown })
      .default_predicate;
    await writeFile(catPath, JSON.stringify(restrictedDeletedPred));
    await rejectsWith(
      service.cards.getCrystalPayload(analystA, withDefaultPred.run_id),
      403,
      "FORBIDDEN",
    );
    const afterPredRemoved = ok(await certified(service, analystA));
    assert.deepEqual(plain(afterPredRemoved.rows), [{ org_name: "Org A", headcount: 7 }]);
    // Adding a default_predicate referencing an unauthorized column in-place also blocks cached cards.
    const addedRestrictedPred = structuredClone(CATALOG);
    (addedRestrictedPred.sources.staff as { default_predicate?: unknown }).default_predicate = {
      kind: "unary",
      op: "is_not_null",
      arg: { kind: "col", name: "perf_rating" },
    };
    await writeFile(catPath, JSON.stringify(addedRestrictedPred));
    await rejectsWith(
      service.cards.getCrystalPayload(analystA, afterPredRemoved.run_id),
      403,
      "FORBIDDEN",
    );

    // 5. Removing a source in V3 never resurrects V1 historical survey access across card, pinned or latest replay.
    await writeFile(catPath, JSON.stringify(CATALOG));
    await publish("2026-10-v4", { catalog: CATALOG });
    const v4Survey = ok(await defineAndQuery(service, analystA, pulseByDept, "2026-10"));
    const v4Art = await service.views.saveArtifact(analystA, {
      run_id: v4Survey.run_id,
      logic_mode: "pinned",
      vintage_mode: "pinned",
    });
    const removedPulse = structuredClone(CATALOG);
    delete (removedPulse.sources as Record<string, unknown>).pulse;
    await publish("2026-10-v5", { catalog: removedPulse });
    // Scoped viewers never learn whether a source outside their effective grant was removed or unauthorized;
    // open-mode viewers receive REFERENCE_UNKNOWN directly.
    assert.ok(
      codes(await defineAndQuery(service, analystA, pulseByDept, "2026-10")).includes(
        "ACCESS_UNAUTHORIZED",
      ),
    );
    const openAdmin: Principal = { ...admin, openMode: true };
    assert.ok(
      codes(await defineAndQuery(service, openAdmin, pulseByDept, "2026-10")).includes(
        "REFERENCE_UNKNOWN",
      ),
    );
    await rejectsWith(service.cards.getCrystalPayload(analystA, v4Survey.run_id), 403, "FORBIDDEN");
    for (const extra of [{}, { logic_override: "latest" }]) {
      const replay = await service.queries.runArtifactCard(analystA, {
        artifact_id: v4Art.id,
        ...extra,
      });
      assert.ok(codes(replay).includes("ACCESS_UNAUTHORIZED"));
    }

    // 6. Re-saving a historical replay produced under raised current k_anonymity uses the publication logic digest.
    const raisedSnap = structuredClone(CATALOG);
    raisedSnap.sources.staff.k_anonymity = 7;
    await publish("2026-10-v7", { catalog: CATALOG });
    const v7Run = ok(await certified(service, analystA));
    const v7Pins = { run_id: v7Run.run_id, logic_mode: "pinned", vintage_mode: "pinned" };
    const v7Art = await service.views.saveArtifact(analystA, v7Pins);
    await publish("2026-10-v8", { catalog: raisedSnap });
    await rejectsWith(service.views.saveArtifact(analystA, v7Pins), 403, "FORBIDDEN");
    const v7Replay = ok(await service.queries.runArtifactCard(analystA, { artifact_id: v7Art.id }));
    assert.equal(v7Replay.rows[0]?.headcount?.suppressed, true);
    const resaved = await service.views.saveArtifact(analystA, {
      run_id: v7Replay.run_id,
      logic_mode: "pinned",
      vintage_mode: "pinned",
    });
    assert.equal(availableDrift(resaved.drift).closure?.status, "drifted");

    // 7. Implicit scan dependencies (dept_path RLS, k-guard count(*) key, survival entity key) stay consistent
    //    between query, card & discovery, and revoking source access fails closed without losing k_guard.
    const countOnlyStaff = {
      title: "隐式主键计数",
      steps: [
        { id: "s", op: "scan", source: "staff", time: "at(clock)" },
        { id: "m", op: "aggregate", from: "s", by: [], measures: { n: { op: "count" } } },
      ],
    };
    const staffBaseCols = [
      "snapshot_month",
      "employee_id",
      "employee_type",
      "org_name",
      "department_id",
      "dept_path",
      "job_level",
    ];
    upsertAccessPack(db, "d11_mutable", {
      name: "d11_mutable",
      sources: { staff: { columns: staffBaseCols } },
    });
    const d11Mutable: Principal = { ...detailD11, packIds: ["d11_mutable"] };
    const countRun = ok(await defineAndQuery(service, d11Mutable, countOnlyStaff, "2026-10"));

    // Revoking staff from the user's pack blocks both fresh queries and cached cards.
    upsertAccessPack(db, "d11_mutable", {
      name: "d11_mutable",
      sources: {},
    });
    assert.ok(
      codes(await defineAndQuery(service, d11Mutable, countOnlyStaff, "2026-10")).includes(
        "ACCESS_UNAUTHORIZED",
      ),
    );
    await rejectsWith(
      service.cards.getCrystalPayload(d11Mutable, countRun.run_id),
      403,
      "FORBIDDEN",
    );

    // Restoring staff access reopens the cached card cleanly.
    upsertAccessPack(db, "d11_mutable", {
      name: "d11_mutable",
      sources: { staff: { columns: staffBaseCols } },
    });
    assert.equal(
      (await service.cards.getCrystalPayload(d11Mutable, countRun.run_id)).run_id,
      countRun.run_id,
    );

    // Renaming a k-guarded source's entity_key in V2 fails closed on V1 historical replay (never leaks sub-k count).
    const guardedLeavers = structuredClone(CATALOG);
    (guardedLeavers.sources.leavers as { k_anonymity?: number }).k_anonymity = 3;
    await publish("2026-10-v9c", { catalog: guardedLeavers });
    const leaverQuery = {
      title: "离职人数",
      steps: [
        { id: "s", op: "scan", source: "leavers", time: "all_history" },
        { id: "m", op: "aggregate", from: "s", by: [], measures: { n: { op: "count" } } },
      ],
    };
    const leaverRun = ok(await defineAndQuery(service, analystA, leaverQuery, "2026-10"));
    assert.equal(leaverRun.rows[0]?.n?.suppressed, true);
    const leaverArt = await service.views.saveArtifact(analystA, {
      run_id: leaverRun.run_id,
      logic_mode: "pinned",
      vintage_mode: "pinned",
    });
    const renamedKeyLeavers = structuredClone(guardedLeavers);
    const lc = renamedKeyLeavers.sources.leavers.columns as Record<string, unknown>;
    lc.employee_key = lc.employee_id;
    delete lc.employee_id;
    await publish("2026-10-v9d", { catalog: renamedKeyLeavers });
    // Keep the physical Parquet schema aligned with V2's renamed entity key column.
    const v9dParquet = join(dir, "data", "versions", "2026-10-v9d", "leavers.parquet").replaceAll(
      "'",
      "''",
    );
    const v9dDuck = await DuckDBInstance.create(":memory:");
    try {
      const conn = await v9dDuck.connect();
      try {
        await conn.run(
          `COPY (SELECT * EXCLUDE (employee_id), employee_id AS employee_key FROM read_parquet('${v9dParquet}')) TO '${v9dParquet}' (FORMAT parquet)`,
        );
      } finally {
        conn.closeSync();
      }
    } finally {
      v9dDuck.closeSync();
    }
    await seal(join(dir, "data", "versions", "2026-10-v9d"));
    await rejectsWith(
      service.cards.getCrystalPayload(analystA, leaverRun.run_id),
      403,
      "FORBIDDEN",
    );
    for (const extra of [{}, { logic_override: "latest" }]) {
      const replay = await service.queries.runArtifactCard(analystA, {
        artifact_id: leaverArt.id,
        ...extra,
      });
      assert.ok(codes(replay).includes("ACCESS_UNAUTHORIZED"));
    }

    // attach_survival implicit entity key and UNION DISTINCT restricted columns are hidden from discovery & blocked.
    await publish("2026-10-v10");
    await writeFile(catPath, JSON.stringify(CATALOG));
    const distinctUnit = {
      id: "distinct_staff_count",
      version: "1",
      title: "绩效去重在职人数",
      space: "certified",
      status: "certified",
      steps: [
        { id: "a0", op: "scan", source: "staff", time: "at(clock)" },
        { id: "a", op: "select", from: "a0", cols: ["employee_id", "perf_rating"] },
        { id: "b0", op: "scan", source: "staff", time: "at(clock)" },
        { id: "b", op: "select", from: "b0", cols: ["employee_id", "perf_rating"] },
        { id: "u", op: "union", inputs: ["a", "b"], mode: "distinct" },
        {
          id: "m",
          op: "aggregate",
          from: "u",
          by: ["perf_rating"],
          measures: { n: { op: "count", title: "人数" } },
        },
      ],
    };
    const survivalUnit = {
      id: "active_survival_count",
      version: "1",
      title: "在职存续人数",
      space: "certified",
      status: "certified",
      steps: [
        { id: "s", op: "scan", source: "staff", time: "at(clock)" },
        {
          id: "j",
          op: "attach_survival",
          from: "s",
          source: "survival",
          time: "at(clock)",
          entity_col: "employee_id",
          right_prefix: "r_",
        },
        {
          id: "m",
          op: "aggregate",
          from: "j",
          by: [],
          measures: { n: { op: "count", where: "r_is_active = true", title: "存续人数" } },
        },
      ],
    };
    await writeFile(
      join(dir, "package", "units", "distinct_staff_count.json"),
      JSON.stringify(distinctUnit),
    );
    await writeFile(
      join(dir, "package", "units", "active_survival_count.json"),
      JSON.stringify(survivalUnit),
    );
    await publish("2026-10-v10b", { catalog: CATALOG });
    const survQuery = { title: survivalUnit.title, steps: survivalUnit.steps };
    const survRunBefore = ok(await defineAndQuery(service, analystA, survQuery, "2026-10"));
    const survArt = await service.views.saveArtifact(analystA, {
      run_id: survRunBefore.run_id,
      logic_mode: "pinned",
      vintage_mode: "pinned",
    });
    // Without any employee-entity source in their pack, survival does not auto-attach and both
    // cached cards and pinned replays fail closed.
    upsertAccessPack(db, "plan_only_surv", {
      name: "plan_only_surv",
      sources: {
        hc_plan: { columns: ["plan_month", "org_name", "dept_path", "planned_headcount"] },
      },
    });
    const noEmployee = { ...analystA, packIds: ["plan_only_surv"] };
    await rejectsWith(
      service.cards.getCrystalPayload(noEmployee, survRunBefore.run_id),
      403,
      "FORBIDDEN",
    );
    assert.ok(
      codes(await defineAndQuery(service, noEmployee, survQuery, "2026-10")).includes(
        "ACCESS_UNAUTHORIZED",
      ),
    );
    for (const extra of [{}, { logic_override: "latest" }]) {
      const replay = await service.queries.runArtifactCard(noEmployee, {
        artifact_id: survArt.id,
        ...extra,
      });
      assert.ok(codes(replay).includes("ACCESS_UNAUTHORIZED"));
    }
    await publish("2026-10-v11b");
    const noEmployeeWs = (await service.catalog.discoverWorkspace(noEmployee)) as {
      sources: { id: string }[];
      certified_units: { id: string }[];
    };
    const analystWs = (await service.catalog.discoverWorkspace(analystA)) as {
      sources: { id: string }[];
      certified_units: { id: string }[];
    };
    const adminWs = (await service.catalog.discoverWorkspace(admin)) as {
      certified_units: { id: string }[];
    };
    assert.ok(!noEmployeeWs.sources.some((s) => s.id === "survival"));
    assert.ok(!noEmployeeWs.certified_units.some((u) => u.id === "active_survival_count"));
    assert.ok(!analystWs.certified_units.some((u) => u.id === "distinct_staff_count"));
    assert.ok(analystWs.certified_units.some((u) => u.id === "active_survival_count"));
    assert.ok(adminWs.certified_units.some((u) => u.id === "distinct_staff_count"));
    assert.ok(adminWs.certified_units.some((u) => u.id === "active_survival_count"));

    // 8. Deleting default_predicate column or dept_path declaration fails closed on historical replays,
    //    and revoking staff safe_slice_dimensions (omit / [] / replace) drops sub-k group labels across all surfaces.
    await writeFile(catPath, JSON.stringify(CATALOG));
    await publish("2026-10-v12", { catalog: CATALOG });
    const d11Hc = ok(await certified(service, detailD11));
    const d11Art = await service.views.saveArtifact(detailD11, {
      run_id: d11Hc.run_id,
      logic_mode: "pinned",
      vintage_mode: "pinned",
    });
    for (const [tag, mutate] of [
      [
        "del_pred",
        (c: typeof CATALOG) => {
          delete (c.sources.staff as { default_predicate?: unknown }).default_predicate;
          delete (c.sources.staff.columns as Record<string, unknown>).employee_type;
        },
      ],
      [
        "del_path",
        (c: typeof CATALOG) => {
          delete (c.sources.staff.org_scope as { dept_path_column?: unknown }).dept_path_column;
          delete (c.sources.staff.columns as Record<string, unknown>).dept_path;
        },
      ],
    ] as const) {
      const next = structuredClone(CATALOG);
      mutate(next);
      await publish(`2026-10-${tag}`, { catalog: next });
      await rejectsWith(service.cards.getCrystalPayload(detailD11, d11Hc.run_id), 403, "FORBIDDEN");
      for (const extra of [{}, { logic_override: "latest" }]) {
        const replay = await service.queries.runArtifactCard(detailD11, {
          artifact_id: d11Art.id,
          ...extra,
        });
        assert.ok(codes(replay).includes("ACCESS_UNAUTHORIZED"));
      }
    }

    const levelCounts = {
      title: "职级人数",
      steps: [
        { id: "s", op: "scan", source: "staff", time: "at(clock)" },
        {
          id: "m",
          op: "aggregate",
          from: "s",
          by: ["job_level"],
          measures: { n: { op: "count" } },
        },
      ],
    };
    const publicLevel = structuredClone(CATALOG);
    (publicLevel.sources.staff as { safe_slice_dimensions?: string[] }).safe_slice_dimensions = [
      "job_level",
    ];
    await publish("2026-10-slice-v1", { catalog: publicLevel });
    const sliceRun = ok(await defineAndQuery(service, detailD11, levelCounts, "2026-10"));
    assert.equal(sliceRun.rows.length, 2);
    const sliceArt = await service.views.saveArtifact(detailD11, {
      run_id: sliceRun.run_id,
      logic_mode: "pinned",
      vintage_mode: "pinned",
    });
    for (const [tag, slices] of [
      ["omit", undefined],
      ["empty", []],
      ["replace", ["department_id"]],
    ] as [string, string[] | undefined][]) {
      const revoked = structuredClone(CATALOG);
      if (slices !== undefined)
        (revoked.sources.staff as { safe_slice_dimensions?: string[] }).safe_slice_dimensions =
          slices;
      else
        delete (revoked.sources.staff as { safe_slice_dimensions?: string[] })
          .safe_slice_dimensions;
      await publish(`2026-10-slice-${tag}`, { catalog: revoked });
      assert.deepEqual(
        ok(await defineAndQuery(service, detailD11, levelCounts, "2026-10")).rows,
        [],
      );
      await rejectsWith(
        service.cards.getCrystalPayload(detailD11, sliceRun.run_id),
        403,
        "FORBIDDEN",
      );
      for (const extra of [{}, { logic_override: "latest" }]) {
        const replay = ok(
          await service.queries.runArtifactCard(detailD11, {
            artifact_id: sliceArt.id,
            ...extra,
          }),
        );
        assert.deepEqual(replay.rows, []);
      }
    }

    // 9. Removing org_scope.dept_id_column in V2 drops department_id from public group keys across
    //    new queries, cached cards, pinned replays and latest replays, unless explicitly preserved in safe_slice_dimensions.
    const deptCounts = {
      title: "部门人数",
      steps: [
        { id: "s", op: "scan", source: "staff", time: "at(clock)" },
        {
          id: "m",
          op: "aggregate",
          from: "s",
          by: ["department_id"],
          measures: { n: { op: "count" } },
        },
      ],
    };
    const deptPublicV1 = structuredClone(CATALOG);
    (deptPublicV1.sources.staff as { safe_slice_dimensions?: string[] }).safe_slice_dimensions = [
      "department_id",
    ];
    await publish("2026-10-dept-v1", { catalog: deptPublicV1 });
    const deptRun = ok(await defineAndQuery(service, viewerB, deptCounts, "2026-10"));
    assert.deepEqual(
      deptRun.rows.map((r) => [r.department_id?.value, r.n?.value, Boolean(r.n?.suppressed)]),
      [
        ["D20", 3, false],
        ["D21", null, true],
      ],
    );
    const deptArt = await service.views.saveArtifact(viewerB, {
      run_id: deptRun.run_id,
      logic_mode: "pinned",
      vintage_mode: "pinned",
    });
    for (const [tag, slices] of [
      ["omit", undefined],
      ["empty", []],
      ["replace", ["org_name"]],
    ] as [string, string[] | undefined][]) {
      const revoked = structuredClone(CATALOG);
      delete (revoked.sources.staff.org_scope as { dept_id_column?: string }).dept_id_column;
      if (slices !== undefined)
        (revoked.sources.staff as { safe_slice_dimensions?: string[] }).safe_slice_dimensions =
          slices;
      else
        delete (revoked.sources.staff as { safe_slice_dimensions?: string[] })
          .safe_slice_dimensions;
      await publish(`2026-10-dept-${tag}`, { catalog: revoked });
      assert.deepEqual(
        plain(ok(await defineAndQuery(service, viewerB, deptCounts, "2026-10")).rows),
        [{ department_id: "D20", n: 3 }],
      );
      await rejectsWith(service.cards.getCrystalPayload(viewerB, deptRun.run_id), 403, "FORBIDDEN");
      for (const extra of [{}, { logic_override: "latest" }]) {
        const replay = ok(
          await service.queries.runArtifactCard(viewerB, {
            artifact_id: deptArt.id,
            ...extra,
          }),
        );
        assert.deepEqual(plain(replay.rows), [{ department_id: "D20", n: 3 }]);
      }
    }
    // Positive control: removing dept_id_column while explicitly keeping department_id in safe_slice_dimensions preserves public-key visibility.
    const keptViaSlice = structuredClone(CATALOG);
    delete (keptViaSlice.sources.staff.org_scope as { dept_id_column?: string }).dept_id_column;
    (keptViaSlice.sources.staff as { safe_slice_dimensions?: string[] }).safe_slice_dimensions = [
      "department_id",
    ];
    await publish("2026-10-dept-kept", { catalog: keptViaSlice });
    assert.equal(ok(await defineAndQuery(service, viewerB, deptCounts, "2026-10")).rows.length, 2);
    const keptCard = await service.cards.getCrystalPayload(viewerB, deptRun.run_id);
    assert.equal(keptCard.rows.length, 2);
    const keptReplay = ok(
      await service.queries.runArtifactCard(viewerB, {
        artifact_id: deptArt.id,
      }),
    );
    assert.equal(keptReplay.rows.length, 2);
  }));

// One admissibility boundary across discovery, execution, cards and replays.
const compose = (steps: unknown[]) => ({ title: "probe", steps });
const staffScan = { id: "s", op: "scan", source: "staff", time: "at(clock)" };
const countBy = (from: string, by: string[] = []) => ({
  id: "m",
  op: "aggregate",
  from,
  by,
  measures: { n: { op: "count", title: "人数" } },
});
const savePinned = async (service: KernelService, p: Principal, runId: string) =>
  (
    await service.views.saveArtifact(p, {
      run_id: runId,
      logic_mode: "pinned",
      vintage_mode: "pinned",
    })
  ).id;
const replayArtifact = async (
  service: KernelService,
  p: Principal,
  artifactId: string,
  extra: Record<string, unknown> = {},
) =>
  await service.queries.runArtifactCard(p, {
    artifact_id: artifactId,
    ...extra,
  });

test("A dept-scoped entity left join never drills into the right side's cropped org", () =>
  withKernel(async ({ service }) => {
    const joined = [
      staffScan,
      { ...staffScan, id: "r" },
      {
        id: "j",
        op: "left_join",
        left: "s",
        right: "r",
        on: ["employee_id"],
        right_prefix: "r_",
        org_attribution: "left",
      },
    ];
    const direct = await defineAndQuery(
      service,
      detailD11,
      compose([...joined, countBy("j", ["r_org_name"])]),
      "2026-10",
    );
    assert.deepEqual([...new Set(codes(direct))], ["ORG_ATTRIBUTION_AMBIGUOUS"]);
    const run = ok(
      await defineAndQuery(
        service,
        detailD11,
        compose([...joined, countBy("j", ["department_id"])]),
        "2026-10",
      ),
    );
    const page = await service.drilldown.inspectRecords(detailD11, {
      kind: "people",
      run_id: run.run_id,
      measure: "n",
      row: 0,
    });
    assert.ok(page.rows.length > 0);
    const keys = page.columns.map((c) => c.key);
    assert.ok(keys.includes("org_name") && keys.includes("r_employee_type"), keys.join(","));
    assert.ok(!keys.includes("r_org_name"), keys.join(","));
    assert.ok(page.rows.every((r) => !Object.hasOwn(r, "r_org_name")));
  }));

for (const mode of ["in-place", "cross-version"] as const)
  test(`${mode}: a personal reference_key and a score promoted to a slice reject fresh queries, cached cards and pinned replays`, () =>
    withKernel(async ({ service, publish, dir }) => {
      if (mode === "cross-version") await publish("2026-12-p05-v1", { catalog: CATALOG });
      const byLevel = compose([staffScan, countBy("s", ["job_level"])]);
      const scoreAvg = compose([
        {
          id: "s",
          op: "survey_summarize",
          source: "pulse",
          time: "all_history",
          by: [],
          measures: { x: { op: "avg", column: "score" } },
        },
      ]);
      const cases = [
        [byLevel, "IDENTITY_LEAK_FORBIDDEN"],
        [scoreAvg, "STRICT_ANONYMOUS_FILTER_FORBIDDEN"],
      ] as const;
      const runs = [];
      for (const [query] of cases) {
        const run = ok(await defineAndQuery(service, analystA, query, "2026-10"));
        runs.push({ run, artifact: await savePinned(service, analystA, run.run_id) });
      }
      const reclassified = structuredClone(CATALOG);
      (reclassified.sources.staff.columns.job_level as { identity?: unknown }).identity = {
        entity: "employee",
        class: "reference_key",
        person_entity: true,
      };
      reclassified.sources.pulse.safe_slice_dimensions.push("score");
      if (mode === "cross-version") await publish("2026-12-p05-v2", { catalog: reclassified });
      else await writeFile(join(dir, "package", "catalog.json"), JSON.stringify(reclassified));
      for (const [i, [query, code]] of cases.entries()) {
        const { run, artifact } = runs[i]!;
        assert.ok(
          codes(await defineAndQuery(service, analystA, query, "2026-10")).includes(code),
          code,
        );
        await rejectsWith(service.cards.getCrystalPayload(analystA, run.run_id), 403, "FORBIDDEN");
        assert.ok(codes(await replayArtifact(service, analystA, artifact)).includes(code));
        assert.ok(
          codes(
            await replayArtifact(service, analystA, artifact, { logic_override: "latest" }),
          ).includes(code),
        );
      }
    }));

test("A default_predicate reading PII fails closed at package load and never executes or persists", () =>
  withKernel(async ({ service, publish, db, dir }) => {
    const leaky = structuredClone(CATALOG);
    leaky.sources.staff.default_predicate = {
      kind: "binary",
      op: "neq",
      left: { kind: "col", name: "employee_name" },
      right: { kind: "lit", value: "Person 01" },
    };
    const piiRefused = (error: unknown) =>
      error instanceof KernelError && error.diagnostics.some((d) => d.code === "PII_UNAUTHORIZED");
    // In place: loading the mutated package fails closed before cards or replays can execute.
    const before = ok(await certified(service, analystA));
    const artifact = await savePinned(service, analystA, before.run_id);
    await writeFile(join(dir, "package", "catalog.json"), JSON.stringify(leaky));
    await assert.rejects(service.cards.getCrystalPayload(analystA, before.run_id), piiRefused);
    for (const extra of [{}, { logic_override: "latest" }])
      await assert.rejects(replayArtifact(service, analystA, artifact, extra), piiRefused);
    // A published vintage: no viewer (admin included) executes or discovers it.
    await publish("2026-12-p06", { catalog: leaky });
    for (const p of [analystA, admin]) {
      await assert.rejects(certified(service, p), piiRefused);
      await assert.rejects(service.catalog.discoverWorkspace(p, {}), piiRefused);
    }
    assert.ok(!persistedText(db).includes("Person 01"));
  }));

test("Pinned replays keep their vintage's frozen default_predicate under today's column security", () =>
  withKernel(async ({ service, publish, dir }) => {
    await publish("2026-12-p1-v1", { catalog: CATALOG });
    const v1 = ok(await certified(service, analystA));
    assert.deepEqual(plain(v1.rows), [{ org_name: "Org A", headcount: 6 }]);
    const artifact = await savePinned(service, analystA, v1.run_id);
    const frozen = [{ org_name: "Org A", headcount: 6 }];
    const predicate = (column: string, value: string) => ({
      kind: "binary",
      op: "eq",
      left: { kind: "col", name: column },
      right: { kind: "lit", value },
    });
    const variants: Record<string, (staff: (typeof CATALOG)["sources"]["staff"]) => void> = {
      intern: (staff) => {
        staff.default_predicate = predicate("employee_type", "intern");
      },
      pii: (staff) => {
        // V2 marks employee_type PII and drops it from V2's own default_predicate so V2 itself
        // remains a valid package; V1's frozen predicate still reads employee_type and fails closed.
        delete (staff as { default_predicate?: unknown }).default_predicate;
        (staff.columns.employee_type as { pii?: boolean }).pii = true;
      },
      k8: (staff) => {
        staff.k_anonymity = 8;
      },
    };
    for (const [name, edit] of Object.entries(variants)) {
      const current = structuredClone(CATALOG);
      edit(current.sources.staff);
      await publish(`2026-12-p1-${name}`, { catalog: current });
      const fresh = await certified(service, analystA);
      const card = () => service.cards.getCrystalPayload(analystA, v1.run_id);
      const replay = await replayArtifact(service, analystA, artifact);
      if (name === "intern") {
        // V2 rewrote its own business predicate: V1 stays reproducible, V2 obeys its own rule.
        assert.notDeepEqual(plain(ok(fresh).rows), frozen);
        assert.deepEqual(plain((await card()).rows), frozen);
        assert.deepEqual(plain(ok(replay).rows), frozen);
      } else if (name === "k8") {
        await rejectsWith(card(), 403, "FORBIDDEN");
        assert.equal(ok(replay).rows[0]?.headcount?.suppressed, true);
      } else {
        // V1's frozen predicate still reads employee_type, which V2 now marks as PII.
        assert.equal(fresh.ok, true);
        await rejectsWith(card(), 403, "FORBIDDEN");
        assert.ok(codes(replay).includes("PII_UNAUTHORIZED"), name);
      }
    }
    // In place, the active vintage itself changed its predicate: the cached card is refused and
    // pinned replay detects logic drift.
    await publish("2026-12-p1-live");
    const live = ok(await certified(service, analystA));
    const liveArtifact = await savePinned(service, analystA, live.run_id);
    const mutated = structuredClone(CATALOG);
    mutated.sources.staff.default_predicate = predicate("employee_type", "intern");
    await writeFile(join(dir, "package", "catalog.json"), JSON.stringify(mutated));
    await rejectsWith(service.cards.getCrystalPayload(analystA, live.run_id), 403, "FORBIDDEN");
    await rejectsWith(replayArtifact(service, analystA, liveArtifact), 409, "CONFLICT");
  }));

test("Discovery lists only certified units that pass the aggregated admissibility boundary", () =>
  withKernel(async ({ service, dir }) => {
    const unit = (id: string, steps: unknown[]) => ({
      id,
      version: "1",
      status: "certified",
      space: "certified",
      title: id,
      steps,
    });
    const leavers = { id: "s", op: "scan", source: "leavers", time: "all_history" };
    const units = {
      leaver_types: unit("leaver_types", [leavers, countBy("s", ["leave_type"])]),
      leaver_rows: unit("leaver_rows", [
        leavers,
        { id: "out", op: "select", from: "s", cols: ["leave_type"] },
      ]),
    };
    for (const [id, u] of Object.entries(units))
      await writeFile(join(dir, "package", "units", `${id}.json`), JSON.stringify(u));
    const workspace = await service.catalog.discoverWorkspace(analystA, {});
    const listed = new Set(workspace.certified_units.map((u) => u.id));
    assert.ok(listed.has("leaver_types") && listed.has("headcount_by_org"), [...listed].join(","));
    assert.ok(!listed.has("leaver_rows"));

    const rows = await service.queries.runAlgebraicQuery(analystA, {
      metrics: ["leaver_rows"],
      clock: "2026-10",
    });
    assert.ok(!rows.ok);
  }));

// The physical catalog and the live governance policy are orthogonal inputs.
type DiscoveredSource = {
  id: string;
  k_anonymity?: number;
  columns: { name: string }[];
};

test("A standalone policy.json governs discovery, execution, cards, replays and the cache key", () =>
  withKernel(async ({ service, publish, dir }) => {
    const byLevel = compose([staffScan, countBy("s", ["job_level"])]);
    await publish("2026-10-pol-v1", { catalog: CATALOG });
    const run = ok(await defineAndQuery(service, admin, byLevel, "2026-10"));
    assert.ok(run.rows.length > 0);
    const artifact = await savePinned(service, admin, run.run_id);

    // The standalone policy revokes `staff.job_level` and raises the staff k.
    const inline = extractPolicy(defineCatalog(CATALOG));
    const { job_level: _level, ...staffColumns } = inline.sources.staff!.columns;
    const tightened = {
      sources: {
        ...inline.sources,
        staff: { ...inline.sources.staff!, k_anonymity: 4, columns: staffColumns },
      },
    };
    await publish("2026-10-pol-v2", { catalog: CATALOG, policy: tightened });
    const discover = async () =>
      (await service.catalog.discoverWorkspace(admin, { include_instructions: true })) as {
        sources: DiscoveredSource[];
        instructions: string;
      };
    const ws = await discover();
    const staff = ws.sources.find((s) => s.id === "staff")!;
    assert.equal(staff.k_anonymity, 4);
    const listed = staff.columns.map((c) => c.name);
    assert.ok(listed.includes("department_id") && !listed.includes("job_level"));
    assert.ok(!ws.instructions.includes("`job_level`"));

    assert.ok(
      codes(await defineAndQuery(service, admin, byLevel, "2026-10")).includes("REFERENCE_UNKNOWN"),
    );
    await rejectsWith(service.cards.getCrystalPayload(admin, run.run_id), 403, "FORBIDDEN");
    for (const extra of [{}, { logic_override: "latest" }])
      assert.ok(
        codes(await replayArtifact(service, admin, artifact, extra)).includes("REFERENCE_UNKNOWN"),
      );

    // The policy file is hashed into the publication cache key: an in-place edit reloads it, and a
    // standalone policy only ever tightens the catalog's inline governance.
    const policyPath = join(dir, "data", "versions", "2026-10-pol-v2", "package", "policy.json");
    const looser = {
      sources: { ...inline.sources, staff: { ...inline.sources.staff!, k_anonymity: 0 } },
    };
    await writeFile(policyPath, JSON.stringify(looser));
    assert.ok(ok(await defineAndQuery(service, admin, byLevel, "2026-10")).rows.length > 0);
    assert.equal((await discover()).sources.find((s) => s.id === "staff")?.k_anonymity, 3);
    assert.equal(ok(await replayArtifact(service, admin, artifact)).rows.length, run.rows.length);

    await writeFile(policyPath, JSON.stringify({ sources: { staff: { role: "entity_state" } } }));
    await assert.rejects(
      service.catalog.discoverWorkspace(admin),
      (e: unknown) =>
        e instanceof KernelError && e.diagnostics.every((d) => d.code === "CATALOG_INVALID"),
    );

    // The runtime loader shares the package validator's governance check: a policy that omits a
    // catalog source or names an unknown one refuses to load instead of silently hiding data.
    const { pulse, ...withoutPulse } = inline.sources;
    await writeFile(policyPath, JSON.stringify({ sources: withoutPulse }));
    await assert.rejects(service.catalog.discoverWorkspace(admin), /pulse.*未声明该数据源/);
    await writeFile(policyPath, JSON.stringify({ sources: { ...withoutPulse, pulze: pulse } }));
    await assert.rejects(
      service.catalog.discoverWorkspace(admin),
      /pulse.*未声明该数据源.*pulze.*目录中不存在的数据源/,
    );
    await writeFile(policyPath, JSON.stringify(inline));
    assert.ok((await discover()).sources.some((s) => s.id === "pulse"));
  }));

test("Revoking an org_aggregate dept_id_column keeps its physical grain across replays", () =>
  withKernel(async ({ service, publish }) => {
    const plan = (deptScoped: boolean) => {
      const c = structuredClone(CATALOG);
      const hc = c.sources.hc_plan as {
        columns: Record<string, unknown>;
        org_scope: Record<string, unknown>;
      };
      hc.columns.department_id = { scalar: "string", title: "部门" };
      if (deptScoped) hc.org_scope.dept_id_column = "department_id";
      return c;
    };
    const planScan = { id: "s", op: "scan", source: "hc_plan", time: "at(clock)" };
    const planned = { t: { op: "sum", column: "planned_headcount" } };
    const query = (title: string, steps: unknown[]) => ({ title, steps });
    const byDept = query("部门编制", [
      planScan,
      { id: "m", op: "aggregate", from: "s", by: ["department_id"], measures: planned },
    ]);
    const selfJoin = (on: string[]) =>
      query("编制自关联", [
        planScan,
        { ...planScan, id: "r" },
        { id: "j", op: "inner_join", left: "s", right: "r", on, right_prefix: "r_" },
        { id: "m", op: "aggregate", from: "j", by: [], measures: planned },
      ]);
    const fullGrain = selfJoin([
      "org_name = org_name",
      "department_id = department_id",
      "dept_path = dept_path",
    ]);
    const deptRows = [
      { department_id: "D10", t: 8 },
      { department_id: "D20", t: 5 },
    ];

    await publish("2026-12-plan-v1", { catalog: plan(true) });
    const deptRun = ok(await defineAndQuery(service, localAdmin, byDept, "2026-12"));
    assert.deepEqual(plain(deptRun.rows), deptRows);
    const joinRun = ok(await defineAndQuery(service, localAdmin, fullGrain, "2026-12"));
    assert.deepEqual(plain(joinRun.rows), [{ t: 13 }]);
    const deptArt = await savePinned(service, localAdmin, deptRun.run_id);
    const joinArt = await savePinned(service, localAdmin, joinRun.run_id);

    // V2 drops `dept_id_column`, revoking `department_id` as a public org key. Pinned V1 replays
    // keep V1's physical grain (org, dept, dept path, month) and the source survives the meet.
    await publish("2026-12-plan-v2", { catalog: plan(false) });
    assert.deepEqual(plain(ok(await replayArtifact(service, localAdmin, deptArt)).rows), deptRows);
    assert.deepEqual(plain(ok(await replayArtifact(service, localAdmin, joinArt)).rows), [
      { t: 13 },
    ]);
    assert.equal(
      (await service.cards.getCrystalPayload(localAdmin, joinRun.run_id)).rows.length,
      1,
    );
    // The org key alone never proves uniqueness of the plan's org grain.
    const coarse = await defineAndQuery(
      service,
      localAdmin,
      selfJoin(["org_name = org_name"]),
      "2026-12",
    );
    assert.deepEqual([...new Set(codes(coarse))], ["ADDITIVITY_VIOLATION"]);
    assert.deepEqual(
      plain(ok(await defineAndQuery(service, localAdmin, fullGrain, "2026-12")).rows),
      [{ t: 13 }],
    );
  }));

test("Package load verifies and stamps Parquet storage types and rejects mismatches", () =>
  withKernel(async ({ service, publish, dir }) => {
    const metrics = (columns: Record<string, unknown>) => ({
      sources: {
        ...CATALOG.sources,
        metrics: {
          id: "metrics",
          title: "组织指标",
          role: "org_aggregate",
          table_ref: "metrics.parquet",
          privacy_tier: "governed_business",
          time_column: "month",
          time_grain: "month",
          org_scope: { org_column: "org_name", context_label: "指标组织" },
          columns: {
            month: { scalar: "date", title: "月份" },
            org_name: { scalar: "string", title: "组织" },
            total: { scalar: "number", title: "总量", quantity: "stock" },
            ratio: { scalar: "number", title: "比率", quantity: "rate" },
            ...columns,
          },
        },
      },
    });
    const instance = await DuckDBInstance.create(":memory:");
    try {
      const publishMetrics = async (vintage: string, columns: Record<string, unknown> = {}) => {
        const versionDir = join(dir, "data", "versions", vintage);
        await mkdir(versionDir, { recursive: true });
        const conn = await instance.connect();
        try {
          await conn.run(
            `COPY (SELECT DATE '2026-12-01' AS month, 'Org A' AS org_name, CAST(42 AS BIGINT) AS total, CAST(0.5 AS DOUBLE) AS ratio) TO '${join(versionDir, "metrics.parquet").replaceAll("'", "''")}' (FORMAT parquet)`,
          );
        } finally {
          conn.closeSync();
        }
        await publish(vintage, { catalog: metrics(columns), watermarks: { metrics: "2026-12" } });
      };
      const load = () => loadKernelPackage(instance, join(dir, "package"), join(dir, "data"));
      const physical = (pkg: Awaited<ReturnType<typeof load>>, id: string) =>
        Object.fromEntries(
          Object.entries(pkg.catalog.sources[id]!.columns).map(([n, c]) => [n, c.physical_type]),
        );

      await publishMetrics("2026-12-phys-v1");
      const pkg = await load();
      assert.deepEqual(physical(pkg, "metrics"), {
        month: "date",
        org_name: "utf8",
        total: "int64",
        ratio: "float64",
      });
      assert.deepEqual(physical(pkg, "hc_plan"), {
        plan_month: "date",
        org_name: "utf8",
        dept_path: "utf8",
        planned_headcount: "int32",
      });
      assert.equal(physical(pkg, "survival").is_active, "boolean");
      const total = ok(
        await defineAndQuery(
          service,
          localAdmin,
          {
            title: "总量",
            steps: [
              { id: "s", op: "scan", source: "metrics", time: "at(clock)" },
              {
                id: "m",
                op: "aggregate",
                from: "s",
                by: [],
                measures: { t: { op: "sum", column: "total" } },
              },
            ],
          },
          "2026-12",
        ),
      );
      assert.deepEqual(plain(total.rows), [{ t: 42 }]);

      for (const [vintage, column] of [
        ["2026-12-phys-scalar", { total: { scalar: "string", title: "总量" } }],
        [
          "2026-12-phys-width",
          { total: { scalar: "number", title: "总量", physical_type: "int32" } },
        ],
        [
          "2026-12-phys-exact",
          { ratio: { scalar: "number", title: "比率", physical_type: "decimal" } },
        ],
      ] as const) {
        await publishMetrics(vintage, column);
        const invalid = (e: unknown) =>
          e instanceof KernelError &&
          e.diagnostics.length === 1 &&
          e.diagnostics[0]!.code === "CATALOG_INVALID";
        await assert.rejects(load(), invalid, vintage);
        await assert.rejects(service.catalog.discoverWorkspace(admin), invalid, vintage);
      }

      // Standalone policy role violations fail load, and escaping/dangling/duplicate
      // policy files never silently fall back to the inline catalog policy.
      const badSurvivalPolicy = structuredClone(policy);
      badSurvivalPolicy.sources.survival!.k_anonymity = 5;
      await publish("2026-12-bad-survival-policy", { catalog: CATALOG, policy: badSurvivalPolicy });
      await assert.rejects(
        load(),
        (e: unknown) =>
          e instanceof KernelError && e.diagnostics.some((d) => d.code === "CATALOG_INVALID"),
      );

      // Standalone policy cannot promote a plain column into a second `entity_key`.
      const promotedKeyPolicy = structuredClone(policy);
      promotedKeyPolicy.sources.staff!.columns.job_level = {
        pii: false,
        personal_identity: { entity: "employee", class: "entity_key", person_entity: true },
      };
      await publish("2026-12-promoted-key-policy", { catalog: CATALOG, policy: promotedKeyPolicy });
      await assert.rejects(
        load(),
        (e: unknown) =>
          e instanceof KernelError && e.diagnostics.some((d) => d.code === "CATALOG_INVALID"),
      );

      await publish("2026-12-escaped-policy", { catalog: CATALOG });
      const pkgDir = join(dir, "data", "versions", "2026-12-escaped-policy", "package");
      const outside = join(dir, "outside-policy.json");
      await writeFile(outside, JSON.stringify(policy));
      await symlink(outside, join(pkgDir, "policy.json"));
      await assert.rejects(load(), /Path outside root/);
      await rm(join(pkgDir, "policy.json"));
      // A dangling/broken `policy.json` symlink fails closed on both load and cache key.
      await symlink(join(pkgDir, "missing-target.json"), join(pkgDir, "policy.json"));
      await assert.rejects(load(), { code: "ENOENT" });
      await assert.rejects(
        publicationCacheKey(
          join(dir, "package"),
          join(dir, "data", "versions", "2026-12-escaped-policy"),
        ),
        { code: "ENOENT" },
      );
      await rm(join(pkgDir, "policy.json"));
      await writeFile(join(pkgDir, "policy.json"), JSON.stringify(policy));
      await writeFile(join(pkgDir, "policy.yml"), JSON.stringify(policy));
      await assert.rejects(
        load(),
        (e: unknown) =>
          e instanceof KernelError && e.diagnostics.some((d) => d.code === "CATALOG_INVALID"),
      );
    } finally {
      instance.closeSync();
    }
  }));

test("publication cache follows official views and pinned filtered views detect same-version metric drift", () =>
  withKernel(async ({ dir, service }) => {
    const root = join(dir, "package");
    await mkdir(join(root, "views"));
    const view = {
      id: "by_org",
      space: "official",
      title: "人数",
      metrics: [{ unit_id: "headcount_by_org" }],
      filters: [{ column: "org_name", op: "eq", value: "Org A" }],
    };
    const write = async (title: string) =>
      writeFile(join(root, "views", "preset.json"), JSON.stringify({ ...view, title }));
    await write("人数");
    assert.equal((await service.catalog.listOfficialViews(admin))[0]?.title, "人数");
    await write("月末人数");
    assert.equal((await service.catalog.listOfficialViews(admin))[0]?.title, "月末人数");
    const run = ok(
      await service.queries.runAlgebraicQuery(admin, { from: view.id, clock: "2026-10" }),
    );
    const saved = await service.views.saveArtifact(admin, { run_id: run.run_id });
    await writeFile(
      join(root, "units", "headcount_by_org.json"),
      JSON.stringify({
        ...HEADCOUNT_UNIT,
        steps: [
          HEADCOUNT_UNIT.steps[0],
          { ...HEADCOUNT_UNIT.steps[1], measures: { headcount: { op: "count", title: "人数" } } },
        ],
      }),
    );
    const drift = (await service.views.getArtifact(admin, saved.id)).drift;
    assert.ok(
      "logic" in drift && drift.logic.status === "current" && drift.closure?.status === "drifted",
    );
    await rejectsWith(
      service.queries.runArtifactCard(admin, { artifact_id: saved.id }),
      409,
      "CONFLICT",
    );
    await rejectsWith(service.cards.getCrystalPayload(admin, run.run_id), 403, "FORBIDDEN");
  }));

test("a package that cannot be served is refused with the reasons of everything wrong in it", () =>
  withKernel(async ({ dir }) => {
    const root = join(dir, "package");
    await mkdir(join(root, "views"), { recursive: true });
    const write = (path: string, document: object) =>
      writeFile(join(root, path), JSON.stringify(document));
    const calling = (id: string, unit_id: string) => ({
      ...HEADCOUNT_UNIT,
      id,
      steps: [{ id: "ref", op: "call", unit_id, version: "1" }],
      output: "ref",
    });
    await write("units/draft.json", { ...HEADCOUNT_UNIT, id: "draft", status: "draft" });
    await write("units/no_source.json", {
      ...HEADCOUNT_UNIT,
      id: "no_source",
      steps: [{ ...HEADCOUNT_UNIT.steps[0], source: "missing" }, HEADCOUNT_UNIT.steps[1]],
    });
    await write("units/no_column.json", {
      ...HEADCOUNT_UNIT,
      id: "no_column",
      steps: [HEADCOUNT_UNIT.steps[0], { ...HEADCOUNT_UNIT.steps[1], by: ["missing"] }],
    });
    await writeFile(join(root, "units/unclosed.yml"), "id: unclosed\nsteps: [\n");
    await writeFile(join(root, "units/unquoted.json"), "{ id: unquoted }");
    await writeFile(join(root, "views/unclosed.yml"), "id: [unclosed\n");
    // Nothing is wrong with this one but what it calls.
    await write("units/caller.json", calling("caller", "no_column"));
    await write("units/fine.json", calling("fine", HEADCOUNT_UNIT.id));
    await write("views/broken.json", {
      id: "broken",
      title: "视图",
      space: "official",
      metrics: [{ unit_id: "missing" }],
    });
    const instance = await DuckDBInstance.create(":memory:");
    try {
      await assert.rejects(loadKernelPackage(instance, root, join(dir, "data")), (error) => {
        assert.ok(error instanceof KernelError, String(error));
        const about = error.diagnostics.map((d) => d.message.split("：")[0]);
        assert.deepEqual(
          new Set(about),
          new Set([
            "draft.json",
            "unclosed.yml",
            "unquoted.json",
            "指标「no_source」",
            "指标「no_column」",
            "指标「caller」",
            "视图「broken」",
          ]),
        );
        const unread = error.diagnostics.filter((d) => d.code === "SYNTAX_ERROR");
        assert.deepEqual(
          unread.map((d) => d.message.split("：").slice(0, 2)),
          ["unclosed.yml", "unquoted.json", "unclosed.yml"].map((name) => [name, "文档解析失败"]),
        );
        return true;
      });
    } finally {
      instance.closeSync();
    }
  }));

test("reopened cells keep the recorded department after a grant expands and discard legacy dimensions", () =>
  withKernel(async ({ service, db, publish, dir }) => {
    const run = ok(await certified(service, detailD11));
    const address = { kind: "people", run_id: run.run_id, measure: "headcount", row: 0 };
    const expanded: Principal = { ...detailD11, orgScope: { kind: "all" } };
    db.prepare(
      "UPDATE kernel_run SET values_json=json_set(values_json,'$.drillable_dimensions',json_array('obsolete')) WHERE id=?",
    ).run(run.run_id);
    const opened = await service.cards.open(expanded, run.run_id);
    assert.ok(!("drillable_dimensions" in opened.run.values));
    assert.equal(
      opened.run.values.columns.some((column) => column.drilldown),
      false,
    );
    assert.ok(hasDrilldown(opened.payload));
    const doc = await service.queries.metricRecipe(expanded, {
      run_id: run.run_id,
      measure: "headcount",
    });
    assert.match(doc.sql.context!, /未包含组织范围/);
    assert.doesNotMatch(JSON.stringify(doc.sql), /D11|dept_ids|org_clauses/);
    const page = await service.drilldown.inspectRecords(expanded, address);
    assert.equal(page.total_records, run.rows[0]!.headcount!.value);
    assert.equal(page.total_records, 3);
    assert.ok(page.rows.every((r) => r.department_id === "D11"));
    await publish(VINTAGE_2);
    await rm(join(dir, "data", "versions", VINTAGE_1), { recursive: true });
    const fallback = await service.cards.open(expanded, run.run_id);
    assert.ok(fallback.stale);
    assert.equal(hasDrilldown(fallback.payload), false);
    await rejectsWith(
      service.drilldown.inspectRecords(expanded, address),
      409,
      "STALE_PUBLICATION",
    );
  }));

test("latest records stay at the shared watermark and padded full-join values cannot be opened", () =>
  withKernel(async ({ service, publish }) => {
    await publish(VINTAGE_2, { watermarks: { leavers: "2026-09-30" } });
    const metric = await service.metrics.defineMetric(admin, {
      title: "月末人数与离职",
      steps: [
        ...HEADCOUNT_UNIT.steps,
        {
          id: "events",
          op: "scan",
          source: "leavers",
          time: "during(start_of_month(clock), clock)",
        },
        {
          id: "ex",
          op: "aggregate",
          from: "events",
          by: ["org_name"],
          measures: { exits: { op: "count" } },
        },
        {
          id: "both",
          op: "full_join",
          left: "by_org",
          right: "ex",
          on: ["org_name"],
          org_attribution: "left",
        },
      ],
    });
    assert.ok(metric.ok, JSON.stringify(metric));
    const card = ok(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [metric.metric_id],
        clock: { kind: "latest" },
      }),
    );
    assert.deepEqual(card.meta.clock_points, ["2026-09-30"]);
    const address = {
      run_id: card.run_id,
      row: card.rows.findIndex((r) => r.org_name?.value === "Org A"),
    };
    const page = await service.drilldown.inspectRecords(admin, {
      kind: "people",
      ...address,
      measure: "headcount",
    });
    assert.equal(page.total_records, 7);
    assert.ok(page.rows.every((r) => r.snapshot_month === "2026-09-01"));
    await rejectsWith(
      service.drilldown.inspectRecords(admin, { kind: "records", ...address, measure: "exits" }),
      403,
      "FORBIDDEN",
    );
  }));

test("a visible measure ignores a suppressed sibling and multi-period distinct counts describe records", () =>
  withKernel(async ({ service }) => {
    const card = ok(
      await defineAndQuery(
        service,
        admin,
        {
          title: "跨月去重人数",
          steps: [
            { id: "s", op: "scan", source: "staff", time: "during(clock - 1 month, clock)" },
            {
              id: "a",
              op: "aggregate",
              from: "s",
              by: ["org_name"],
              measures: {
                people: { op: "count_distinct", column: "employee_id" },
                few: {
                  op: "count_distinct",
                  column: "employee_id",
                  where: "job_level = 'P6' AND department_id = 'D10'",
                },
              },
            },
          ],
        },
        "2026-10",
      ),
    );
    assert.ok(card.rows[0]?.few?.suppressed);
    const address = { run_id: card.run_id, row: 0 };
    const page = await service.drilldown.inspectRecords(admin, {
      kind: "records",
      ...address,
      measure: "people",
    });
    assert.equal(page.unique_entity, false);
    assert.equal(page.total_records, 13);
    assert.equal(card.rows[0]?.people?.value, 7);
    await rejectsWith(
      service.drilldown.inspectRecords(admin, { kind: "records", ...address, measure: "few" }),
      403,
      "FORBIDDEN",
    );
  }));

test("overall records bind the ungrouped entity join, including its dynamic join keys", () =>
  withKernel(async ({ service }) => {
    const card = ok(
      await defineAndQuery(
        service,
        admin,
        {
          title: "动态关联人数",
          steps: [
            HEADCOUNT_UNIT.steps[0],
            {
              id: "other",
              op: "select",
              from: "base",
              cols: ["employee_id", "department_id as org_name", "job_level"],
            },
            {
              id: "joined",
              op: "left_join",
              left: "base",
              right: "other",
              on: ["employee_id", "group_by"],
              right_prefix: "r_",
              org_attribution: "left",
            },
            {
              id: "totals",
              op: "aggregate",
              from: "joined",
              by: ["group_by"],
              measures: { people: { op: "count" } },
            },
          ],
        },
        "2026-10",
        ["org_name"],
      ),
    );
    const address = { run_id: card.run_id, measure: "people" };
    assert.ok(
      card.columns.find((c) => c.key === "people")?.drilldown?.overall,
      JSON.stringify(card.overall_row),
    );
    const group = await service.drilldown.inspectRecords(admin, {
      kind: "people",
      ...address,
      row: 0,
    });
    assert.ok(group.rows.every((r) => r.r_job_level === null));
    const page = await service.drilldown.inspectRecords(admin, {
      kind: "people",
      ...address,
      row: "overall",
    });
    assert.equal(page.total_records, card.overall_row?.people?.value);
    assert.ok(page.rows.every((r) => r.r_job_level === r.job_level));
    assert.deepEqual(page.coordinates, []);
  }));

test("a definition describes the proven grouping even when a projection drops its key or adds a constant", () =>
  withKernel(async ({ service }) => {
    const inspect = async (steps: object[]) => {
      const metric = await service.metrics.defineMetric(admin, { title: "口径测试", steps });
      assert.ok(metric.ok, JSON.stringify(metric));
      const doc = await service.metrics.inspectMetric(admin, metric.metric_id);
      return doc.sql.context;
    };
    assert.match(
      (await inspect([
        ...HEADCOUNT_UNIT.steps,
        { op: "select", id: "shown", from: "by_org", cols: ["headcount"] },
      ]))!,
      /按组织分组/,
    );
    const history = { ...HEADCOUNT_UNIT.steps[0], time: "all_history" };
    const total = { ...HEADCOUNT_UNIT.steps[1], by: [] };
    assert.equal(
      await inspect([
        history,
        total,
        {
          op: "derive",
          id: "shown",
          from: "by_org",
          cols: { label: { expr: "'全部'", title: "标签" } },
        },
      ]),
      "整体",
    );
    assert.equal(await inspect([history, total]), "整体");
  }));

test("a fallback card keeps its execution watermark after the original publication is removed", () =>
  withKernel(async ({ service, publish, dir }) => {
    await publish(VINTAGE_2, { watermarks: { staff: "2026-12" } });
    const card = ok(
      await defineAndQuery(
        service,
        admin,
        {
          title: "有存续观察期的人数",
          steps: [
            { op: "scan", id: "base", source: "staff", time: "all_history" },
            {
              op: "attach_survival",
              id: "matched",
              from: "base",
              source: "survival",
              time: "all_history",
              entity_col: "employee_id",
              extra_on: ["snapshot_month = status_month"],
              horizon_guard: {
                anchor_col: "snapshot_month",
                window: "1 month",
                policy: "exclude_immature",
              },
            },
            {
              op: "aggregate",
              id: "summary",
              from: "matched",
              by: [],
              measures: { people: { op: "count_distinct", column: "employee_id", title: "人数" } },
            },
          ],
        },
        "2026-12",
      ),
    );
    const open = async () =>
      (await service.queries.metricRecipe(admin, { run_id: card.run_id, measure: "people" })).sql;
    const before = await open();
    assert.match(before.context!, /观察时点 2026-12/);
    assert.match(JSON.stringify(before.blocks), /LEAST\(DATE '2026-12-31', DATE '2026-11-30'\)/);
    await publish("20261228T000000Z", { watermarks: { staff: "2026-12", survival: "2026-12" } });
    await rm(join(dir, "data", "versions", VINTAGE_2), { recursive: true });
    const fallback = await service.cards.open(admin, card.run_id);
    assert.ok(fallback.stale);
    assert.equal(fallback.ctx.pkg.manifest.watermarks.survival, "2026-12");
    assert.deepEqual(await open(), before);
  }));

test("逐人授权仅来自本包，重开同一卡片时按目标指标和当前授权呈现名单", () =>
  withKernel(async ({ service, db }) => {
    const user: Principal = {
      ...admin,
      userId: "records_reader",
      role: "user",
      packIds: ["aggregate_perf", "roster"],
    };
    upsertAccessPack(db, "aggregate_perf", {
      name: "仅统计绩效",
      sources: { staff: { columns: ["perf_rating"] } },
    });
    const roster = (authorized: boolean) =>
      upsertAccessPack(db, "roster", {
        name: "花名册",
        sources: {
          staff: authorized
            ? {
                columns: ["job_level", "perf_rating"],
                record_columns: ["job_level", "perf_rating"],
                drilldown_pii_columns: ["employee_name"],
              }
            : { columns: ["job_level"], drilldown: true, drilldown_pii_columns: ["employee_name"] },
        },
      });
    roster(false);
    const result = ok(
      await defineAndQuery(
        service,
        user,
        {
          title: "人数与高绩效",
          steps: [
            { id: "staff", op: "scan", source: "staff", time: "at(clock)" },
            {
              id: "totals",
              op: "aggregate",
              from: "staff",
              by: [],
              measures: {
                people: { op: "count_distinct", column: "employee_id", title: "在职人数" },
                high: {
                  op: "count_distinct",
                  column: "employee_id",
                  where: "perf_rating = 'A'",
                  title: "绩效 A 人数",
                },
              },
            },
          ],
        },
        "2026-10",
      ),
    );
    assert.equal(result.rows[0]?.high?.value, 3);
    const run_id = result.run_id;
    const baseUrl = "https://pa.example";
    const read = formatQueryForAgent(result, { baseUrl });
    assert.deepEqual(read.record_actions, [
      {
        measure: "people",
        kind: "people",
        url: consoleRunUrl(baseUrl, run_id, [{ measure: "people", row: 0, kind: "people" }]),
      },
      { measure: "high", unavailable: "permission" },
    ]);
    const inspect = (measure: string, kind = "people") =>
      service.drilldown.inspectRecords(user, { kind, run_id, measure, row: 0 });
    const rosterPage = await inspect("people");
    assert.deepEqual(
      rosterPage.columns.map((c) => c.key),
      ["employee_name", "job_level"],
    );
    assert.ok(
      rosterPage.rows.every(
        (r) => r.employee_name && !("employee_id" in r) && !("perf_rating" in r),
      ),
    );
    await rejectsWith(inspect("high"), 403, "PII_UNAUTHORIZED");
    const tool = createKernelToolSurface({ kernel: service })
      .modelToolsFor(user)
      .find((t) => t.name === "query")!;
    const requestList = (measure?: string) =>
      tool.execute(user, {
        from: run_id,
        present: { records: measure ? [measure] : true, kind: "people" },
      });
    const ambiguous = await requestList();
    assert.equal(ambiguous.ok, false);
    assert.match(ambiguous.error.message, /present\.records/);
    assert.equal(ambiguous.error.run_id, run_id);
    const denied = await requestList("high");
    assert.ok(denied.ok, JSON.stringify(denied));
    assert.notEqual((denied.structured.presentation as { mode: string }).mode, "records");
    assert.deepEqual(denied.structured.record_actions, [
      { measure: "people", kind: "people" },
      { measure: "high", unavailable: "permission" },
    ]);
    roster(true);
    const granted = await requestList("high");
    assert.ok(granted.ok, JSON.stringify(granted));
    assert.deepEqual(granted.card?.records, [{ measure: "high", row: 0, kind: "people" }]);
    assert.deepEqual(granted.structured.record_actions, [
      { measure: "people", kind: "people" },
      { measure: "high", kind: "people" },
    ]);
    assert.doesNotMatch(granted.text, /Person [0-9]+/);
    const high = await inspect("high");
    assert.equal(high.total_records, 3);
    assert.ok(
      high.rows.every((r) => r.perf_rating === "A" && r.employee_name && !("employee_id" in r)),
    );
    const opened = await service.cards.getCrystalPayload(user, run_id);
    assert.equal(hasDrilldown(opened, "high"), true);
    assert.doesNotMatch(JSON.stringify(formatQueryForAgent(opened, { baseUrl })), /Person \d+/);
    upsertAccessPack(db, "roster", {
      name: "无标识的构成记录",
      sources: { staff: { columns: ["job_level"], record_columns: ["job_level"] } },
    });
    const anonymous = await service.cards.getCrystalPayload(user, run_id);
    assert.deepEqual(formatQueryForAgent(anonymous).record_actions[0], {
      measure: "people",
      kind: "records",
    });
    await rejectsWith(inspect("people"), 409, "CONFLICT");
    const fields = (await inspect("people", "records")).columns;
    assert.deepEqual(
      fields.map((c) => c.key),
      ["job_level"],
    );
    assert.equal(fields[0]!.recommended, true);
    roster(false);
    await rejectsWith(inspect("high"), 403, "PII_UNAUTHORIZED");
    assert.equal(hasDrilldown(await service.cards.getCrystalPayload(user, run_id), "people"), true);
  }));

test("主动选择的组织与按组织字段筛选、分组遵守同一明细授权，账号强制范围不额外索权", () =>
  withKernel(async ({ service, db }) => {
    const p = { ...admin, userId: "organization_reader", packIds: ["list"] };
    const grant = (organization: boolean) => {
      const columns = ["perf_rating", ...(organization ? ["org_name"] : [])];
      upsertAccessPack(db, "list", {
        name: "绩效名单",
        sources: {
          staff: { columns, record_columns: columns, drilldown_pii_columns: ["employee_name"] },
        },
      });
    };
    const input = {
      clock: "2026-10",
      metrics: [
        {
          aggregate: {
            title: "员工人数",
            source: "staff",
            time: "at(clock)",
            measures: {
              people: {
                op: "count_distinct",
                column: "employee_id",
                where: "perf_rating IN ('A','B')",
              },
            },
          },
        },
      ],
    };
    const query = async (args: object, user: Principal = p) =>
      ok(await service.queries.runAlgebraicQuery(user, { ...input, ...args }));
    grant(false);
    const scope = { kind: "scoped" as const, organizations: ["Org A"] };
    const forced = await query({}, { ...p, orgScope: scope });
    assert.ok(hasDrilldown(forced));
    const cards = await Promise.all([
      query({ org_scope: [scope] }),
      query({ filters: [{ column: "org_name", op: "eq", value: "Org A" }] }),
      query({ group_by: ["org_name"] }),
    ]);
    const inspect = (run_id: string) =>
      service.drilldown.inspectRecords(p, { kind: "people", run_id, measure: "people", row: 0 });
    for (const card of cards) {
      assert.equal(card.rows[0]!.people!.value, 6);
      assert.deepEqual(formatQueryForAgent(card).record_actions, [
        { measure: "people", unavailable: "permission" },
      ]);
      await rejectsWith(inspect(card.run_id), 403, "PII_UNAUTHORIZED");
    }
    grant(true);
    const expected = (await inspect(cards[0]!.run_id)).rows;
    assert.equal(expected.length, 6);
    for (const card of cards) assert.deepEqual((await inspect(card.run_id)).rows, expected);
    grant(false);
    await rejectsWith(inspect(cards[0]!.run_id), 403, "PII_UNAUTHORIZED");
  }));

test("无损投影不改变高绩效名单，入选条件仍需授权", () =>
  withKernel(async ({ service, db }) => {
    const p = { ...admin, role: "user" as const, userId: "reader", packIds: ["list"] };
    const grant = (perf: boolean) =>
      upsertAccessPack(db, "list", {
        name: "名单",
        sources: {
          staff: {
            columns: ["perf_rating", "job_level"],
            record_columns: perf ? ["perf_rating", "job_level"] : ["job_level"],
            drilldown_pii_columns: ["employee_name"],
          },
        },
      });
    grant(true);
    const ids = [];
    for (const { cols, column } of [
      { column: "employee_id" },
      { column: "employee_id", cols: ["employee_id"] },
      { column: "employee_id", cols: ["employee_id", "perf_rating"] },
      { column: "person", cols: ["employee_id as person"] },
    ]) {
      const result = ok(
        await defineAndQuery(
          service,
          p,
          {
            title: "高绩效人数",
            steps: [
              { id: "s", op: "scan", source: "staff", time: "at(clock)" },
              { id: "f", op: "filter", from: "s", where: "perf_rating = 'A'" },
              ...(cols ? [{ id: "p", op: "select", from: "f", cols }] : []),
              {
                id: "a",
                op: "aggregate",
                from: cols ? "p" : "f",
                by: [],
                measures: {
                  high: {
                    op: "count_distinct",
                    column,
                  },
                },
              },
            ],
          },
          "2026-10",
        ),
      );
      assert.equal(result.rows[0]?.high?.value, 3);
      assert.deepEqual(formatQueryForAgent(result).record_actions, [
        { measure: "high", kind: "people" },
      ]);
      ids.push(result.run_id);
    }
    const read = (run_id: string) =>
      service.drilldown.inspectRecords(p, { kind: "people", run_id, measure: "high", row: 0 });
    const first = await read(ids[0]!);
    assert.equal(first.total_records, 3);
    assert.ok(
      first.rows.every((r) => r.employee_name && r.perf_rating === "A" && !("employee_id" in r)),
    );
    for (const id of ids.slice(1)) assert.deepEqual((await read(id)).rows, first.rows);
    grant(false);
    for (const id of ids) await rejectsWith(read(id), 403, "PII_UNAUTHORIZED");
  }));

test("同一主体跨月匹配的四种表达遵守同一明细授权，姓名与编号分开显示", () =>
  withKernel(async ({ service, db }) => {
    const p = { ...admin, role: "user" as const, userId: "reader", packIds: ["r"] };
    const grant = (cols: string[]) =>
      upsertAccessPack(db, "r", {
        name: "跨月",
        sources: {
          staff: {
            columns: ["org_name", "employee_id", "perf_rating"],
            record_columns: cols,
            drilldown_pii_columns: ["employee_name"],
          },
        },
      });
    grant(["org_name", "employee_id"]);
    const scan = { id: "base", op: "scan", source: "staff", time: "at(clock)" };
    const ids = [];
    for (const form of ["inner", "semi", "direct", "derived"]) {
      const matchedByJoin = form === "inner" || form === "semi";
      const present = "r_employee_id is not null";
      const result = ok(
        await defineAndQuery(
          service,
          p,
          {
            title: "留存",
            steps: [
              scan,
              { ...scan, id: "r", time: "at(clock - 1 month)" },
              {
                id: "j",
                op: matchedByJoin ? `${form}_join` : "left_join",
                left: "base",
                right: "r",
                on: ["employee_id"],
                ...(form === "semi" ? {} : { right_prefix: "r_", org_attribution: "left" }),
              },
              ...(form === "derived"
                ? [{ id: "d", op: "derive", from: "j", cols: { found: { expr: present } } }]
                : []),
              {
                id: "a",
                op: "aggregate",
                from: form === "derived" ? "d" : "j",
                by: [],
                measures: {
                  matched: {
                    op: "count_distinct",
                    column: "employee_id",
                    title: "人数",
                    ...(matchedByJoin ? {} : { where: form === "derived" ? "found" : present }),
                  },
                },
              },
            ],
          },
          "2026-10",
        ),
      );
      assert.equal(result.rows[0]?.matched?.value, 9);
      ids.push(result.run_id);
    }
    const read = (run_id: string) =>
      service.drilldown.inspectRecords(p, { kind: "people", run_id, row: 0, measure: "matched" });
    const names = async (id: string) => (await read(id)).rows.map((r) => r.employee_name).sort();
    const expected = await names(ids[0]!);
    assert.equal(new Set(expected).size, 9);
    grant(["org_name"]);
    for (const id of ids) {
      const card = await service.cards.getCrystalPayload(p, id);
      assert.deepEqual(formatQueryForAgent(card).record_actions, [
        { measure: "matched", kind: "people" },
      ]);
      assert.deepEqual(await names(id), expected);
      assert.ok((await read(id)).columns.every((c) => !c.key.includes("employee_id")));
    }
    grant([]);
    for (const id of ids) {
      const page = await read(id);
      assert.deepEqual(
        page.columns.map((c) => c.key),
        ["employee_name"],
      );
      assert.deepEqual(page.rows.map((r) => r.employee_name).sort(), expected);
    }
  }));
test("明细授权变化不会把历史答案换成名单、构成记录或分母", () =>
  withKernel(async ({ service, db }) => {
    const p: Principal = { ...admin, userId: "detail_reader", role: "user", packIds: ["detail"] };
    function grant(access: "summary" | "records" | "people") {
      const columns = ["perf_rating", "job_level"];
      upsertAccessPack(db, "detail", {
        name: "绩效分析",
        sources: {
          staff: {
            columns,
            ...(access !== "summary" && { record_columns: columns }),
            ...(access === "people" && { drilldown_pii_columns: ["employee_name"] }),
          },
        },
      });
    }
    grant("summary");
    const tool = createKernelToolSurface({ kernel: service })
      .modelToolsFor(p)
      .find((t) => t.name === "query")!;
    const all = { op: "count_distinct", column: "employee_id" };
    const high = { ...all, where: "perf_rating = 'A'" };
    const ratio = { op: "safe_ratio", numerator: high, denominator: all };
    const query = await tool.execute(p, {
      clock: "2026-10",
      metrics: [
        {
          aggregate: {
            title: "高绩效",
            source: "staff",
            time: "at(clock)",
            measures: { high, ratio },
          },
        },
      ],
    });
    assert.ok(query.ok, JSON.stringify(query));
    const run_id = query.structured.run_id;
    const ask = (measure: string, kind?: string) =>
      tool.execute(p, { from: run_id, present: { records: [measure], kind } });
    const read = (cell: object) => service.drilldown.inspectRecords(p, { run_id, ...cell });
    for (const kind of [undefined, "records", "people"]) {
      const wrong = await ask("ratio", kind);
      assert.ok(!wrong.ok);
      assert.match(wrong.error.message, /分母记录/);
    }
    const ambiguous = await ask("high");
    assert.ok(!ambiguous.ok);
    assert.match(ambiguous.error.message, /present.kind/);
    const roster = await ask("high", "people");
    const denominator = await ask("ratio", "denominator");
    assert.ok(roster.ok && denominator.ok);
    const names = roster.card!.records![0]!;
    const base = denominator.card!.records![0]!;
    assert.deepEqual(names, { measure: "high", row: 0, kind: "people" });
    assert.deepEqual(base, { measure: "ratio", row: 0, kind: "denominator" });
    await rejectsWith(read(names), 403, "PII_UNAUTHORIZED");
    grant("records");
    const anonymous = await ask("high");
    assert.ok(anonymous.ok);
    const rows = anonymous.card!.records![0]!;
    assert.deepEqual(rows, { measure: "high", row: 0, kind: "records" });
    assert.equal((await read(rows)).total_records, 3);
    await rejectsWith(read(names), 409, "CONFLICT");
    grant("people");
    await rejectsWith(
      read({ ...rows, offset: 1, sort_by: "job_level", search: "P" }),
      409,
      "CONFLICT",
    );
    await rejectsWith(read({ measure: "ratio", row: 0 }), 400, "VALIDATION_ERROR");
    await rejectsWith(read({ ...base, kind: "people" }), 409, "CONFLICT");
    assert.equal((await read(base)).total_records, 10);
    const listed = await read(names);
    assert.equal(listed.total_records, 3);
    assert.ok(listed.rows.every((r) => r.employee_name && r.perf_rating === "A"));
    const fresh = await ask("high");
    assert.ok(fresh.ok);
    assert.deepEqual(fresh.card!.records, [names]);
    grant("records");
    await rejectsWith(read({ ...names, offset: 1 }), 409, "CONFLICT");
    assert.equal((await read(rows)).total_records, 3);
  }));

test("月内一人一行，跨月整体只能查看构成记录", () =>
  withKernel(async ({ service }) => {
    const card = ok(
      await service.queries.runAlgebraicQuery(admin, {
        clock: "2026-10",
        metrics: [
          {
            aggregate: {
              title: "跨月去重人数",
              source: "staff",
              time: "during(clock - 1 month, clock)",
              measures: { people: { op: "count_distinct", column: "employee_id" } },
            },
          },
        ],
        group_by: ["snapshot_month"],
      }),
    );
    const column = card.columns.find((c) => c.key === "people")!;
    assert.deepEqual(column.drilldown, {
      dimensions: ["snapshot_month"],
      kind: "people",
      overall: "records",
    });
    const read = (row: number | "overall", kind: "people" | "records") =>
      service.drilldown.inspectRecords(admin, {
        run_id: card.run_id,
        measure: "people",
        row,
        kind,
      });
    assert.equal((await read(0, "people")).total_records, 10);
    assert.equal(card.overall_row!.people!.value, 11);
    await rejectsWith(read("overall", "people"), 409, "CONFLICT");
    const page = await read("overall", "records");
    assert.equal(page.total_records, 20);
    assert.equal(page.unique_entity, false);
  }));
