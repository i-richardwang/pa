import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { Duplex } from "node:stream";
import { constants, createBrotliCompress, createGzip } from "node:zlib";
import { readConfig } from "@pa/server/config";
import { closeSharedRuntime } from "@pa/server/runtime";
import { clientIp } from "@pa/server/trusted-proxies";
import { serve } from "srvx";
import { staticMiddleware } from "srvx/static";
import server from "./dist/server/server.js";

if (process.cwd() === import.meta.dirname) process.chdir(resolve(import.meta.dirname, ".."));
const config = readConfig();
const dir = join(import.meta.dirname, "dist/client");
const hashed = staticMiddleware({ dir, maxAge: 365 * 24 * 60 * 60, immutable: true });
const files = staticMiddleware({ dir });
const encoders = {
  br: () =>
    createBrotliCompress({
      flush: constants.BROTLI_OPERATION_FLUSH,
      params: { [constants.BROTLI_PARAM_QUALITY]: 4 },
    }),
  gzip: () => createGzip({ flush: constants.Z_SYNC_FLUSH }),
};

function compress(request, response) {
  const type = response.headers.get("content-type") ?? "";
  if (
    !response.body ||
    response.headers.has("content-encoding") ||
    !/^(text\/(?!event-stream)|application\/(json|javascript|xml)\b|image\/svg\+xml)/i.test(type)
  )
    return response;
  const preferences = new Map();
  for (const part of (request.headers.get("accept-encoding") ?? "").toLowerCase().split(",")) {
    const [name, quality] = part.trim().split(/\s*;\s*q=/);
    preferences.set(name, quality === undefined ? 1 : Number(quality));
  }
  const quality = (name) => preferences.get(name) ?? preferences.get("*") ?? 0;
  const encoding = Object.keys(encoders)
    .sort((a, b) => quality(b) - quality(a))
    .find((name) => quality(name) > 0);
  const headers = new Headers(response.headers);
  headers.append("vary", "Accept-Encoding");
  let body = response.body;
  if (encoding) {
    headers.set("content-encoding", encoding);
    headers.delete("content-length");
    body = body.pipeThrough(Duplex.toWeb(encoders[encoding]()));
  }
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

const http = serve({
  port: config.port,
  hostname: config.bindHost,
  gracefulShutdown: false,
  middleware: [
    async (request, next) => {
      const serveFile = new URL(request.url).pathname.startsWith("/assets/") ? hashed : files;
      const response = await serveFile(request, next);
      if (!response.headers.has("x-request-id")) response.headers.set("x-request-id", randomUUID());
      return response;
    },
  ],
  async fetch(request) {
    const clientAddress = clientIp(
      request.runtime?.node?.req?.socket?.remoteAddress,
      request.headers.get("x-forwarded-for"),
      config.trustedProxies,
    );
    return compress(request, await server.fetch(request, { clientAddress }));
  },
});

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  const drain = setTimeout(() => http.node?.server.closeAllConnections(), 10_000).unref();
  try {
    await http.close();
  } finally {
    clearTimeout(drain);
    await closeSharedRuntime();
  }
}
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => {
    shutdown().catch((error) => {
      console.error("Shutdown failed", error);
      process.exitCode = 1;
    });
  });
