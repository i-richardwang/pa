import { strict as assert } from "node:assert";
import { cp, rename, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { test } from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { getMigrations } from "better-auth/db/migration";
import { presentation, semanticQuery } from "@pa/semantic";
import { clientIp } from "../src/trusted_proxies.ts";
import { readConfig } from "../src/config.ts";
import { openAuth } from "../src/core/auth.ts";
import { createDuckDbEngine } from "../src/engine/snapshot_manager.ts";
import { withSample } from "./engine_fixture.ts";
import { parse, stringify } from "yaml";
import { loadSemanticPackage, verifyDataDirectory } from "../src/engine/package_loader.ts";
import { migratePackage } from "../src/cli/package_migration.ts";
import { openSqlite } from "../src/storage/sqlite.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";

async function temporary(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "pa-runtime-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const migrationSource = resolve("server/src/storage/migrations");
async function stageMigrations(dir: string, start: number, end: number) {
  const names = (await readdir(migrationSource)).sort().slice(start, end);
  await Promise.all(names.map((name) => cp(join(migrationSource, name), join(dir, name))));
}
test("numbered migrations preserve rows, reject invalid roles and roll back failed DDL", () =>
  temporary(async (dir) => {
    const path = join(dir, "app.db");
    let db = await openSqlite(path);
    try {
      assert.deepEqual(await migrateDatabase(db), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
      db.exec(
        "INSERT INTO user_authorization(user_id,role,org_scope_json) VALUES('fixture','analyst','[]')",
      );
      assert.throws(() => db.exec("UPDATE user_authorization SET role='unknown'"));
    } finally {
      db.close();
    }
    db = await openSqlite(path);
    try {
      assert.deepEqual(await migrateDatabase(db), []);
      assert.equal(
        (db.prepare("SELECT role FROM user_authorization").get() as { role: string }).role,
        "analyst",
      );
      const migrations = join(dir, "migrations");
      await cp(resolve("server/src/storage/migrations"), migrations, { recursive: true });
      await writeFile(
        join(migrations, "0010_fixture.sql"),
        "CREATE INDEX user_role ON user_authorization(role);",
      );
      assert.deepEqual(await migrateDatabase(db, migrations), [10]);
      assert.equal(
        (
          db.prepare("SELECT count(*) AS n FROM user_authorization WHERE role='analyst'").get() as {
            n: number;
          }
        ).n,
        1,
      );
      await writeFile(
        join(migrations, "0011_fixture.sql"),
        "CREATE TABLE incomplete(id INTEGER); SELECT * FROM missing_table;",
      );
      await assert.rejects(migrateDatabase(db, migrations));
      assert.equal(
        db.prepare("SELECT name FROM sqlite_master WHERE name='incomplete'").all().length,
        0,
      );
      assert.equal(db.prepare("SELECT version FROM schema_migrations").all().length, 10);
    } finally {
      db.close();
    }
  }));
test("stored presentation migration preserves report revisions and query metadata", () =>
  temporary(async (dir) => {
    const db = await openSqlite(":memory:");
    try {
      await cp(
        resolve("server/src/storage/migrations/0001_initial.sql"),
        join(dir, "0001_initial.sql"),
      );
      await migrateDatabase(db, dir);
      const fixtures = [
        [
          { type: "table", preferences: { table_shading: "magma", column_axis: "rows" } },
          {
            type: "table",
            columns: [{ kind: "time" }],
            preferences: { table_shading: { palette: "magma" } },
          },
        ],
        [
          { type: "line", preferences: { show_labels: true, series: { n: { color: "#aabbcc" } } } },
          {
            type: "line",
            preferences: { value_labels: "all", series: { n: { color: "#aabbcc" } } },
          },
        ],
        [
          {
            type: "table",
            columns: ["unit"],
            preferences: { table_shading: { palette: "viridis" } },
          },
          {
            type: "table",
            columns: [{ kind: "dimension", dimension: "unit" }],
            preferences: { table_shading: { palette: "viridis" } },
          },
        ],
      ] as const;
      for (const [i, [view]] of fixtures.entries()) {
        const id = String(i),
          serialized = JSON.stringify(view);
        db.prepare(
          "INSERT INTO report(id, owner_id, name, query_ir_json, presentation_json) VALUES (?, 'owner', 'test', '{}', ?)",
        ).run(id, serialized);
        db.prepare(
          "INSERT INTO report_revision(report_id, revision, editor_id, name, query_ir_json, presentation_json) VALUES (?, 1, 'owner', 'test', '{}', ?)",
        ).run(id, serialized);
        db.prepare(
          "INSERT INTO query_run(id,user_id,query_ir_json,metadata_json,expires_at) VALUES (?, 'owner', '{}', ?, '2030-01-01')",
        ).run(id, JSON.stringify({ presentation: view, row_count: 6 }));
      }
      db.exec(`
        INSERT INTO usage_log(id,user_id,capability,outcome,duration_ms)
        VALUES(41,'fixture','run_query','ok',3);
        INSERT INTO record_projection_audit(
          user_id,run_id,source_kind,source_id,snapshot_fingerprint,period_label,
          is_summary,record_set,metric_id,outcome,row_count
        ) VALUES('fixture','','board','board-id','snapshot','2025-01',0,'records','count','ok',2);
      `);
      assert.deepEqual(await migrateDatabase(db), [2, 3, 4, 5, 6, 7, 8, 9]);
      assert.deepEqual(await migrateDatabase(db), []);
      assert.deepEqual(
        db
          .prepare("SELECT DISTINCT source,title FROM query_run")
          .all()
          .map((row) => ({ ...(row as object) })),
        [{ source: "explore", title: null }],
      );
      assert.throws(() => db.exec("UPDATE query_run SET source='bogus'"));
      assert.deepEqual(
        {
          ...(db
            .prepare("SELECT id,duration_ms,truncated,unmatched_count FROM usage_log")
            .get() as object),
        },
        { id: 41, duration_ms: 3, truncated: 0, unmatched_count: 0 },
      );
      assert.deepEqual(
        {
          ...(db
            .prepare("SELECT source_id,source_reference_id,row_count FROM record_projection_audit")
            .get() as object),
        },
        { source_id: "board-id", source_reference_id: null, row_count: 2 },
      );
      assert.throws(() => db.exec("UPDATE usage_log SET truncated=2"));
      assert.throws(() => db.exec("UPDATE usage_log SET unmatched_count=-1"));
      const views = fixtures.map(([, view]) => view);
      for (const [table, key] of [
        ["report", "id"],
        ["report_revision", "report_id"],
      ])
        assert.deepEqual(
          (
            db.prepare(`SELECT presentation_json FROM ${table} ORDER BY ${key}`).all() as {
              presentation_json: string;
            }[]
          ).map((r) => JSON.parse(r.presentation_json)),
          views,
        );
      assert.deepEqual(
        (
          db.prepare("SELECT metadata_json FROM query_run ORDER BY id").all() as {
            metadata_json: string;
          }[]
        ).map((r) => JSON.parse(r.metadata_json)),
        views.map((presentation) => ({ presentation, row_count: 6 })),
      );
    } finally {
      db.close();
    }
  }));
test("chart field migration strips fields foreign to each chart type and keeps valid rows byte-identical", () =>
  temporary(async (dir) => {
    const db = await openSqlite(":memory:");
    try {
      await stageMigrations(dir, 0, 4);
      assert.deepEqual(await migrateDatabase(db, dir), [1, 2, 3, 4]);
      const stripped = [
        [
          { type: "line", y: ["n"], stack: true, orientation: "horizontal" },
          { type: "line", y: ["n"] },
        ],
        [
          { type: "kpi", y: ["n"], y2: [], preferences: {} },
          { type: "kpi", y: ["n"] },
        ],
        [
          { type: "pie", x: "org", groupBy: "unit", preferences: { series: {} } },
          { type: "pie", x: "org" },
        ],
        [{ type: "pie", x: "org", y: ["n", "m"] }, { type: "table" }],
        [
          {
            type: "table",
            x: "org",
            columns: [],
            preferences: { table_shading: { palette: "magma" }, value_labels: "all" },
          },
          {
            type: "table",
            columns: [],
            preferences: { table_shading: { palette: "magma" } },
          },
        ],
        [
          {
            type: "bar",
            x: "org",
            columns: [],
            preferences: { table_shading: { palette: "magma" } },
          },
          { type: "bar", x: "org", preferences: {} },
        ],
      ];
      const kept = [
        '{ "type": "bar", "x": "org", "stack": true }',
        '{"type":"line","groupBy":"org","preferences":{"value_labels":"all"}}',
        '{"type":"table"}',
        '{"type":"pie","y":["n"]}',
      ];
      const documents = [...stripped.map(([view]) => JSON.stringify(view)), ...kept];
      for (const [i, view] of documents.entries()) {
        const id = String(i);
        db.prepare(
          "INSERT INTO report(id, owner_id, name, query_ir_json, presentation_json) VALUES (?, 'owner', 'test', '{}', ?)",
        ).run(id, view);
        db.prepare(
          "INSERT INTO report_revision(report_id, revision, editor_id, name, query_ir_json, presentation_json) VALUES (?, 1, 'owner', 'test', '{}', ?)",
        ).run(id, view);
        db.prepare(
          "INSERT INTO query_run(id,user_id,query_ir_json,metadata_json,expires_at) VALUES (?, 'owner', '{}', ?, '2030-01-01')",
        ).run(id, `{"row_count":6,"presentation":${view}}`);
      }
      await stageMigrations(dir, 4, 5);
      assert.deepEqual(await migrateDatabase(db, dir), [5]);
      const read = (sql: string) =>
        (db.prepare(sql).all() as { value: string }[]).map((row) => row.value);
      const reports = read(
        "SELECT presentation_json AS value FROM report ORDER BY CAST(id AS INTEGER)",
      );
      const revisions = read(
        "SELECT presentation_json AS value FROM report_revision ORDER BY CAST(report_id AS INTEGER)",
      );
      const runs = read(
        "SELECT metadata_json AS value FROM query_run ORDER BY CAST(id AS INTEGER)",
      );
      for (const stored of [reports, revisions]) {
        assert.deepEqual(
          stored.slice(0, stripped.length).map((view) => presentation.parse(JSON.parse(view))),
          stripped.map(([, view]) => view),
        );
        assert.deepEqual(stored.slice(stripped.length), kept);
      }
      assert.deepEqual(
        runs.slice(0, stripped.length).map((metadata) => JSON.parse(metadata)),
        stripped.map(([, view]) => ({ row_count: 6, presentation: view })),
      );
      assert.deepEqual(
        runs.slice(stripped.length),
        kept.map((view) => `{"row_count":6,"presentation":${view}}`),
      );
    } finally {
      db.close();
    }
  }));
test("explicit sort and table axis migration rewrites legacy shapes and keeps other rows byte-identical", () =>
  temporary(async (dir) => {
    const db = await openSqlite(":memory:");
    try {
      await stageMigrations(dir, 0, 5);
      assert.deepEqual(await migrateDatabase(db, dir), [1, 2, 3, 4, 5]);
      const query = {
        time: { kind: "latest_month" },
        dimensions: ["org", "unit"],
        columns: [{ kind: "metric", key: "n", metric: "headcount" }],
      };
      const sorts = [
        [
          { by: "dimension", dimension: "org", direction: "asc" },
          { kind: "dimension", dimension: "org", direction: "asc" },
        ],
        [
          { by: "dimension", dimension: "unit", direction: "desc", limit: 2 },
          { kind: "dimension", dimension: "unit", direction: "desc", limit: { count: 2 } },
        ],
        [
          { by: "n", direction: "desc" },
          { kind: "column", column: "n", direction: "desc" },
        ],
        [
          { by: "n", direction: "asc", limit: 3 },
          { kind: "column", column: "n", direction: "asc", limit: { count: 3 } },
        ],
        [
          { by: "n", dimension: "org", direction: "desc", limit: 1 },
          { kind: "column", column: "n", direction: "desc", limit: { count: 1, level: "org" } },
        ],
      ];
      const org = { kind: "dimension", dimension: "org" };
      const unit = { kind: "dimension", dimension: "unit" };
      const axes = [
        [["metrics"], [{ kind: "metrics" }]],
        [["time"], [{ kind: "time" }]],
        [["unit"], [unit]],
        [
          ["org", "metrics", "time"],
          [org, { kind: "metrics" }, { kind: "time" }],
        ],
        [
          ["time", "unit", "metrics", "org"],
          [{ kind: "time" }, unit, { kind: "metrics" }, org],
        ],
      ];
      const shading = { table_shading: { palette: "viridis" } };
      const keptQuery =
        '{ "time": {"kind":"latest_month"}, "columns": [{"kind":"metric","key":"n","metric":"headcount"}] }';
      const keptView = '{ "type": "table" }';
      const keptViews = [
        keptView,
        '{"type":"table","columns":[]}',
        '{"type":"table","preferences":{"table_shading":{"palette":"magma"}}}',
        '{"type":"bar","x":"org","y":["n"]}',
      ];
      const rows = [
        ...sorts.map(([sort]) => [JSON.stringify({ ...query, sort }), keptView]),
        [keptQuery, keptView],
        ...axes.map(([columns]) => [
          keptQuery,
          JSON.stringify({ type: "table", columns, preferences: shading }),
        ]),
        ...keptViews.map((view) => [keptQuery, view]),
      ];
      for (const [i, [queryJson, view]] of rows.entries()) {
        const id = String(i);
        db.prepare(
          "INSERT INTO report(id, owner_id, name, query_ir_json, presentation_json) VALUES (?, 'owner', 'test', ?, ?)",
        ).run(id, queryJson, view);
        db.prepare(
          "INSERT INTO report_revision(report_id, revision, editor_id, name, query_ir_json, presentation_json) VALUES (?, 1, 'owner', 'test', ?, ?)",
        ).run(id, queryJson, view);
        db.prepare(
          "INSERT INTO query_run(id,user_id,query_ir_json,metadata_json,expires_at) VALUES (?, 'owner', ?, ?, '2030-01-01')",
        ).run(id, queryJson, `{"row_count":6,"presentation":${view}}`);
      }
      await stageMigrations(dir, 5, 6);
      assert.deepEqual(await migrateDatabase(db, dir), [6]);
      const pivotRows = rows.slice(sorts.length + 1, sorts.length + 1 + axes.length);
      for (const [table, key, view] of [
        ["query_run", "id", "metadata_json"],
        ["report", "id", "presentation_json"],
        ["report_revision", "report_id", "presentation_json"],
      ]) {
        const stored = db
          .prepare(
            `SELECT query_ir_json AS query, ${view} AS view FROM ${table} ORDER BY CAST(${key} AS INTEGER)`,
          )
          .all() as { query: string; view: string }[];
        const wrap = (text: string) =>
          table === "query_run" ? `{"row_count":6,"presentation":${text}}` : text;
        const unwrap = (text: string) =>
          table === "query_run" ? JSON.parse(text).presentation : JSON.parse(text);
        assert.deepEqual(
          stored.slice(0, sorts.length).map((row) => JSON.parse(row.query).sort),
          sorts.map(([, sort]) => sort),
        );
        assert.deepEqual(
          stored.slice(0, sorts.length).map((row) => semanticQuery.parse(JSON.parse(row.query))),
          sorts.map(([, sort]) => ({ ...query, sort })),
        );
        assert.deepEqual(
          stored.slice(sorts.length).map((row) => row.query),
          rows.slice(sorts.length).map(([queryJson]) => queryJson),
        );
        assert.deepEqual(
          stored
            .slice(sorts.length + 1, sorts.length + 1 + axes.length)
            .map((row) => presentation.parse(unwrap(row.view))),
          axes.map(([, columns]) => ({ type: "table", columns, preferences: shading })),
        );
        assert.deepEqual(
          stored.filter((_, i) => !pivotRows.includes(rows[i])).map((row) => row.view),
          rows.filter((row) => !pivotRows.includes(row)).map(([, text]) => wrap(text)),
        );
      }
    } finally {
      db.close();
    }
  }));
test("publication verification shares file, digest and physical type checks with the CLI", () =>
  withSample(async (engine, dir) => {
    const catalog = engine.catalog,
      snapshot = engine.snapshot.versionDir,
      file = "sample.parquet";
    const write = (value: unknown) =>
      writeFile(join(snapshot, "manifest.json"), JSON.stringify(value));
    const bytes = await readFile(join(snapshot, file));
    const meta = { rows: 5, sha256: createHash("sha256").update(bytes).digest("hex") };
    const published = {
      schema_version: 2,
      semantic_package: "sample",
      version: "two",
      content_fingerprint: "second",
      as_of_month: "2025-02",
      files: { [file]: meta },
    };
    await write(published);
    await verifyDataDirectory(catalog, dir);
    await write({
      schema_version: 2,
      version: "one",
      content_fingerprint: "one",
      files: { [file]: meta },
    });
    const reloaded = await createDuckDbEngine({ catalog, dataDir: dir });
    try {
      assert.equal(reloaded.snapshot.asOfMonth, "2025-02");
      assert.equal(reloaded.snapshot.fingerprint, "one");
      await write({
        schema_version: 2,
        version: "two",
        content_fingerprint: "two",
        files: { [file]: meta },
      });
      assert.equal(await reloaded.refreshIfChanged(), true);
      assert.equal(reloaded.snapshot.fingerprint, "two");
    } finally {
      await reloaded.close();
    }
    await write({ ...published, schema_version: 1 });
    await assert.rejects(verifyDataDirectory(catalog, dir), /schema_version/);
    await write({ ...published, semantic_package: "different" });
    await assert.rejects(verifyDataDirectory(catalog, dir), /semantic_package/);
    await write({ ...published, files: { [file]: { sha256: "0".repeat(64) } } });
    await assert.rejects(verifyDataDirectory(catalog, dir), /SHA-256/);
    await write({ ...published, files: { [file]: {} } });
    const badFile = join(snapshot, "bad.parquet");
    await engine.run((conn) =>
      conn.run(
        "COPY (SELECT * REPLACE ('text' AS weight) FROM read_parquet($1)) TO $2 (FORMAT PARQUET)",
        [join(snapshot, file), badFile],
      ),
    );
    await rename(badFile, join(snapshot, file));
    await assert.rejects(verifyDataDirectory(catalog, dir), /weight: expected number/);
    await writeFile(join(snapshot, "manifest.json"), "{");
    const cli = spawnSync(
      process.execPath,
      ["server/src/cli/validate_package.ts", "demo", "--data-dir", dir],
      { encoding: "utf8" },
    );
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /JSON|property name/i);
  }));
test("concurrent auth initialization, pinned plugin schema and adoption preserve accounts", () =>
  temporary(async (dir) => {
    const config = readConfig({
      PA_AUTH_SECRET: randomBytes(32).toString("hex"),
      PA_SERVER_DATA_DIR: dir,
    });
    const [first, second] = await Promise.all([openAuth(config), openAuth(config)]);
    try {
      const { toBeCreated, toBeAdded } = await getMigrations({
        ...first.auth.options,
        logger: { disabled: true },
      });
      assert.deepEqual(toBeCreated, []);
      assert.deepEqual(toBeAdded, []);
      first.db.exec(
        "INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES('kept','Fixture','fixture@example.test',0,1,1)",
      );
      first.db.exec("DROP TABLE schema_migrations");
    } finally {
      first.db.close();
      second.db.close();
    }
    const adopted = await openAuth(config);
    try {
      assert.equal((adopted.db.prepare("SELECT id FROM user").get() as { id: string }).id, "kept");
      assert.equal(adopted.db.prepare("SELECT version FROM schema_migrations").all().length, 1);
    } finally {
      adopted.db.close();
    }
  }));
test("v1 fixture migrates deterministically and custom SQL is withheld for review", () =>
  temporary(async (dir) => {
    const source = resolve("server/test_fixtures/v1_demo_package");
    const out = join(dir, "package"),
      second = join(dir, "second");
    await migratePackage(source, out);
    await migratePackage(source, second);
    const reloaded = await loadSemanticPackage(out);
    assert.equal(reloaded.metrics.size, 41);
    assert.equal(reloaded.datasets.size, 7);
    for (const sub of [
      "package.yml",
      "policies.yml",
      ...Array.from(reloaded.datasets.keys(), (id) => `datasets/${id}.yml`),
      ...new Set(
        Array.from(reloaded.metrics.values(), (m) => `metrics/${m.domain ?? "_internal"}.yml`),
      ),
    ]) {
      assert.equal(
        await readFile(join(out, sub), "utf8"),
        await readFile(join(second, sub), "utf8"),
      );
    }
    const sample = reloaded.metrics.get("voluntary_separation_count");
    assert.ok(sample && "dataset" in sample);
    assert.deepEqual(sample.agg.where, [
      { column: "leave_type", op: "one_of", value: ["主动离职"] },
    ]);
    const copy = join(dir, "v1");
    await cp(source, copy, { recursive: true });
    const path = join(copy, "model/cubes/employee_month_snapshot_fact.yml");
    const raw = parse(await readFile(path, "utf8"));
    raw.cubes[0].measures[1].sql = "custom_function(fte)";
    await writeFile(path, stringify(raw));
    const review = join(dir, "review");
    await assert.rejects(migratePackage(copy, review), /active_fte/);
    assert.match(await readFile(join(review, "migration_report.txt"), "utf8"), /custom_function/);
    const partial = await loadSemanticPackage(review);
    assert.equal(partial.metrics.size, 40);
    assert.equal(partial.metrics.has("active_fte"), false);
  }));

test("package directories and YAML dependencies stay inside the selected root", () =>
  temporary(async (dir) => {
    const copy = join(dir, "package");
    await cp(resolve("demo/datasets"), join(copy, "datasets"), { recursive: true });
    await cp(resolve("demo/package.yml"), join(copy, "package.yml"));
    await cp(resolve("demo/policies.yml"), join(copy, "policies.yml"));
    await cp(resolve("demo/metrics"), join(dir, "external_metrics"), { recursive: true });
    await symlink("../external_metrics", join(copy, "metrics"));
    await assert.rejects(loadSemanticPackage(copy), /outside root/);
  }));

test("client IP resolution trusts only configured hops and empty tuning values use defaults", () => {
  const config = readConfig({
    PA_ALLOW_OPEN: "1",
    PA_TRUSTED_PROXIES: "127.0.0.1,192.0.2.0/24,2001:db8::/64",
    PA_DUCKDB_THREADS: "",
    PA_QUERY_TIMEOUT_MS: "",
    PA_POLL_INTERVAL_MS: "",
  });
  assert.deepEqual(
    [config.threads, config.queryTimeoutMs, config.pollIntervalMs],
    [undefined, 30000, 10000],
  );
  for (const [peer, xff, expected] of [
    ["198.51.100.2", undefined, "198.51.100.2"],
    ["198.51.100.2", "203.0.113.1", "198.51.100.2"],
    ["127.0.0.1", "198.51.100.2", "198.51.100.2"],
    ["2001:db8::1", "203.0.113.1, 198.51.100.2, 192.0.2.5", "198.51.100.2"],
    ["127.0.0.1", "invalid", "127.0.0.1"],
    ["not-an-ip", "203.0.113.1", "not-an-ip"],
  ] as const)
    assert.equal(clientIp(peer, xff, config.trustedProxies), expected);
  for (const invalid of ["invalid", "192.0.2.0/33", "::1/129", "192.0.2.1//"])
    assert.throws(
      () => readConfig({ PA_ALLOW_OPEN: "1", PA_TRUSTED_PROXIES: invalid }),
      /PA_TRUSTED_PROXIES/,
    );
});
