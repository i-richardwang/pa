import { spyOn, test } from "bun:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { parseTrustedProxies } from "@pa/server/trusted-proxies";
import { createWebServer } from "../src/server.ts";
import { withKernel } from "../../server/tests/kernel_fixture.ts";

function withHost(
  proxies: string,
  check: (url: string, stop: () => void, pending: Promise<void>) => Promise<void>,
  {
    idleTimeoutSeconds,
    expectedEvents = ["close"],
    open = false,
  }: { idleTimeoutSeconds?: number; expectedEvents?: readonly string[]; open?: boolean } = {},
) {
  return withKernel(async ({ dir }) => {
    const ready = Promise.withResolvers<string>();
    const pending = Promise.withResolvers<void>();
    const events: string[] = [];
    const child = Bun.spawn(
      [process.execPath, "--no-env-file", join(import.meta.dirname, "fixture.ts")],
      {
        env: {
          TEST: "1",
          IDLE_TIMEOUT_SECONDS: idleTimeoutSeconds?.toString(),
          ...(open ? { PA_ALLOW_OPEN: "1" } : { PA_AUTH_SECRET: randomBytes(32).toString("hex") }),
          PA_TRUSTED_PROXIES: proxies,
          PA_SERVER_DATA_DIR: dir,
          PA_SEMANTIC_PACKAGE_DIR: join(dir, "package"),
          PA_SEMANTIC_DATA_DIR: join(dir, "data"),
        },
        ipc(message) {
          if (typeof message !== "string") return ready.resolve(message.url);
          if (message === "pending") pending.resolve();
          events.push(message);
        },
        timeout: 8000,
        killSignal: "SIGKILL",
      },
    );
    child.exited.then((code) => {
      ready.reject(new Error(`Host exited before listening (${code})`));
      pending.resolve();
    });
    try {
      await check(await ready.promise, () => child.kill("SIGTERM"), pending.promise);
      assert.equal(await child.exited, 0);
      assert.deepEqual(events, expectedEvents);
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
      await child.exited;
    }
  });
}

test("only the aborted request's own disconnect bypasses Start error reporting", async () => {
  using log = spyOn(console, "error").mockImplementation(() => {});
  const serve = (signal: AbortSignal, error = signal.reason) => {
    const server = createWebServer(() => {
      throw error;
    }, parseTrustedProxies());
    return server.fetch(new Request("http://localhost/", { signal }));
  };
  const disconnect = AbortSignal.abort();
  const cancelled = await serve(disconnect);
  assert.equal(cancelled.status, 499);
  assert.equal(cancelled.body, null);
  assert.equal(log.mock.calls.length, 0);
  const unrelated = new DOMException("Upstream cancelled", "AbortError");
  assert.equal((await serve(disconnect, unrelated)).status, 500);
  const timeout = new DOMException("Deadline", "TimeoutError");
  assert.equal((await serve(AbortSignal.abort(timeout))).status, 500);
  assert.deepEqual(
    log.mock.calls.map(([error]) => error),
    [unrelated, timeout],
  );
});

test("cancelling a static response releases its file before GC and the host keeps serving", () =>
  withHost("", async (url, stop) => {
    for (let i = 0; i < 3; i++) {
      assert.equal((await fetch(`${url}cancel-asset`)).status, 204);
    }
    const asset = await fetch(`${url}assets/chunk.js`);
    assert.equal(await asset.text(), "export default 42;");
    stop();
  }));

const forwarded = (client: string) => ({
  "x-pa-peer-ip": "192.0.2.45",
  "x-forwarded-for": `192.0.2.99, ${client}, 10.0.0.7`,
});

test("Brotli, gzip and identity preserve the real Bun peer when forwarded headers are untrusted", () =>
  withHost("", async (url, stop) => {
    for (const [accept, encoding, decode] of [
      ["br, gzip", "br", brotliDecompressSync],
      ["gzip, br;q=0.2", "gzip", gunzipSync],
      ["gzip;q=0, br;q=0", null, Buffer.from],
    ] as const) {
      const res = await fetch(`${url}peer`, {
        headers: { ...forwarded("198.51.100.1"), "accept-encoding": accept },
        decompress: false,
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-encoding"), encoding);
      assert.match(res.headers.get("vary") ?? "", /\bAccept-Encoding\b/i);
      assert.equal(
        decode(await res.bytes()).toString(),
        JSON.stringify({ address: "127.0.0.1", internalHeader: null }),
      );
    }
    stop();
  }));

test("the first untrusted hop owns its OAuth registration quota", () =>
  withHost("127.0.0.1,10.0.0.0/8", async (url, stop) => {
    const first = "198.51.100.1";
    const second = "198.51.100.2";
    const res = await fetch(`${url}peer`, { headers: forwarded(first) });
    assert.deepEqual(await res.json(), { address: first, internalHeader: null });
    async function register(client: string, expected: number) {
      const response = await fetch(`${url}api/auth/oauth2/register`, {
        method: "POST",
        headers: { ...forwarded(client), "content-type": "application/json" },
        body: JSON.stringify({
          redirect_uris: ["http://localhost:8080/callback"],
          client_name: "Local",
          token_endpoint_auth_method: "none",
        }),
      });
      assert.equal(response.status, expected, await response.text());
    }
    for (let i = 0; i < 10; i++) await register(first, 201);
    await Promise.all([register(first, 429), register(second, 201)]);
    for (let i = 1; i < 10; i++) await register(second, 201);
    await register(second, 429);
    stop();
  }));

const settled = ["pending", "abort", "settled", "close"];

test(
  "SIGTERM interrupts a live MCP query after SSE headers and persists ABORTED before closing either database",
  () =>
    withHost(
      "",
      async (url, stop, pending) => {
        const response = await fetch(`${url}mcp`, {
          method: "POST",
          headers: {
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "query",
              arguments: { metrics: ["headcount_by_org"], clock: "2026-10" },
            },
          }),
        });
        assert.equal(response.status, 200);
        assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
        await pending;
        stop();
        await response.text().catch(() => {});
      },
      {
        open: true,
        expectedEvents: ["pending", "abort", "interrupted", "audited", "duckdb", "sqlite", "close"],
      },
    ),
  10_000,
);

for (const [path, expectedEvents] of [
  ["pending", settled],
  ["stuck", ["pending", "abort", "close"]],
] as const) {
  test(`SIGTERM waits for cleanup within the settlement deadline (/${path})`, () =>
    withHost(
      "",
      async (url, stop, pending) => {
        const disconnected = assert.rejects(
          fetch(`${url}${path}`, { method: "POST" }),
          /closed|reset/i,
        );
        await pending;
        stop();
        await disconnected;
      },
      { expectedEvents },
    ));
}

test(
  "only SSE survives the idle timeout and drains its final frame without compression",
  () =>
    withHost(
      "",
      async (url, stop) => {
        const response = await fetch(`${url}events`, {
          headers: { "accept-encoding": "br, gzip" },
          decompress: false,
        });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("content-encoding"), null);
        assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
        const decoder = new TextDecoder();
        let body = "";
        for await (const chunk of response.body!) {
          body += decoder.decode(chunk);
          if (body === "data: first\n\n") {
            // Bun sweeps idle sockets every four seconds. Wait for the same sweep on a younger request.
            const start = performance.now();
            await assert.rejects(fetch(`${url}pending`, { method: "POST" }), /closed|reset/i);
            assert.ok(performance.now() - start >= 1000);
            stop();
          }
        }
        assert.equal(body, "data: first\n\ndata: last\n\n");
      },
      { idleTimeoutSeconds: 1, expectedEvents: settled },
    ),
  10_000,
);
