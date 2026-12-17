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

/** Runs `fn` inside one immediate write transaction, rolling back when it throws. */
export function transaction<T>(db: SqliteDatabase, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
