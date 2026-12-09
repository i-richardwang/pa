import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir, link, writeFile, symlink, rename } from "node:fs/promises";
import { test } from "node:test";
import {
  assembleSemanticPackage,
  boardDto,
  queryRunsPageDto,
  type SemanticQuery,
} from "@pa/semantic";
import { sampleCatalog, withSample } from "./engine_fixture.ts";
import { localAdmin } from "../src/core/auth.ts";
import { readConfig } from "../src/config.ts";
import { describeError } from "../src/core/contracts.ts";
import { createFeedbackService } from "../src/core/feedback_service.ts";
import { createServices } from "../src/core/services.ts";
import { createUsageService } from "../src/core/usage_service.ts";
import { createCapabilities } from "../src/capabilities/registry.ts";
import { protocolFixture } from "./protocol_fixture.ts";
import { openSqlite } from "../src/storage/sqlite.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import {
  ForbiddenError,
  NotFoundError,
  ConflictError,
  ValidationError,
} from "../src/engine/errors.ts";
import type { Principal } from "../src/engine/access_control.ts";

const admin = localAdmin,
  analyst: Principal = { ...admin, role: "analyst", userId: "author" },
  viewer: Principal = {
    ...admin,
    userId: "reader",
    role: "viewer",
    orgScope: { kind: "scoped", organizations: ["org"] },
  };
