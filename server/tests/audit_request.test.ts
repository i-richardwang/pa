import { strict as assert } from "node:assert";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "bun:test";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { createKernelToolSurface } from "../src/kernel/tools.ts";
import type { Principal } from "../src/platform/principal.ts";
import type { AuditedView, AuditLogEntry, AuditRequest } from "../src/protocol/index.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import { agentFor, call, say, scripted } from "./agent_fixture.ts";
import {
  CATALOG,
  certifyHeadcountV2,
  defineAndQuery,
  filteredHeadcount,
  HEADCOUNT_V2,
  ORG_A_OCTOBER,
  PACK_IDS,
  PRINCIPALS,
  withKernel,
} from "./kernel_fixture.ts";

const { admin, analystA } = PRINCIPALS;
const driller: Principal = { ...analystA, packIds: [...analystA.packIds, PACK_IDS.drilldown] };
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
  "logic_digest",
];

function viewOf(request: AuditRequest | undefined): AuditedView {
  assert.ok(request && "view" in request, JSON.stringify(request));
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
      metrics: [{ unit_id: "headcount_by_org", version: "1", measures: "all" }],
      group_by: ["org_name"],
      filters: [{ column: "job_level", op: "eq", value: "P5" }],
      org_scope: orgA,
      sort: [{ column: "headcount", direction: "desc" }],
      limit: 5,
      // The request said "latest"; the entry says which month that was.
      clock_points: ["2026-11"],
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
    assert.deepEqual(baseline!.view.metrics, derived.payload.view_spec.metrics);
    assert.ok(baseline!.reference);
    assert.deepEqual(baseline.reference.metrics, [
      { unit_id: "headcount_by_org", version: "1", measures: "all" },
    ]);
    assert.match(baseline.reference.logic_digest!, DIGEST);
    assert.deepEqual(evaluated("artifact_drift")[0]!.view, view);

    // Nothing of the answer, its wording or its viewer is kept beside the question.
    const stored = storedRequests(db).join("\n");
    for (const leaked of ["rows", "reading", "title", "viewer", "unit_json", "在职人数", "columns"])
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
      kind: "people",
      run_id,
      measure: "headcount",
      row: 0,
      search: SEARCH,
      offset: 1,
      limit: 2,
    });
    await service.drilldown.inspectRecords(driller, {
      kind: "people",
      run_id,
      measure: "headcount",
      row: 0,
    });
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
      measure: "headcount",
      scope: "cell",
      cell_coordinates,
      offset: 1,
      limit: 2,
      searched: true,
    });
    assert.deepEqual(viewOf(searched).metrics, [
      { unit_id: "headcount_by_org", version: "1", measures: "all" },
    ]);
    assert.deepEqual(drilled.clock_points, ["2026-10"]);
    assert.equal(browsed.searched, false);
    assert.equal(browsed.offset, 0);
    assert.deepEqual(requests("list_dimension_values"), [
      { kind: "dimension_values", column: "org_name", sources: ["staff"], org_scope: orgA },
      { kind: "dimension_values", column: "job_level", sources: ["staff"] },
      { kind: "dimension_values", column: "perf_rating", sources: ["staff"] },
    ]);
    assert.deepEqual(
      entries
        .filter((entry) => entry.action === "list_dimension_values")
        .map((entry) => entry.accessed_sources),
      [["staff"], ["staff"], []],
    );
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
        kind: "people",
        run_id: own.payload.run_id,
        measure: "headcount",
        row: 0,
        search: "Person 0",
      }),
    );
    const refusedDrill = entry(await errors(), "inspect_records");
    assert.equal(refusedDrill.run_id, own.payload.run_id);
    assert.equal(refusedDrill.error_code, "PII_UNAUTHORIZED");
    assert.ok(refusedDrill.request?.kind === "records");
    assert.equal(refusedDrill.request.measure, "headcount");
    assert.equal(refusedDrill.request.scope, "cell");
    assert.deepEqual(refusedDrill.request.cell_coordinates, cell_coordinates);
    assert.equal(refusedDrill.request.searched, true);
    assert.deepEqual(viewOf(refusedDrill.request).clock_points, ["2026-10"]);
    assert.match(viewOf(refusedDrill.request).logic_digest!, DIGEST);

    // Refused overall-row drill without any drilldown grant: returns PII_UNAUTHORIZED and audits scope.
    await assert.rejects(
      service.drilldown.inspectRecords(analystA, {
        kind: "people",
        run_id: own.payload.run_id,
        measure: "headcount",
        row: "overall",
      }),
      { code: "PII_UNAUTHORIZED" },
    );
    const refusedOverall = entry(await errors(), "inspect_records");
    assert.equal(refusedOverall.error_code, "PII_UNAUTHORIZED");
    assert.ok(refusedOverall.request?.kind === "records");
    assert.equal(refusedOverall.request.measure, "headcount");
    assert.equal(refusedOverall.request.scope, "overall");
    assert.deepEqual(refusedOverall.request.cell_coordinates, {});
    assert.equal(refusedOverall.request.searched, false);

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
      {
        action: "query",
        channel: "mcp",
        unit_id: "headcount_by_org",
        unit_title: "在职人数（按组织）",
        count: 1,
      },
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

