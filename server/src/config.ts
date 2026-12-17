import { parseTrustedProxies } from "./trusted_proxies.ts";
import { z } from "zod";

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
    maxSteps: positive.max(50).parse(env.PA_AGENT_MAX_STEPS || 10),
  };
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
    authSecret,
    allowOpen,
    packageDir: env.PA_SEMANTIC_PACKAGE_DIR || "demo",
    kernelPackageDir: env.PA_KERNEL_PACKAGE_DIR || undefined,
    dataDir: env.PA_SEMANTIC_DATA_DIR || "data/demo_semantic_data",
    serverDataDir: env.PA_SERVER_DATA_DIR || "data/state",
    webDir: env.PA_WEB_DIR || "web/dist",
    memoryLimit: env.PA_DUCKDB_MEMORY_LIMIT || "1GB",
    threads: positive.optional().parse(env.PA_DUCKDB_THREADS || undefined),
    queryTimeoutMs: positive.parse(env.PA_QUERY_TIMEOUT_MS || 30000),
    pollIntervalMs: z.coerce
      .number()
      .int()
      .nonnegative()
      .parse(env.PA_POLL_INTERVAL_MS || 10000),
    agent: readAgentConfig(env),
  };
}
export type Config = ReturnType<typeof readConfig>;
