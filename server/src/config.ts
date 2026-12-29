import { z } from "zod";
import { readLoginMailConfig } from "./core/login_mail.ts";
import { AuthModeSchema } from "./protocol/accounts.ts";
import { parseTrustedProxies } from "./trusted_proxies.ts";

const positive = z.coerce.number().int().positive();
const origin = z
  .url({ protocol: /^https?$/ })
  .refine((s) => new URL(s).origin === s.replace(/\/$/, ""), "Expected HTTP origin")
  .transform((s) => new URL(s).origin);
const agentBaseUrl = z.url({ protocol: /^https?$/ }).transform((s) => s.replace(/\/+$/, ""));

/** The built-in agent is enabled only when its model endpoint is fully configured. */
function readAgentConfig(env: Record<string, string | undefined>) {
  const baseUrl = env.PA_AGENT_BASE_URL || undefined,
    apiKey = env.PA_AGENT_API_KEY || undefined,
    model = env.PA_AGENT_MODEL || undefined;
  if (!baseUrl && !apiKey && !model) return undefined;
  if (!baseUrl || !apiKey || !model)
    throw new Error("Configure PA_AGENT_BASE_URL, PA_AGENT_API_KEY and PA_AGENT_MODEL together");
  return {
    baseUrl: agentBaseUrl.parse(baseUrl),
    apiKey,
    model,
    reasoningEffort: z
      .string()
      .max(40)
      .optional()
      .parse(env.PA_AGENT_REASONING_EFFORT || undefined),
    contextWindow: positive.min(8_000).parse(env.PA_AGENT_CONTEXT_WINDOW || 128_000),
    maxSteps: positive.max(50).parse(env.PA_AGENT_MAX_STEPS || 10),
    concurrency: {
      user: positive.parse(env.PA_AGENT_USER_CONCURRENCY || 2),
      total: positive.parse(env.PA_AGENT_CONCURRENCY || 8),
    },
  };
}
function readLoginConfig(env: Record<string, string | undefined>) {
  const authMode = AuthModeSchema.parse(env.PA_AUTH_MODE ?? "password");
  if (authMode === "password") return { authMode };
  if (!env.PA_AUTH_SECRET) throw new Error("PA_AUTH_SECRET required for email_otp");
  const domains = (env.PA_AUTH_EMAIL_ALLOWED_DOMAINS ?? "")
    .toLowerCase()
    .split(",")
    .map((value) => value.trim());
  if (
    domains.some(
      (domain) =>
        !z.hostname().safeParse(domain).success || !z.email().safeParse(`a@${domain}`).success,
    )
  )
    throw new Error(
      "PA_AUTH_EMAIL_ALLOWED_DOMAINS requires a comma-separated list of email domains",
    );
  return { authMode, domains: new Set(domains), mail: readLoginMailConfig(env) };
}

export function readConfig(env: Record<string, string | undefined> = process.env) {
  const port = positive.max(65535).parse(env.PORT ?? 8788);
  const baseUrl = origin.parse(env.PA_BASE_URL ?? "http://127.0.0.1:8788");
  const authSecret = env.PA_AUTH_SECRET || undefined,
    allowOpen = env.PA_ALLOW_OPEN === "1";
  if (!authSecret && !allowOpen) throw new Error("Configure PA_AUTH_SECRET or PA_ALLOW_OPEN=1");
  return {
    port,
    bindHost: env.PA_BIND_HOST || "127.0.0.1",
    baseUrl,
    trustedProxies: parseTrustedProxies(env.PA_TRUSTED_PROXIES),
    allowedOrigins: [
      ...new Set([
        baseUrl,
        ...(env.PA_ALLOWED_ORIGINS ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => origin.parse(s)),
      ]),
    ],
    ...readLoginConfig(env),
    authSecret,
    allowOpen,
    oauthCimd:
      z
        .enum(["0", "1"], { error: "PA_OAUTH_CIMD must be 0 or 1" })
        .parse(env.PA_OAUTH_CIMD ?? "0") === "1",
    packageDir: env.PA_SEMANTIC_PACKAGE_DIR || "demo",
    dataDir: env.PA_SEMANTIC_DATA_DIR || "data/demo_semantic_data",
    serverDataDir: env.PA_SERVER_DATA_DIR || "data/state",
    webDir: env.PA_WEB_DIR || "web/dist",
    memoryLimit: env.PA_DUCKDB_MEMORY_LIMIT || "1GB",
    threads: positive.optional().parse(env.PA_DUCKDB_THREADS || undefined),
    queryTimeoutMs: positive.optional().parse(env.PA_QUERY_TIMEOUT_MS || undefined),
    maxConcurrentQueries: positive.optional().parse(env.PA_QUERY_CONCURRENCY || undefined),
    agent: readAgentConfig(env),
  };
}
export type Config = ReturnType<typeof readConfig>;
