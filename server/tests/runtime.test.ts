import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "bun:test";
import { getMigrations } from "better-auth/db/migration";
import { readConfig } from "../src/config.ts";
import { openAuth } from "../src/core/auth.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { openSqlite, type SqliteDatabase, transaction } from "../src/storage/sqlite.ts";
import { UnitOfWork } from "../src/storage/unit_of_work.ts";
import { clientIp } from "../src/trusted_proxies.ts";
import { migrationVersions, migrationsThrough, withKernel } from "./kernel_fixture.ts";

async function temporary(fn: (dir: string) => void | Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "pa-runtime-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("SQLite creates the state directory and enforces connection settings on read-only opens", () =>
  temporary((dir) => {
    const path = join(dir, "state", "app.db");
    using writer = openSqlite(path);
    writer.exec("CREATE TABLE items(n INTEGER); INSERT INTO items VALUES(1)");
    using reader = openSqlite(path, { readonly: true });
    for (const db of [writer, reader]) {
      assert.deepEqual(db.query("PRAGMA foreign_keys").get(), { foreign_keys: 1 });
      assert.deepEqual(db.query("PRAGMA busy_timeout").get(), { timeout: 5000 });
      assert.deepEqual(db.query("PRAGMA journal_mode").get(), { journal_mode: "wal" });
    }
    assert.deepEqual(reader.query("SELECT n FROM items").get(), { n: 1 });
    assert.throws(() => reader.exec("INSERT INTO items VALUES(2)"), { code: "SQLITE_READONLY" });
  }));

test("kernel fixtures isolate writes to SQLite, the package and the published files", () =>
  withKernel(async (first) => {
    await withKernel(async (second) => {
      assert.deepEqual(second.db.query("PRAGMA foreign_keys").get(), { foreign_keys: 1 });
      assert.deepEqual(second.db.query("PRAGMA busy_timeout").get(), { timeout: 5000 });
      first.db.exec("DELETE FROM access_pack");
      assert.ok(second.db.query("SELECT 1 FROM access_pack").get());
      for (const path of [
        "package/catalog.json",
        "data/current/manifest.json",
        "data/current/staff.parquet",
      ]) {
        const original = await readFile(join(first.dir, path));
        await writeFile(join(first.dir, path), "corrupt");
        assert.deepEqual(await readFile(join(second.dir, path)), original);
      }
    });
  }));

test("numbered migrations preserve rows, reject invalid roles and roll back failed DDL", () =>
  temporary(async (dir) => {
    const path = join(dir, "app.db");
    let db = openSqlite(path);
    try {
      assert.deepEqual(await migrateDatabase(db), migrationVersions);
      db.exec(
        "INSERT INTO user_authorization(user_id,role,org_scope_json) VALUES('fixture','user','[]')",
      );
      assert.throws(() => db.exec("UPDATE user_authorization SET role='analyst'"));
      assert.throws(() => db.exec("UPDATE user_authorization SET role='unknown'"));
    } finally {
      db.close();
    }
    db = openSqlite(path);
    try {
      assert.deepEqual(await migrateDatabase(db), []);
      assert.equal(
        (db.prepare("SELECT role FROM user_authorization").get() as { role: string }).role,
        "user",
      );
      const migrations = join(dir, "migrations");
      const next = migrationVersions.length + 1;
      const fixture = (version: number) =>
        join(migrations, `${String(version).padStart(4, "0")}_fixture.sql`);
      await cp(resolve("server/src/storage/migrations"), migrations, { recursive: true });
      await writeFile(fixture(next), "CREATE INDEX user_role ON user_authorization(role);");
      assert.deepEqual(await migrateDatabase(db, migrations), [next]);
      assert.equal(
        (
          db.prepare("SELECT count(*) AS n FROM user_authorization WHERE role='user'").get() as {
            n: number;
          }
        ).n,
        1,
      );
      await writeFile(
        fixture(next + 1),
        "CREATE TABLE incomplete(id INTEGER); SELECT * FROM missing_table;",
      );
      await assert.rejects(migrateDatabase(db, migrations));
      assert.equal(
        db.prepare("SELECT name FROM sqlite_master WHERE name='incomplete'").all().length,
        0,
      );
      assert.equal(db.prepare("SELECT version FROM schema_migrations").all().length, next);
    } finally {
      db.close();
    }
  }));
test("0029 captures the report reading order without reflowing stored grids or changing source metadata", () =>
  temporary(async (dir) => {
    const db = openSqlite(":memory:");
    try {
      await migrateDatabase(db, await migrationsThrough(dir, 28));
      db.exec(`
        INSERT INTO kernel_board(id,owner_id,title,preset,revision) VALUES
          ('d','owner','旧报告','report',42),('g','owner','旧看板','dashboard',7);
        INSERT INTO kernel_board_tile(id,board_id,kind,markdown_text,layout_json,position,authored_publication_version) VALUES
          ('a','d','markdown','一','{"x":6,"y":0,"w":6,"h":4}',0,'v1'),
          ('b','d','markdown','二','{"x":0,"y":4,"w":12,"h":4}',1,NULL),
          ('c','d','markdown','三','{"x":0,"y":0,"w":6,"h":4}',2,NULL),
          ('g1','g','markdown','四','{"x":6,"y":0,"w":6,"h":4}',0,NULL),
          ('g2','g','markdown','五','{"x":0,"y":0,"w":6,"h":4}',1,NULL);
      `);
      await migrateDatabase(db);
      assert.deepEqual(
        db
          .prepare("SELECT id,layout_mode,revision FROM kernel_board ORDER BY id")
          .all()
          .map((r) => ({ ...(r as object) })),
        [
          { id: "d", layout_mode: "document", revision: 42 },
          { id: "g", layout_mode: "grid", revision: 7 },
        ],
      );
      assert.deepEqual(
        db
          .prepare("SELECT id FROM kernel_board_tile ORDER BY board_id,position")
          .all()
          .map((r) => (r as { id: string }).id),
        ["c", "a", "b", "g1", "g2"],
      );
      assert.deepEqual(
        db
          .prepare("SELECT id FROM kernel_board_tile WHERE model_authored=1")
          .all()
          .map((r) => (r as { id: string }).id),
        ["a"],
      );
      assert.throws(() => db.exec("UPDATE kernel_board_tile SET model_authored=2"));
      assert.deepEqual(
        {
          ...(db
            .prepare(
              "SELECT layout_json,authored_publication_version FROM kernel_board_tile WHERE id='a'",
            )
            .get() as object),
        },
        { layout_json: '{"x":6,"y":0,"w":6,"h":4}', authored_publication_version: "v1" },
      );
    } finally {
      db.close();
    }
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
      assert.equal(adopted.db.prepare("SELECT version FROM schema_migrations").all().length, 3);
    } finally {
      adopted.db.close();
    }
  }));
