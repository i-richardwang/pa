// Bun 1.3 尚无 node:sqlite，因此本机脚本走 bun:sqlite，Node 服务走 node:sqlite。
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type SqliteDatabase = {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...params: (string | number | null)[]): {
      changes: number | bigint;
      lastInsertRowid?: number | bigint;
    };
    all(...params: (string | number | null)[]): unknown[];
    get(...params: unknown[]): unknown;
  };
  close(): void;
};

export async function openSqlite(
  path: string,
  opts?: { readonly?: boolean },
): Promise<SqliteDatabase> {
  if (!opts?.readonly) mkdirSync(dirname(path), { recursive: true });
  if ("Bun" in globalThis) {
    const { Database } = await import("bun:sqlite");
    const db = opts?.readonly ? new Database(path, { readonly: true }) : new Database(path);
    db.exec("PRAGMA foreign_keys = ON");
    return db as unknown as SqliteDatabase;
  }
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path, {
    readOnly: opts?.readonly ?? false,
  });
  db.exec("PRAGMA foreign_keys = ON");
  return db as unknown as SqliteDatabase;
}