const query: SemanticQuery = {
  time: { kind: "latest_month" },
  columns: [{ kind: "metric", key: "n", metric: "n" }],
  dimensions: ["org"],
};
const config = readConfig({ PA_ALLOW_OPEN: "1" });
test("Report CAS, revision retention, board defaults, live projections and owner-bound runs", () =>
  withSample(async (engine, dir) => {
    const db = await openSqlite(":memory:");
    try {
      await migrateDatabase(db);
      const s = createServices(db, engine, config.baseUrl);
      const report = s.reports.create(analyst, {
        name: "Draft",
        query,
        presentation: { type: "table" },
      });
      assert.throws(() => s.reports.get(viewer, report.id), NotFoundError);
      assert.throws(() => s.reports.create(viewer, { name: "New", query }), ForbiddenError);
      const shared = s.reports.update(
        analyst,
        report.id,
        { name: "Shared", visibility: "shared" },
        1,
      );
      assert.throws(
        () => s.reports.update(analyst, report.id, { name: "Stale" }, 1),
        ConflictError,
      );
      assert.throws(
        () => s.reports.update(viewer, report.id, { name: "Other" }, 2),
        ForbiddenError,
      );
      assert.throws(
        () => s.reports.update(analyst, report.id, { is_official: true }, 2),
        ForbiddenError,
      );
      const changed = s.reports.update(
        admin,
        report.id,
        { is_official: true, query: { ...query, dimensions: [] } },
        shared.revision,
      );
      const restored = s.reports.restoreRevision(analyst, report.id, 1, changed.revision);
      assert.equal(restored.revision, 4);
      assert.deepEqual(restored.query_ir, query);
      assert.equal(restored.is_official, true);
      assert.equal(s.reports.list(viewer, { scope: "official" }).length, 1);
      const run = await s.reports.run(viewer, report.id);
      assert.deepEqual(
        run.result.rows.map((r) => r.org),
        ["org"],
      );
      assert.throws(() => s.query.getQueryRun(admin, run.run_id), NotFoundError);
      assert.equal(s.query.listQueryRuns(admin).total, 0);
      const invalid = await s.query.runQuery(viewer, query);
      for (const fingerprint of ["", null]) {
        db.prepare(
          "UPDATE query_run SET metadata_json=json_patch(metadata_json, ?) WHERE id=?",
        ).run(JSON.stringify({ snapshot_fingerprint: fingerprint }), invalid.run_id);
        assert.throws(() => s.query.getQueryRun(viewer, invalid.run_id), /snapshot_fingerprint/);
      }
      const b = s.boards.create(analyst, { name: "Board" });
      assert.throws(() => s.boards.get(viewer, b.id), NotFoundError);
      const tiled = s.boards.addReport(analyst, b.id, report.id, 1);
      s.boards.update(
        analyst,
        b.id,
        {
          visibility: "shared",
          default_filters: {
            time: { kind: "month", month: "2025-01" },
            org_filter_enabled: true,
            organizations: ["org"],
          },
        },
        tiled.revision,
      );
      assert.equal(s.boards.get(viewer, b.id).tiles[0].type, "report");
      assert.throws(() => s.boards.update(viewer, b.id, { name: "No" }, 3), ForbiddenError);
      assert.throws(() => s.boards.update(admin, b.id, { name: "Stale" }, 2), ConflictError);
      assert.equal(s.boards.update(admin, b.id, { is_official: true }, 3).is_official, true);
      const filtered = await s.boards.runTile(viewer, b.id, report.id);
      assert.equal(filtered.time_override_status, "applied");
      assert.equal(filtered.result.rows[0].n, 1);
      const cleared = await s.boards.runTile(viewer, b.id, report.id, { org_filter: [] });
      assert.equal(cleared.result.rows[0].n, 1);
      const hidden = await s.boards.runTile(viewer, b.id, report.id, { org_filter: ["=1+1"] });
      assert.deepEqual(hidden.result.rows, []);
      const replay = await s.query.replayQueryRun(viewer, hidden.run_id);
      assert.deepEqual(replay.result.rows, []);
      const cell = { column: "n", cell_coordinates: { org: "org" } };
      const reportSource = { kind: "report", report_id: report.id } as const;
      const boardSource = { ...reportSource, board_id: b.id };
      assert.equal(
        (await s.query.inspectRecords(viewer, { ...cell, source: boardSource })).total_matched,
        1,
      );
      assert.equal(
        (await s.query.inspectRecords(viewer, { ...cell, source: reportSource })).total_matched,
        3,
      );
      assert.equal(
        (await s.query.inspectRecords(viewer, { ...cell, source: { kind: "query", query } }))
          .total_matched,
        3,
      );
      await assert.rejects(
        s.query.inspectRecords(viewer, {
          ...cell,
          source: { ...boardSource, org_filter: ["=1+1"] },
        }),
        NotFoundError,
      );
      const ticket = s.query.createExportTicket(viewer, { run_id: hidden.run_id }),
        token = ticket.download_url.split("/").at(-1)!;
      await assert.rejects(s.query.downloadExport(admin, token), NotFoundError);
      assert.equal(
        (await new Response(await s.query.downloadExport(viewer, token)).text()).trim().split("\n")
          .length,
        1,
      );
      const ttl = Date.parse(ticket.expires_at) - Date.now();
      assert.ok(ttl > 14 * 60000 && ttl <= 15 * 60000);
      db.exec("UPDATE export_ticket SET expires_at='2000'");
      await assert.rejects(s.query.downloadExport(viewer, token), NotFoundError);
      const fixed = {
        kind: "metric" as const,
        metric: "n",
        key: "fixed",
        time: { kind: "month" as const, month: "2025-02" },
      };
      const pinned = s.reports.update(
        analyst,
        report.id,
        { query: { ...query, columns: [...query.columns, fixed] } },
        restored.revision,
      );
      const partial = await s.boards.runTile(viewer, b.id, report.id);
      assert.equal(partial.time_override_status, "partial");
      assert.deepEqual([partial.result.rows[0].n, partial.result.rows[0].fixed], [1, 3]);
      let rev = pinned.revision;
      for (let i = 0; i < 22; i++)
        rev = s.reports.update(analyst, report.id, { name: `V${i}` }, rev).revision;
      assert.equal((await s.reports.listRevisions(analyst, report.id)).length, 20);
      const archived = s.reports.archive(analyst, report.id, rev);
      assert.equal(s.reports.list(viewer).length, 0);
      assert.equal(s.reports.list(analyst, { scope: "archived" }).length, 1);
      assert.equal(Reflect.get(s.boards.get(viewer, b.id).tiles[0], "available"), false);
      const renamedWithArchivedTile = s.boards.update(
        analyst,
        b.id,
        { name: "Board renamed" },
        s.boards.get(analyst, b.id).revision,
      );
      assert.equal(renamedWithArchivedTile.name, "Board renamed");
      s.reports.restore(analyst, report.id, archived.revision);
      assert.throws(
        () => s.boards.archive(analyst, b.id, renamedWithArchivedTile.revision - 1),
        ConflictError,
      );
      const archivedBoard = s.boards.archive(analyst, b.id, renamedWithArchivedTile.revision);
      assert.throws(() => s.boards.get(viewer, b.id), NotFoundError);
      s.boards.restore(analyst, b.id, archivedBoard.revision);
      const recordInput = {
        source: { kind: "run", run_id: run.run_id },
        column: "n",
        cell_coordinates: { org: "org" },
      } as const;
      await s.query.inspectRecords(viewer, recordInput);
      await s.query.inspectRecords(viewer, {
        source: { kind: "query", query: { ...query, summary: "grand_total" } },
        column: "n",
        summary: true,
        cell_coordinates: {},
        search: "audit-search",
      });
      const audit = db
        .prepare(
          "SELECT source_kind,source_id,period_label,is_summary,snapshot_fingerprint,coordinates_json FROM record_projection_audit WHERE outcome='ok' ORDER BY id",
        )
        .all() as Record<string, unknown>[];
      assert.deepEqual(
        audit.map((r) => [
          r.source_kind,
          r.source_kind === "query" ? "query" : r.source_id,
          r.period_label,
          r.is_summary,
        ]),
        [
          ["board", b.id, "2025-01", 0],
          ["report", report.id, "2025-02", 0],
          ["query", "query", "2025-02", 0],
          ["run", run.run_id, "2025-02", 0],
          ["query", "query", "2025-02", 1],
        ],
      );
      assert.ok(
        audit.every(
          (r) =>
            r.snapshot_fingerprint === "first" &&
            JSON.parse(String(r.coordinates_json)).bucket_idx === 0,
        ),
      );
      assert.doesNotMatch(JSON.stringify(audit), /audit-search|record_id/);
      await assert.rejects(
        s.query.inspectRecords(viewer, {
          source: { kind: "query", query: { ...query, summary: "grand_total" } },
          column: "n",
          summary: true,
          cell_coordinates: { org: "org" },
        }),
        /bucket_idx/,
      );
      const cardRun = await s.query.runQuery(admin, query);
      const { handlers } = protocolFixture(config, db, engine);
      const download = s.query.createExportTicket(viewer, { run_id: run.run_id });
      const next = join(dir, "v2");
      await mkdir(next);
      await link(engine.snapshot.files.get("sample")!, join(next, "sample.parquet"));
      await writeFile(
        join(next, "manifest.json"),
        JSON.stringify({
          schema_version: 2,
          version: "rotated",
          content_fingerprint: "rotated",
          files: { "sample.parquet": {} },
        }),
      );
      await symlink("v2", join(dir, "next"));
      await rename(join(dir, "next"), join(dir, "current"));
      await engine.refreshIfChanged();
      const cardResponse = await handlers.handleMcp(
        new Request(`${config.baseUrl}/mcp`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "show_result_card", arguments: { run_id: cardRun.run_id } },
          }),
        }),
      );
      assert.equal(cardResponse.status, 200);
      const payload = await cardResponse.text();
      const envelope = JSON.parse(
        payload.startsWith("{")
          ? payload
          : payload
              .split("\n")
              .find((line) => line.startsWith("data:"))!
              .slice(5),
      );
      assert.ok(envelope.result.isError);
      assert.equal(JSON.parse(envelope.result.content[0].text).code, "CONFLICT");
      assert.equal(
        s.usage.summary(admin, { capability: "show_result_card" }).recent_logs[0].error_summary,
        "资源版本已变更",
      );
      await assert.rejects(s.query.getRunForDisplay(viewer, run.run_id), ConflictError);
      await assert.rejects(s.query.inspectRecords(viewer, recordInput), ConflictError);
      await assert.rejects(
        s.query.downloadExport(viewer, download.download_url.split("/").at(-1)!),
        ConflictError,
      );
      const exportRows = () => ({
        tickets: db.prepare("SELECT token_hash FROM export_ticket").all().length,
        audit: db
          .prepare("SELECT run_id,outcome FROM export_audit ORDER BY id")
          .all()
          .map((r) => {
            const { run_id, outcome } = r as { run_id: string; outcome: string };
            return [run_id, outcome];
          }),
      });
      const beforeStaleTicket = exportRows();
      assert.throws(
        () => s.query.createExportTicket(viewer, { run_id: run.run_id }),
        ConflictError,
      );
      assert.deepEqual(exportRows(), {
        tickets: beforeStaleTicket.tickets,
        audit: [...beforeStaleTicket.audit, [run.run_id, "error"]],
      });
      const stored = JSON.stringify(db.prepare("SELECT * FROM query_run").all());
      assert.doesNotMatch(stored, /"rows"|record_id/);
      db.exec("UPDATE query_run SET expires_at='2000'");
      assert.throws(() => s.query.getQueryRun(viewer, run.run_id), NotFoundError);
    } finally {
      db.close();
    }
  }));
