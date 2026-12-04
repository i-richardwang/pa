import { apiKey } from "@better-auth/api-key";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { admin, jwt } from "better-auth/plugins";
import { MCP_ACCESS_SCOPE, mcpResourceUrl } from "./contracts/mcp_access.js";
import { isAllowedOrigin } from "./engine/origins.js";
import { openSqlite, type SqliteDatabase } from "./sqlite.js";

// Better Auth apiKey 插件与 /mcp 鉴权均据此区分 API Key 和 OAuth Token，须保持一致。
export const API_KEY_PREFIX = "pa_";
// 由 HTTP 入口覆写为 socket 对端 IP，供 Better Auth 会话与限流使用，勿信客户端自带值。
export const AUTH_PEER_IP_HEADER = "x-pa-peer-ip";

type AuthConfig = {
  baseUrl: string;
  secret: string;
  dbPath: string;
  allowedOrigins?: string[];
};

function authOptions(cfg: AuthConfig, db: SqliteDatabase) {
  // Better Auth 运行时直接兼容 node:sqlite 与 bun:sqlite 实例，仅类型签名未覆盖。
  const database = db as BetterAuthOptions["database"];
  return {
    baseURL: cfg.baseUrl,
    disabledPaths: ["/token"],
    advanced: { ipAddress: { ipAddressHeaders: [AUTH_PEER_IP_HEADER] } },
    secret: cfg.secret,
    database,
    telemetry: { enabled: false },
    trustedOrigins: (request: Request | undefined) => {
      const origin = request?.headers.get("origin");
      return isAllowedOrigin(origin, cfg.allowedOrigins) ? [origin] : [];
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
    },
    // 保持 input: false，防止用户通过 Better Auth 自助接口修改自己的 access_scope。
    user: {
      additionalFields: {
        access_scope: { type: "string", required: false, defaultValue: "", input: false },
      },
    },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        resource: mcpResourceUrl(cfg.baseUrl),
        loginPage: "/login",
        consentPage: "/consent",
        scopes: [MCP_ACCESS_SCOPE, "offline_access", "openid", "profile", "email"],
        schema: {
          oauthClient: { modelName: "oauth_client" },
          oauthResource: { modelName: "oauth_resource" },
          oauthClientResource: { modelName: "oauth_client_resource" },
          oauthAccessToken: { modelName: "oauth_access_token" },
          oauthRefreshToken: { modelName: "oauth_refresh_token" },
          oauthConsent: { modelName: "oauth_consent" },
          oauthClientAssertion: { modelName: "oauth_client_assertion" },
        },
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        refreshTokenReuseInterval: 0,
      }),
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
      admin(),
      apiKey({ defaultPrefix: API_KEY_PREFIX, rateLimit: { enabled: true } }),
    ],
  } satisfies BetterAuthOptions;
}

export async function openAuth(cfg: AuthConfig) {
  const db = await openSqlite(cfg.dbPath);
  try {
    const options = authOptions(cfg, db);
    const { runMigrations } = await getMigrations(options);
    await runMigrations();
    return { auth: betterAuth(options), db };
  } catch (error) {
    db.close();
    throw error;
  }
}

export type Auth = Awaited<ReturnType<typeof openAuth>>["auth"];
