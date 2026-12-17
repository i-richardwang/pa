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
import { openSqlite } from "../src/storage/sqlite.ts";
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
      assert.deepEqual(await migrateDatabase(db), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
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
        join(migrations, "0012_fixture.sql"),
        "CREATE INDEX user_role ON user_authorization(role);",
      );
      assert.deepEqual(await migrateDatabase(db, migrations), [12]);
      assert.equal(
        (
          db.prepare("SELECT count(*) AS n FROM user_authorization WHERE role='analyst'").get() as {
            n: number;
          }
        ).n,
        1,
      );
      await writeFile(
        join(migrations, "0013_fixture.sql"),
        "CREATE TABLE incomplete(id INTEGER); SELECT * FROM missing_table;",
      );
      await assert.rejects(migrateDatabase(db, migrations));
      assert.equal(
        db.prepare("SELECT name FROM sqlite_master WHERE name='incomplete'").all().length,
        0,
      );
      assert.equal(db.prepare("SELECT version FROM schema_migrations").all().length, 12);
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