test("Catalog visibility, term aliases and in-process capabilities", () =>
  withSample(async (engine) => {
    const db = await openSqlite(":memory:");
    try {
      await migrateDatabase(db);
      const s = createServices(db, engine, config.baseUrl),
        caps = createCapabilities(s, config.baseUrl);
      assert.deepEqual(s.catalog.getCatalog(viewer).org_directory.organizations, ["org"]);
      assert.equal(s.catalog.getCatalog(admin).org_directory.organizations.length, 2);
      for (const p of [admin, viewer]) {
        const scoped = s.catalog.getCatalog({
          ...p,
          orgScope: { kind: "scoped", department_ids: ["p"] },
        });
        assert.deepEqual(
          scoped.org_directory.departments.map((d) => d.department_id),
          ["p", "u10", "u100"],
        );
      }
      assert.equal(
        s.catalog.getCatalog(viewer).measures.some((m) => m.id === "private_support"),
        false,
      );
      assert.deepEqual(
        s.catalog.getCatalog(admin).sensitive_domains,
        engine.catalog.policies.sensitive_domains,
      );
      assert.equal(s.catalog.getCatalog(viewer).sensitive_domains, undefined);
      assert.ok(s.catalog.getCapabilityMap(admin).datasets.length);
      assert.throws(() => s.catalog.getCapabilityMap(viewer), ForbiddenError);
      const t = s.businessTerms.create(admin, {
        name: "Head count",
        definition: "Count",
        aliases: ["People"],
        members: ["n"],
      });
      s.businessTerms.update(admin, t.id, { context: "Monthly" });
      const t2 = s.businessTerms.create(admin, {
        name: "People total",
        definition: "Total",
        aliases: ["people"],
      });
      assert.equal(s.businessTerms.resolve([" PEOPLE "]).ambiguous.length, 1);
      s.businessTerms.archive(admin, t2.id);
      assert.equal(s.businessTerms.resolve(["people"]).matched[0].ids[0], t.id);
      s.businessTerms.restore(admin, t2.id);
      s.businessTerms.create(admin, {
        name: "Restricted",
        definition: "Restricted",
        members: ["private_support"],
      });
      const catalog = await caps.search_catalog.invoke(viewer, { terms: ["People", "nothing"] });
      assert.ok(catalog.ok);
      assert.deepEqual(catalog.value.unmatched_terms, ["nothing"]);
      assert.equal(catalog.value.ambiguous_terms.length, 1);
      assert.ok(catalog.value.measures.some((m) => m.id === "n"));
      assert.equal(s.catalog.searchCatalog(viewer, ["Restricted"]).terms.length, 0);
      const values = await caps.list_dimension_values.invoke(viewer, { dimension: "org" });
      assert.ok(values.ok);
      assert.deepEqual(values.value.values, ["org"]);
      assert.equal(
        (await caps.list_dimension_values.invoke(admin, { dimension: "record_id" })).ok,
        false,
      );
      const run = await caps.run_query.invoke(admin, { query });
      assert.ok(run.ok);
      const runSource = { kind: "run", run_id: run.value.run_id };
      const records = await caps.inspect_records.invoke(admin, {
        source: runSource,
        column: "n",
        cell_coordinates: { org: "org" },
      });
      assert.ok(records.ok);
      assert.equal(records.value.total_matched, 3);
      const denied = await caps.inspect_records.invoke(viewer, {
        source: runSource,
        column: "n",
        cell_coordinates: { org: "org" },
      });
      assert.ok(!denied.ok);
      assert.equal(denied.error.code, "NOT_FOUND");
      const exp = await caps.export_csv.invoke(admin, { run_id: run.value.run_id });
      assert.ok(exp.ok);
      const managed = await caps.manage_report.invoke(analyst, {
        operation: { action: "save", name: "Report", source: { kind: "query", query } },
      });
      assert.ok(managed.ok);
      assert.ok(
        (
          await caps.manage_report.invoke(analyst, {
            operation: {
              action: "update",
              report_id: managed.value.reports[0].id,
              if_revision: 1,
              name: "Changed",
            },
          })
        ).ok,
      );
      assert.ok((await caps.find_reports.invoke(analyst, {})).ok);
      for (const ask of [" More   data ", "more data"])
        assert.ok(
          (await caps.submit_gap_feedback.invoke(viewer, { ask, detail: "Need trend" })).ok,
        );
      const [group] = (await s.feedback.listGrouped(admin)).groups;
      assert.equal(group.count, 2);
      s.feedback.resolve(admin, group.topic_key, { status: "accepted", note: "Planned" });
      assert.equal((await s.feedback.listGrouped(admin, { status: "accepted" })).total, 1);
      const conversion = {
        name: "Trend coverage",
        definition: "Monthly",
        feedback_topic_key: group.topic_key,
      };
      assert.throws(() => s.businessTerms.create(admin, conversion), NotFoundError);
      assert.ok(!s.businessTerms.listActive().some((term) => term.name === conversion.name));
      s.feedback.submit(viewer, { ask: group.topic_key });
      s.businessTerms.create(admin, conversion);
      assert.equal((await s.feedback.listGrouped(admin, { status: "open" })).total, 0);
      assert.equal(
        (await s.feedback.listGrouped(admin, { status: "accepted" })).groups[0].count,
        3,
      );
      assert.ok(s.usage.summary(admin).by_capability.length >= 7);
      const { handlers } = protocolFixture(config, db, engine);
      const request = new Request(`${config.baseUrl}/readyz`);
      assert.equal((await handlers.handleReadyz(request)).status, 200);
      const forbidden = await handlers.handleReadyz(
        new Request(request, {
          headers: { Origin: "https://unknown.example" },
        }),
      );
      assert.equal(forbidden.status, 403);
      assert.equal((await forbidden.json()).error.code, "FORBIDDEN");
      const invalid = await handlers.handleExportDownload(
        new Request(`${config.baseUrl}/export/expired`),
      );
      assert.equal(invalid.status, 404);
      assert.equal((await invalid.json()).error.code, "NOT_FOUND");
    } finally {
      db.close();
    }
  }));

