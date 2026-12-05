import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir, link, writeFile, symlink, rename } from "node:fs/promises";
import { test } from "node:test";
import { z } from "zod";
import type { SemanticQuery } from "@pa/semantic";
import { withSample } from "./engine_fixture.ts";
import { localAdmin } from "../src/core/auth.ts";
import { readConfig } from "../src/config.ts";
import { createServices } from "../src/core/services.ts";
import { createCapabilities } from "../src/capabilities/registry.ts";
import { createHttpApp } from "../src/interfaces/http_app.ts";
import { openSqlite } from "../src/storage/sqlite.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { ForbiddenError, NotFoundError, ConflictError } from "../src/engine/errors.ts";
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
      const report = s.reports.create(analyst, { name: "Draft", query });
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
      assert.equal(s.query.listQueryRuns(admin).length, 0);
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
      const projection = { report_id: report.id, metric: "n", cell_coordinates: { org: "org" } };
      assert.equal(
        (await s.query.inspectRecords(viewer, { ...projection, board_id: b.id })).total_matched,
        1,
      );
      assert.equal((await s.query.inspectRecords(viewer, projection)).total_matched, 3);
      assert.equal(
        (
          await s.query.inspectRecords(viewer, {
            query,
            metric: "n",
            cell_coordinates: { org: "org" },
          })
        ).total_matched,
        3,
      );
      await assert.rejects(
        s.query.inspectRecords(viewer, { ...projection, board_id: b.id, org_filter: ["=1+1"] }),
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
      assert.equal(s.reports.listRevisions(analyst, report.id).length, 20);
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
      const recordInput = { run_id: run.run_id, column: "n", cell_coordinates: { org: "org" } };
      await s.query.inspectRecords(viewer, recordInput);
      await s.query.inspectRecords(viewer, {
        query: { ...query, summary: "grand_total" },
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
      await assert.rejects(s.query.inspectRecords(viewer, recordInput), ConflictError);
      await assert.rejects(
        s.query.downloadExport(viewer, download.download_url.split("/").at(-1)!),
        ConflictError,
      );
      const stored = JSON.stringify(db.prepare("SELECT * FROM query_run").all());
      assert.doesNotMatch(stored, /"rows"|record_id/);
      db.exec("UPDATE query_run SET expires_at='2000'");
      assert.throws(() => s.query.getQueryRun(viewer, run.run_id), NotFoundError);
    } finally {
      db.close();
    }
  }));
test("Catalog visibility, term aliases, governance and all seven in-process capabilities", () =>
  withSample(async (engine, dir) => {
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
      const records = await caps.inspect_records.invoke(admin, {
        run_id: run.value.run_id,
        column: "n",
        cell_coordinates: { org: "org" },
      });
      assert.ok(records.ok);
      assert.equal(records.value.total_matched, 3);
      const denied = await caps.inspect_records.invoke(viewer, {
        run_id: run.value.run_id,
        cell_coordinates: { org: "org" },
      });
      assert.ok(!denied.ok);
      assert.equal(denied.error.code, "not_found_error");
      const exp = await caps.export_csv.invoke(admin, { run_id: run.value.run_id });
      assert.ok(exp.ok);
      const managed = await caps.manage_report.invoke(analyst, {
        action: "save",
        query,
        name: "Report",
      });
      assert.ok(managed.ok);
      assert.ok(
        (
          await caps.manage_report.invoke(analyst, {
            action: "update",
            report_id: managed.value.reports[0].id,
            if_revision: 1,
            name: "Changed",
          })
        ).ok,
      );
      assert.ok((await caps.manage_report.invoke(analyst, { action: "find" })).ok);
      for (const ask of [" More   data ", "more data"])
        assert.ok(
          (await caps.submit_gap_feedback.invoke(viewer, { ask, detail: "Need trend" })).ok,
        );
      const [group] = s.feedback.listGrouped(admin);
      assert.equal(group.count, 2);
      s.feedback.resolve(admin, group.topic_key, { status: "accepted", note: "Planned" });
      assert.equal(s.feedback.listGrouped(admin, { status: "accepted" }).length, 1);
      const conversion = {
        name: "Trend coverage",
        definition: "Monthly",
        feedback_topic_key: group.topic_key,
      };
      assert.throws(() => s.businessTerms.create(admin, conversion), NotFoundError);
      assert.ok(!s.businessTerms.listActive().some((term) => term.name === conversion.name));
      s.feedback.submit(viewer, { ask: group.topic_key });
      s.businessTerms.create(admin, conversion);
      assert.equal(s.feedback.listGrouped(admin, { status: "open" }).length, 0);
      assert.equal(s.feedback.listGrouped(admin, { status: "accepted" })[0].count, 3);
      assert.ok(s.usage.summary(admin).length >= 7);
      const app = createHttpApp({ config, db, engine, webDir: dir });
      assert.equal((await app.request("/api/me")).status, 200);
      assert.equal((await app.request("/readyz")).status, 200);
      assert.equal(
        (await app.request("/api/me", { headers: { Origin: "https://unknown.example" } })).status,
        403,
      );
      const conflict = await app.request(`/api/reports/${managed.value.reports[0].id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ if_revision: 1, name: "old" }),
      });
      assert.equal(conflict.status, 403);
      const invalid = await app.request("/api/query/run", { method: "POST", body: "{}" });
      assert.equal(invalid.status, 400);
      assert.equal(
        z.object({ error: z.object({ code: z.string() }) }).parse(await invalid.json()).error.code,
        "validation_error",
      );
    } finally {
      db.close();
    }
  }));
