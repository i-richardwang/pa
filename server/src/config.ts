import { normalizeAllowedOrigins } from "./engine/origins.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`缺少环境变量 ${name}`);
  return value;
}

function parsePort(raw: string | undefined): number {
  const port = Number(raw ?? 8788);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`PORT 无效：${raw}`);
  }
  return port;
}

function optionalPositiveInteger(name: string, raw: string | undefined): number | undefined {
  if (!raw?.trim()) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} 必须是正整数：${raw}`);
  return value;
}

function parseHost(raw: string | undefined): string {
  const host = raw?.trim() || "127.0.0.1";
  if (/[/\s]/.test(host)) throw new Error(`PA_BIND_HOST 无效：${raw}`);
  return host;
}

function parseBaseUrl(raw: string | undefined): string {
  const value = raw?.trim() || "http://127.0.0.1:8788";
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(`PA_BASE_URL 只接受 origin（协议 + 主机 + 可选端口）：${value}`);
  }
  return url.origin;
}

export const config = {
  cubeUrl: process.env.CUBE_URL ?? "http://localhost:4000",
  apiSecret: required("CUBEJS_API_SECRET"),
  cubeRequestTimeoutMs: optionalPositiveInteger(
    "PA_CUBE_REQUEST_TIMEOUT_MS",
    process.env.PA_CUBE_REQUEST_TIMEOUT_MS,
  ),
  port: parsePort(process.env.PORT),
  bindHost: parseHost(process.env.PA_BIND_HOST),
  authSecret: process.env.PA_AUTH_SECRET,
  allowOpen: process.env.PA_ALLOW_OPEN === "1",
  baseUrl: parseBaseUrl(process.env.PA_BASE_URL),
  authDb: process.env.PA_AUTH_DB ?? "data/auth.db",
  appDb: process.env.PA_APP_DB ?? "data/app.db",
  allowedOrigins: normalizeAllowedOrigins(process.env.PA_ALLOWED_ORIGINS),
};