test("board publication requires the owner's exact report revisions and keeps inaccessible tiles uniform", () =>
  withSample(async (engine) => {
    const db = await openSqlite(":memory:");
    try {
      await migrateDatabase(db);
      const s = createServices(db, engine, config.baseUrl);
      const draft = s.reports.create(analyst, { name: "Private panel", query });
      const another = s.reports.create(analyst, { name: "Second panel", query });
      const board = s.boards.create(analyst, { name: "Board" });
      const withTile = s.boards.addReport(analyst, board.id, draft.id, board.revision);
      assert.equal(withTile.added, true);
      const duplicate = s.boards.addReport(analyst, board.id, draft.id, board.revision);
      assert.equal(duplicate.added, false);
      assert.equal(duplicate.revision, withTile.revision);
      assert.equal(duplicate.tiles.length, 1);
      const withBoth = s.boards.addReport(analyst, board.id, another.id, withTile.revision);
      const revised = s.reports.update(
        analyst,
        draft.id,
        { name: "Revised panel" },
        draft.revision,
      );
      const expected = [revised, another].map(({ id, name, revision }) => ({ id, name, revision }));
      const consent = expected.map(({ id, revision }) => ({ id, if_revision: revision }));
      for (const offered of [
        undefined,
        consent.slice(0, 1),
        [consent[0], consent[0]],
        [consent[0], { id: "extra", if_revision: 1 }],
        [{ id: draft.id, if_revision: draft.revision }, consent[1]],
      ]) {
        assert.throws(
          () =>
            s.boards.update(
              analyst,
              board.id,
              { visibility: "shared", publish_private_reports: offered },
              withBoth.revision,
            ),
          (e) => {
            assert.deepEqual(describeError(e), {
              status: 409,
              error: {
                code: "private_reports_on_shared_board",
                message: "共享看板包含私有报告",
                details: { reports: expected },
              },
            });
            return true;
          },
        );
      }
      const publish = {
        visibility: "shared",
        publish_private_reports: [...consent].reverse(),
      } as const;
      db.prepare(`CREATE TRIGGER reject_report_publish BEFORE UPDATE ON report
        WHEN OLD.name='Second panel' BEGIN SELECT RAISE(IGNORE); END`).run();
      assert.throws(
        () =>
          s.boards.update(
            analyst,
            board.id,
            { ...publish, publish_private_reports: consent },
            withBoth.revision,
          ),
        (e) => {
          assert.deepEqual(describeError(e).error.details, { reports: expected });
          return true;
        },
      );
      assert.equal(s.reports.get(analyst, revised.id).visibility, "private");
      assert.deepEqual(
        s.reports.listRevisions(analyst, revised.id).map((r) => r.revision),
        [2, 1],
      );
      db.exec("DROP TRIGGER reject_report_publish");

      db.exec(
        "CREATE TRIGGER reject_board_publish BEFORE UPDATE ON board BEGIN SELECT RAISE(ABORT,'fixture rollback'); END",
      );
      assert.throws(
        () => s.boards.update(analyst, board.id, publish, withBoth.revision),
        /fixture rollback/,
      );
      for (const r of [revised, another]) {
        assert.equal(s.reports.get(analyst, r.id).visibility, "private");
        assert.equal(s.reports.get(analyst, r.id).revision, r.revision);
      }
      assert.equal(s.boards.get(analyst, board.id).visibility, "private");
      db.exec("DROP TRIGGER reject_board_publish");
      const shared = s.boards.update(analyst, board.id, publish, withBoth.revision);
      assert.equal(s.reports.get(viewer, revised.id).visibility, "shared");
      assert.deepEqual(
        s.reports.listRevisions(analyst, revised.id).map((r) => [r.revision, r.editor_id]),
        [
          [3, analyst.userId],
          [2, analyst.userId],
          [1, analyst.userId],
        ],
      );

      const foreign = { ...analyst, userId: "another" };
      const foreignReport = s.reports.create(foreign, { name: "Hidden report", query });
      for (const reportId of [foreignReport.id, "missing"]) {
        assert.throws(
          () =>
            s.boards.addReport(admin, shared.id, reportId, shared.revision, {
              publish_private_reports: [{ id: reportId, if_revision: 1 }],
            }),
          { name: "NotFoundError", message: "文档不可用" },
        );
      }
      assert.equal(s.reports.get(foreign, foreignReport.id).visibility, "private");

      const newReport = s.reports.create(analyst, { name: "New report", query });
      assert.throws(
        () => s.boards.addReport(analyst, shared.id, newReport.id, shared.revision),
        ConflictError,
      );
      const added = s.boards.addReport(analyst, shared.id, newReport.id, shared.revision, {
        publish_private_reports: [{ id: newReport.id, if_revision: newReport.revision }],
      });
      assert.equal(added.added, true);
      assert.equal(s.reports.get(viewer, newReport.id).revision, 2);

      s.reports.update(analyst, revised.id, { visibility: "private" }, 3);
      s.reports.archive(analyst, another.id, 2);
      db.prepare("DELETE FROM report WHERE id=?").run(newReport.id);
      for (const [p, reasons] of [
        [viewer, ["unavailable", "unavailable", "unavailable"]],
        [admin, ["unavailable", "unavailable", "unavailable"]],
        [analyst, [undefined, "archived", "unavailable"]],
      ] as const) {
        const tiles = boardDto.parse(s.boards.get(p, board.id)).tiles;
        assert.deepEqual(
          tiles.map((t) => t.type === "report" && t.unavailable_reason),
          reasons,
        );
        assert.ok(tiles.every((t) => t.type !== "report" || t.available || t.name === undefined));
      }
      for (const reportId of [revised.id, another.id, newReport.id]) {
        assert.throws(() => s.boards.tileQuery(admin, shared.id, reportId), {
          name: "NotFoundError",
          message: "看板卡片关联的报告已归档或无权访问",
        });
      }
      assert.throws(() => s.boards.addReport(admin, shared.id, revised.id, added.revision), {
        name: "NotFoundError",
        message: "文档不可用",
      });
      const foreignBefore = s.reports.get(analyst, revised.id);
      const edited = s.boards.update(admin, shared.id, { name: "Renamed" }, added.revision);
      assert.equal(edited.name, "Renamed");
      assert.deepEqual(s.reports.get(analyst, revised.id), foreignBefore);
      const archivedBoard = s.boards.archive(analyst, shared.id, edited.revision);
      assert.throws(
        () => s.boards.restore(analyst, shared.id, archivedBoard.revision),
        (e) => {
          assert.deepEqual(describeError(e).error.details, {
            reports: [{ id: revised.id, name: revised.name, revision: 4 }],
          });
          return true;
        },
      );
      const restoredBoard = s.boards.restore(analyst, shared.id, archivedBoard.revision, {
        publish_private_reports: [{ id: revised.id, if_revision: 4 }],
      });
      assert.equal(restoredBoard.archived_at, null);
      assert.equal(s.reports.get(viewer, revised.id).visibility, "shared");
    } finally {
      db.close();
    }
  }));

