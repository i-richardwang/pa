import { z } from "zod";
import { type ActionAudit, type ActionEnvelope, unaudited } from "../platform/audit.ts";
import { ConflictError, NotFoundError, ValidationError } from "../platform/errors.ts";
import {
  type GovernanceDirectory,
  grantableBy,
  validateOrgSelection,
} from "../platform/governance.ts";
import type { Principal } from "../platform/principal.ts";
import {
  type AdminUser,
  AdminUsersListQuerySchema,
  type AdminUsersPage,
  type AuthorizationGrant,
  AuthorizationGrantSchema,
  CreateUserInputSchema,
} from "../protocol/accounts.ts";
import { type SqliteDatabase, transaction } from "../storage/sqlite.ts";
import { type Accounts, effectiveGrant, grantsFor } from "./auth.ts";
import { adminOnly } from "./contracts.ts";

/** Capabilities handed out beside sessions and keys, which end with them. */
export interface UserTickets {
  revokeUser(userId: string): void;
}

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
  async function checkedGrant(input: unknown) {
    const a = AuthorizationGrantSchema.parse(input);
    const snapshot = await governance.governanceSnapshot();
    const domains = snapshot.sensitiveDomains;
    if (a.role !== "admin") {
      if (a.allowDrilldown && a.role === "viewer")
        throw new ValidationError("只有分析师和管理员可获实名明细权限");
      if (
        a.sensitiveScopes.some((id) => !domains.some((s) => s.id === id && grantableBy(s, a.role)))
      )
        throw new ValidationError(
          "敏感数据范围无效或当前角色不可授予，请检查 sensitiveScopes 与角色设置",
        );
    }
    const normalized: AuthorizationGrant =
      a.role === "admin" ? { ...a, sensitiveScopes: [], allowDrilldown: true } : a;
    if (
      normalized.orgScope.kind === "scoped" &&
      (normalized.orgScope.organizations?.length || normalized.orgScope.department_ids?.length)
    ) {
      const targetSensitivities =
        normalized.role === "admin" ? undefined : new Set(normalized.sensitiveScopes);
      validateOrgSelection(normalized.orgScope, snapshot.orgDirectory(targetSensitivities));
    }
    return normalized;
  }
  function grant(id: string, a: AuthorizationGrant) {
    db.prepare(
      "INSERT INTO user_authorization(user_id,role,org_scope_json,sensitive_scopes_json,allow_drilldown) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET role=excluded.role,org_scope_json=excluded.org_scope_json,sensitive_scopes_json=excluded.sensitive_scopes_json,allow_drilldown=excluded.allow_drilldown,updated_at=CURRENT_TIMESTAMP",
    ).run(
      id,
      a.role,
      JSON.stringify(a.orgScope),
      JSON.stringify(a.sensitiveScopes),
      Number(a.allowDrilldown),
    );
    return effectiveGrant({ id }, governance, grantsFor(db, [id]).get(id));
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
        const grants = grantsFor(
          db,
          batch.map((u) => u.id),
        );
        for (const u of batch) {
          if (
            ![u.name, u.email, u.id].some((v) =>
              v.toLowerCase().includes(filter.search.toLowerCase()),
            )
          )
            continue;
          const a = effectiveGrant(u, governance, grants.get(u.id));
          if (!filter.role || a.role === filter.role)
            users.push({
              id: u.id,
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
      return {
        users: users.slice(start, start + size).map(({ created_at: _, ...u }) => u),
        page: filter.page,
        page_size: size,
        total: users.length,
      };
    },
    async create(p: Principal, input: unknown, envelope: ActionEnvelope = {}): Promise<AdminUser> {
      return audit.audited(p, envelope, { action: "user_create" }, async () => {
        adminOnly(p);
        const u = CreateUserInputSchema.parse(input);
        const a = await checkedGrant({
          role: u.role ?? "viewer",
          orgScope: u.orgScope ?? { kind: "scoped" },
          allowDrilldown: u.allowDrilldown,
          sensitiveScopes: u.sensitiveScopes ?? [],
        });
        const api = accounts(),
          ctx = await api.$context;
        if (await ctx.internalAdapter.findUserByEmail(u.email))
          throw new ConflictError("该邮箱已被注册，请改用其他邮箱");
        const { user } = await api.api.createUser({
          body: { name: u.name, email: u.email, password: u.password, role: "user" },
        });
        try {
          const { id, email, name } = user;
          return {
            value: { id, email, name, banned: false, ...grant(id, a) },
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
    ) {
      const entry = { action: "user_auth_update", target_id: id };
      return audit.audited(p, envelope, entry, async () => {
        adminOnly(p);
        await findUser(id);
        const grantData = await checkedGrant(input);
        if (id === p.userId && grantData.role !== "admin")
          throw new ValidationError("不能降低自己的管理员权限");
        return { value: grant(id, grantData) };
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
