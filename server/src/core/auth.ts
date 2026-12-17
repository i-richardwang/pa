import { join } from "node:path";
import { apiKey } from "@better-auth/api-key";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp, requireMcpAuth } from "@better-auth/mcp";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { fileURLToPath } from "node:url";
import { migrateDatabase } from "../storage/migrator.ts";
import { admin, jwt } from "better-auth/plugins";
import { z } from "zod";
import type { Config } from "../config.ts";
import { openSqlite, type SqliteDatabase } from "../storage/sqlite.ts";
import { PlatformError, UnauthorizedError } from "../platform/errors.ts";
import type { GovernanceDirectory } from "../platform/governance.ts";
import { authorizationSchema, type Principal } from "../platform/principal.ts";

const API_KEY_PREFIX = "pa_";
export const localAdmin: Principal = {
  userId: "local",
  email: "local@pa.local",
  name: "Local admin",
  role: "admin",
  orgScope: { kind: "all" },
  sensitiveScopes: ["restricted_metrics", "restricted_detail"],
};
type Options = Omit<BetterAuthOptions, "plugins"> & {
  plugins: (
    | ReturnType<typeof jwt>
    | ReturnType<typeof mcp>
    | ReturnType<typeof cimd>
    | ReturnType<typeof admin<Record<never, never>>>
    | ReturnType<typeof apiKey>
  )[];
};
function authOptions(config: Config, db: SqliteDatabase): Options {
  return {
    baseURL: config.baseUrl,
    secret: config.authSecret,
    database: db as BetterAuthOptions["database"],
    telemetry: { enabled: false },
    disabledPaths: ["/token"],
    trustedOrigins: config.allowedOrigins,
    advanced: { ipAddress: { ipAddressHeaders: ["x-pa-peer-ip"] } },
    emailAndPassword: { enabled: true, disableSignUp: true },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        resource: `${config.baseUrl}/mcp`,
        allowPublicClientPrelogin: true,
        loginPage: "/login",
        consentPage: "/consent",
        scopes: ["mcp", "offline_access", "openid", "profile", "email"],
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        refreshTokenReuseInterval: 0,
      }),
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
      admin(),
      apiKey({ defaultPrefix: API_KEY_PREFIX, rateLimit: { enabled: true } }),
    ],
  };
}
export type Auth = ReturnType<typeof betterAuth<ReturnType<typeof authOptions>>>;
export type Accounts = { auth: Auth; db: SqliteDatabase };
export async function openAuth(
  config: Config,
  logger?: BetterAuthOptions["logger"],
): Promise<Accounts> {
  if (!config.authSecret) throw new Error("PA_AUTH_SECRET required for accounts");
  const db = await openSqlite(join(config.serverDataDir, "auth.db"));
  try {
    const options: Options = { ...authOptions(config, db), logger };
    await migrateDatabase(
      db,
      fileURLToPath(new URL("../storage/auth_migrations/", import.meta.url)),
    );
    const auth = betterAuth(options);
    await auth.$context;
    return { auth, db };
  } catch (e) {
    db.close();
    throw e;
  }
}