test("every live DuckDB read and admitted card/attribution open records accessed_sources consistently", () =>
  withKernel(async ({ db, service }) => {
    const tools = createKernelToolSurface({ kernel: service });
    const latestAudit = (action: string) => {
      const row = db
        .prepare(
          "SELECT outcome, error_code, accessed_sources_json FROM kernel_audit_log WHERE action = ? ORDER BY id DESC LIMIT 1",
        )
        .get(action) as
        | { outcome: string; error_code: string | null; accessed_sources_json: string | null }
        | undefined;
      assert.ok(row, action);
      return {
        outcome: row.outcome,
        error_code: row.error_code,
        accessed_sources: row.accessed_sources_json
          ? (JSON.parse(row.accessed_sources_json) as string[])
          : null,
      };
    };

    // Static refusal before DuckDB execution records no accessed sources.
    const staticDenied = await service.queries.runAlgebraicQuery(analystA, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
      group_by: ["perf_rating"],
    });
    assert.equal(staticDenied.ok, false);
    assert.deepEqual(latestAudit("query").accessed_sources, []);

    // P2-1: cold-cache RESULT_TOO_LARGE after DuckDB reads rows still records accessed_sources.
    const tooLargeCold = await service.queries.runAlgebraicQuery(
      admin,
      { metrics: ["headcount_by_org"], clock: "2026-10" },
      undefined,
      { maxRows: 1 },
    );
    assert.equal(tooLargeCold.ok, false);
    if (!tooLargeCold.ok) assert.equal(tooLargeCold.diagnostics[0]?.code, "RESULT_TOO_LARGE");
    assert.deepEqual(latestAudit("query"), {
      outcome: "error",
      error_code: "RESULT_TOO_LARGE",
      accessed_sources: ["staff"],
    });

    // Uncapped query succeeds and caches the 2-row run.
    const oct = await service.queries.runAlgebraicQuery(admin, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
    });
    assert.equal(oct.ok, true);
    if (!oct.ok) return;
    assert.equal(oct.payload.rows.length, 2);
    assert.deepEqual(latestAudit("query"), {
      outcome: "ok",
      error_code: null,
      accessed_sources: ["staff"],
    });

    // Warm-cache RESULT_TOO_LARGE stays consistent with cold-cache execution.
    const tooLargeWarm = await service.queries.runAlgebraicQuery(
      admin,
      { metrics: ["headcount_by_org"], clock: "2026-10" },
      undefined,
      { maxRows: 1 },
    );
    assert.equal(tooLargeWarm.ok, false);
    if (!tooLargeWarm.ok) assert.equal(tooLargeWarm.diagnostics[0]?.code, "RESULT_TOO_LARGE");
    assert.deepEqual(latestAudit("query"), {
      outcome: "error",
      error_code: "RESULT_TOO_LARGE",
      accessed_sources: ["staff"],
    });

    // P2-2: catalog.inspect({ run_id }) without `measure` records the same sources as with `measure`.
    const catalogTool = tools.modelToolsFor(admin).find((t) => t.name === "catalog");
    assert.ok(catalogTool);
    const inspected = await catalogTool.execute(
      admin,
      { inspect: { run_id: oct.payload.run_id } },
      { channel: "agent" },
    );
    assert.equal(inspected.ok, true);
    assert.deepEqual(latestAudit("tool.catalog"), {
      outcome: "ok",
      error_code: null,
      accessed_sources: ["staff"],
    });
    const inspectedWithMeasure = await catalogTool.execute(
      admin,
      { inspect: { run_id: oct.payload.run_id, measure: "headcount" } },
      { channel: "agent" },
    );
    assert.equal(inspectedWithMeasure.ok, true);
    assert.deepEqual(latestAudit("metric_recipe"), {
      outcome: "ok",
      error_code: null,
      accessed_sources: ["staff"],
    });

    // P2-2: reopening an attribution records admitted sources; refused reopen records none.
    const totalCard = await service.queries.runAlgebraicQuery(admin, {
      metrics: [
        {
          inline: {
            title: "可归因在职人数",
            params: [],
            steps: [
              { id: "s", op: "scan", source: "staff", time: "at(clock)" },
              {
                id: "a",
                op: "aggregate",
                from: "s",
                by: ["group_by"],
                measures: {
                  headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" },
                },
              },
            ],
          },
        },
      ],
      clock: "2026-10",
    });
    assert.ok(totalCard.ok, JSON.stringify(totalCard));
    if (!totalCard.ok) return;
    const explained = await service.attributions.explain(admin, {
      run_id: totalCard.payload.run_id,
    });
    assert.deepEqual(latestAudit("explain"), {
      outcome: "ok",
      error_code: null,
      accessed_sources: ["staff"],
    });
    const reopened = await service.attributions.explain(admin, {
      run_id: explained.run_id,
      top_n: 1,
    });
    assert.equal(reopened.run_id, explained.run_id);
    assert.deepEqual(latestAudit("explain"), {
      outcome: "ok",
      error_code: null,
      accessed_sources: ["staff"],
    });
    // A refused attribution reopen records no accessed sources.
    const revokedAdmin: Principal = { ...admin, packIds: [] };
    await assert.rejects(() =>
      service.attributions.explain(revokedAdmin, { run_id: explained.run_id }),
    );
    assert.deepEqual(latestAudit("explain").accessed_sources, []);

    // A partially redacted attribution reopen excludes sources belonging exclusively to dropped dimensions.
    const leaversRun = await service.queries.runAlgebraicQuery(admin, {
      metrics: [
        {
          inline: {
            title: "离职人数",
            steps: [
              { id: "l", op: "scan", source: "leavers", time: "during(2026-01, clock)" },
              {
                id: "a",
                op: "aggregate",
                from: "l",
                by: ["org_name"],
                measures: {
                  leavers: { op: "count_distinct", column: "employee_id", title: "离职人数" },
                },
              },
            ],
          },
        },
      ],
      clock: "2026-10",
    });
    assert.equal(leaversRun.ok, true);
    if (!leaversRun.ok) return;
    const perfDimension = explained.dimensions.find((d) => d.key === "perf_rating");
    assert.ok(perfDimension, "expected perf_rating dimension in attribution");
    db.prepare(
      "INSERT OR IGNORE INTO kernel_attribution_run (attribution_id, dimension, run_id) VALUES (?, ?, ?)",
    ).run(explained.run_id, "perf_rating", leaversRun.payload.run_id);
    const standardOnlyAdmin: Principal = { ...admin, packIds: [PACK_IDS.standard] };
    const partialReopen = await service.attributions.explain(standardOnlyAdmin, {
      run_id: explained.run_id,
    });
    assert.ok((partialReopen.redacted_dimensions ?? 0) >= 1);
    assert.deepEqual(latestAudit("explain"), {
      outcome: "ok",
      error_code: null,
      accessed_sources: ["staff"],
    });

    // P2-3: metric certification (attested + snapshot) records every source read.
    await certifyHeadcountV2(service, admin);
    assert.deepEqual(latestAudit("certify"), {
      outcome: "ok",
      error_code: null,
      accessed_sources: ["staff"],
    });

    // P2-3: saving a relative-latest view that replays live DuckDB records accessed_sources.
    await service.views.saveArtifact(admin, {
      run_id: oct.payload.run_id,
      title: "最新各组织人数排行",
      visibility: "private",
      logic_mode: "pinned",
      vintage_mode: "latest",
      clock_mode: "relative",
      relative_clock: { kind: "latest" },
      presentation: { plot: { kind: "rank", measure: "headcount", value: "current" } },
    });
    assert.deepEqual(latestAudit("artifact_save"), {
      outcome: "ok",
      error_code: null,
      accessed_sources: ["staff"],
    });

    // Proposal-then-commit path carries plan-time accessed_sources onto the commit audit row.
    const saveViewTool = tools.modelToolsFor(admin).find((t) => t.name === "save_view");
    assert.ok(saveViewTool?.propose);
    const proposed = await saveViewTool.propose(
      admin,
      {
        run_id: oct.payload.run_id,
        title: "提案保存人数排行",
        intent: "live",
        presentation: { plot: { kind: "rank", measure: "headcount", value: "current" } },
      },
      { channel: "agent" },
    );
    assert.equal(proposed.ok, true);
    if (!proposed.ok) return;
    const committed = await proposed.commit({ channel: "web", proposalId: "prop_audit_1" });
    assert.equal(committed.ok, true);
    assert.deepEqual(latestAudit("artifact_save"), {
      outcome: "ok",
      error_code: null,
      accessed_sources: ["staff"],
    });
  }));