test("explore history paginates by source, retains origin TTLs and audits the board report reference", () =>
  withSample(async (engine) => {
    const db = await openSqlite(":memory:");
    try {
      await migrateDatabase(db);
      const s = createServices(db, engine, config.baseUrl);
      const report = s.reports.create(admin, {
        name: "Pinned",
        visibility: "shared",
        query: {
          ...query,
          columns: [
            { kind: "metric", key: "n", metric: "n", time: { kind: "month", month: "2025-01" } },
          ],
        },
      });
      const board = s.boards.create(admin, { name: "Shared", visibility: "shared" });
      s.boards.addReport(admin, board.id, report.id, board.revision);
      const time_override = { kind: "month", month: "2025-02" } as const;
      const reportRun = await s.reports.run(admin, report.id, { time_override });
      const boardRun = await s.boards.runTile(admin, board.id, report.id, { time_override });
      for (const run of [reportRun, boardRun]) {
        assert.equal(run.time_override_status, "ignored");
        assert.equal(run.result.rows[0].n, 1);
      }
      const explore = await s.query.runQuery(admin, query, undefined, {
        title: "Explore title",
      });
      const mcp = await createCapabilities(s, config.baseUrl).run_query.invoke(admin, { query });
      assert.ok(mcp.ok);
      for (const [run, source, days, title] of [
        [reportRun, "report", 7, report.name],
        [boardRun, "board", 7, report.name],
        [explore, "explore", 90, "Explore title"],
        [mcp.value, "mcp", 90, mcp.value.structure_title],
      ] as const) {
        const doc = s.query.getQueryRun(admin, run.run_id);
        assert.equal(doc.source, source);
        assert.equal(doc.title, title);
        const base = Date.parse(`${doc.created_at.replace(" ", "T")}Z`);
        assert.ok(Math.abs(Date.parse(doc.expires_at) - base - days * 86400000) < 1500);
      }
      for (const [offset, source] of [
        [0, "mcp"],
        [1, "explore"],
        [2, undefined],
      ] as const) {
        const page = queryRunsPageDto.parse(s.query.listQueryRuns(admin, { limit: 1, offset }));
        assert.equal(page.total, 2);
        assert.equal(page.offset, offset);
        assert.equal(page.limit, 1);
        assert.equal(page.runs[0]?.source, source);
      }
      assert.deepEqual(
        s.query.listQueryRuns(admin, { sources: ["board", "report"] }).runs.map((r) => r.source),
        ["board", "report"],
      );
      for (const term of ["kind", "columns", "latest_month"])
        assert.equal(s.query.listQueryRuns(admin, { search: term }).total, 0);
      assert.equal(s.query.listQueryRuns(admin, { search: "Explore title" }).total, 1);
      assert.equal(s.query.listQueryRuns(admin, { search: "探索" }).total, 1);
      assert.equal(s.query.listQueryRuns(admin, { search: "柱状图" }).total, 2);
      assert.equal(s.query.listQueryRuns(viewer).total, 0);
      await s.query.inspectRecords(admin, {
        source: { kind: "report", report_id: report.id, board_id: board.id },
        column: "n",
        cell_coordinates: { org: "org" },
      });
      await assert.rejects(
        s.query.inspectRecords(admin, {
          source: { kind: "report", report_id: "caller supplied text", board_id: board.id },
          column: "n",
          cell_coordinates: {},
        }),
        NotFoundError,
      );
      await s.query.inspectRecords(admin, {
        source: { kind: "report", report_id: report.id },
        column: "n",
        cell_coordinates: { org: "org" },
      });
      assert.deepEqual(
        db
          .prepare("SELECT source_reference_id AS ref FROM record_projection_audit ORDER BY id")
          .all()
          .map((r) => (r as { ref: string | null }).ref),
        [report.id, null, null],
      );
    } finally {
      db.close();
    }
  }));

