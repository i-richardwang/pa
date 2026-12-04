import { strict as assert } from "node:assert";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { referencedColumns } from "@pa/semantic";
import { parse, stringify } from "yaml";
import { loadSemanticPackage, verifyParquet } from "../src/engine/package_loader.ts";
import { migratePackage } from "../src/cli/package_migration.ts";
import { openSqlite } from "../src/storage/sqlite.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";

async function temporary(fn: (dir: string) => Promise<void>) {
  const base = resolve("data");
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, "m0-test-"));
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
      assert.deepEqual(await migrateDatabase(db), [1]);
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
        join(migrations, "0002_fixture.sql"),
        "CREATE TABLE incomplete(id INTEGER); SELECT * FROM missing_table;",
      );
      await assert.rejects(migrateDatabase(db, migrations));
      assert.equal(
        db.prepare("SELECT name FROM sqlite_master WHERE name='incomplete'").all().length,
        0,
      );
      assert.equal(db.prepare("SELECT version FROM schema_migrations").all().length, 1);
    } finally {
      db.close();
    }
  }));
test("DuckDB validates one immutable snapshot, including physical aggregate inputs", () =>
  temporary(async (dir) => {
    const catalog = await loadSemanticPackage("demo");
    const snapshot = join(dir, "v1");
    await mkdir(snapshot);
    await symlink("v1", join(dir, "current"));
    const instance = await DuckDBInstance.create(":memory:");
    try {
      const conn = await instance.connect();
      try {
        for (const ds of catalog.datasets.values()) {
          const projections = [...referencedColumns(catalog, ds)].map((c) => `NULL AS "${c}"`);
          await conn.run(`COPY (SELECT ${projections.join(", ")}) TO $1 (FORMAT PARQUET)`, [
            join(snapshot, ds.parquet),
          ]);
        }
        await verifyParquet(catalog, dir);
        const file = join(snapshot, catalog.datasets.get("headcount_plan")!.parquet);
        await rm(file);
        await conn.run("COPY (SELECT 1 AS unrelated) TO $1 (FORMAT PARQUET)", [file]);
        await assert.rejects(verifyParquet(catalog, dir), /planned_headcount/);
      } finally {
        conn.closeSync();
      }
    } finally {
      instance.closeSync();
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
