import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { getMigrations } from "better-auth/db/migration";
import { readConfig } from "../src/config.ts";
import { openAuth } from "../src/core/auth.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { openSqlite, transaction } from "../src/storage/sqlite.ts";
import { clientIp } from "../src/trusted_proxies.ts";

async function temporary(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "pa-runtime-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
test("numbered migrations preserve rows, reject invalid roles and roll back failed DDL", () =>
  temporary(async (dir) => {
    const path = join(dir, "app.db");
    let db = await openSqlite(path);
    try {
      assert.deepEqual(
        await migrateDatabase(db),
        Array.from({ length: 15 }, (_, i) => i + 1),
      );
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
        join(migrations, "0016_fixture.sql"),
        "CREATE INDEX user_role ON user_authorization(role);",
      );
      assert.deepEqual(await migrateDatabase(db, migrations), [16]);
      assert.equal(
        (
          db.prepare("SELECT count(*) AS n FROM user_authorization WHERE role='analyst'").get() as {
            n: number;
          }
        ).n,
        1,
      );
      await writeFile(
        join(migrations, "0017_fixture.sql"),
        "CREATE TABLE incomplete(id INTEGER); SELECT * FROM missing_table;",
      );
      await assert.rejects(migrateDatabase(db, migrations));
      assert.equal(
        db.prepare("SELECT name FROM sqlite_master WHERE name='incomplete'").all().length,
        0,
      );
      assert.equal(db.prepare("SELECT version FROM schema_migrations").all().length, 16);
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
      assert.equal(adopted.db.prepare("SELECT version FROM schema_migrations").all().length, 1);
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
    maxSteps: 10,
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
    const db = await openSqlite(":memory:");
    try {
      const migrations = join(dir, "migrations");
      await cp(resolve("server/src/storage/migrations"), migrations, {
        recursive: true,
        filter: (path) =>
          !path.endsWith("0012_view_specs.sql") &&
          !path.includes("0014_personal") &&
          !path.includes("0015_content") &&
          !path.endsWith("0013_purify_storage_and_agent_cards.sql"),
      });
      assert.equal((await migrateDatabase(db, migrations)).at(-1), 11);
      db.exec(`INSERT INTO kernel_run(id,user_id,mode,trust_badge,unit_id,unit_version,publication_version,unit_json,clock_json,params_json,payload_json,expires_at,viewer_json,governance_json)
    VALUES('old','owner','fork','derived','metric','3','v1','{}','{}','{"n":3}','{}','2099','{"viewer_id":"owner"}','{"logic_digest":"d"}');
    INSERT INTO kernel_artifact(id,owner_id,title,logic_pin_json,vintage_pin_json,clock_pin_json) VALUES('a','owner','saved','{"unit_id":"metric"}','{}','{}');`);
      const snapshot = () =>
        ["kernel_run", "kernel_artifact"].map(
          (table) => db.prepare(`SELECT * FROM ${table}`).get() as Record<string, unknown>,
        );
      const before = snapshot();
      assert.deepEqual(await migrateDatabase(db), [12, 13, 14, 15]);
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

test("0015 keeps every legacy run and drops only comparisons whose reference is not the same user's run", () =>
  temporary(async (dir) => {
    const db = await openSqlite(":memory:");
    try {
      const path = join(dir, "migrations");
      await cp(resolve("server/src/storage/migrations"), path, {
        recursive: true,
        filter: (f) => !f.includes("0015_content"),
      });
      await migrateDatabase(db, path);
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
      assert.deepEqual(await migrateDatabase(db), [15]);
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
    const db = await openSqlite(":memory:");
    try {
      const path = join(dir, "migrations");
      await cp(resolve("server/src/storage/migrations"), path, {
        recursive: true,
        filter: (f) =>
          !f.includes("0015_content") && !f.includes("0014_personal") && !f.includes("0013_purify"),
      });
      await migrateDatabase(db, path);
      db.exec(`INSERT INTO user_authorization(user_id,role,org_scope_json,sensitive_scopes_json) VALUES
 ('a','admin','{}','[]'),('b','analyst','{}','["restricted_detail","salary","restricted_metrics"]'),('c','viewer','{}','["restricted_metrics"]')`);
      assert.deepEqual(await migrateDatabase(db), [13, 14, 15]);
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

test("savepoints isolate inner failures and preserve the original exception on rollback failure", async () => {
  const db = await openSqlite(":memory:");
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
