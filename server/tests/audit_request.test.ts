import { strict as assert } from "node:assert";
import { test } from "node:test";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { createKernelToolSurface } from "../src/kernel/tools.ts";
import type { Principal } from "../src/platform/principal.ts";
import type { AuditedView, AuditLogEntry, AuditRequest } from "../src/protocol/index.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import { defineAndQuery, filteredHeadcount, PRINCIPALS, withKernel } from "./kernel_fixture.ts";

const { admin, analystA } = PRINCIPALS;
const driller: Principal = { ...analystA, allowDrilldown: true };
const orgA = [{ kind: "scoped" as const, organizations: ["Org A"] }];
const d11 = { kind: "scoped" as const, department_ids: ["D11"] };
const DIGEST = /^[0-9a-f]{64}$/;

/** What an audited view may hold; anything else would be result data or a viewer. */
const VIEW_KEYS = [
  "metrics",
  "group_by",
  "filters",
  "org_scope",
  "sort",
  "limit",
  "clock_points",
  "params",
  "logic_digest",
];

function viewOf(request: AuditRequest | undefined): AuditedView {
  assert.ok(request && request.kind !== "dimension_values", JSON.stringify(request));
  for (const key of Object.keys(request.view)) assert.ok(VIEW_KEYS.includes(key), key);
  return request.view;
}

/** Stored request text of every audit row, oldest first: what survives beside the parsed entry. */
const storedRequests = (db: SqliteDatabase) =>
  (
    db.prepare("SELECT request_json FROM kernel_audit_log ORDER BY id").all() as {
      request_json: string | null;
    }[]
  ).map((row) => row.request_json ?? "");

test("an audit entry holds what was asked, so it reads the same after every run it produced is gone", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const asked = await service.queries.runAlgebraicQuery(admin, {
      metrics: ["headcount_by_org"],
      clock: "latest",
      filters: [{ column: "job_level", op: "eq", value: "P5" }],
      org_scope: orgA,
      sort: "-headcount",
      limit: 5,
    });
    assert.ok(asked.ok, JSON.stringify(asked));
    const { run_id } = asked.payload;
    const compared = await service.queries.rerunCard(admin, { run_id, compare_to: "mom" });
    assert.ok(compared.ok);
    const saved = await service.views.saveArtifact(admin, { run_id, visibility: "shared" });
    assert.ok((await service.queries.runArtifactCard(analystA, { artifact_id: saved.id })).ok);
    const board = await boards.create(admin, {
      title: "审计",
      tiles: [{ kind: "artifact", artifact_id: saved.id, layout: { x: 0, y: 0, w: 6, h: 4 } }],
    });
    await boards.runTile(admin, {
      board_id: board.id,
      tile_id: board.tiles[0]!.id,
      org_scope: [d11],
    });
    await service.queries.exportCsv(admin, { run_id });
    await service.queries.compareArtifactDrift(admin, saved.id);
    const derived = await defineAndQuery(
      service,
      admin,
      filteredHeadcount("regulars", "employee_type = 'regular'", "正式员工"),
      "2026-10",
    );
    assert.ok(derived.ok);
    await service.queries.compareBaseline(admin, { run_id: derived.payload.run_id });

    const read = async () =>
      (await service.audit.exportAuditEntries(admin, {})).entries
        .filter((entry) => entry.action !== "audit_export")
        .toReversed();
    const before = await read();
    db.exec("DELETE FROM kernel_run");
    assert.equal(db.prepare("SELECT id FROM kernel_run_comparison").all().length, 0);
    const entries = await read();
    assert.deepEqual(entries, before);
    assert.deepEqual(
      service.audit.getAuditOverview(admin, {}).recent.toReversed().slice(0, entries.length),
      entries,
    );

    const view = {
      metrics: [{ unit_id: "headcount_by_org", version: "1" }],
      filters: [{ column: "job_level", op: "eq", value: "P5" }],
      org_scope: orgA,
      sort: [{ column: "headcount", direction: "desc" }],
      limit: 5,
      // The request said "latest"; the entry says which month that was.
      clock_points: ["2026-11"],
      params: {},
    };
    const evaluated = (action: string) => {
      const found = entries.filter((entry) => entry.action === action);
      assert.equal(found.length > 0, true, action);
      return found.map((entry) => {
        assert.equal(entry.outcome, "ok");
        const { logic_digest, ...rest } = viewOf(entry.request);
        assert.match(logic_digest!, DIGEST, action);
        return { view: rest, reference: entry.request?.kind === "view" && entry.request.reference };
      });
    };
    assert.deepEqual(evaluated("query")[0], { view, reference: undefined });
    assert.deepEqual(evaluated("artifact_run"), [{ view, reference: undefined }]);
    assert.deepEqual(evaluated("export_csv"), [{ view, reference: undefined }]);
    // A viewport run is audited as the view it executed: the tile's scope and the viewport's.
    assert.deepEqual(evaluated("board_tile_run"), [
      { view: { ...view, org_scope: [...orgA, d11] }, reference: undefined },
    ]);
    // A comparison keeps its reference as the fields in which it differs from the view.
    const [rerun] = evaluated("card_rerun");
    assert.deepEqual(rerun!.view, view);
    assert.ok(rerun!.reference);
    assert.deepEqual(rerun.reference.clock_points, ["2026-10"]);
    assert.equal("metrics" in rerun.reference || "org_scope" in rerun.reference, false);
    const [baseline] = evaluated("compare_baseline");
    assert.deepEqual(baseline!.view.metrics, [
      { unit_id: derived.payload.unit_id, version: derived.payload.unit_version },
    ]);
    assert.ok(baseline!.reference);
    assert.deepEqual(baseline.reference.metrics, [{ unit_id: "headcount_by_org", version: "1" }]);
    assert.match(baseline.reference.logic_digest!, DIGEST);
    assert.deepEqual(evaluated("artifact_drift")[0]!.view, view);

    // Nothing of the answer, its wording or its viewer is kept beside the question.
    const stored = storedRequests(db).join("\n");
    for (const leaked of [
      "rows",
      "narrative",
      "title",
      "viewer",
      "unit_json",
      "在职人数",
      "columns",
    ])
      assert.equal(stored.includes(leaked), false, leaked);
  }));

