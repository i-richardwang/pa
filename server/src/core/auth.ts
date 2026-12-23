import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { apiKey } from "@better-auth/api-key";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp, requireMcpAuth } from "@better-auth/mcp";
import { type BetterAuthOptions, betterAuth } from "better-auth";
import { admin, jwt } from "better-auth/plugins";
import { z } from "zod";
import type { Config } from "../config.ts";
import { PlatformError, UnauthorizedError } from "../platform/errors.ts";
import { type GovernanceDirectory, grantableBy } from "../platform/governance.ts";
import type { Principal } from "../platform/principal.ts";
import { AuthorizationGrantSchema } from "../protocol/accounts.ts";
import { migrateDatabase } from "../storage/migrator.ts";
import { openSqlite, type SqliteDatabase } from "../storage/sqlite.ts";

const API_KEY_PREFIX = "pa_";
/**
 * Better Auth copies both values into each key it creates, so changing them here leaves issued keys
 * alone. It counts requests until a key has been idle for the whole window, not per fixed minute.
 */
export const API_KEY_RATE_LIMIT_WINDOW_MS = 60_000;
export const API_KEY_RATE_LIMIT_MAX = 120;
export const localAdmin: Principal = {
  userId: "local",
  email: "local@pa.local",
  name: "Local admin",
  role: "admin",
  orgScope: { kind: "all" },
  sensitiveScopes: [],
  allowDrilldown: true,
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
      apiKey({
        defaultPrefix: API_KEY_PREFIX,
        rateLimit: {
          enabled: true,
          timeWindow: API_KEY_RATE_LIMIT_WINDOW_MS,
          maxRequests: API_KEY_RATE_LIMIT_MAX,
        },
      }),
    ],
  };
}
const CLIENT_LIMIT = 10_000;
/** Addresses whose registration rate is tracked at once; the longest tracked makes room. */
const REGISTRANT_LIMIT = 2048;
/** An authorization flow finishes within minutes; a client still tokenless after this is abandoned. */
const CLIENT_GRACE_MS = 60 * 60 * 1000;

/**
 * Deletes self-registered clients past the grace window that hold no unexpired, unrevoked token,
 * so a registration flood cannot keep the client table full forever.
 */
function pruneAbandonedClients(db: SqliteDatabase, now: number): void {
  const live = (table: string) =>
    `SELECT 1 FROM ${table} t WHERE t.clientId = oauthClient.clientId AND t.revoked IS NULL AND t.expiresAt > ?2`;
  db.prepare(
    `DELETE FROM oauthClient WHERE userId IS NULL AND clientDiscoveryId IS NULL AND createdAt < ?1 AND NOT EXISTS (${live("oauthRefreshToken")}) AND NOT EXISTS (${live("oauthAccessToken")})`,
  ).run(new Date(now - CLIENT_GRACE_MS).toISOString(), new Date(now).toISOString());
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
    const handle = auth.handler;
    const registrations = new Map<string, { until: number; count: number }>();
    let pending = 0;
    auth.handler = async (request) => {
      if (
        request.method !== "POST" ||
        new URL(request.url).pathname !== "/api/auth/oauth2/register"
      )
        return handle(request);
      const now = Date.now();
      for (const [key, v] of registrations) if (v.until <= now) registrations.delete(key);
      const ip = request.headers.get("x-pa-peer-ip") ?? "unknown";
      let rate = registrations.get(ip);
      if (!rate) {
        if (registrations.size >= REGISTRANT_LIMIT)
          registrations.delete(registrations.keys().next().value!);
        rate = { until: now + 60000, count: 0 };
        registrations.set(ip, rate);
      }
      const clients = () =>
        pending + (db.prepare("SELECT count(*) AS n FROM oauthClient").get() as { n: number }).n;
      const full = () => {
        if (clients() < CLIENT_LIMIT) return false;
        pruneAbandonedClients(db, now);
        return clients() >= CLIENT_LIMIT;
      };
      if (++rate.count > 10 || full())
        return Response.json(
          { error: "temporarily_unavailable" },
          { status: 429, headers: { "Retry-After": "60" } },
        );
      pending++;
      try {
        return await handle(request);
      } finally {
        pending--;
      }
    };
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

interface GrantRow {
  user_id: string;
  role: string;
  org_scope_json: string;
  sensitive_scopes_json: string;
  allow_drilldown: number;
}
export function grantsFor(db: SqliteDatabase, ids: string[]) {
  const rows = db
    .prepare("SELECT * FROM user_authorization WHERE user_id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(ids)) as GrantRow[];
  return new Map(rows.map((r) => [r.user_id, r]));
}
export function effectiveGrant(
  user: { id: string; role?: string | null },
  governance: GovernanceDirectory,
  row?: GrantRow,
) {
  const role = row?.role ?? (user.role === "admin" ? "admin" : "viewer");
  const domains = governance.sensitiveDomains();
  const grant = AuthorizationGrantSchema.parse({
    role,
    orgScope: row ? JSON.parse(row.org_scope_json) : { kind: role === "admin" ? "all" : "scoped" },
    allowDrilldown: role === "admin" || (role === "analyst" && row?.allow_drilldown === 1),
    sensitiveScopes: row && role !== "admin" ? JSON.parse(row.sensitive_scopes_json) : [],
  });
  const admin = grant.role === "admin";
  return {
    ...grant,
    // Stored scopes are re-checked against the live policy, so a tightened `allowed_roles` revokes them.
    sensitiveScopes: admin
      ? domains.map((d) => d.id)
      : grant.sensitiveScopes.filter((id) =>
          domains.some((d) => d.id === id && grantableBy(d, grant.role)),
        ),
    implicit_all_sensitivities: admin,
  };
}
function userAuthorization(
  db: SqliteDatabase,
  user: { id: string; role?: string | null },
  governance: GovernanceDirectory,
) {
  return effectiveGrant(user, governance, grantsFor(db, [user.id]).get(user.id));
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
    if (!auth)
      return { ...localAdmin, ...effectiveGrant({ id: "local", role: "admin" }, governance) };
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
    /** The account as authorized now; rejects one that was removed or suspended. */
    resolvePrincipal: (userId: string): Promise<Principal> => resolveId(userId),
    async session(headers: Headers) {
      return resolveId(auth ? (await auth.api.getSession({ headers }))?.user.id : undefined);
    },
    async mcp(request: Request, serve: (p: Principal) => Promise<Response>) {
      if (!auth) return serve(await resolveId());
      const apiKeyPrincipal = await resolveApiKey(request.headers);
      if (apiKeyPrincipal) return serve(apiKeyPrincipal);
      return requireMcpAuth(
        auth,
        async (_req, claims) => {
          // Self-contained access tokens outlive deleted OAuth rows. The signed session id binds
          // them to the same revocation boundary as password resets and account suspensions.
          if (typeof claims.sid !== "string" || !claims.sub) throw new UnauthorizedError();
          const session = await (await auth.$context).adapter.findOne({
            model: "session",
            where: [
              { field: "id", value: claims.sid },
              { field: "userId", value: claims.sub },
            ],
            select: ["id"],
          });
          if (!session) throw new UnauthorizedError();
          return serve(await resolveId(claims.sub));
        },
        {
          resource: `${config.baseUrl}/mcp`,
          requiredScopes: ["mcp"],
        },
      )(request);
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
