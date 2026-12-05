import {
  authorization,
  createUserInputDto,
  type adminUserDto,
  type SemanticCatalog,
} from "@pa/semantic";
import { z } from "zod";
import { type Auth, userAuthorization } from "./auth.ts";
import { adminOnly } from "./contracts.ts";
import { ConflictError, NotFoundError, ValidationError } from "../engine/errors.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import type { Principal } from "../engine/access_control.ts";

export function createUserService(db: SqliteDatabase, catalog: SemanticCatalog, auth?: Auth) {
  function accounts() {
    if (!auth) throw new ValidationError("Accounts require authenticated mode");
    return auth;
  }
  async function findUser(id: string) {
    const u = await (await accounts().$context).internalAdapter.findUserById(id);
    if (!u) throw new NotFoundError("User unavailable");
    return u;
  }
  function checkedGrant(input: unknown) {
    const a = authorization.parse(input);
    if (
      a.sensitiveScopes.some(
        (id) =>
          !catalog.policies.sensitive_domains.some(
            (s) => s.id === id && (!s.allowed_roles || s.allowed_roles.includes(a.role)),
          ),
      )
    )
      throw new ValidationError("Unknown sensitive scope");
    return a;
  }
  function grant(id: string, a: z.infer<typeof authorization>) {
    db.prepare(
      "INSERT INTO user_authorization(user_id,role,org_scope_json,sensitive_scopes_json) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET role=excluded.role,org_scope_json=excluded.org_scope_json,sensitive_scopes_json=excluded.sensitive_scopes_json,updated_at=CURRENT_TIMESTAMP",
    ).run(id, a.role, JSON.stringify(a.orgScope), JSON.stringify(a.sensitiveScopes));
    return a;
  }
  return {
    async list(p: Principal, input: unknown = {}) {
      adminOnly(p);
      const filter = z
        .object({
          search: z.string().default(""),
          role: authorization.shape.role.optional(),
          sort: z.enum(["created_at", "name", "email", "role"]).default("created_at"),
          order: z.enum(["asc", "desc"]).default("desc"),
          page: z.coerce.number().int().min(1).max(100000).default(1),
          page_size: z.coerce.number().int().min(1).max(200).optional(),
          limit: z.coerce.number().int().min(1).max(200).optional(),
        })
        .parse(input);
      const size = filter.page_size ?? filter.limit ?? 50;
      const ctx = await accounts().$context;
      const users: (z.infer<typeof adminUserDto> & { created_at: number })[] = [];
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
          const a = userAuthorization(db, u, catalog);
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
    async create(p: Principal, input: unknown) {
      adminOnly(p);
      const u = createUserInputDto.parse(input);
      const a = checkedGrant({
        role: u.role ?? "viewer",
        orgScope: u.orgScope ?? { kind: "scoped" },
        sensitiveScopes: u.sensitiveScopes ?? [],
      });
      const api = accounts(),
        ctx = await api.$context;
      if (await ctx.internalAdapter.findUserByEmail(u.email))
        throw new ConflictError("Email already registered");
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
        await ctx.password.hash(createUserInputDto.shape.password.parse(password)),
      );
      await ctx.internalAdapter.deleteUserSessions(id);
      return { ok: true };
    },
    async setBanned(p: Principal, id: string, banned: boolean, reason?: string) {
      adminOnly(p);
      if (banned && id === p.userId) throw new ValidationError("Cannot ban your own account");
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