test("record and candidate probes are audited by coordinates and column, never by search text", () =>
  withKernel(async ({ service, db }) => {
    const run = await service.queries.runAlgebraicQuery(driller, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
    });
    assert.ok(run.ok);
    const { run_id } = run.payload;
    const cell_coordinates = { org_name: "Org A" };
    const SEARCH = "Person 0";
    await service.drilldown.inspectRecords(driller, {
      run_id,
      cell_coordinates,
      search: SEARCH,
      offset: 1,
      limit: 2,
    });
    await service.drilldown.inspectRecords(driller, { run_id, cell_coordinates });
    await service.queries.listDimensionValues(admin, {
      source_ids: ["staff"],
      column: "org_name",
      org_scope: orgA,
    });
    await service.queries.listCardDimensionValues(driller, { run_id, column: "job_level" });
    // A column the caller may not read answers with no values, and is audited all the same.
    assert.deepEqual(
      await service.queries.listDimensionValues(analystA, {
        source_ids: ["staff"],
        column: "perf_rating",
      }),
      { column: "perf_rating", values: [], truncated: false },
    );

    db.exec("DELETE FROM kernel_run");
    const entries = (await service.audit.exportAuditEntries(admin, {})).entries.toReversed();
    const requests = (action: string) =>
      entries.filter((entry) => entry.action === action).map((entry) => entry.request);
    const [searched, browsed] = requests("inspect_records");
    assert.ok(searched?.kind === "records" && browsed?.kind === "records");
    const { view: drilled, ...page } = searched;
    assert.deepEqual(page, {
      kind: "records",
      cell_coordinates,
      offset: 1,
      limit: 2,
      searched: true,
    });
    assert.deepEqual(viewOf(searched).metrics, [{ unit_id: "headcount_by_org", version: "1" }]);
    assert.deepEqual(drilled.clock_points, ["2026-10"]);
    assert.equal(browsed.searched, false);
    assert.equal(browsed.offset, 0);
    assert.deepEqual(requests("list_dimension_values"), [
      { kind: "dimension_values", column: "org_name", sources: ["staff"], org_scope: orgA },
      { kind: "dimension_values", column: "job_level", sources: ["staff"] },
      { kind: "dimension_values", column: "perf_rating", sources: ["staff"] },
    ]);
    const stored = storedRequests(db).join("\n");
    assert.equal(stored.includes(SEARCH), false);
    assert.equal(stored.includes("search"), true, "only the fact of a search is kept");
    assert.equal(/Person \d/.test(stored), false);
  }));

