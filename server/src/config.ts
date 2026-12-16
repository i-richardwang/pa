import { parseTrustedProxies } from "./trusted_proxies.ts";
import { z } from "zod";

const positive = z.coerce.number().int().positive();
const origin = z
  .url({ protocol: /^https?$/ })
  .refine((s) => new URL(s).origin === s.replace(/\/$/, ""), "Expected HTTP origin")
  .transform((s) => new URL(s).origin);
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
  };
}
export type Config = ReturnType<typeof readConfig>;
