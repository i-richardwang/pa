import {
  AdminUsersListQuerySchema,
  AuthorizationGrantSchema,
  CreateUserInputSchema,
  type AdminUser,
  type AdminUsersPage,
  type AuthorizationGrant,
} from "@pa/kernel/protocol";
import { z } from "zod";
import { type Auth, userAuthorization } from "./auth.ts";
import { adminOnly } from "./contracts.ts";
import { ConflictError, NotFoundError, ValidationError } from "../platform/errors.ts";
import { grantableBy, type GovernanceDirectory } from "../platform/governance.ts";
import type { Principal } from "../platform/principal.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";

export function createUserService(
  db: SqliteDatabase,
  governance: GovernanceDirectory,
  auth?: Auth,
) {
  function accounts() {
    if (!auth) throw new ValidationError("当前未启用账号认证模式，无法管理用户账号");
    return auth;
  }
  async function findUser(id: string) {
    const u = await (await accounts().$context).internalAdapter.findUserById(id);
    if (!u) throw new NotFoundError("用户不存在，请刷新列表后重试");
    return u;
  }
  function checkedGrant(input: unknown) {
    const a = AuthorizationGrantSchema.parse(input);
    const domains = governance.sensitiveDomains();
    if (a.sensitiveScopes.some((id) => !domains.some((s) => s.id === id && grantableBy(s, a.role))))
      throw new ValidationError(
        "敏感数据范围无效或当前角色不可授予，请检查 sensitiveScopes 与角色设置",
      );
    return a;
  }
  function grant(id: string, a: AuthorizationGrant) {
    db.prepare(
      "INSERT INTO user_authorization(user_id,role,org_scope_json,sensitive_scopes_json) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET role=excluded.role,org_scope_json=excluded.org_scope_json,sensitive_scopes_json=excluded.sensitive_scopes_json,updated_at=CURRENT_TIMESTAMP",
    ).run(id, a.role, JSON.stringify(a.orgScope), JSON.stringify(a.sensitiveScopes));
    return a;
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
        for (const u of batch) {
          if (
            ![u.name, u.email, u.id].some((v) =>
              v.toLowerCase().includes(filter.search.toLowerCase()),
            )
          )
            continue;
          const a = userAuthorization(db, u, governance);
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
    async create(p: Principal, input: unknown): Promise<AdminUser> {
      adminOnly(p);
      const u = CreateUserInputSchema.parse(input);
      const a = checkedGrant({
        role: u.role ?? "viewer",
        orgScope: u.orgScope ?? { kind: "scoped" },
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
        return {
          id: user.id,
          email: user.email,
          name: user.name,
          banned: false,
          ...grant(user.id, a),
        };
      } catch (e) {
        await ctx.internalAdapter.deleteUser(user.id);
        throw e;
      }
    },
    async updateAuthorization(p: Principal, id: string, input: unknown) {
      adminOnly(p);
      await findUser(id);
      const grantData = checkedGrant(input);
      if (id === p.userId && grantData.role !== "admin")
        throw new ValidationError("不能降低自己的管理员权限");
      return grant(id, grantData);
    },
    async resetPassword(p: Principal, id: string, password: unknown) {
      adminOnly(p);
      await findUser(id);
      const ctx = await accounts().$context;
      await ctx.internalAdapter.updatePassword(
        id,
        await ctx.password.hash(CreateUserInputSchema.shape.password.parse(password)),
      );
      await ctx.internalAdapter.deleteUserSessions(id);
      return { ok: true };
    },
    async setBanned(p: Principal, id: string, banned: boolean, reason?: string) {
      adminOnly(p);
      if (banned && id === p.userId) throw new ValidationError("不能停用当前登录账号");
      await findUser(id);
      const ctx = await accounts().$context;
      await ctx.internalAdapter.updateUser(id, {
        banned: z.boolean().parse(banned),
        banReason: banned ? (reason ?? null) : null,
        banExpires: null,
      });
      if (banned) await ctx.internalAdapter.deleteUserSessions(id);
      return { banned };
    },
  };
}
