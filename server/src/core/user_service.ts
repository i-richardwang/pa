import { z } from "zod";
import { type ActionAudit, type ActionEnvelope, unaudited } from "../platform/audit.ts";
import { ConflictError, NotFoundError, ValidationError } from "../platform/errors.ts";
import { type GovernanceDirectory, validateOrgSelection } from "../platform/governance.ts";
import type { Principal } from "../platform/principal.ts";
import {
  type AdminUser,
  AdminUsersListQuerySchema,
  type AdminUsersPage,
  type AuthorizationGrant,
  AuthorizationGrantSchema,
  CreateUserInputSchema,
  UpdateUserAuthorizationInputSchema,
  type UserAuthorizationResult,
} from "../protocol/accounts.ts";
import { findPacksByIds, packsForUsers } from "../storage/access_packs.ts";
import { type SqliteDatabase, transaction } from "../storage/sqlite.ts";
import { type Accounts, effectiveGrant, grantsFor } from "./auth.ts";
import { adminOnly } from "./contracts.ts";

/** Capabilities handed out beside sessions and keys, which end with them. */
export interface UserTickets {
  revokeUser(userId: string): void;
}

const USER_AUTH_CONFLICT = "成员权限已被其他人修改，请刷新后重试";

export function createUserService(
  db: SqliteDatabase,
  governance: GovernanceDirectory,
  accountStore?: Accounts,
  audit: ActionAudit = unaudited,
  tickets?: UserTickets,
) {
  function accounts() {
    if (!accountStore) throw new ValidationError("当前未启用账号认证模式，无法管理用户账号");
    return accountStore.auth;
  }
  async function findUser(id: string) {
    const u = await (await accounts().$context).internalAdapter.findUserById(id);
    if (!u) throw new NotFoundError("用户不存在，请刷新列表后重试");
    return u;
  }
  function assertPacksExist(packIds: readonly string[]): void {
    if (!packIds.length) return;
    const existing = new Set(findPacksByIds(db, packIds).map((p) => p.id));
    const missing = packIds.filter((id) => !existing.has(id));
    if (missing.length) throw new ValidationError(`未知数据权限包：${missing.join("、")}`);
  }
  async function validateGrantOrgScope(
    orgScope: AuthorizationGrant["orgScope"],
    previous?: AuthorizationGrant["orgScope"],
  ): Promise<void> {
    if (orgScope.kind === "all") return;
    // Historical ranges can be retained or removed, but never newly granted.
    const held = previous?.kind === "scoped" ? previous : undefined;
    const organizations = orgScope.organizations?.filter(
      (name) => !held?.organizations?.includes(name),
    );
    const department_ids = orgScope.department_ids?.filter(
      (id) => !held?.department_ids?.includes(id),
    );
    if (!organizations?.length && !department_ids?.length) return;
    const snapshot = await governance.governanceSnapshot();
    validateOrgSelection(
      { kind: "scoped", organizations, department_ids },
      snapshot.adminOrgDirectory(),
    );
  }
  function replaceUserPacks(id: string, packIds: readonly string[]): void {
    db.prepare("DELETE FROM user_access_pack WHERE user_id = ?").run(id);
    const insert = db.prepare("INSERT INTO user_access_pack(user_id, pack_id) VALUES(?, ?)");
    for (const packId of packIds) insert.run(id, packId);
  }
  function createInitialGrant(id: string, a: AuthorizationGrant): UserAuthorizationResult {
    return transaction(db, () => {
      assertPacksExist(a.packIds);
      db.prepare(
        "INSERT INTO user_authorization(user_id, role, org_scope_json, revision) VALUES(?, ?, ?, 1)",
      ).run(id, a.role, JSON.stringify(a.orgScope));
      replaceUserPacks(id, a.packIds);
      const row = grantsFor(db, [id]).get(id)!;
      return { ...effectiveGrant({ id }, row, a.packIds), revision: Number(row.revision) };
    });
  }
  function updateExistingGrant(
    id: string,
    a: AuthorizationGrant,
    expectedRevision: number,
  ): UserAuthorizationResult {
    return transaction(db, () => {
      if (expectedRevision === 0) {
        const existing = db
          .prepare("SELECT revision FROM user_authorization WHERE user_id = ?")
          .get(id);
        if (existing) throw new ConflictError(USER_AUTH_CONFLICT);
        db.prepare(
          "INSERT INTO user_authorization(user_id, role, org_scope_json, revision) VALUES(?, ?, ?, 1)",
        ).run(id, a.role, JSON.stringify(a.orgScope));
      } else {
        const updated = db
          .prepare(
            "UPDATE user_authorization SET role = ?, org_scope_json = ?, revision = revision + 1, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND revision = ? RETURNING revision",
          )
          .get(a.role, JSON.stringify(a.orgScope), id, expectedRevision);
        if (!updated) throw new ConflictError(USER_AUTH_CONFLICT);
      }
      assertPacksExist(a.packIds);
      replaceUserPacks(id, a.packIds);
      const row = grantsFor(db, [id]).get(id)!;
      return { ...effectiveGrant({ id }, row, a.packIds), revision: Number(row.revision) };
    });
  }
  async function revoke(id: string) {
    const ctx = await accounts().$context;
    const authDb = accountStore!.db;
    transaction(authDb, () => {
      authDb.prepare("DELETE FROM oauthAccessToken WHERE userId=?").run(id);
      authDb.prepare("DELETE FROM oauthRefreshToken WHERE userId=?").run(id);
      authDb.prepare("DELETE FROM apikey WHERE referenceId=?").run(id);
    });
    await ctx.internalAdapter.deleteUserSessions(id);
    // Last, once nothing is left to ask for another one with.
    tickets?.revokeUser(id);
  }
  return {
    async list(p: Principal, input: unknown = {}): Promise<AdminUsersPage> {
      adminOnly(p);
      const filter = AdminUsersListQuerySchema.parse(input ?? {});
      const size = filter.page_size ?? filter.limit ?? 50;
      const ctx = await accounts().$context;
      const users: (AdminUser & { created_at: number })[] = [];
      for (let offset = 0; ; offset += 200) {
        const batch = await ctx.internalAdapter.listUsers(200, offset, {
          field: "id",
          direction: "asc",
        });
        const ids = batch.map((u) => u.id);
        const grants = grantsFor(db, ids);
        const userPacks = packsForUsers(db, ids);
        for (const u of batch) {
          if (
            ![u.name, u.email, u.id].some((v) =>
              v.toLowerCase().includes(filter.search.toLowerCase()),
            )
          )
            continue;
          const row = grants.get(u.id);
          const a = effectiveGrant(
            u,
            row,
            (userPacks.get(u.id) ?? []).map((pack) => pack.id),
          );
          if (!filter.role || a.role === filter.role)
            users.push({
              id: u.id,
              revision: row ? Number(row.revision) : 0,
              name: u.name,
              email: u.email,
              banned: !!Reflect.get(u, "banned"),
              created_at: u.createdAt.getTime(),
              ...a,
            });
        }
        if (batch.length < 200) break;
      }
      const field = filter.sort;
      users.sort(
        (a, b) =>
          (field === "created_at"
            ? a.created_at - b.created_at
            : field === "banned"
              ? Number(a.banned) - Number(b.banned)
              : a[field].localeCompare(b[field])) * (filter.order === "asc" ? 1 : -1) ||
          a.id.localeCompare(b.id),
      );
      const start = (filter.page - 1) * size;
      const page = users.slice(start, start + size).map(({ created_at: _, ...u }) => u);
      const ids = page.flatMap(({ orgScope }) =>
        orgScope.kind === "scoped" ? (orgScope.department_ids ?? []) : [],
      );
      return {
        users: page,
        ...(ids.length && {
          departmentLabels: (await governance.governanceSnapshot()).adminDepartmentLabels(ids),
        }),
        page: filter.page,
        page_size: size,
        total: users.length,
      };
    },
    async create(p: Principal, input: unknown, envelope: ActionEnvelope = {}): Promise<AdminUser> {
      return audit.audited(p, envelope, { action: "user_create" }, async () => {
        adminOnly(p);
        const u = CreateUserInputSchema.parse(input);
        const parsedGrant = AuthorizationGrantSchema.parse({
          role: u.role ?? "user",
          orgScope: u.orgScope ?? { kind: "scoped" },
          packIds: u.packIds ?? [],
        });
        const packIds = [...new Set(parsedGrant.packIds)].sort();
        assertPacksExist(packIds);
        await validateGrantOrgScope(parsedGrant.orgScope);
        const api = accounts(),
          ctx = await api.$context;
        if (await ctx.internalAdapter.findUserByEmail(u.email))
          throw new ConflictError("该邮箱已被注册，请改用其他邮箱");
        const { user } = await api.api.createUser({
          body: { name: u.name, email: u.email, password: u.password, role: "user" },
        });
        try {
          const { id, email, name } = user;
          const granted = createInitialGrant(id, {
            role: parsedGrant.role,
            orgScope: parsedGrant.orgScope,
            packIds,
          });
          return {
            value: { id, email, name, banned: false, ...granted },
            audit: { target_id: id },
          };
        } catch (e) {
          await ctx.internalAdapter.deleteUser(user.id);
          throw e;
        }
      });
    },
    async updateAuthorization(
      p: Principal,
      id: string,
      input: unknown,
      envelope: ActionEnvelope = {},
    ): Promise<UserAuthorizationResult> {
      const entry = { action: "user_auth_update", target_id: id };
      return audit.audited(p, envelope, entry, async () => {
        adminOnly(p);
        await findUser(id);
        const parsed = UpdateUserAuthorizationInputSchema.parse(input);
        if (id === p.userId && parsed.role !== "admin")
          throw new ValidationError("不能降低自己的管理员权限");
        const current = grantsFor(db, [id]).get(id);
        if (Number(current?.revision ?? 0) !== parsed.revision)
          throw new ConflictError(USER_AUTH_CONFLICT);
        await validateGrantOrgScope(parsed.orgScope, effectiveGrant({ id }, current).orgScope);
        const packIds = [...new Set(parsed.packIds)].sort();
        return {
          value: updateExistingGrant(
            id,
            { role: parsed.role, orgScope: parsed.orgScope, packIds },
            parsed.revision,
          ),
        };
      });
    },
    async resetPassword(
      p: Principal,
      id: string,
      password: unknown,
      envelope: ActionEnvelope = {},
    ) {
      const entry = { action: "user_password_reset", target_id: id };
      return audit.audited(p, envelope, entry, async () => {
        adminOnly(p);
        await findUser(id);
        const ctx = await accounts().$context;
        await ctx.internalAdapter.updatePassword(
          id,
          await ctx.password.hash(CreateUserInputSchema.shape.password.parse(password)),
        );
        await revoke(id);
        return { value: { ok: true } };
      });
    },
    async setBanned(
      p: Principal,
      id: string,
      banned: boolean,
      reason?: string,
      envelope: ActionEnvelope = {},
    ) {
      const entry = { action: banned ? "user_ban" : "user_unban", target_id: id };
      return audit.audited(p, envelope, entry, async () => {
        adminOnly(p);
        if (banned && id === p.userId) throw new ValidationError("不能停用当前登录账号");
        await findUser(id);
        const ctx = await accounts().$context;
        await ctx.internalAdapter.updateUser(id, {
          banned: z.boolean().parse(banned),
          banReason: banned ? (reason ?? null) : null,
          banExpires: null,
        });
        if (banned) await revoke(id);
        return { value: { banned } };
      });
    },
  };
}
