import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type SqliteDatabase = Database;

export function openSqlite(path: string, options: { readonly?: boolean } = {}): Database {
  if (!options.readonly && path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, options.readonly ? { readonly: true } : { create: true });
  return configureSqlite(db, options.readonly);
}

export function configureSqlite(db: Database, readonly = false): Database {
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON");
    if (!readonly) db.exec("PRAGMA journal_mode=WAL");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

const AsyncFunction = (async () => {}).constructor;

// F checks the actual callback even in a void context. T preserves contextual return types.
export type SyncWrite<F extends () => unknown, T> = (() => T) &
  (Extract<ReturnType<F>, PromiseLike<unknown>> extends never ? F : never);

export function transaction<F extends () => unknown, T = ReturnType<F>>(
  db: SqliteDatabase,
  fn: SyncWrite<F, T>,
): T {
  if (fn instanceof AsyncFunction) {
    throw new TypeError("SQLite transactions require a synchronous callback");
  }
  return db
    .transaction(() => {
      const result = fn();
      // A callback typed as returning void can hide a promise. Throw before bun:sqlite commits.
      if (typeof (result as { then?: unknown } | null)?.then === "function") {
        if (result instanceof Promise) void result.catch(() => {});
        throw new TypeError("SQLite transactions require a synchronous callback");
      }
      return result;
    })
    .immediate();
}