test("outermost actions own audit rows across certification, card open, board freeze, proposals, multi-source attribution and brief boards", () =>
  withKernel(async ({ db, dir, service }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const surface = createKernelToolSurface({ kernel: service, boards });
    const auditRowsSince = (afterId: number) =>
      (
        db
          .prepare(
            "SELECT id, action, outcome, error_code, proposal_id, accessed_sources_json FROM kernel_audit_log WHERE id > ? ORDER BY id ASC",
          )
          .all(afterId) as {
          id: number;
          action: string;
          outcome: string;
          error_code: string | null;
          proposal_id: string | null;
          accessed_sources_json: string | null;
        }[]
      ).map((row) => ({
        action: row.action,
        outcome: row.outcome,
        error_code: row.error_code,
        proposal_id: row.proposal_id,
        accessed_sources: row.accessed_sources_json
          ? (JSON.parse(row.accessed_sources_json) as string[])
          : null,
      }));
    const mark = () =>
      Number(
        (
          db.prepare("SELECT COALESCE(MAX(id), 0) AS n FROM kernel_audit_log").get() as {
            n: number;
          }
        ).n,
      );

    // P2-1 & P1: planCertification (preview, preflight, mismatch) and getCertificationRecord (authorized vs revoked pack).
    const draft = await service.metrics.defineMetric(admin, HEADCOUNT_V2);
    assert.ok(draft.ok);
    const certReq = {
      metric_id: draft.metric_id,
      id: "headcount_by_org",
      version: "2",
      checks: [ORG_A_OCTOBER],
    };
    let since = mark();
    await service.metrics.planCertification(admin, certReq, { channel: "web" }, { preview: true });
    await service.metrics.planCertification(admin, certReq, { channel: "web" });
    await assert.rejects(() =>
      service.metrics.planCertification(
        admin,
        { ...certReq, checks: [{ ...ORG_A_OCTOBER, expect: 999 }] },
        { channel: "web" },
      ),
    );
    assert.deepEqual(auditRowsSince(since), [
      {
        action: "certification_plan",
        outcome: "ok",
        error_code: null,
        proposal_id: null,
        accessed_sources: ["staff"],
      },
      {
        action: "certification_plan",
        outcome: "ok",
        error_code: null,
        proposal_id: null,
        accessed_sources: ["staff"],
      },
      {
        action: "certification_plan",
        outcome: "error",
        error_code: "LIFECYCLE_INVALID",
        proposal_id: null,
        accessed_sources: ["staff"],
      },
    ]);

    const certified = await service.metrics.certifyMetric(admin, certReq, { channel: "web" });
    assert.ok(certified.ok);
    since = mark();
    const record = await service.metrics.getCertificationRecord(admin, "headcount_by_org", "2", {
      channel: "web",
    });
    assert.equal(record.source, "certified");
    assert.ok(record.record);
    await assert.rejects(() =>
      service.metrics.getCertificationRecord({ ...admin, packIds: [] }, "headcount_by_org", "2", {
        channel: "web",
      }),
    );
    assert.deepEqual(auditRowsSince(since), [
      {
        action: "certification_record",
        outcome: "ok",
        error_code: null,
        proposal_id: null,
        accessed_sources: ["staff"],
      },
      {
        action: "certification_record",
        outcome: "error",
        error_code: "FORBIDDEN",
        proposal_id: null,
        accessed_sources: [],
      },
    ]);

    // P2-2: direct Web card & attribution re-open (openCrystalCard / openShownCard) audits both ok & refused opens.
    const staffRun = await service.queries.runAlgebraicQuery(admin, {
      metrics: [
        {
          inline: {
            title: "可归因人数",
            params: [],
            steps: [
              { id: "s", op: "scan", source: "staff", time: "at(clock)" },
              {
                id: "a",
                op: "aggregate",
                from: "s",
                by: ["group_by"],
                measures: {
                  headcount: { op: "count_distinct", column: "employee_id", title: "人数" },
                },
              },
            ],
          },
        },
      ],
      clock: "2026-10",
    });
    assert.ok(staffRun.ok);
    const attr = await service.attributions.explain(admin, { run_id: staffRun.payload.run_id });
    since = mark();
    await service.cards.openCrystalCard(admin, staffRun.payload.run_id, { channel: "web" });
    await service.cards.openShownCard(admin, staffRun.payload.run_id, { channel: "web" });
    await service.cards.openShownCard(admin, attr.run_id, { channel: "web" });
    await assert.rejects(() =>
      service.cards.openCrystalCard({ ...admin, packIds: [] }, staffRun.payload.run_id, {
        channel: "web",
      }),
    );
    await assert.rejects(() =>
      service.cards.openShownCard({ ...admin, packIds: [PACK_IDS.standard] }, attr.run_id, {
        channel: "web",
      }),
    );
    assert.deepEqual(auditRowsSince(since), [
      {
        action: "card_open",
        outcome: "ok",
        error_code: null,
        proposal_id: null,
        accessed_sources: ["staff"],
      },
      {
        action: "card_open",
        outcome: "ok",
        error_code: null,
        proposal_id: null,
        accessed_sources: ["staff"],
      },
      {
        action: "card_open",
        outcome: "ok",
        error_code: null,
        proposal_id: null,
        accessed_sources: ["staff"],
      },
      {
        action: "card_open",
        outcome: "error",
        error_code: "FORBIDDEN",
        proposal_id: null,
        accessed_sources: [],
      },
      {
        action: "card_open",
        outcome: "error",
        error_code: "FORBIDDEN",
        proposal_id: null,
        accessed_sources: [],
      },
    ]);

    // P2-3: multi-tile freeze_report dry_run, stale digest conflict & real proposal commit audit BOTH sources once.
    const leaversRun = await service.queries.runAlgebraicQuery(admin, {
      metrics: [
        {
          inline: {
            title: "离职人数",
            params: [],
            steps: [
              { id: "l", op: "scan", source: "leavers", time: "during(2026-01, clock)" },
              {
                id: "a",
                op: "aggregate",
                from: "l",
                by: ["group_by"],
                measures: {
                  leavers: { op: "count_distinct", column: "employee_id", title: "离职人数" },
                },
              },
            ],
          },
        },
      ],
      clock: "2026-10",
    });
    assert.ok(leaversRun.ok);
    const v1 = await service.views.saveViewByIntent(admin, {
      run_id: staffRun.payload.run_id,
      title: "在职卡",
      visibility: "private",
      intent: "live",
    });
    const v2 = await service.views.saveViewByIntent(admin, {
      run_id: leaversRun.payload.run_id,
      title: "离职卡",
      visibility: "private",
      intent: "live",
    });
    const board = await boards.create(admin, {
      title: "双源看板",
      tiles: [
        { kind: "artifact", artifact_id: v1.id, layout: { x: 0, y: 0, w: 6, h: 4 } },
        { kind: "artifact", artifact_id: v2.id, layout: { x: 6, y: 0, w: 6, h: 4 } },
      ],
    });
    const boardTool = surface.modelToolsFor(admin).find((t) => t.name === "board")!;
    since = mark();
    const dryOk = await boardTool.execute(
      admin,
      { action: "freeze_report", board_id: board.id, dry_run: true },
      { channel: "mcp" },
    );
    assert.equal(dryOk.ok, true);
    const dryConflict = await boardTool.execute(
      admin,
      { action: "freeze_report", board_id: board.id, dry_run: true, expect_digest: "stale_digest" },
      { channel: "mcp" },
    );
    assert.equal(dryConflict.ok, false);
    assert.deepEqual(auditRowsSince(since), [
      {
        action: "tool.board",
        outcome: "ok",
        error_code: null,
        proposal_id: null,
        accessed_sources: ["leavers", "staff"],
      },
      {
        action: "tool.board",
        outcome: "error",
        error_code: "CONFLICT",
        proposal_id: null,
        accessed_sources: ["leavers", "staff"],
      },
    ]);

    // Real agent proposal confirmation for freeze_report writes exactly ONE row for `proposal_id`.
    const { provider: freezeProvider } = scripted([
      () => [call("board", { action: "freeze_report", board_id: board.id }, "b1")],
      () => [say("已生成定稿提案。")],
    ]);
    const freezeAgent = agentFor(service, db, freezeProvider, { surface });
    const freezeStart = await freezeAgent.start(admin, { message: "定稿双源看板" });
    for await (const _ of freezeAgent.follow(admin, freezeStart.turn_id)) {
      // drain
    }
    const freezeSession = await freezeAgent.getSession(admin, freezeStart.session_id);
    const freezeProp = freezeSession?.turns.flatMap((t) => t.proposals ?? [])[0];
    assert.ok(freezeProp);
    since = mark();
    const frozen = await freezeAgent.executeProposal(admin, freezeProp.id);
    assert.equal(frozen.status, "executed");
    assert.deepEqual(auditRowsSince(since), [
      {
        action: "board_freeze",
        outcome: "ok",
        error_code: null,
        proposal_id: freezeProp.id,
        accessed_sources: ["leavers", "staff"],
      },
    ]);

    // P2-4: propose mid-flight AbortError and executeProposal stale expect_digest conflict both audit accessed_sources.
    const draft2 = await service.metrics.defineMetric(admin, {
      ...HEADCOUNT_V2,
      title: "认证取消测试指标",
    });
    assert.ok(draft2.ok);
    const certTool = surface.modelToolsFor(admin).find((t) => t.name === "certify_metric")!;
    const ac = new AbortController();
    const origRun = service.gate.run.bind(service.gate);
    let gateCalls = 0;
    service.gate.run = async (env, work) => {
      gateCalls++;
      return origRun(env, async (sig) => {
        if (gateCalls === 1) {
          // Abort during snapshotOf after verifyFigures has already read `staff`.
          const res = await work(sig);
          return res;
        }
        return work(sig);
      });
    };
    const origExec = service.audit.recordAccessedSources.bind(service.audit);
    let abortOnFirstRead = true;
    service.audit.recordAccessedSources = (env, sources) => {
      origExec(env, sources);
      if (abortOnFirstRead) {
        abortOnFirstRead = false;
        ac.abort(new DOMException("aborted", "AbortError"));
      }
    };
    since = mark();
    try {
      await assert.rejects(() =>
        certTool.propose!(
          admin,
          {
            metric_id: draft2.metric_id,
            id: "abort_cert_metric",
            version: "1",
            checks: [ORG_A_OCTOBER],
          },
          { signal: ac.signal, channel: "agent" },
        ),
      );
    } finally {
      service.gate.run = origRun;
      service.audit.recordAccessedSources = origExec;
    }
    assert.deepEqual(auditRowsSince(since), [
      {
        action: "tool.certify_metric",
        outcome: "error",
        error_code: "ABORTED",
        proposal_id: null,
        accessed_sources: ["staff"],
      },
    ]);

    const { provider: certProvider } = scripted([
      () => [
        call(
          "certify_metric",
          {
            metric_id: draft2.metric_id,
            id: "conflict_cert_metric",
            version: "1",
            checks: [ORG_A_OCTOBER],
          },
          "c1",
        ),
      ],
      () => [say("已生成认证提案。")],
    ]);
    const certAgent = agentFor(service, db, certProvider, { surface });
    const certStart = await certAgent.start(admin, { message: "认证指标" });
    for await (const _ of certAgent.follow(admin, certStart.turn_id)) {
      // drain
    }
    const certSession = await certAgent.getSession(admin, certStart.session_id);
    const certProp = certSession?.turns.flatMap((t) => t.proposals ?? [])[0];
    assert.ok(certProp);
    since = mark();
    await assert.rejects(
      () => certAgent.executeProposal(admin, certProp.id, { expect_digest: "outdated_digest" }),
      /状态已变化/,
    );
    assert.deepEqual(auditRowsSince(since), [
      {
        action: "tool.certify_metric",
        outcome: "error",
        error_code: "CONFLICT",
        proposal_id: certProp.id,
        accessed_sources: ["staff"],
      },
    ]);

    // P2-5: fresh explain and reopen explain on a multi-source (staff + leavers) card record identical sources.
    const staffMetric = await service.metrics.defineMetric(admin, {
      title: "可归因在职",
      params: [],
      steps: [
        { id: "s", op: "scan", source: "staff", time: "at(clock)" },
        {
          id: "a",
          op: "aggregate",
          from: "s",
          by: ["group_by"],
          measures: { headcount: { op: "count_distinct", column: "employee_id", title: "人数" } },
        },
      ],
    });
    const leaversMetric = await service.metrics.defineMetric(admin, {
      title: "可归因离职",
      params: [],
      steps: [
        { id: "l", op: "scan", source: "leavers", time: "during(2026-01, clock)" },
        {
          id: "a",
          op: "aggregate",
          from: "l",
          by: ["group_by"],
          measures: { leavers: { op: "count_distinct", column: "employee_id", title: "离职人数" } },
        },
      ],
    });
    assert.ok(staffMetric.ok && leaversMetric.ok);
    const multiCard = await service.queries.runAlgebraicQuery(admin, {
      metrics: [
        { unit_id: staffMetric.metric_id, version: staffMetric.version },
        { unit_id: leaversMetric.metric_id, version: leaversMetric.version },
      ],
      clock: "2026-10",
      group_by: [],
    });
    assert.ok(multiCard.ok);
    since = mark();
    const freshMultiAttr = await service.attributions.explain(admin, {
      run_id: multiCard.payload.run_id,
      measure: "headcount",
    });
    await service.attributions.explain(admin, { run_id: freshMultiAttr.run_id });
    assert.deepEqual(auditRowsSince(since), [
      {
        action: "explain",
        outcome: "ok",
        error_code: null,
        proposal_id: null,
        accessed_sources: ["leavers", "staff"],
      },
      {
        action: "explain",
        outcome: "ok",
        error_code: null,
        proposal_id: null,
        accessed_sources: ["leavers", "staff"],
      },
    ]);

    // A replayable comparison records its sources even when a later card blocks the board.
    const { provider: briefProvider } = scripted([
      () => [
        call(
          "query",
          {
            metrics: [{ unit_id: staffMetric.metric_id, version: staffMetric.version }],
            clock: "2026-11",
            group_by: ["org_name"],
            compare_to: "mom",
          },
          "q1",
        ),
      ],
      (request) => {
        const last = request.messages.at(-1)!;
        const parsed = JSON.parse(last.content) as { run_id: string };
        return [call("explain", { run_id: parsed.run_id }, "e1")];
      },
      () => [say("汇总完毕。")],
    ]);
    const briefAgent = agentFor(service, db, briefProvider, { surface });
    const briefStart = await briefAgent.start(admin, { message: "对比并归因人数" });
    for await (const _ of briefAgent.follow(admin, briefStart.turn_id)) {
      // drain
    }
    const briefSession = await briefAgent.getSession(admin, briefStart.session_id);
    const briefTurn = briefSession?.turns.find((t) => t.role === "assistant");
    assert.ok(briefTurn?.cards && briefTurn.cards.length >= 2);
    const momCard = briefTurn.cards.find((c) => !c.run_id.startsWith("attr_"))!;
    const attrCard = briefTurn.cards.find((c) => c.run_id.startsWith("attr_"))!;
    assert.equal(attrCard.view_unsupported, true);
    const saveBrief = (cards: { run_id: string }[]) =>
      briefAgent.crystallizeBrief(
        admin,
        {
          session_id: briefStart.session_id,
          title: "对话转看板审计测试",
          preset: "report",
          visibility: "private",
          items: cards.map(({ run_id }) => ({ kind: "card", turn_id: briefTurn.id, run_id })),
        },
        { channel: "web" },
      );
    since = mark();
    await assert.rejects(saveBrief([momCard, attrCard]), /归因卡.*不支持存为视图/);
    await saveBrief([momCard]);
    assert.deepEqual(auditRowsSince(since), [
      {
        action: "board_create",
        outcome: "error",
        error_code: "VALIDATION_ERROR",
        proposal_id: null,
        accessed_sources: ["staff"],
      },
      {
        action: "board_create",
        outcome: "ok",
        error_code: null,
        proposal_id: null,
        accessed_sources: ["staff"],
      },
    ]);

    // P2-3 (round 7): saving or dry-running a cross-source comparison card records BOTH sides' sources.
    const crossCompare = await service.queries.runAlgebraicQuery(admin, {
      metrics: [{ unit_id: staffMetric.metric_id, version: staffMetric.version }],
      clock: "2026-10",
      group_by: ["org_name"],
      compare_to: {
        metrics: [{ unit_id: leaversMetric.metric_id, version: leaversMetric.version }],
      },
    });
    assert.ok(crossCompare.ok);
    const saveTool = surface.modelToolsFor(admin).find((t) => t.name === "save_view")!;
    since = mark();
    await service.views.saveArtifact(admin, {
      run_id: crossCompare.payload.run_id,
      title: "跨源对比保存",
      visibility: "private",
      drop_comparison: true,
    });
    const saveDry = await saveTool.execute(
      admin,
      {
        run_id: crossCompare.payload.run_id,
        title: "跨源预演",
        drop_comparison: true,
        dry_run: true,
      },
      { channel: "mcp" },
    );
    assert.equal(saveDry.ok, true);
    assert.equal(
      (saveDry.structured.change as { comparison_dropped?: true })?.comparison_dropped,
      true,
    );
    const boardDry = await boardTool.execute(
      admin,
      {
        action: "create",
        title: "跨源看板预演",
        tiles: [{ run_id: crossCompare.payload.run_id }],
        dry_run: true,
      },
      { channel: "mcp" },
    );
    assert.equal(boardDry.ok, false);
    assert.equal(boardDry.error.disposition, "ask_user");
    assert.deepEqual(auditRowsSince(since), [
      {
        action: "artifact_save",
        outcome: "ok",
        error_code: null,
        proposal_id: null,
        accessed_sources: ["leavers", "staff"],
      },
      {
        action: "tool.save_view",
        outcome: "ok",
        error_code: null,
        proposal_id: null,
        accessed_sources: ["leavers", "staff"],
      },
      {
        action: "tool.board",
        outcome: "error",
        error_code: "PARAM_INVALID",
        proposal_id: null,
        accessed_sources: ["leavers", "staff"],
      },
    ]);

    // P2-4 (round 7): aborting during non-DuckDB async propose produces ABORTED and creates no pending proposal.
    const cancelAc = new AbortController();
    const origSnapshot = service.publications.snapshot.bind(service.publications);
    let snapshotCalls = 0;
    service.publications.snapshot = async () => {
      snapshotCalls++;
      const pkg = await origSnapshot();
      if (snapshotCalls === 2) cancelAc.abort(new DOMException("cancelled", "AbortError"));
      return pkg;
    };
    since = mark();
    try {
      await assert.rejects(() =>
        saveTool.propose!(
          admin,
          { run_id: staffRun.payload.run_id, title: "取消预检视图" },
          { signal: cancelAc.signal, channel: "agent" },
        ),
      );
    } finally {
      service.publications.snapshot = origSnapshot;
    }
    assert.deepEqual(auditRowsSince(since), [
      {
        action: "tool.save_view",
        outcome: "error",
        error_code: "ABORTED",
        proposal_id: null,
        accessed_sources: [],
      },
    ]);

    // P2-5 (round 7): failed preflight during executeProposal does NOT re-run reviewed() or write duplicate host_grounding audit.
    const tightCatalog = structuredClone(CATALOG);
    tightCatalog.sources.staff.k_anonymity = 99;
    await writeFile(join(dir, "package", "catalog.json"), JSON.stringify(tightCatalog));
    since = mark();
    try {
      const failedConfirm = await certAgent.executeProposal(admin, certProp.id);
      assert.equal(failedConfirm.status, "pending");
      assert.ok(failedConfirm.unavailable_reason);
    } finally {
      await writeFile(join(dir, "package", "catalog.json"), JSON.stringify(CATALOG));
    }
    assert.deepEqual(auditRowsSince(since), [
      {
        action: "tool.certify_metric",
        outcome: "error",
        error_code: "LIFECYCLE_INVALID",
        proposal_id: certProp.id,
        accessed_sources: ["staff"],
      },
    ]);

    // P2-6 (round 7): revoked session refusal in executeProposal and crystallizeBrief BOTH record FORBIDDEN audit rows.
    const zeroAdmin: Principal = { ...admin, packIds: [] };
    since = mark();
    await assert.rejects(() => certAgent.executeProposal(zeroAdmin, certProp.id), /权限/);
    await assert.rejects(
      () =>
        briefAgent.crystallizeBrief(
          zeroAdmin,
          {
            session_id: briefStart.session_id,
            title: "无权转看板",
            preset: "report",
            visibility: "private",
            items: [{ kind: "card", turn_id: briefTurn.id, run_id: momCard.run_id }],
          },
          { channel: "web" },
        ),
      /权限/,
    );
    assert.deepEqual(auditRowsSince(since), [
      {
        action: "tool.certify_metric",
        outcome: "error",
        error_code: "FORBIDDEN",
        proposal_id: certProp.id,
        accessed_sources: [],
      },
      {
        action: "board_create",
        outcome: "error",
        error_code: "FORBIDDEN",
        proposal_id: null,
        accessed_sources: [],
      },
    ]);

    // P2-1 (round 8): cross-source comparison card failing DELTA_UNAVAILABLE records BOTH sides
    // across live/snapshot save_view and dashboard/report board dry runs.
    const deltaRank = { plot: { kind: "rank", measure: "headcount", value: "delta" } };
    since = mark();
    const deltaSaveLive = await saveTool.execute(
      admin,
      {
        run_id: crossCompare.payload.run_id,
        title: "跨源差值排行动态",
        intent: "live",
        presentation: deltaRank,
        dry_run: true,
      },
      { channel: "mcp" },
    );
    const deltaSaveSnap = await saveTool.execute(
      admin,
      {
        run_id: crossCompare.payload.run_id,
        title: "跨源差值排行快照",
        intent: "snapshot",
        presentation: deltaRank,
        dry_run: true,
      },
      { channel: "mcp" },
    );
    const deltaBoardDash = await boardTool.execute(
      admin,
      {
        action: "create",
        title: "跨源看板动态",
        preset: "dashboard",
        tiles: [{ run_id: crossCompare.payload.run_id, presentation: deltaRank }],
        dry_run: true,
      },
      { channel: "mcp" },
    );
    const deltaBoardReport = await boardTool.execute(
      admin,
      {
        action: "create",
        title: "跨源看板汇报",
        preset: "report",
        tiles: [{ run_id: crossCompare.payload.run_id, presentation: deltaRank }],
        dry_run: true,
      },
      { channel: "mcp" },
    );
    assert.deepEqual(
      [deltaSaveLive.ok, deltaSaveSnap.ok, deltaBoardDash.ok, deltaBoardReport.ok],
      [false, false, false, false],
    );
    assert.deepEqual(auditRowsSince(since), [
      {
        action: "tool.save_view",
        outcome: "error",
        error_code: "DELTA_UNAVAILABLE",
        proposal_id: null,
        accessed_sources: ["leavers", "staff"],
      },
      {
        action: "tool.save_view",
        outcome: "error",
        error_code: "DELTA_UNAVAILABLE",
        proposal_id: null,
        accessed_sources: ["leavers", "staff"],
      },
      {
        action: "tool.board",
        outcome: "error",
        error_code: "DELTA_UNAVAILABLE",
        proposal_id: null,
        accessed_sources: ["leavers", "staff"],
      },
      {
        action: "tool.board",
        outcome: "error",
        error_code: "DELTA_UNAVAILABLE",
        proposal_id: null,
        accessed_sources: ["leavers", "staff"],
      },
    ]);

    // P2-2 (round 8): commit-stage guard conflict returns unavailable_reason without re-running
    // reviewed() or emitting a second host_grounding audit row.
    const origTake = service.publications.liveTarget.bind(service.publications);
    let publishOnce = true;
    const origAtomic = service.work.atomic.bind(service.work);
    service.work.atomic = (fn) => {
      if (publishOnce) {
        publishOnce = false;
        service.publications.liveTarget = () => "shifted_publication_dir";
      }
      return origAtomic(fn);
    };
    since = mark();
    try {
      const conflictCommit = await certAgent.executeProposal(admin, certProp.id);
      assert.equal(conflictCommit.status, "pending");
      assert.ok(conflictCommit.unavailable_reason);
    } finally {
      service.work.atomic = origAtomic;
      service.publications.liveTarget = origTake;
    }
    assert.deepEqual(auditRowsSince(since), [
      {
        action: "certify",
        outcome: "error",
        error_code: "CONFLICT",
        proposal_id: certProp.id,
        accessed_sources: ["staff"],
      },
    ]);

    // P2-1 (round 9): cross-source comparison card failing or aborting DURING replay DuckDB read
    // still records BOTH sides across dry_run, commit, propose, and mid-read ABORTED without saving.
    const artifactsBefore = Number(
      (db.prepare("SELECT COUNT(*) AS n FROM kernel_artifact").get() as { n: number }).n,
    );
    const replayRank = { plot: { kind: "rank", measure: "headcount", value: "current" } };
    const replayInput = {
      run_id: crossCompare.payload.run_id,
      title: "跨源重算超限",
      intent: "live" as const,
      trailing_window: "last_6_months" as const,
      presentation: replayRank,
    };
    since = mark();
    const replayDry = await saveTool.execute(
      admin,
      { ...replayInput, dry_run: true },
      { channel: "mcp", maxRows: 2 },
    );
    const replayCommit = await saveTool.execute(admin, replayInput, { channel: "mcp", maxRows: 2 });
    const replayPropose = await saveTool.propose!(admin, replayInput, {
      channel: "agent",
      maxRows: 2,
    });
    assert.deepEqual([replayDry.ok, replayCommit.ok, replayPropose.ok], [false, false, false]);

    const abortDuringReplay = new AbortController();
    const origRecord = service.audit.recordAccessedSources.bind(service.audit);
    let abortReplayOnce = true;
    service.audit.recordAccessedSources = (env, sources) => {
      origRecord(env, sources);
      if (abortReplayOnce) {
        abortReplayOnce = false;
        abortDuringReplay.abort(new DOMException("aborted", "AbortError"));
      }
    };
    try {
      await assert.rejects(() =>
        saveTool.propose!(admin, replayInput, {
          channel: "agent",
          signal: abortDuringReplay.signal,
        }),
      );
    } finally {
      service.audit.recordAccessedSources = origRecord;
    }
    const artifactsAfter = Number(
      (db.prepare("SELECT COUNT(*) AS n FROM kernel_artifact").get() as { n: number }).n,
    );
    assert.equal(artifactsAfter, artifactsBefore);
    assert.deepEqual(auditRowsSince(since), [
      {
        action: "tool.save_view",
        outcome: "error",
        error_code: "RESULT_TOO_LARGE",
        proposal_id: null,
        accessed_sources: ["leavers", "staff"],
      },
      {
        action: "artifact_save",
        outcome: "error",
        error_code: "RESULT_TOO_LARGE",
        proposal_id: null,
        accessed_sources: ["leavers", "staff"],
      },
      {
        action: "tool.save_view",
        outcome: "error",
        error_code: "RESULT_TOO_LARGE",
        proposal_id: null,
        accessed_sources: ["leavers", "staff"],
      },
      {
        action: "tool.save_view",
        outcome: "error",
        error_code: "ABORTED",
        proposal_id: null,
        accessed_sources: ["leavers", "staff"],
      },
    ]);

    // Presentation failure after comparison keeps combined `facts.request` (primary + reference)
    // instead of being clobbered by the reference sub-query's earlier `probing()`.
    since = mark();
    const badPres = await surface
      .modelToolsFor(admin)
      .find((t) => t.name === "query")!
      .execute(
        admin,
        {
          metrics: [{ unit_id: staffMetric.metric_id, version: staffMetric.version }],
          clock: "2026-11",
          group_by: ["org_name"],
          compare_to: "mom",
          presentation: { plot: { kind: "rank", measure: "missing__delta" } },
        },
        { channel: "mcp" },
      );
    assert.equal(badPres.ok, false);
    const badPresRow = db
      .prepare(
        "SELECT outcome, error_code, request_json, accessed_sources_json FROM kernel_audit_log WHERE rowid > ?",
      )
      .all(since) as {
      outcome: string;
      error_code: string | null;
      request_json: string | null;
      accessed_sources_json: string | null;
    }[];
    assert.equal(badPresRow.length, 1);
    assert.equal(badPresRow[0]!.outcome, "error");
    assert.equal(badPresRow[0]!.error_code, "MEASURE_UNKNOWN");
    assert.deepEqual(JSON.parse(badPresRow[0]!.accessed_sources_json ?? "[]"), ["staff"]);
    const badReq = JSON.parse(badPresRow[0]!.request_json ?? "{}") as {
      kind?: string;
      view?: { clock_points?: string[] };
      reference?: { clock_points?: string[] };
    };
    assert.equal(badReq.kind, "view");
    assert.deepEqual(badReq.view?.clock_points, ["2026-11"]);
    assert.deepEqual(badReq.reference?.clock_points, ["2026-10"]);
  }));
