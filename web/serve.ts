import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { Duplex } from "node:stream";
import { constants, createBrotliCompress, createGzip } from "node:zlib";
import { type Config, readConfig } from "@pa/server/config";
import { actionBudgetMs } from "@pa/server/kernel";
import { closeSharedRuntime } from "@pa/server/runtime";
import { serve, type ServerHandler } from "srvx";
import { staticMiddleware } from "srvx/static";

const encoders = [
  {
    name: "br",
    create: () =>
      createBrotliCompress({
        flush: constants.BROTLI_OPERATION_FLUSH,
        params: { [constants.BROTLI_PARAM_QUALITY]: 4 },
      }),
  },
  { name: "gzip", create: () => createGzip({ flush: constants.Z_SYNC_FLUSH }) },
];

function compress(request: Request, response: Response) {
  const type = response.headers.get("content-type") ?? "";
  if (
    !response.body ||
    response.headers.has("content-encoding") ||
    !/^(text\/|application\/(json|javascript|xml)\b|image\/svg\+xml)/i.test(type)
  )
    return response;
  const preferences = new Map<string, number>();
  for (const part of (request.headers.get("accept-encoding") ?? "").toLowerCase().split(",")) {
    const [name, quality] = part.trim().split(/\s*;\s*q=/);
    preferences.set(name, quality === undefined ? 1 : Number(quality));
  }
  const quality = (name: string) => preferences.get(name) ?? preferences.get("*") ?? 0;
  const encoding = encoders
    .toSorted((a, b) => quality(b.name) - quality(a.name))
    .find(({ name }) => quality(name) > 0);
  const headers = new Headers(response.headers);
  headers.append("vary", "Accept-Encoding");
  let body = response.body;
  if (encoding) {
    headers.set("content-encoding", encoding.name);
    headers.delete("content-length");
    body = body.pipeThrough(Duplex.toWeb(encoding.create()));
  }
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

async function completesWithin(work: Promise<unknown>, ms: number) {
  const expired = Promise.withResolvers<false>();
  const timer = setTimeout(() => expired.resolve(false), ms);
  try {
    return await Promise.race([work.then(() => true), expired.promise]);
  } finally {
    clearTimeout(timer);
  }
}

export function listen(
  config: Pick<Config, "port" | "bindHost" | "queryTimeoutMs">,
  server: { fetch: ServerHandler },
  {
    clientDir = join(import.meta.dirname, "dist/client"),
    idleTimeoutSeconds = Math.ceil(actionBudgetMs(config.queryTimeoutMs) / 1000) + 10,
    drainTimeoutMs = 10_000,
    settleTimeoutMs,
  }: {
    clientDir?: string;
    idleTimeoutSeconds?: number;
    drainTimeoutMs?: number;
    settleTimeoutMs?: number;
  } = {},
) {
  const hashed = staticMiddleware({ dir: clientDir, maxAge: 365 * 24 * 60 * 60, immutable: true });
  const files = staticMiddleware({ dir: clientDir });
  const http = serve({
    port: config.port,
    hostname: config.bindHost,
    trustProxy: false,
    gracefulShutdown: false,
    // Bun counts time to first byte as idle and caps idleTimeout at 255 seconds.
    bun: { idleTimeout: Math.min(255, Math.max(1, idleTimeoutSeconds)) },
    middleware: [
      async (request, next) => {
        const serveFile = new URL(request.url).pathname.startsWith("/assets/") ? hashed : files;
        const response = await serveFile(request, next);
        if (!response.headers.has("x-request-id"))
          response.headers.set("x-request-id", randomUUID());
        return response;
      },
    ],
    async fetch(request) {
      const response = await server.fetch(request);
      if (
        response.body &&
        /^text\/event-stream\s*(?:;|$)/i.test(response.headers.get("content-type") ?? "")
      ) {
        request.runtime?.bun?.server.timeout(request, 0);
        return response;
      }
      return compress(request, response);
    },
  });

  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    try {
      const drained = await completesWithin(http.close(), drainTimeoutMs);
      // srvx.close(true) also awaits waitUntil tasks, which may never settle.
      if (!drained) await http.bun!.server!.stop(true);
    } finally {
      await closeSharedRuntime({ settleTimeoutMs });
    }
  }
  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, () => {
      shutdown().catch((error) => {
        console.error("Shutdown failed", error);
        process.exitCode = 1;
      });
    });
  return http;
}

if (import.meta.main) {
  if (process.cwd() === import.meta.dirname) process.chdir(resolve(import.meta.dirname, ".."));
  const config = readConfig();
  const { default: server } = await import(join(import.meta.dirname, "dist/server/server.js"));
  listen(config, server);
}