test("aborted runs are not saved and history lists the newest run of each workbench session", () =>
  withSample(async (engine) => {
    const db = await openSqlite(":memory:");
    try {
      await migrateDatabase(db);
      const s = createServices(db, engine, config.baseUrl);
      const count = (table: string) =>
        (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
      const cancelled = new AbortController();
      cancelled.abort();
      await assert.rejects(
        s.query.runQuery(admin, query, undefined, { signal: cancelled.signal }),
        { name: "AbortError" },
      );
      assert.equal(count("query_run"), 0);
      assert.equal(count("usage_log"), 0);

      const workbenchSessionId = "0b0f8f8e-6a1c-4f5e-9a51-1d2a7c3e4b50";
      const other = "6f1c2d3e-4b5a-4c7d-8e9f-0a1b2c3d4e5f";
      const superseded = await s.query.runQuery(admin, query, undefined, { workbenchSessionId });
      const exported = await s.query.runQuery(admin, query, undefined, { workbenchSessionId });
      s.query.createExportTicket(admin, { run_id: exported.run_id });
      const latest = await s.query.runQuery(admin, query, undefined, { workbenchSessionId });
      const otherLatest = await s.query.runQuery(admin, query, undefined, {
        workbenchSessionId: other,
      });
      const unscoped = await s.query.runQuery(admin, query);
      const listed = s.query.listQueryRuns(admin);
      assert.equal(listed.total, 4);
      assert.deepEqual(
        listed.runs.map((run) => run.run_id),
        [unscoped, otherLatest, latest, exported].map((run) => run.run_id),
      );
      assert.equal(s.query.getQueryRun(admin, superseded.run_id).run_id, superseded.run_id);
      assert.ok(s.query.createExportTicket(admin, { run_id: superseded.run_id }).download_url);
    } finally {
      db.close();
    }
  }));

test("usage diagnostics aggregate catalog matches and errors without storing caller text", () =>
  withSample(async (engine) => {
    const db = await openSqlite(":memory:");
    try {
      await migrateDatabase(db);
      const s = createServices(db, engine, config.baseUrl);
      const caps = createCapabilities(s, config.baseUrl);
      const secret = "caller supplied private text";
      for (const terms of [[secret, "sample"], [secret, "another gap"], []]) {
        assert.ok((await caps.search_catalog.invoke(admin, { terms })).ok);
      }
      assert.ok(
        (await caps.list_dimension_values.invoke(admin, { dimension: "org", contains: secret })).ok,
      );
      assert.ok(!(await caps.list_dimension_values.invoke(admin, { dimension: secret })).ok);
      assert.ok((await caps.find_reports.invoke(admin, { search: secret })).ok);
      assert.ok(
        (
          await caps.manage_report.invoke(admin, {
            operation: { action: "save", name: secret, source: { kind: "query", query } },
          })
        ).ok,
      );
      assert.ok((await caps.submit_gap_feedback.invoke(admin, { ask: secret })).ok);
      const custom: SemanticQuery = {
        ...query,
        columns: [
          { kind: "metric", key: "n", metric: "n", title: secret },
          {
            kind: "calc",
            key: "derived",
            title: secret,
            expr: { op: "+", left: "n", right: { literal: 1 } },
          },
        ],
      };
      assert.ok(
        !(
          await caps.run_query.invoke(admin, {
            query: {
              ...query,
              columns: [
                {
                  kind: "calc",
                  key: "cycle",
                  title: secret,
                  expr: { op: "+", left: "cycle", right: { literal: 1 } },
                },
              ],
            },
          })
        ).ok,
      );
      const run = await s.query.runQuery(admin, custom);
      assert.match(run.structure_title, new RegExp(secret));
      const page = s.usage.summary(admin, { limit: 1, offset: 0 });
      assert.equal(page.recent_logs.length, 1);
      assert.equal(page.recent_logs_total, 10);
      assert.equal(page.recent_logs[0].row_count, run.result.rows.length);
      assert.equal(page.recent_logs[0].subject_label, "Measure、org");
      assert.equal(page.recent_logs[0].truncated, false);
      assert.deepEqual(page.catalog_diagnostics, {
        total_searches: 3,
        zero_hit_searches: 1,
        partial_unmatched_searches: 1,
        unmatched_term_total: 3,
      });
      assert.equal(page.error_groups.length, 2);
      const error = s.usage.summary(admin, { capability: "run_query", outcome: "error" })
        .recent_logs[0];
      assert.equal(error.error_code, "VALIDATION_ERROR");
      assert.equal(error.error_summary, "请求字段或查询条件无效");
      const search = s.usage.summary(admin, { capability: "search_catalog" });
      assert.deepEqual(
        search.recent_logs.map((r) => r.unmatched_count),
        [0, 2, 1],
      );
      assert.equal(search.recent_logs[1].subject_label, null);
      assert.match(search.recent_logs[2].subject_label ?? "", /Sample/);
      assert.equal(s.usage.summary(admin, { search: secret }).recent_logs_total, 0);
      assert.doesNotMatch(
        JSON.stringify(db.prepare("SELECT * FROM usage_log").all()),
        /caller supplied private text|another gap/,
      );
    } finally {
      db.close();
    }
  }));

test("usage resolves profiles for the requested IDs and supports an overview without logs", async () => {
  const db = await openSqlite(":memory:");
  const auth = await openSqlite(":memory:");
  try {
    await migrateDatabase(db);
    auth.exec(`CREATE TABLE "user" (id TEXT, name TEXT, email TEXT);
      WITH RECURSIVE accounts(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM accounts WHERE id < 205)
      INSERT INTO "user" SELECT 'user-' || id, 'Member ' || id, id || '@example.org' FROM accounts;`);
    const usage = createUsageService(db, sampleCatalog(), auth);
    usage.log({ ...viewer, userId: "user-205" }, "run_query", "ok", 10);
    const overview = usage.summary(admin, { limit: 0 });
    assert.equal(overview.overview.count, 1);
    assert.deepEqual(overview.recent_logs, []);
    assert.equal(overview.recent_logs_total, 1);
    assert.deepEqual(overview.users, [
      { user_id: "user-205", name: "Member 205", email: "205@example.org" },
    ]);
    const logs = usage.summary(admin, { limit: 1 });
    assert.equal(logs.recent_logs[0].user_id, logs.users[0].user_id);
    assert.throws(() => usage.summary(viewer, { limit: 0 }), /forbidden/i);
  } finally {
    auth.close();
    db.close();
  }
});

test("usage subjects omit restricted domains and metrics with restricted dependencies", async () => {
  const sample = sampleCatalog();
  const privateMetric = sample.metrics.get("private_support");
  assert.ok(privateMetric);
  const catalog = assembleSemanticPackage({
    manifest: {
      ...sample.manifest,
      domains: [
        ...sample.manifest.domains,
        {
          id: "private_domain",
          title: "Private domain",
          description: "Fixture",
          time_source: "calendar",
        },
      ],
    },
    datasets: [...sample.datasets.values()],
    metrics: [
      ...sample.metrics.values(),
      { ...privateMetric, id: "private_member", domain: "private_domain", title: "Private member" },
      {
        id: "private_derived",
        domain: "sample",
        title: "Private derived",
        description: "Fixture",
        format: "decimal",
        time_contract: privateMetric.time_contract,
        formula: { metric: "private_member" },
      },
    ],
    policies: sample.policies,
  });
  const db = await openSqlite(":memory:");
  try {
    await migrateDatabase(db);
    const usage = createUsageService(db, catalog);
    usage.log(admin, "search_catalog", "ok", 1, {
      subject: {
        domains: ["private_domain", "sample"],
        metrics: ["private_member", "private_derived"],
      },
    });
    assert.equal(usage.summary(admin).recent_logs[0].subject_label, "Sample");
  } finally {
    db.close();
  }
});

test("an interactive result ceiling is logged with its error code and truncation flag", () =>
  withSample(async (engine) => {
    const db = await openSqlite(":memory:");
    try {
      await migrateDatabase(db);
      const s = createServices(db, engine, config.baseUrl);
      await assert.rejects(s.query.runQuery(admin, { ...query, dimensions: ["segment"] }));
      const log = s.usage.summary(admin).recent_logs[0];
      assert.equal(log.error_code, "LIMIT_EXCEEDED");
      assert.equal(log.error_summary, "结果超出大小限制");
      assert.equal(log.truncated, true);
      assert.equal(log.row_count, null);
    } finally {
      db.close();
    }
  }, 2001));

test("feedback validates normalized keys before writing and batches profiles for capped recent entries", async () => {
  const db = await openSqlite(":memory:");
  const auth = await openSqlite(":memory:");
  try {
    await migrateDatabase(db);
    auth.exec(`CREATE TABLE "user" (id TEXT, name TEXT, email TEXT);
      INSERT INTO "user" VALUES ('local','Local','local@example.org'), ('reader','Reader','reader@example.org');`);
    const queries: string[] = [];
    const s = createFeedbackService(db, {
      prepare(sql) {
        queries.push(sql);
        return auth.prepare(sql);
      },
      exec: auth.exec.bind(auth),
      close: auth.close.bind(auth),
    });
    assert.throws(() => s.submit(admin, { ask: "ﬃ".repeat(101) }), ValidationError);
    assert.deepEqual(
      { ...(db.prepare("SELECT count(*) AS n FROM feedback").get() as object) },
      { n: 0 },
    );
    const oldest = s.submit(viewer, { ask: "Shared topic", detail: "old" });
    const recent = Array.from({ length: 24 }, (_, i) =>
      s.submit(admin, {
        ask: " shared   topic ",
        detail: String(i),
      }),
    );
    s.submit(viewer, { ask: "Another topic" });
    const { groups, total } = s.listGrouped(admin, { sort: "count" });
    assert.equal(total, 2);
    assert.equal(groups[0].count, 25);
    assert.equal(groups[0].topic_key, oldest.topic_key);
    assert.deepEqual(
      groups[0].entries.map((r) => r.id),
      recent
        .slice(-20)
        .reverse()
        .map((r) => r.id),
    );
    assert.deepEqual(
      groups[0].callers?.map((p) => p.user_id),
      ["local", "reader"],
    );
    assert.deepEqual(
      groups[1].callers?.map((p) => p.user_id),
      ["reader"],
    );
    assert.equal(queries.length, 1);
    assert.match(queries[0], /WHERE id IN/);
  } finally {
    auth.close();
    db.close();
  }
});