test("a refused request is audited with what it asked for", () =>
  withKernel(async ({ service }) => {
    const errors = async () =>
      (await service.audit.exportAuditEntries(admin, { outcome: "error" })).entries.toReversed();
    const entry = (all: AuditLogEntry[], action: string) => {
      const found = all.filter((e) => e.action === action).at(-1);
      assert.ok(found, action);
      return found;
    };

    // Refused in composition: the view never ran, so it has clock points but no logic digest.
    const named = await service.queries.runAlgebraicQuery(analystA, {
      metrics: ["headcount_by_org"],
      clock: "latest",
      group_by: ["employee_name"],
      org_scope: orgA,
    });
    assert.ok(!named.ok);
    const refusedQuery = entry(await errors(), "query");
    assert.equal(refusedQuery.error_code, named.diagnostics[0]!.code);
    assert.deepEqual(viewOf(refusedQuery.request), {
      metrics: [{ unit_id: "headcount_by_org", version: "1" }],
      group_by: ["employee_name"],
      org_scope: orgA,
      clock_points: ["2026-11"],
      params: {},
    });

    // Refused at the card boundary: a drill without the drilldown grant, on the caller's own run.
    const own = await service.queries.runAlgebraicQuery(analystA, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
    });
    assert.ok(own.ok);
    const cell_coordinates = { org_name: "Org A" };
    await assert.rejects(
      service.drilldown.inspectRecords(analystA, {
        run_id: own.payload.run_id,
        cell_coordinates,
        search: "Person 0",
      }),
    );
    const refusedDrill = entry(await errors(), "inspect_records");
    assert.equal(refusedDrill.run_id, own.payload.run_id);
    assert.ok(refusedDrill.request?.kind === "records");
    assert.deepEqual(refusedDrill.request.cell_coordinates, cell_coordinates);
    assert.equal(refusedDrill.request.searched, true);
    assert.deepEqual(viewOf(refusedDrill.request).clock_points, ["2026-10"]);
    assert.match(viewOf(refusedDrill.request).logic_digest!, DIGEST);

    // Refused for naming a scope outside the caller's directory: still audited as asked.
    const outside = await service.queries.rerunCard(analystA, {
      run_id: own.payload.run_id,
      org_scope: [{ kind: "scoped", organizations: ["Org B"] }],
    });
    assert.ok(!outside.ok);
    const refusedRerun = entry(await errors(), "card_rerun");
    assert.equal(refusedRerun.error_code, "PARAM_INVALID");
    assert.equal(refusedRerun.run_id, own.payload.run_id);
    assert.deepEqual(viewOf(refusedRerun.request).org_scope, [
      { kind: "scoped", organizations: ["Org B"] },
    ]);
  }));

