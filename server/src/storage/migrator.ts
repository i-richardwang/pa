import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SqliteDatabase } from "./sqlite.ts";
export async function migrateDatabase(
  db: SqliteDatabase,
  directory = fileURLToPath(new URL("./migrations/", import.meta.url)),
) {
  const names = (await readdir(directory)).filter((n) => n.endsWith(".sql")).sort();
  if (!names.length) throw new Error("Empty migration directory");
  const migrations = await Promise.all(
    names.map(async (name, i) => {
      if (!/^\d{4}_[a-z][a-z0-9_]*\.sql$/.test(name) || Number(name.slice(0, 4)) !== i + 1)
        throw new Error(`Invalid migration sequence: ${name}`);
      return { version: i + 1, name, sql: await readFile(join(directory, name), "utf8") };
    }),
  );
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at TEXT NOT NULL)",
    );
    const applied = db
      .prepare("SELECT version,name FROM schema_migrations ORDER BY version")
      .all() as { version: number; name: string }[];
    for (const [i, row] of applied.entries())
      if (row.version !== i + 1 || migrations[i]?.name !== row.name)
        throw new Error(`Unrecognized migration history at ${row.version}`);
    const pending = migrations.slice(applied.length);
    for (const m of pending) {
      db.exec(m.sql);
      db.prepare("INSERT INTO schema_migrations(version,name,applied_at) VALUES(?,?,?)").run(
        m.version,
        m.name,
        new Date().toISOString(),
      );
    }
    db.exec("COMMIT");
    return pending.map((m) => m.version);
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