test("config defaults to the demo package, keeps tuning optional and enables the agent as a unit", () => {
  const config = readConfig({ PA_ALLOW_OPEN: "1", PA_DUCKDB_THREADS: "" });
  assert.deepEqual(
    [config.packageDir, config.dataDir, config.memoryLimit, config.threads, config.agent],
    ["demo", "data/demo_semantic_data", "1GB", undefined, undefined],
  );
  assert.throws(
    () => readConfig({ PA_ALLOW_OPEN: "1", PA_AGENT_MODEL: "model" }),
    /PA_AGENT_BASE_URL, PA_AGENT_API_KEY and PA_AGENT_MODEL together/,
  );
  const agent = readConfig({
    PA_ALLOW_OPEN: "1",
    PA_AGENT_BASE_URL: "https://model.example/v1/",
    PA_AGENT_API_KEY: "test-key",
    PA_AGENT_MODEL: "model",
  }).agent;
  assert.deepEqual(agent, {
    baseUrl: "https://model.example/v1",
    apiKey: "test-key",
    model: "model",
    reasoningEffort: undefined,
    contextWindow: 128_000,
    maxSteps: 10,
    concurrency: { user: 2, total: 8 },
  });
});

test("client IP resolution trusts only configured hops", () => {
  const config = readConfig({
    PA_ALLOW_OPEN: "1",
    PA_TRUSTED_PROXIES: "127.0.0.1,192.0.2.0/24,2001:db8::/64",
  });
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

test("0012 upgrades populated 0011 runs and artifacts and validates view JSON", () =>
  temporary(async (dir) => {
    const db = openSqlite(":memory:");
    try {
      assert.equal((await migrateDatabase(db, await migrationsThrough(dir, 11))).at(-1), 11);
      db.exec(`INSERT INTO kernel_run(id,user_id,mode,trust_badge,unit_id,unit_version,publication_version,unit_json,clock_json,params_json,payload_json,expires_at,viewer_json,governance_json)
    VALUES('old','owner','fork','derived','metric','3','v1','{}','{}','{"n":3}','{}','2099','{"viewer_id":"owner"}','{"logic_digest":"d"}');
    INSERT INTO kernel_artifact(id,owner_id,title,logic_pin_json,vintage_pin_json,clock_pin_json) VALUES('a','owner','saved','{"unit_id":"metric"}','{}','{}');`);
      const snapshot = () =>
        ["kernel_run", "kernel_artifact"].map(
          (table) => db.prepare(`SELECT * FROM ${table}`).get() as Record<string, unknown>,
        );
      const before = snapshot();
      assert.deepEqual(
        await migrateDatabase(db, await migrationsThrough(dir, 15)),
        [12, 13, 14, 15],
      );
      assert.deepEqual(
        snapshot().map((row) => ({ ...row })),
        [
          { ...before[0], view_spec_json: null, content_key: null },
          { ...before[1], view_spec_json: null },
        ],
      );
      db.exec(`INSERT INTO kernel_run(id,user_id,mode,trust_badge,unit_id,unit_version,publication_version,unit_json,clock_json,payload_json,expires_at,view_spec_json)
    VALUES('new','owner','view','certified','v','1','v1','{}','{}','{}','2099','{"id":"v"}');
    UPDATE kernel_artifact SET view_spec_json='{"id":"v"}';`);
      for (const table of ["kernel_run", "kernel_artifact"])
        assert.throws(() => db.exec(`UPDATE ${table} SET view_spec_json='bad'`));
      assert.equal(
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='index' AND name IN ('kernel_run_user','kernel_run_expiry')",
          )
          .all().length,
        2,
      );
    } finally {
      db.close();
    }
  }));

test("0021 keeps what older turns said, asked and showed", () =>
  temporary(async (dir) => {
    const db = openSqlite(":memory:");
    try {
      await migrateDatabase(db, await migrationsThrough(dir, 20));
      db.exec(`INSERT INTO kernel_run(id,user_id,format_version,trust_badge,unit_id,unit_version,publication_version,unit_json,clock_json,params_json,payload_json,viewer_json,governance_json,view_spec_json,recipe_json,content_key,created_at,expires_at)
    VALUES('r','a',1,'certified','m','1','v1','{}','{}','{}','{}','{}','{}','{}',NULL,NULL,'1','2099');
    INSERT INTO kernel_agent_session(id,user_id,title,viewer_json,created_at,updated_at) VALUES('s','a','标题','{}','1','1');`);
      const insert = db.prepare(
        "INSERT INTO kernel_agent_turn(session_id,role,content,viewer_json,context_turn_ids_json,trace_json,brief_json,created_at) VALUES('s',?,?,'null','[]',?,?,'1')",
      );
      const question = { kind: "clarification", question: "哪个口径？", options: [] };
      const tool = {
        kind: "tool",
        call_id: "c",
        tool: "query",
        title: "查询",
        status: "succeeded",
      };
      insert.run("user", "提问", null, null);
      insert.run(
        "assistant",
        "",
        JSON.stringify([
          { kind: "reasoning", text: "想" },
          { kind: "narration", text: "先查。" },
          { ...tool, evidence_id: "E1" },
        ]),
        JSON.stringify([question]),
      );
      insert.run("assistant", "说明", "[]", JSON.stringify([{ kind: "prose" }, question]));
      insert.run("assistant", "回答", "[]", JSON.stringify([{ kind: "prose" }]));
      db.exec(
        "INSERT INTO kernel_agent_turn_run(turn_id,run_id,handle,presented) VALUES(2,'r','E1',1)",
      );
      assert.deepEqual(await migrateDatabase(db, await migrationsThrough(dir, 22)), [21, 22]);
      const all = (sql: string) =>
        (db.prepare(sql).all() as Record<string, unknown>[]).map((row) => Object.values(row));
      assert.deepEqual(
        all(
          "SELECT content, viewer_json, messages_json, publication_version FROM kernel_agent_turn",
        ),
        [
          ["提问", "null", null, null],
          ["哪个口径？", "null", null, null],
          ["说明\n\n哪个口径？", "null", null, null],
          ["回答", "null", null, null],
        ],
      );
      assert.deepEqual(
        all("SELECT trace_json FROM kernel_agent_turn").map(([t]) => JSON.parse(String(t))),
        [null, [{ kind: "narration", text: "先查。" }, tool], [], []],
      );
      assert.deepEqual(all("SELECT run_id, presented FROM kernel_agent_turn_run"), [["r", 1]]);
    } finally {
      db.close();
    }
  }));

test("0015 keeps every legacy run and drops only comparisons whose reference is not the same user's run", () =>
  temporary(async (dir) => {
    const db = openSqlite(":memory:");
    try {
      await migrateDatabase(db, await migrationsThrough(dir, 14));
      const run = (id: string, user: string, reference?: string) =>
        db
          .prepare(
            "INSERT INTO kernel_run(id,user_id,mode,trust_badge,unit_id,unit_version,publication_version,unit_json,clock_json,payload_json,expires_at) VALUES(?,?,'view','certified','m','1','v1','{}','{}',?,'2099')",
          )
          .run(
            id,
            user,
            JSON.stringify({
              run_id: id,
              ...(reference && { comparison: { kind: "run", reference_run_id: reference } }),
            }),
          );
      run("plain", "a");
      run("compared", "a", "plain");
      run("chained", "a", "compared");
      run("dangling", "a", "reclaimed");
      run("foreign", "b", "plain");
      run("self", "a", "self");
      db.exec(
        "INSERT INTO kernel_audit_log(user_id,action,run_id,outcome) VALUES('a','query','compared','ok')",
      );
      assert.deepEqual(await migrateDatabase(db, await migrationsThrough(dir, 15)), [15]);
      const all = (sql: string) =>
        (db.prepare(sql).all() as Record<string, unknown>[]).map((row) => ({ ...row }));
      const comparisons = new Map(all("SELECT * FROM kernel_run_comparison").map((c) => [c.id, c]));
      assert.deepEqual([...comparisons.keys()].sort(), ["chained", "compared"]);
      const compared = comparisons.get("compared")!;
      const chained = comparisons.get("chained")!;
      assert.equal(compared.reference_run_id, "plain");
      // A comparison against a comparison card is measured against that card's own run.
      assert.equal(chained.reference_run_id, compared.base_run_id);
      assert.equal(
        JSON.parse(String(chained.comparison_json)).reference_run_id,
        compared.base_run_id,
      );
      assert.deepEqual(
        all(
          "SELECT id, user_id, json_extract(payload_json, '$.run_id') = id AS own, json_type(payload_json, '$.comparison') AS compared, content_key FROM kernel_run ORDER BY id",
        ),
        [compared.base_run_id, chained.base_run_id, "dangling", "foreign", "plain", "self"]
          .sort()
          .map((id) => ({
            id,
            user_id: id === "foreign" ? "b" : "a",
            own: 1,
            compared: null,
            content_key: null,
          })),
      );
      assert.deepEqual(all("SELECT run_id, channel, target_id FROM kernel_audit_log"), [
        { run_id: "compared", channel: null, target_id: null },
      ]);
      assert.throws(() => db.exec("UPDATE kernel_audit_log SET channel='cli'"));
      assert.throws(() =>
        db.exec(
          "INSERT INTO kernel_run_comparison(id,base_run_id,reference_run_id,comparison_json,created_at) VALUES('x','missing','plain','{}','2026')",
        ),
      );
      db.exec("DELETE FROM kernel_run WHERE id = 'plain'");
      assert.equal(all("SELECT id FROM kernel_run_comparison").length, 1);
    } finally {
      db.close();
    }
  }));

test("0013 migrates legacy grants without retaining dead storage", () =>
  temporary(async (dir) => {
    const db = openSqlite(":memory:");
    try {
      await migrateDatabase(db, await migrationsThrough(dir, 12));
      db.exec(`INSERT INTO user_authorization(user_id,role,org_scope_json,sensitive_scopes_json) VALUES
 ('a','admin','{}','[]'),('b','analyst','{}','["restricted_detail","salary","restricted_metrics"]'),('c','viewer','{}','["restricted_metrics"]')`);
      assert.deepEqual(await migrateDatabase(db, await migrationsThrough(dir, 15)), [13, 14, 15]);
      assert.deepEqual(
        db
          .prepare(
            "SELECT allow_drilldown,sensitive_scopes_json FROM user_authorization ORDER BY user_id",
          )
          .all()
          .map((x) => Object.values(x as object)),
        [
          [1, "[]"],
          [1, '["salary"]'],
          [0, "[]"],
        ],
      );
      assert.throws(() => db.exec("UPDATE user_authorization SET allow_drilldown=2"));
      const names = new Set(
        (db.prepare("SELECT name FROM sqlite_master").all() as { name: string }[]).map(
          (row) => row.name,
        ),
      );
      for (const name of [
        "export_ticket",
        "report_revision",
        "report",
        "board",
        "query_run",
        "usage_log",
        "record_projection_audit",
        "export_audit",
        "feedback",
      ])
        assert.ok(!names.has(name), name);
      for (const name of ["kernel_agent_card", "kernel_agent_card_turn"])
        assert.ok(!names.has(name), name);
      for (const name of [
        "kernel_run_content",
        "kernel_run_comparison",
        "kernel_run_comparison_content",
        "kernel_agent_turn_run",
        "kernel_agent_turn_run_card",
        "kernel_audit_log_created",
        "kernel_audit_log_user",
        "kernel_audit_log_action",
        "kernel_board_visibility",
        "kernel_board_tile_artifact",
      ])
        assert.ok(names.has(name), name);
      assert.ok(
        db
          .prepare(
            "SELECT name FROM pragma_table_info('kernel_board') WHERE name='revision' AND dflt_value='1'",
          )
          .get(),
      );
    } finally {
      db.close();
    }
  }));

test("0016 leaves only self-proving rows: leaf department grants, views that carry their scope, one logic pin", () =>
  temporary(async (dir) => {
    const db = openSqlite(":memory:");
    try {
      await migrateDatabase(db, await migrationsThrough(dir, 15));
      const viewer = (extra: object = {}) =>
        JSON.stringify({
          viewer_id: "u",
          org_clauses: [{ orgs: ["A"], dept_ids: ["d1"], ...extra }],
          capabilities: { pii_drilldown: false, sensitivities: [] },
        });
      const view = {
        id: "view_00000000",
        title: "人数",
        space: "personal",
        metrics: [{ unit_id: "m", version: "1" }],
      };
      // A view that follows its metric names no version; its pin alone recorded which one ran.
      const unversioned = { ...view, metrics: [{ unit_id: "m" }] };
      const governance = (extra: object = {}) =>
        JSON.stringify({ logic_digest: "d", suppression: { source_k: {}, gates: [] }, ...extra });
      const departments = { kind: "scoped", department_ids: ["d1"] };
      const organizations = { kind: "scoped", organizations: ["A"] };
      const insertRun = db.prepare(
        "INSERT INTO kernel_run(id,user_id,mode,trust_badge,unit_id,unit_version,publication_version,unit_json,clock_json,payload_json,expires_at,viewer_json,governance_json,view_spec_json,content_key) VALUES(?,'u','view','certified','m','1','v1','{}','{}',?,'2099',?,?,?,?)",
      );
      const run = (
        id: string,
        stored: { viewer?: string | null; governance?: string | null; view?: object | null },
      ) =>
        insertRun.run(
          id,
          JSON.stringify({ run_id: id, org_scope: departments, view_spec: view, rows: [] }),
          stored.viewer === undefined ? viewer() : stored.viewer,
          stored.governance === undefined ? governance() : stored.governance,
          stored.view === null ? null : JSON.stringify(stored.view ?? view),
          `key_${id}`,
        );
      // Kept: every snapshot present. `narrowed` ran under two filters the view must now carry.
      run("narrowed", {
        governance: governance({ org_filter: departments, org_filters: [organizations] }),
        view: { ...view, assertions: [] },
      });
      run("plain", { viewer: viewer({ dept_paths: [] }) });
      // Dropped: nothing proves who may reopen them, or under which rules they were computed.
      run("path_viewer", { viewer: viewer({ dept_paths: ["/1/d1/"] }) });
      run("no_viewer", { viewer: null });
      run("no_view", { view: null });
      run("no_governance", { governance: null });
      run("no_suppression", { governance: JSON.stringify({ logic_digest: "d" }) });
      run("path_filter", {
        governance: governance({ org_filter: { kind: "scoped", department_ids: ["/1/d1/"] } }),
      });
      run("path_filters", {
        governance: governance({
          org_filters: [organizations, { kind: "scoped", department_ids: ["d1", "/1/d1/"] }],
        }),
      });
      db.exec(`
        INSERT INTO kernel_run_comparison(id,base_run_id,reference_run_id,comparison_json,created_at) VALUES
          ('kept_comparison','narrowed','plain','{}','2026'),
          ('dead_comparison','narrowed','no_viewer','{}','2026');
        INSERT INTO kernel_agent_session(id,user_id,title,viewer_json) VALUES
          ('kept','u','t','${viewer({ dept_paths: [] })}'),
          ('cites_dead_run','u','t','${viewer()}'),
          ('hides_dead_run','u','t','${viewer()}'),
          ('cites_dead_comparison','u','t','${viewer()}'),
          ('no_viewer','u','t',NULL),
          ('no_context','u','t','${viewer()}');
        INSERT INTO kernel_agent_turn(id,session_id,role,content,run_ids_json,context_turn_ids_json,viewer_json) VALUES
          (1,'kept','user','问','[]','[]','${viewer()}'),
          (2,'kept','assistant','答','["narrowed"]','[1]','${viewer({ dept_paths: [] })}'),
          (3,'cites_dead_run','assistant','答','["no_view"]','[]','${viewer()}'),
          (4,'hides_dead_run','assistant','答','[{"hidden":"path_viewer"}]','[]','${viewer()}'),
          (5,'cites_dead_comparison','assistant','答','["dead_comparison"]','[]','${viewer()}'),
          (6,'no_viewer','user','问','[]','[]',NULL),
          (7,'no_context','user','问','[]',NULL,'${viewer()}');
        INSERT INTO kernel_agent_turn_run(turn_id,run_id,comparison_id) VALUES
          (2,'narrowed','kept_comparison'),(3,'no_view',NULL),(5,'narrowed','dead_comparison');
        INSERT INTO user_authorization(user_id,role,org_scope_json) VALUES
          ('paths','analyst','{"kind":"scoped","organizations":["A"],"department_ids":["/1/10/11/","d1","/2/11/","/","bad/","//"]}'),
          ('leaves','viewer','{"kind":"scoped","department_ids":["z","a"]}'),
          ('everything','admin','{"kind":"all"}');
        INSERT INTO kernel_artifact(id,owner_id,title,logic_pin_json,vintage_pin_json,clock_pin_json,view_spec_json) VALUES
          ('unit_pin','u','t','{"mode":"pinned","unit_id":"m","unit_version":"2","unit_status":"derived","logic_digest":"x"}','{}','{}','${JSON.stringify(unversioned)}'),
          ('metric_pin','u','t','{"mode":"follow","unit_id":"m","unit_version":"1","unit_status":"draft","metrics":[{"unit_id":"m","version":"1","status":"draft","title":"人数"}],"params":{"n":1},"logic_digest":"y"}','{}','{}','${JSON.stringify({ ...view, invariants: [] })}'),
          ('no_view','u','t','{"mode":"pinned","unit_id":"m","unit_version":"1","unit_status":"certified","logic_digest":"x"}','{}','{}',NULL),
          ('no_digest','u','t','{"mode":"pinned","unit_id":"m","unit_version":"1","unit_status":"certified"}','{}','{}','${JSON.stringify(view)}');
        INSERT INTO kernel_board(id,owner_id,title) VALUES('board','u','t');
        INSERT INTO kernel_board_tile(id,board_id,kind,artifact_id,layout_json) VALUES
          ('kept_tile','board','artifact','unit_pin','{}'),('dead_tile','board','artifact','no_view','{}');
        INSERT INTO kernel_audit_log(user_id,action,run_id,outcome) VALUES('u','query','no_view','ok');
      `);

      assert.deepEqual(await migrateDatabase(db, await migrationsThrough(dir, 16)), [16]);
      const all = (sql: string) =>
        (db.prepare(sql).all() as Record<string, string | number | null>[]).map((row) => ({
          ...row,
        }));
      const ids = (table: string) =>
        all(`SELECT id FROM ${table} ORDER BY id`).map((row) => row.id);
      const json = (text: unknown) => JSON.parse(String(text));

      // (a) A path grant becomes the department it ends in; one audit row says how many changed.
      assert.deepEqual(
        all("SELECT user_id, org_scope_json FROM user_authorization ORDER BY user_id").map(
          (row) => [row.user_id, json(row.org_scope_json)],
        ),
        [
          ["everything", { kind: "all" }],
          ["leaves", { kind: "scoped", department_ids: ["z", "a"] }],
          ["paths", { kind: "scoped", organizations: ["A"], department_ids: ["11", "d1"] }],
        ],
      );
      const audit = all("SELECT * FROM kernel_audit_log ORDER BY id");
      assert.deepEqual(
        audit.map((row) => [row.user_id, row.action, row.outcome, row.row_count, row.request_json]),
        [
          ["u", "query", "ok", null, null],
          ["system", "migration_0016_org_grants", "ok", 1, null],
        ],
      );
      assert.match(String(audit[1]!.created_at), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);

      // (c) Unprovable runs go, with every comparison and whole session that showed them.
      assert.deepEqual(ids("kernel_run"), ["narrowed", "plain"]);
      assert.deepEqual(ids("kernel_run_comparison"), ["kept_comparison"]);
      assert.deepEqual(ids("kernel_agent_session"), ["kept"]);
      assert.deepEqual(ids("kernel_agent_turn"), [1, 2]);
      assert.deepEqual(all("SELECT turn_id, run_id, comparison_id FROM kernel_agent_turn_run"), [
        { turn_id: 2, run_id: "narrowed", comparison_id: "kept_comparison" },
      ]);
      // A kept run's filters move into its view, outermost first, and exist nowhere else.
      const [narrowed, plain] = all("SELECT * FROM kernel_run ORDER BY id");
      const scope = [departments, organizations];
      assert.deepEqual(json(narrowed!.view_spec_json), { ...view, org_scope: scope });
      assert.deepEqual(json(narrowed!.payload_json), {
        run_id: "narrowed",
        view_spec: { ...view, org_scope: scope },
        rows: [],
      });
      assert.deepEqual(json(narrowed!.governance_json), json(governance()));
      assert.deepEqual(json(plain!.view_spec_json), view);
      assert.deepEqual(json(plain!.payload_json), { run_id: "plain", view_spec: view, rows: [] });
      for (const stored of [
        ...all("SELECT viewer_json FROM kernel_run"),
        ...all("SELECT viewer_json FROM kernel_agent_session"),
        ...all("SELECT viewer_json FROM kernel_agent_turn"),
      ])
        assert.deepEqual(json(stored.viewer_json), json(viewer()));
      // Earlier content keys belong to another payload format and no longer address anything.
      assert.deepEqual(
        [narrowed, plain].map((row) => [row!.format_version, row!.content_key]),
        [
          [3, null],
          [3, null],
        ],
      );

      // (d) A view without its definition or digest goes with its tiles; pins take one shape.
      assert.deepEqual(ids("kernel_artifact"), ["metric_pin", "unit_pin"]);
      assert.deepEqual(ids("kernel_board_tile"), ["kept_tile"]);
      assert.deepEqual(
        all("SELECT logic_pin_json, view_spec_json FROM kernel_artifact ORDER BY id").map((row) => [
          json(row.logic_pin_json),
          json(row.view_spec_json),
        ]),
        [
          [
            {
              mode: "follow",
              metrics: [{ unit_id: "m", version: "1", status: "draft", title: "人数" }],
              params: { n: 1 },
              logic_digest: "y",
            },
            view,
          ],
          [
            {
              mode: "pinned",
              metrics: [{ unit_id: "m", version: "2", status: "derived" }],
              params: {},
              logic_digest: "x",
            },
            unversioned,
          ],
        ],
      );

      // The rebuilt tables refuse the shapes just removed, and keep their keys and indexes.
      for (const [table, column] of [
        ["kernel_run", "viewer_json"],
        ["kernel_run", "governance_json"],
        ["kernel_run", "view_spec_json"],
        ["kernel_agent_session", "viewer_json"],
        ["kernel_agent_turn", "context_turn_ids_json"],
        ["kernel_artifact", "view_spec_json"],
      ])
        assert.throws(
          () => db.exec(`UPDATE ${table} SET ${column} = NULL`),
          /NOT NULL constraint failed/,
          `${table}.${column}`,
        );
      const columns = (table: string) =>
        all(`SELECT name FROM pragma_table_info('${table}')`).map((row) => row.name);
      assert.equal(columns("kernel_run").includes("mode"), false);
      assert.equal(columns("kernel_agent_turn").includes("context_turn_id"), false);
      assert.deepEqual(all("PRAGMA foreign_key_check"), []);
      assert.deepEqual(all("SELECT name FROM sqlite_temp_master"), []);
      db.exec("DELETE FROM kernel_run WHERE id = 'plain'");
      assert.deepEqual(ids("kernel_run_comparison"), []);
      db.exec("DELETE FROM kernel_agent_session");
      assert.deepEqual(ids("kernel_agent_turn"), []);
      assert.deepEqual(all("SELECT turn_id FROM kernel_agent_turn_run"), []);
    } finally {
      db.close();
    }
  }));

test("0016 writes no audit row when no grant needed rewriting", () =>
  temporary(async (dir) => {
    const db = openSqlite(":memory:");
    try {
      await migrateDatabase(db, await migrationsThrough(dir, 15));
      db.exec(
        `INSERT INTO user_authorization(user_id,role,org_scope_json) VALUES('leaves','viewer','{"kind":"scoped","department_ids":["z","a"]}')`,
      );
      assert.deepEqual(await migrateDatabase(db, await migrationsThrough(dir, 16)), [16]);
      assert.deepEqual(db.prepare("SELECT id FROM kernel_audit_log").all(), []);
      assert.deepEqual(
        JSON.parse(
          (
            db.prepare("SELECT org_scope_json FROM user_authorization").get() as {
              org_scope_json: string;
            }
          ).org_scope_json,
        ),
        { kind: "scoped", department_ids: ["z", "a"] },
      );
    } finally {
      db.close();
    }
  }));

export function checkSyncWrites(
  db: SqliteDatabase,
  work: UnitOfWork,
  maybeAsync: () => void | PromiseLike<void>,
) {
  // @ts-expect-error SQLite cannot keep a transaction open across await.
  transaction(db, async () => 1);
  // @ts-expect-error A unit of work has the same synchronous boundary.
  work.atomic(async () => {});
  // @ts-expect-error Explicit void must not erase an asynchronous callback.
  transaction<void>(db, async () => {});
  // @ts-expect-error Explicit void must not erase an asynchronous callback.
  work.atomic<void>(async () => {});
  // @ts-expect-error A void branch must not hide a thenable return.
  transaction(db, maybeAsync);
  // @ts-expect-error A void branch must not hide a thenable return.
  work.atomic(maybeAsync);
  const result = work.atomic(() => transaction(db, () => [1, "ok"] as const));
  result satisfies readonly [1, "ok"];
  // @ts-expect-error Synchronous writes preserve their exact result.
  result satisfies number;
}

test("SQLite rejects erased async callbacks before execution and rolls back custom thenables", async () => {
  using db = openSqlite(":memory:");
  db.exec("CREATE TABLE items(n INTEGER PRIMARY KEY)");
  const work = new UnitOfWork(db);
  let invalidations = 0;
  work.onRollback(() => invalidations++);
  let ran = false;
  const write: () => void = async () => {
    ran = true;
    db.exec("INSERT INTO items VALUES(1)");
    await Promise.resolve();
    db.exec("INSERT INTO items VALUES(99)");
  };
  for (const attempt of [
    () => transaction(db, write),
    () => work.atomic<() => void>(write),
    () =>
      transaction<() => void>(db, () => {
        db.exec("INSERT INTO items VALUES(2)");
        // biome-ignore lint/suspicious/noThenProperty: this case deliberately returns a non-native thenable.
        return { then() {} };
      }),
  ]) {
    assert.throws(attempt, { name: "TypeError", message: /synchronous callback/ });
    await Promise.resolve();
    assert.equal(db.inTransaction, false);
    assert.deepEqual(db.query("SELECT n FROM items").all(), []);
  }
  assert.equal(ran, false);
  assert.equal(invalidations, 1);
});

test("SQLite rollback aborts the outer write even if it catches the inner conflict", () => {
  using db = openSqlite(":memory:");
  db.exec("CREATE TABLE items(n INTEGER PRIMARY KEY)");
  const work = new UnitOfWork(db);
  let invalidations = 0;
  work.onRollback(() => invalidations++);
  const conflict = () => transaction(db, () => db.exec("INSERT OR ROLLBACK INTO items VALUES(1)"));
  const constraint = { code: "SQLITE_CONSTRAINT_PRIMARYKEY" };
  assert.throws(
    () =>
      work.atomic(() => {
        db.exec("INSERT INTO items VALUES(1)");
        conflict();
      }),
    constraint,
  );
  assert.equal(db.inTransaction, false);
  assert.deepEqual(db.query("SELECT n FROM items").all(), []);
  assert.equal(invalidations, 1);
  assert.throws(
    () =>
      work.atomic(() => {
        db.exec("INSERT INTO items VALUES(1)");
        assert.throws(conflict, constraint);
        assert.equal(db.inTransaction, false);
        assert.deepEqual(db.query("SELECT n FROM items").all(), []);
      }),
    /cannot commit - no transaction is active/,
  );
  assert.equal(db.inTransaction, false);
  assert.deepEqual(db.query("SELECT n FROM items").all(), []);
  assert.equal(invalidations, 2);
  work.atomic(() => db.exec("INSERT INTO items VALUES(2)"));
  assert.deepEqual(db.query("SELECT n FROM items").all(), [{ n: 2 }]);
});

test("savepoints isolate inner failures and preserve the original exception on rollback failure", () => {
  const db = openSqlite(":memory:");
  try {
    db.exec("CREATE TABLE items(n INTEGER)");
    transaction(db, () => {
      db.exec("INSERT INTO items VALUES(1)");
      assert.throws(
        () =>
          transaction(db, () => {
            db.exec("INSERT INTO items VALUES(2)");
            throw Error("inner");
          }),
        /inner/,
      );
      transaction(db, () => db.exec("INSERT INTO items VALUES(3)"));
    });
    assert.equal((db.prepare("SELECT sum(n) AS n FROM items").get() as { n: number }).n, 4);
    assert.throws(
      () =>
        transaction(db, () => {
          db.exec("ROLLBACK");
          throw Error("original");
        }),
      /original/,
    );
    transaction(db, () => db.exec("INSERT INTO items VALUES(4)"));
  } finally {
    db.close();
  }
});

test("0018 turns recorded run lists into the session's evidence and keeps every stored turn", () =>
  temporary(async (dir) => {
    const db = openSqlite(":memory:");
    try {
      await migrateDatabase(db, await migrationsThrough(dir, 17));
      const run = (id: string) =>
        db.exec(`INSERT INTO kernel_run(id,user_id,trust_badge,unit_id,unit_version,publication_version,unit_json,view_spec_json,clock_json,payload_json,expires_at,viewer_json,governance_json,content_key,format_version)
          VALUES('${id}','owner','certified','u','1','v1','{}','{}','{}','{}','2099','{}','{}','key_${id}',1)`);
      for (const id of ["r1", "r2", "base", "reference"]) run(id);
      db.exec(`INSERT INTO kernel_run_comparison(id,base_run_id,reference_run_id,comparison_json,created_at) VALUES('cmp','base','reference','{}','2026');
        INSERT INTO kernel_agent_session(id,user_id,title,viewer_json) VALUES('s1','owner','会话','{"viewer_id":"owner"}'),('s2','owner','另一会话','{"viewer_id":"owner"}');`);
      const turn = (id: number, session: string, role: string, runs: unknown[]) =>
        db
          .prepare(
            "INSERT INTO kernel_agent_turn(id,session_id,role,content,run_ids_json,viewer_json,context_turn_ids_json,tool_summary) VALUES(?,?,?,?,?,?,'[]',?)",
          )
          .run(
            id,
            session,
            role,
            `正文 ${id}`,
            JSON.stringify(runs),
            '{"viewer_id":"owner"}',
            role === "assistant" ? "define_metric metric_id=m1" : null,
          );
      turn(1, "s1", "user", []);
      turn(2, "s1", "assistant", ["r2", { hidden: "r1" }]);
      turn(3, "s1", "user", []);
      turn(4, "s1", "assistant", [{ hidden: "r2" }, "cmp"]);
      turn(5, "s2", "user", []);
      turn(6, "s2", "assistant", ["r1", "purged"]);
      for (const [turnId, runId, comparison] of [
        [2, "r1", null],
        [2, "r2", null],
        [4, "r2", null],
        [4, "base", "cmp"],
        [4, "reference", null],
        [6, "r1", null],
      ] as const)
        db.prepare(
          "INSERT INTO kernel_agent_turn_run(turn_id,run_id,comparison_id) VALUES(?,?,?)",
        ).run(turnId, runId, comparison);
      db.exec("INSERT INTO kernel_audit_log(user_id,action,outcome) VALUES('owner','query','ok')");

      const read = (sql: string) =>
        db
          .prepare(sql)
          .all()
          .map((row) => Object.values(row as Record<string, unknown>));
      const before = read(
        "SELECT id,session_id,role,content,context_turn_ids_json,tool_summary,created_at FROM kernel_agent_turn ORDER BY id",
      );
      assert.deepEqual(await migrateDatabase(db, await migrationsThrough(dir, 18)), [18]);
      assert.deepEqual(
        read(
          "SELECT id,session_id,role,content,context_turn_ids_json,tool_summary,created_at FROM kernel_agent_turn ORDER BY id",
        ),
        before,
      );
      assert.deepEqual(
        read(
          "SELECT turn_id, coalesce(comparison_id, run_id), handle, presented FROM kernel_agent_turn_run ORDER BY turn_id, handle IS NULL, CAST(substr(handle, 2) AS INTEGER)",
        ),
        [
          [2, "r2", "E1", 1],
          [2, "r1", "E2", 0],
          [4, "r2", "E1", 0],
          [4, "cmp", "E3", 1],
          [4, "reference", null, 0],
          [6, "r1", "E1", 1],
        ],
        "one id per card and session, in the order the session first used them",
      );
      assert.deepEqual(
        read(
          "SELECT DISTINCT status, trace_json, brief_json, lease_expires_at, error_code FROM kernel_agent_turn",
        ),
        [["completed", null, null, null, null]],
      );
      assert.deepEqual(
        read("SELECT id FROM kernel_agent_turn WHERE viewer_json = 'null'"),
        [[6]],
        "a turn citing a run that is gone can no longer be judged, so nobody may read it",
      );
      assert.deepEqual(read("SELECT proposal_id, source FROM kernel_audit_log"), [[null, null]]);
      assert.equal(
        read("SELECT name FROM pragma_table_info('kernel_agent_turn') WHERE name = 'run_ids_json'")
          .length,
        0,
      );

      const begin = (session: string, role: string, status: string, key: string | null = null) =>
        db
          .prepare(
            "INSERT INTO kernel_agent_turn(session_id,role,content,context_turn_ids_json,status,idempotency_key) VALUES(?,?,'','[]',?,?)",
          )
          .run(session, role, status, key);
      begin("s1", "assistant", "running", "k1");
      begin("s2", "assistant", "running", "k1");
      assert.throws(() => begin("s1", "assistant", "running"), /UNIQUE/);
      begin("s1", "assistant", "cancelled");
      assert.throws(() => begin("s1", "assistant", "completed", "k1"), /UNIQUE/);
      assert.throws(() => begin("s1", "assistant", "awaiting_approval"), /CHECK/);
      const propose = (status: string, effect = "mutate") =>
        db
          .prepare(
            "INSERT INTO kernel_agent_proposal(id,session_id,turn_id,user_id,tool_name,effect,title,preview_json,input_json,status,created_at) VALUES(?,'s1',2,'owner','board',?,'标题','[]','{}',?,'2026')",
          )
          .run(`${status}_${effect}`, effect, status);
      propose("pending", "destructive");
      assert.throws(() => propose("approved"), /CHECK/);
      assert.throws(() => propose("pending", "read"), /CHECK/);
      db.exec("DELETE FROM kernel_agent_session WHERE id = 's1'");
      assert.deepEqual(read("SELECT id FROM kernel_agent_proposal"), []);
    } finally {
      db.close();
    }
  }));

test("0023 clears every run, conversation, view and board, and keeps metrics, accounts and audits", () =>
  temporary(async (dir) => {
    const db = openSqlite(":memory:");
    try {
      await migrateDatabase(db, await migrationsThrough(dir, 22));
      const lineage = { parent_id: "headcount", parent_version: "1" };
      const unit = (id: string, extra: object) =>
        db
          .prepare(
            "INSERT INTO kernel_unit(id,version,space,status,owner_id,title,unit_json) VALUES(?,'1','personal','derived','a',?,?)",
          )
          .run(id, id, JSON.stringify({ id, nodes: [], ...extra }));
      unit("m_derived", { lineage: { ...lineage, patch_summary: ["新增筛选"] } });
      unit("m_plain", {});
      // Who can sign in and what they call with, as the account library keeps them.
      db.exec(`CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT);
    CREATE TABLE apikey (id TEXT PRIMARY KEY, referenceId TEXT);
    INSERT INTO user VALUES('a','a@example.com');
    INSERT INTO apikey VALUES('k','a');`);
      db.exec(`INSERT INTO kernel_artifact(id,owner_id,title,view_spec_json,logic_pin_json,vintage_pin_json,clock_pin_json) VALUES('v','a','视图','{}','{}','{}','{}');
    INSERT INTO kernel_board(id,owner_id,title) VALUES('b','a','看板');
    INSERT INTO kernel_board_tile(id,board_id,kind,artifact_id,layout_json) VALUES('t','b','artifact','v','{}');
    INSERT INTO kernel_audit_log(user_id,action,run_id,outcome) VALUES('a','query','r','ok');
    INSERT INTO kernel_run(id,user_id,trust_badge,unit_id,unit_version,publication_version,unit_json,clock_json,payload_json,viewer_json,governance_json,view_spec_json,expires_at) VALUES('r','a','derived','m_derived','1','v1','{}','{}','{"narrative":{}}','{}','{}','{}','2099');
    INSERT INTO kernel_run_comparison(id,base_run_id,reference_run_id,comparison_json,created_at) VALUES('c','r','r','{}','1');
    INSERT INTO kernel_attribution(id,user_id,base_run_id,comparison_id,measure_key,attribution_json,content_key,created_at) VALUES('attr_1','a','r','c','n','{}','k','1');
    INSERT INTO kernel_attribution_run(attribution_id,run_id) VALUES('attr_1','r');
    INSERT INTO kernel_agent_session(id,user_id,title,viewer_json) VALUES('s','a','会话','{}');
    INSERT INTO kernel_agent_turn(id,session_id,role,content) VALUES(1,'s','assistant','回答');
    INSERT INTO kernel_agent_turn_run(turn_id,run_id,comparison_id,presented) VALUES(1,'r','c',1);
    INSERT INTO kernel_agent_proposal(id,session_id,turn_id,user_id,tool_name,effect,title,preview_json,input_json,created_at) VALUES('p','s',1,'a','board','mutate','标题','[]','{}','1');`);
      const rows = (table: string) => db.prepare(`SELECT * FROM ${table}`).all().length;
      const kept = ["kernel_unit", "kernel_audit_log", "user", "apikey"];
      const cleared = [
        // Their pins hold digests no current metric answers to, so none could ever be replayed.
        "kernel_artifact",
        "kernel_board",
        "kernel_board_tile",
        "kernel_run",
        "kernel_run_comparison",
        "kernel_attribution",
        "kernel_attribution_run",
        "kernel_agent_session",
        "kernel_agent_turn",
        "kernel_agent_turn_run",
        "kernel_agent_proposal",
      ];
      const before = kept.map(rows);
      assert.deepEqual(before, [2, 1, 1, 1]);
      assert.ok(cleared.every((table) => rows(table) > 0));

      assert.deepEqual(await migrateDatabase(db, await migrationsThrough(dir, 23)), [23]);
      assert.deepEqual(kept.map(rows), before);
      assert.deepEqual(cleared.map(rows), Array(cleared.length).fill(0));
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
      assert.deepEqual(
        db
          .prepare("SELECT unit_json FROM kernel_unit ORDER BY id")
          .all()
          .map((row) => JSON.parse((row as { unit_json: string }).unit_json)),
        [
          { id: "m_derived", nodes: [], lineage },
          { id: "m_plain", nodes: [] },
        ],
      );

      const holds = (table: string, column: string) =>
        db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").all(table, column)
          .length === 1;
      for (const [table, now, before] of [
        ["kernel_agent_proposal", "digest", "preview_json"],
        ["kernel_run", "values_json", "payload_json"],
        ["kernel_run", "viewer_json", "trust_badge"],
        ["kernel_agent_session", "grant_json", "viewer_json"],
      ] as const)
        assert.deepEqual([holds(table, now), holds(table, before)], [true, false], table);
      // What is left still takes boards, views and tiles that refer to each other.
      db.exec(`INSERT INTO kernel_artifact(id,owner_id,title,view_spec_json,logic_pin_json,vintage_pin_json,clock_pin_json) VALUES('v','a','视图','{}','{}','{}','{}');
    INSERT INTO kernel_board(id,owner_id,title) VALUES('b','a','看板');
    INSERT INTO kernel_board_tile(id,board_id,kind,artifact_id,layout_json) VALUES('t','b','artifact','v','{}');`);
      assert.throws(() => db.exec("DELETE FROM kernel_artifact WHERE id = 'v'"), /FOREIGN KEY/);
      const certify = (id: string, evidence = "[]") =>
        db
          .prepare(
            "INSERT INTO kernel_certification(unit_id,unit_version,logic_digest,certified_by,certified_at,publication_version,org_scope_json,evidence_json) VALUES(?,'1','d','a','1','v1','{}',?)",
          )
          .run(id, evidence);
      certify("m_plain");
      assert.throws(() => certify("m_plain"), /UNIQUE/);
      assert.throws(() => certify("m_derived", "not json"), /CHECK/);
      assert.throws(() => certify("unknown"), /FOREIGN KEY/);
    } finally {
      db.close();
    }
  }));

test("0025 migrates roles to user/admin, creates access packs, clears transient runs and normalizes project units", () =>
  temporary(async (dir) => {
    const db = openSqlite(":memory:");
    try {
      await migrateDatabase(db, await migrationsThrough(dir, 24));
      db.exec(`
        INSERT INTO user_authorization(user_id,role,org_scope_json,sensitive_scopes_json,allow_drilldown) VALUES
          ('u_admin','admin','{"kind":"all"}','["restricted_perf"]',1),
          ('u_analyst','analyst','{"kind":"scoped","organizations":["Org A"]}','["restricted_perf"]',1),
          ('u_viewer','viewer','{"kind":"scoped"}','[]',0);
        INSERT INTO kernel_unit(id,version,space,status,owner_id,title,unit_json) VALUES
          ('u_personal','1','personal','draft','u_analyst','个人','{"id":"u_personal","space":"personal"}'),
          ('u_project','1','project','draft','u_analyst','项目','{"id":"u_project","space":"project"}'),
          ('u_cert','1','certified','certified','u_admin','官方','{"id":"u_cert","space":"certified"}');
        INSERT INTO kernel_certification(unit_id,unit_version,logic_digest,certified_by,certified_at,publication_version,org_scope_json,evidence_json)
          VALUES('u_cert','1','d','u_admin','2026','v1','{"kind":"all"}','[]');
        INSERT INTO kernel_artifact(id,owner_id,title,view_spec_json,logic_pin_json,vintage_pin_json,clock_pin_json)
          VALUES('v1','u_admin','视图','{}','{}','{}','{}');
        INSERT INTO kernel_board(id,owner_id,title) VALUES('b1','u_admin','看板');
        INSERT INTO kernel_board_tile(id,board_id,kind,artifact_id,layout_json)
          VALUES('t1','b1','artifact','v1','{}');
        INSERT INTO business_term(id,name,definition) VALUES('term1','在职','定义');
        INSERT INTO kernel_audit_log(user_id,action,outcome) VALUES('u_admin','query','ok');
        INSERT INTO kernel_run(id,user_id,unit_id,unit_version,publication_version,unit_json,clock_json,values_json,viewer_json,governance_json,view_spec_json,expires_at)
          VALUES('r1','u_admin','u_cert','1','v1','{}','{}','{}','{}','{}','{}','2099');
        INSERT INTO kernel_run_comparison(id,base_run_id,reference_run_id,comparison_json,created_at)
          VALUES('c1','r1','r1','{}','2026');
        INSERT INTO kernel_run_presentation(id,base_run_id,comparison_id,presentation_json,content_key,created_at)
          VALUES('pr1','r1','c1','{}','k','2026');
        INSERT INTO kernel_attribution(id,user_id,base_run_id,comparison_id,measure_key,attribution_json,content_key,created_at)
          VALUES('attr_1','u_admin','r1','c1','n','{}','k','2026');
        INSERT INTO kernel_attribution_run(attribution_id,run_id) VALUES('attr_1','r1');
        INSERT INTO kernel_agent_session(id,user_id,title,grant_json) VALUES('s1','u_admin','会话','{}');
        INSERT INTO kernel_agent_turn(id,session_id,role,content) VALUES(1,'s1','assistant','回答');
        INSERT INTO kernel_agent_turn_run(turn_id,run_id,comparison_id,presented) VALUES(1,'r1','c1',1);
        INSERT INTO kernel_agent_proposal(id,session_id,turn_id,user_id,tool_name,effect,title,digest,input_json,created_at)
          VALUES('p1','s1',1,'u_admin','board','mutate','标题','d','{}','2026');
      `);

      assert.deepEqual(await migrateDatabase(db), migrationVersions.slice(24));

      assert.deepEqual(
        db
          .prepare("SELECT user_id, role, org_scope_json FROM user_authorization ORDER BY user_id")
          .all()
          .map((row) => Object.values(row as Record<string, unknown>)),
        [
          ["u_admin", "admin", '{"kind":"all"}'],
          ["u_analyst", "user", '{"kind":"scoped","organizations":["Org A"]}'],
          ["u_viewer", "user", '{"kind":"scoped"}'],
        ],
      );
      const authCols = (
        db.prepare("SELECT name FROM pragma_table_info('user_authorization')").all() as {
          name: string;
        }[]
      ).map((r) => r.name);
      assert.equal(authCols.includes("sensitive_scopes_json"), false);
      assert.equal(authCols.includes("allow_drilldown"), false);
      assert.throws(() => db.exec("UPDATE user_authorization SET role='analyst'"));

      // Access pack tables and FK cascade.
      db.exec(`
        INSERT INTO access_pack(id,name,sources_json) VALUES('pk1','core','{}');
        INSERT INTO user_access_pack(user_id,pack_id) VALUES('u_analyst','pk1');
      `);
      assert.throws(() =>
        db.exec("INSERT INTO access_pack(id,name,sources_json) VALUES('pk2','core','{}')"),
      );
      db.exec("DELETE FROM access_pack WHERE id='pk1'");
      assert.equal(db.prepare("SELECT * FROM user_access_pack").all().length, 0);

      // Transient tables cleared; durable metadata preserved.
      for (const table of [
        "kernel_run",
        "kernel_run_comparison",
        "kernel_run_presentation",
        "kernel_attribution",
        "kernel_attribution_run",
        "kernel_agent_session",
        "kernel_agent_turn",
        "kernel_agent_turn_run",
        "kernel_agent_proposal",
      ])
        assert.equal(db.prepare(`SELECT * FROM ${table}`).all().length, 0, table);
      for (const [table, expected] of [
        ["kernel_unit", 3],
        ["kernel_certification", 1],
        ["kernel_artifact", 1],
        ["kernel_board", 1],
        ["kernel_board_tile", 1],
        ["business_term", 1],
        ["kernel_audit_log", 1],
      ] as const)
        assert.equal(db.prepare(`SELECT * FROM ${table}`).all().length, expected, table);

      assert.deepEqual(
        db
          .prepare(
            "SELECT id, space, json_extract(unit_json, '$.space') AS json_space FROM kernel_unit ORDER BY id",
          )
          .all()
          .map((row) => Object.values(row as Record<string, unknown>)),
        [
          ["u_cert", "certified", "certified"],
          ["u_personal", "personal", "personal"],
          ["u_project", "personal", "personal"],
        ],
      );
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    } finally {
      db.close();
    }
  }));

test("0027 converts stored and local recipes and certification evidence without changing pins", () =>
  temporary(async (dir) => {
    const db = openSqlite(":memory:");
    try {
      await migrateDatabase(db, await migrationsThrough(dir, 26));
      const year = { name: "year", title: "年份", type: "year" };
      const arg = { kind: "param", name: "year" };
      const body = {
        params: [{ name: "split", type: "dimensions", title: "分组" }, year],
        assertions: [{ params: { split: ["org"], year: 2026 } }],
        invariants: [{ params: { split: [] } }],
        nodes: [
          { op: "aggregate", group_by_param: "split", group_by: ["month"] },
          { op: "call", args: { by: { kind: "param", name: "split" }, year: arg } },
          { op: "call", args: { by: { kind: "dimensions", columns: ["org"] } } },
          { op: "join", on_param: "split", on: [] },
          { op: "select", columns_param: "split", columns: [] },
        ],
      };
      db.prepare(
        "INSERT INTO kernel_unit(id,version,space,status,owner_id,title,unit_json) VALUES('u','1','certified','certified','admin','指标',?)",
      ).run(JSON.stringify(body));
      db.prepare(
        "INSERT INTO kernel_artifact(id,owner_id,title,view_spec_json,logic_pin_json,vintage_pin_json,clock_pin_json,local_units_json) VALUES('v','admin','视图','{}','{\"logic_digest\":\"pin\"}','{}','{}',?)",
      ).run(JSON.stringify([body, body]));
      db.exec(`INSERT INTO kernel_certification(unit_id,unit_version,logic_digest,certified_by,certified_at,publication_version,org_scope_json,evidence_json)
        VALUES('u','1','pin','admin','2026','v','{}','[{"figure":{"params":{"split":["org"],"year":2026}}}]')`);
      assert.deepEqual(await migrateDatabase(db), migrationVersions.slice(26));
      const read = (sql: string) => JSON.parse((db.prepare(sql).get() as { body: string }).body);
      const expected = {
        params: [year],
        assertions: [{ group_by: ["org"], params: { year: 2026 } }],
        invariants: [{ group_by: [], params: {} }],
        nodes: [
          { op: "aggregate", with_group_by: true, group_by: ["month"] },
          { op: "call", args: { year: arg }, group_by: "group_by" },
          { op: "call", args: {}, group_by: ["org"] },
          { op: "join", on_group_by: true, on: [] },
          { op: "select", pass_group_by: true, columns: [] },
        ],
      };
      assert.deepEqual(read("SELECT unit_json AS body FROM kernel_unit"), expected);
      assert.deepEqual(read("SELECT local_units_json AS body FROM kernel_artifact"), [
        expected,
        expected,
      ]);
      assert.deepEqual(read("SELECT logic_pin_json AS body FROM kernel_artifact"), {
        logic_digest: "pin",
      });
      assert.deepEqual(read("SELECT evidence_json AS body FROM kernel_certification"), [
        { figure: { params: { year: 2026 }, group_by: ["org"] } },
      ]);
    } finally {
      db.close();
    }
  }));