const storedUser = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string().nullish(),
  banned: z.boolean().nullish(),
  banExpires: z.coerce.date().nullish(),
});
export function userAuthorization(
  db: SqliteDatabase,
  user: { id: string; role?: string | null },
  governance: GovernanceDirectory,
) {
  const row = db
    .prepare(
      "SELECT role,org_scope_json,sensitive_scopes_json FROM user_authorization WHERE user_id=?",
    )
    .get(user.id) as
    | { role: string; org_scope_json: string; sensitive_scopes_json: string }
    | undefined;
  if (!row)
    return user.role === "admin"
      ? {
          role: "admin" as const,
          orgScope: { kind: "all" as const },
          sensitiveScopes: governance.sensitiveDomains().map((s) => s.id),
        }
      : { role: "viewer" as const, orgScope: { kind: "scoped" as const }, sensitiveScopes: [] };
  return authorizationSchema.parse({
    role: row.role,
    orgScope: JSON.parse(row.org_scope_json),
    sensitiveScopes: JSON.parse(row.sensitive_scopes_json),
  });
}
export function resolvePrincipalFromUser(
  db: SqliteDatabase,
  input: unknown,
  governance: GovernanceDirectory,
): Principal {
  const parsed = storedUser.safeParse(input);
  if (!parsed.success) throw new UnauthorizedError();
  const u = parsed.data;
  if (u.banned && (!u.banExpires || u.banExpires.getTime() >= Date.now()))
    throw new UnauthorizedError();
  return { userId: u.id, name: u.name, email: u.email, ...userAuthorization(db, u, governance) };
}
export function createAuthentication(
  config: Config,
  db: SqliteDatabase,
  governance: GovernanceDirectory,
  auth?: Auth,
) {
  if (!auth && (!config.allowOpen || config.authSecret))
    throw new Error("Authentication unavailable");
  async function resolveId(id?: string) {
    if (!auth) return localAdmin;
    if (!id) throw new UnauthorizedError();
    const user = await (await auth.$context).internalAdapter.findUserById(id);
    return resolvePrincipalFromUser(db, user, governance);
  }
  async function resolveApiKey(headers: Headers) {
    if (!auth) return undefined;
    const key = headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!key?.startsWith(API_KEY_PREFIX)) return undefined;
    const v = await auth.api.verifyApiKey({ body: { key } });
    if (v.error?.code === "RATE_LIMITED")
      throw new PlatformError(429, "API 密钥请求过于频繁，请稍后重试");
    if (!v.valid || !v.key) throw new UnauthorizedError();
    return resolveId(v.key.referenceId);
  }
  return {
    async session(headers: Headers) {
      return resolveId(auth ? (await auth.api.getSession({ headers }))?.user.id : undefined);
    },
    async exportDownload(request: Request | Headers) {
      const headers = request instanceof Headers ? request : request.headers;
      const apiKeyPrincipal = await resolveApiKey(headers);
      if (apiKeyPrincipal) return apiKeyPrincipal;
      if (auth && headers.has("Authorization")) {
        let principal: Principal | undefined;
        await requireMcpAuth(
          auth,
          async (_req, claims) => {
            principal = await resolveId(claims.sub);
            return new Response(null, { status: 204 });
          },
          { resource: `${config.baseUrl}/mcp`, requiredScopes: ["mcp"] },
        )(
          request instanceof Headers
            ? new Request(`${config.baseUrl}/export`, { headers })
            : request,
        );
        if (!principal) throw new UnauthorizedError();
        return principal;
      }
      return resolveId(auth ? (await auth.api.getSession({ headers }))?.user.id : undefined);
    },
    async mcp(request: Request, serve: (p: Principal) => Promise<Response>) {
      if (!auth) return serve(await resolveId());
      const apiKeyPrincipal = await resolveApiKey(request.headers);
      if (apiKeyPrincipal) return serve(apiKeyPrincipal);
      return requireMcpAuth(auth, async (_req, claims) => serve(await resolveId(claims.sub)), {
        resource: `${config.baseUrl}/mcp`,
        requiredScopes: ["mcp"],
      })(request);
    },
  };
}

export function getUserProfiles(db: SqliteDatabase | undefined, ids: readonly string[]) {
  type Profile = { user_id: string; name: string; email: string };
  if (!ids.length) return new Map<string, Profile>();
  const users = db
    ? (db
        .prepare(
          `SELECT id AS user_id,name,email FROM "user" WHERE id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify([...new Set(ids)])) as Profile[])
    : ids.includes(localAdmin.userId)
      ? [{ user_id: localAdmin.userId, name: localAdmin.name, email: localAdmin.email }]
      : [];
  return new Map(users.map((user) => [user.user_id, user]));
}