test("friction groups what callers could not find on any channel, and never what they searched for", () =>
  withKernel(async ({ service, db }) => {
    const surface = createKernelToolSurface({ kernel: service });
    const call = (
      name: string,
      input: unknown,
      envelope: { channel: "mcp" | "agent"; source?: "host_grounding" },
    ) =>
      surface
        .modelToolsFor(admin)
        .find((tool) => tool.name === name)!
        .execute(admin, input, { ...envelope });
    const SECRET = "张三丰绩效";
    const mcp = { channel: "mcp" } as const;
    const agent = { channel: "agent" } as const;
    const host = { channel: "agent", source: "host_grounding" } as const;

    for (const envelope of [mcp, mcp, agent, host])
      await call("query", { metrics: ["headcount_by_org", "attrition_rate"] }, envelope);
    await call("catalog", { inspect: { metrics: ["attrition_rate"] } }, agent);
    for (const artifact_id of ["gone", SECRET])
      await assert.rejects(
        service.queries.runArtifactCard(admin, { artifact_id }, {}, { channel: "web" }),
      );

    const nobody = {
      metrics: ["headcount_by_org"],
      filters: [{ column: "job_level", op: "eq", value: "P99" }],
    };
    const empty = await call("query", nobody, mcp);
    assert.ok(empty.ok);
    await call("query", nobody, host);

    for (const envelope of [mcp, agent, host]) {
      const nothing = await call("lookup", { orgs: { search: SECRET } }, envelope);
      assert.ok(nothing.ok);
      // The count stays with the audit entry: a caller reads only the answer.
      assert.equal(nothing.text.includes("matched"), false);
      assert.deepEqual(Object.keys(nothing.structured), ["orgs"]);
    }
    await call("catalog", { search: SECRET }, agent);
    await call("catalog", { search: "headcount" }, agent);
    await call("catalog", {}, agent);
    await call(
      "lookup",
      { orgs: { search: "org a" }, dimensions: [{ column: "job_level", limit: 1 }] },
      agent,
    );

    const counts = (action: string) =>
      service.audit
        .getAuditOverview(admin, { action })
        .recent.map((e) => e.row_count)
        .toReversed();
    assert.deepEqual(counts("tool.lookup").slice(0, 3), [0, 0, 0]);
    // Every match counts, not only the ones that fit the answer.
    assert.ok(counts("tool.lookup")[3]! > 2);
    const [missed, hit, browsed] = counts("tool.catalog")
      .filter((n) => n !== undefined)
      .slice(-3);
    assert.equal(missed, 0);
    assert.ok(hit! > 0);
    assert.equal(browsed, null, "only a search has a match count");

    const { friction } = service.audit.getAuditOverview(admin, {});
    const bare = <T extends { last_seen: string }>(groups: T[]) =>
      groups.map(({ last_seen, ...group }) => {
        assert.match(last_seen, /^\d{4}-\d{2}-\d{2}T/);
        return group;
      });
    const byText = (a: object, b: object) => JSON.stringify(a).localeCompare(JSON.stringify(b));
    assert.deepEqual(
      bare(friction.unknown_references).toSorted(byText),
      [
        {
          action: "query",
          channel: "mcp",
          error_code: "REFERENCE_UNKNOWN",
          target: "attrition_rate",
          count: 2,
        },
        {
          action: "query",
          channel: "agent",
          error_code: "REFERENCE_UNKNOWN",
          target: "attrition_rate",
          count: 1,
        },
        {
          action: "tool.catalog",
          channel: "agent",
          error_code: "REFERENCE_UNKNOWN",
          target: null,
          count: 1,
        },
        {
          action: "artifact_run",
          channel: "web",
          error_code: "NOT_FOUND",
          target: "gone",
          count: 1,
        },
        // A target that is not an identifier may be anything a user typed, so it is not repeated.
        { action: "artifact_run", channel: "web", error_code: "NOT_FOUND", target: null, count: 1 },
      ].toSorted(byText),
    );
    assert.equal(friction.unknown_references[0]!.count, 2, "most frequent first");
    assert.deepEqual(bare(friction.empty_queries), [
      { action: "query", channel: "mcp", unit_id: "headcount_by_org", count: 1 },
    ]);
    assert.deepEqual(
      bare(friction.zero_hit_searches).toSorted(byText),
      [
        { action: "tool.catalog", channel: "agent", count: 1 },
        { action: "tool.lookup", channel: "agent", count: 1 },
        { action: "tool.lookup", channel: "mcp", count: 1 },
      ].toSorted(byText),
    );
    assert.equal(JSON.stringify(friction).includes(SECRET), false);

    // The groups follow the scope the overview is read under.
    const scoped = service.audit.getAuditOverview(admin, { action: "tool.lookup" }).friction;
    assert.deepEqual(
      [scoped.unknown_references, scoped.empty_queries, scoped.zero_hit_searches.length],
      [[], [], 2],
    );
    // The searches left nothing behind in any column of the log.
    const kept = db
      .prepare("SELECT * FROM kernel_audit_log WHERE action IN ('tool.lookup', 'tool.catalog')")
      .all();
    assert.equal(JSON.stringify(kept).includes(SECRET), false);
  }));
