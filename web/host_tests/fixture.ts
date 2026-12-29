import { spyOn } from "bun:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { handleAuth, handleMcp } from "@pa/server/protocol";
import * as runtime from "@pa/server/runtime";
import { peerAddress } from "@pa/server/trusted-proxies";
import entry from "@tanstack/react-start/server-entry";
import { observeQueryShutdown } from "../../server/tests/shutdown_fixture.ts";
import { listen } from "../serve.ts";
import server from "../src/server.ts";

const close = runtime.closeSharedRuntime;
spyOn(runtime, "closeSharedRuntime").mockImplementation(async (options) => {
  const closing = close(options);
  assert.equal(close(options), closing);
  await assert.rejects(runtime.getSharedRuntime(), { name: "AbortError" });
  await closing;
  await assert.rejects(runtime.getSharedRuntime(), { name: "AbortError" });
  process.send!("close");
  process.disconnect!();
});

// Keep both sides of the request context in this process.
spyOn(entry, "fetch").mockImplementation(async (request) => {
  const { pathname } = new URL(request.url);
  switch (pathname) {
    case "/api/auth/oauth2/register":
      return handleAuth(request);
    case "/mcp": {
      observeQueryShutdown(await runtime.getSharedRuntime(), request);
      return handleMcp(request);
    }
    case "/pending":
    case "/stuck": {
      const stuck = pathname === "/stuck" ? new Promise<never>(() => {}) : undefined;
      if (stuck) http.waitUntil!(stuck);
      const { lifecycle, db } = await runtime.getSharedRuntime();
      return lifecycle.run(async () => {
        process.send!("pending");
        try {
          await once(request.signal, "abort");
          process.send!("abort");
          if (stuck) await stuck;
          return new Response(null, { status: 204 });
        } finally {
          await Bun.sleep(75);
          db.exec("SELECT 1");
          process.send!("settled");
        }
      });
    }
    case "/events":
      return new Response(
        new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode("data: first\n\n"));
            process.once("SIGTERM", () => {
              controller.enqueue(encoder.encode("data: last\n\n"));
              controller.close();
            });
          },
        }),
        { headers: { "content-type": "text/event-stream; charset=utf-8" } },
      );
    default:
      return Response.json({
        address: peerAddress.getStore(),
        internalHeader: request.headers.get("x-pa-peer-ip"),
      });
  }
});
const http = listen({ bindHost: "127.0.0.1", port: 0, queryTimeoutMs: undefined }, server, {
  idleTimeoutSeconds: process.env.IDLE_TIMEOUT_SECONDS
    ? Number(process.env.IDLE_TIMEOUT_SECONDS)
    : undefined,
  drainTimeoutMs: 150,
  settleTimeoutMs: 500,
});
process.send!({ url: http.url });
