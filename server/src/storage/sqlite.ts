import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
type Value = string | number | bigint | null | Uint8Array;
export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): {
    all(...params: Value[]): unknown[];
    get(...params: Value[]): unknown;
    run(...params: Value[]): unknown;
  };
  close(): void;
}
export async function openSqlite(
  path: string,
  options: { readonly?: boolean } = {},
): Promise<SqliteDatabase> {
  if (!options.readonly && path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db: SqliteDatabase =
    "Bun" in globalThis
      ? new (await import("bun:sqlite")).Database(
          path,
          options.readonly ? { readonly: true } : { create: true },
        )
      : new (await import("node:sqlite")).DatabaseSync(path, {
          readOnly: options.readonly ?? false,
        });
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON");
    if (!options.readonly) db.exec("PRAGMA journal_mode=WAL");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

const depths = new WeakMap<SqliteDatabase, number>();
/** Nested synchronous writes use savepoints within the outer immediate transaction. */
export function transaction<T>(db: SqliteDatabase, fn: () => T): T {
  const depth = depths.get(db) ?? 0;
  const name = `pa_${depth}`;
  db.exec(depth ? `SAVEPOINT ${name}` : "BEGIN IMMEDIATE");
  depths.set(db, depth + 1);
  try {
    const result = fn();
    db.exec(depth ? `RELEASE SAVEPOINT ${name}` : "COMMIT");
    return result;
  } catch (e) {
    try {
      db.exec(depth ? `ROLLBACK TO SAVEPOINT ${name}; RELEASE SAVEPOINT ${name}` : "ROLLBACK");
    } catch {
      /* SQLite may already have rolled back the transaction. */
    }
    throw e;
  } finally {
    depths.set(db, depth);
  }
}
