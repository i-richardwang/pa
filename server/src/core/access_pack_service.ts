import { randomUUID } from "node:crypto";
import { validateAccessPackSources } from "../platform/access.ts";
import { type ActionAudit, type ActionEnvelope, unaudited } from "../platform/audit.ts";
import { ConflictError, NotFoundError } from "../platform/errors.ts";
import type { GovernanceDirectory } from "../platform/governance.ts";
import type { Principal } from "../platform/principal.ts";
import {
  type AccessPack,
  AccessPackDeleteInputSchema,
  AccessPackInputSchema,
  AccessPackUpdateInputSchema,
} from "../protocol/accounts.ts";
import type { AuditRequest } from "../protocol/audit.ts";
import {
  deleteAccessPack,
  findAccessPack,
  findPacksByIds,
  insertAccessPack,
  listAccessPacks,
  packsForUsers,
  updateAccessPack,
  upsertAccessPack,
  usersWithAccessPack,
} from "../storage/access_packs.ts";
import { type SqliteDatabase, transaction } from "../storage/sqlite.ts";
import { adminOnly } from "./contracts.ts";

export {
  findPacksByIds,
  listAccessPacks,
  packsForUsers,
  upsertAccessPack,
  validateAccessPackSources,
};

const PACK_CONFLICT = "数据权限包已被其他人修改，请刷新后重试";

function packAuditRequest(pack: AccessPack): AuditRequest {
  return {
    kind: "access_pack",
    pack_name: pack.name,
    revision: pack.revision,
    source_count: Object.keys(pack.sources).length,
  };
}

export function createAccessPackService(
  db: SqliteDatabase,
  governance: GovernanceDirectory,
  audit: ActionAudit = unaudited,
) {
  function requirePack(id: string): AccessPack {
    const found = findAccessPack(db, id);
    if (!found) throw new NotFoundError("数据权限包不存在，请刷新列表后重试");
    return found;
  }

  return {
    list(p: Principal): AccessPack[] {
      adminOnly(p);
      return listAccessPacks(db);
    },

    get(p: Principal, id: string): AccessPack {
      adminOnly(p);
      return requirePack(id);
    },

    async create(
      p: Principal,
      rawInput: unknown,
      envelope: ActionEnvelope = {},
    ): Promise<AccessPack> {
      return audit.audited(p, envelope, { action: "access_pack_create" }, async () => {
        adminOnly(p);
        const input = AccessPackInputSchema.parse(rawInput);
        const snapshot = await governance.governanceSnapshot();
        const sources = validateAccessPackSources(input.sources, snapshot.catalogSources);
        const pack = transaction(db, () => {
          const dup = db.prepare("SELECT id FROM access_pack WHERE name = ?").get(input.name);
          if (dup) throw new ConflictError("数据权限包名称已存在，请改用其他名称");
          return insertAccessPack(db, randomUUID(), {
            name: input.name,
            ...(input.description !== undefined && { description: input.description }),
            sources,
          });
        });
        return { value: pack, audit: { target_id: pack.id, request: packAuditRequest(pack) } };
      });
    },

    async update(
      p: Principal,
      id: string,
      rawInput: unknown,
      envelope: ActionEnvelope = {},
    ): Promise<AccessPack> {
      return audit.audited(
        p,
        envelope,
        { action: "access_pack_update", target_id: id },
        async () => {
          adminOnly(p);
          const patch = AccessPackUpdateInputSchema.parse(rawInput);
          const sources =
            patch.sources !== undefined
              ? validateAccessPackSources(
                  patch.sources,
                  (await governance.governanceSnapshot()).catalogSources,
                )
              : undefined;
          const updated = transaction(db, () => {
            const existing = requirePack(id);
            if (existing.revision !== patch.revision) throw new ConflictError(PACK_CONFLICT);
            const name = patch.name ?? existing.name;
            const dup = db
              .prepare("SELECT id FROM access_pack WHERE name = ? AND id <> ?")
              .get(name, id);
            if (dup) throw new ConflictError("数据权限包名称已存在，请改用其他名称");
            const description =
              patch.description !== undefined
                ? patch.description.trim() || undefined
                : existing.description;
            const saved = updateAccessPack(db, id, patch.revision, {
              name,
              ...(description !== undefined && { description }),
              sources: sources ?? existing.sources,
            });
            if (!saved) throw new ConflictError(PACK_CONFLICT);
            return saved;
          });
          return { value: updated, audit: { request: packAuditRequest(updated) } };
        },
      );
    },

    async delete(
      p: Principal,
      id: string,
      rawInput: unknown,
      envelope: ActionEnvelope = {},
    ): Promise<{ ok: true }> {
      return audit.audited(
        p,
        envelope,
        { action: "access_pack_delete", target_id: id },
        async () => {
          adminOnly(p);
          const { revision } = AccessPackDeleteInputSchema.parse(rawInput);
          const removed = transaction(db, () => {
            const existing = requirePack(id);
            if (existing.revision !== revision) throw new ConflictError(PACK_CONFLICT);
            const affectedUsers = usersWithAccessPack(db, id);
            if (!deleteAccessPack(db, id, revision)) throw new ConflictError(PACK_CONFLICT);
            if (affectedUsers.length > 0) {
              db.prepare(
                `UPDATE user_authorization
                 SET revision = revision + 1, updated_at = CURRENT_TIMESTAMP
                 WHERE user_id IN (SELECT value FROM json_each(?))`,
              ).run(JSON.stringify(affectedUsers));
            }
            return existing;
          });
          return { value: { ok: true }, audit: { request: packAuditRequest(removed) } };
        },
      );
    },
  };
}
