import {
  type AccessPack,
  type AccessPackInput,
  AccessPackSourcesSchema,
} from "../protocol/accounts.ts";
import { type SqliteDatabase, transaction } from "./sqlite.ts";

interface AccessPackRow {
  id: string;
  revision: number;
  name: string;
  description: string | null;
  sources_json: string;
  user_count?: number;
  created_at: string;
  updated_at: string;
}

interface UserPackRow extends AccessPackRow {
  user_id: string;
}

function toAccessPack(row: AccessPackRow): AccessPack {
  return {
    id: row.id,
    revision: Number(row.revision),
    name: row.name,
    ...(row.description ? { description: row.description } : {}),
    sources: AccessPackSourcesSchema.parse(JSON.parse(row.sources_json)),
    user_count: Number(row.user_count ?? 0),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listAccessPacks(db: SqliteDatabase): AccessPack[] {
  const rows = db
    .prepare(
      `SELECT p.*, count(u.user_id) AS user_count
       FROM access_pack p
       LEFT JOIN user_access_pack u ON u.pack_id = p.id
       GROUP BY p.id
       ORDER BY p.name ASC, p.id ASC`,
    )
    .all() as AccessPackRow[];
  return rows.map(toAccessPack);
}

export function findAccessPack(db: SqliteDatabase, id: string): AccessPack | undefined {
  const row = db
    .prepare(
      `SELECT p.*, count(u.user_id) AS user_count
       FROM access_pack p
       LEFT JOIN user_access_pack u ON u.pack_id = p.id
       WHERE p.id = ?
       GROUP BY p.id`,
    )
    .get(id) as AccessPackRow | undefined | null;
  return row ? toAccessPack(row) : undefined;
}

export function findPacksByIds(db: SqliteDatabase, ids: readonly string[]): AccessPack[] {
  if (!ids.length) return [];
  const rows = db
    .prepare(
      `SELECT p.*, (SELECT count(*) FROM user_access_pack u WHERE u.pack_id = p.id) AS user_count
       FROM access_pack p
       WHERE p.id IN (SELECT value FROM json_each(?))
       ORDER BY p.name ASC, p.id ASC`,
    )
    .all(JSON.stringify([...new Set(ids)])) as AccessPackRow[];
  return rows.map(toAccessPack);
}

export function findAccessPackNames(
  db: SqliteDatabase,
  ids: readonly string[],
): Map<string, string> {
  const map = new Map<string, string>();
  if (!ids.length) return map;
  const rows = db
    .prepare("SELECT id, name FROM access_pack WHERE id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify([...new Set(ids)])) as { id: string; name: string }[];
  for (const row of rows) map.set(row.id, row.name);
  return map;
}

export function usersWithAccessPack(db: SqliteDatabase, packId: string): string[] {
  const rows = db.prepare("SELECT user_id FROM user_access_pack WHERE pack_id = ?").all(packId) as {
    user_id: string;
  }[];
  return rows.map((row) => row.user_id);
}

export function packsForUsers(
  db: SqliteDatabase,
  userIds: readonly string[],
): Map<string, AccessPack[]> {
  const map = new Map<string, AccessPack[]>();
  if (!userIds.length) return map;
  const rows = db
    .prepare(
      `SELECT u.user_id, p.*, 0 AS user_count
       FROM user_access_pack u
       JOIN access_pack p ON p.id = u.pack_id
       WHERE u.user_id IN (SELECT value FROM json_each(?))
       ORDER BY p.name ASC, p.id ASC`,
    )
    .all(JSON.stringify([...new Set(userIds)])) as UserPackRow[];
  for (const row of rows) {
    const list = map.get(row.user_id);
    const pack = toAccessPack(row);
    if (list) list.push(pack);
    else map.set(row.user_id, [pack]);
  }
  return map;
}

function nextRevisionForNewPack(db: SqliteDatabase, id: string): number {
  const row = db
    .prepare("SELECT min_next_revision FROM access_pack_revision_floor WHERE pack_id = ?")
    .get(id) as { min_next_revision: number } | undefined | null;
  return row ? Number(row.min_next_revision) : 1;
}

export function insertAccessPack(
  db: SqliteDatabase,
  id: string,
  input: AccessPackInput,
): AccessPack {
  const description = input.description?.trim() ? input.description.trim() : null;
  return transaction(db, () => {
    const revision = nextRevisionForNewPack(db, id);
    db.prepare(
      `INSERT INTO access_pack(id, name, description, sources_json, revision)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(id, input.name, description, JSON.stringify(input.sources), revision);
    return findAccessPack(db, id)!;
  });
}

export function updateAccessPack(
  db: SqliteDatabase,
  id: string,
  expectedRevision: number,
  input: AccessPackInput,
): AccessPack | undefined {
  const description = input.description?.trim() ? input.description.trim() : null;
  const row = db
    .prepare(
      `UPDATE access_pack
       SET name = ?, description = ?, sources_json = ?, revision = revision + 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND revision = ?
       RETURNING id`,
    )
    .get(input.name, description, JSON.stringify(input.sources), id, expectedRevision);
  return row ? findAccessPack(db, id) : undefined;
}

export function deleteAccessPack(
  db: SqliteDatabase,
  id: string,
  expectedRevision: number,
): boolean {
  return transaction(db, () => {
    const row = db
      .prepare("DELETE FROM access_pack WHERE id = ? AND revision = ? RETURNING id")
      .get(id, expectedRevision);
    if (row == null) return false;
    db.prepare(
      `INSERT INTO access_pack_revision_floor(pack_id, min_next_revision)
       VALUES (?, ?)
       ON CONFLICT(pack_id) DO UPDATE SET
         min_next_revision = max(min_next_revision, excluded.min_next_revision)`,
    ).run(id, expectedRevision + 1);
    return true;
  });
}

export function upsertAccessPack(
  db: SqliteDatabase,
  id: string,
  input: AccessPackInput,
): AccessPack {
  const description = input.description?.trim() ? input.description.trim() : null;
  return transaction(db, () => {
    const revision = nextRevisionForNewPack(db, id);
    db.prepare(
      `INSERT INTO access_pack(id, name, description, sources_json, revision)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         sources_json = excluded.sources_json,
         revision = access_pack.revision + 1,
         updated_at = CURRENT_TIMESTAMP`,
    ).run(id, input.name, description, JSON.stringify(input.sources), revision);
    return findAccessPack(db, id)!;
  });
}
