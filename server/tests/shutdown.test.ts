import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { test } from "bun:test";
import { readConfig } from "../src/config.ts";
import { createProtocolHandlers } from "../src/interfaces/protocol_handlers.ts";
import { sharedToolSurface } from "../src/kernel/tools.ts";
import { openRuntime } from "../src/runtime.ts";
import { openSqlite } from "../src/storage/sqlite.ts";
import { untilAborted } from "./agent_fixture.ts";
import {
  filteredHeadcount,
  ORG_A_OCTOBER,
  PRINCIPALS,
  VINTAGE_1,
  VINTAGE_2,
  withKernel,
} from "./kernel_fixture.ts";

const aborted = { name: "AbortError", message: /shutting down/ };

test("kernel close interrupts active and queued queries and waits for cleanup outside audit", () =>
  withKernel(
    async ({ service }) => {
      const { gate } = service;
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const active = gate.run({}, async (signal) => {
        entered.resolve();
        try {
          await untilAborted(signal);
        } finally {
          await release.promise;
        }
      });
      await entered.promise;
      const never = async () => assert.fail("admitted after shutdown");
      const queued = gate.run({}, never);
      const closed = service.close();
      assert.equal(service.close(), closed);
      await assert.rejects(queued, aborted);
      await assert.rejects(gate.run({}, never), aborted);
      assert.equal(await Promise.race([closed.then(() => true), setImmediate(false)]), false);
      release.resolve();
      await assert.rejects(active, aborted);
      await closed;
    },
    { maxConcurrentQueries: 1 },
  ));

test("shutdown waits for both current and pinned publications to finish reading Parquet", () =>
  withKernel(async ({ service, publish }) => {
    await publish(VINTAGE_2);
    const { publications } = service;
    const current = publications.snapshot();
    const pinned = publications.snapshotForVintage(VINTAGE_1);
    const closed = service.close();
    await assert.rejects(publications.snapshot(), aborted);
    await assert.rejects(publications.snapshotForVintage(VINTAGE_1), aborted);
    await closed;
    assert.equal((await current).manifest.vintage, VINTAGE_2);
    assert.equal((await pinned).manifest.vintage, VINTAGE_1);
  }));

function config(dir: string) {
  return readConfig({
    PA_AUTH_SECRET: randomBytes(32).toString("hex"),
    PA_SERVER_DATA_DIR: dir,
    PA_SEMANTIC_PACKAGE_DIR: join(dir, "package"),
    PA_SEMANTIC_DATA_DIR: join(dir, "data"),
  });
}

test("standalone audit actions finish writing after shutdown cancellation and before app.db closes", () =>
  withKernel(async ({ dir }) => {
    const runtime = await openRuntime(config(dir));
    const { audit } = runtime.kernel;
    const release = Promise.withResolvers<void>();
    const action = audit.audited(PRINCIPALS.admin, {}, { action: "query" }, async () => {
      await release.promise;
      runtime.lifecycle.signal.throwIfAborted();
      return { value: 1 };
    });
    const closed = runtime.close();
    assert.equal(runtime.close(), closed);
    await assert.rejects(
      audit.audited(PRINCIPALS.admin, {}, { action: "query" }, async () => ({ value: 2 })),
      aborted,
    );
    await setImmediate();
    release.resolve();
    await assert.rejects(action, aborted);
    await closed;
    using reader = openSqlite(join(dir, "app.db"), { readonly: true });
    assert.deepEqual(
      reader.query("SELECT action, outcome, error_code FROM kernel_audit_log").all(),
      [{ action: "query", outcome: "error", error_code: "ABORTED" }],
    );
  }));

test("a pending Better Auth registration can finish writing auth.db while shutdown drains", () =>
  withKernel(async ({ dir }) => {
    const runtime = await openRuntime(config(dir));
    const { handleAuth } = createProtocolHandlers(async () => runtime);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const register = runtime.auth!.handler;
    runtime.auth!.handler = async (request) => {
      entered.resolve();
      await release.promise;
      return register(request);
    };
    const response = handleAuth(
      new Request(`${runtime.config.baseUrl}/api/auth/oauth2/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          redirect_uris: ["http://localhost:8080/callback"],
          client_name: "Local",
          token_endpoint_auth_method: "none",
        }),
      }),
    );
    await entered.promise;
    const closed = runtime.close();
    await setImmediate();
    release.resolve();
    assert.equal((await response).status, 201);
    await closed;
    using reader = openSqlite(join(dir, "auth.db"), { readonly: true });
    assert.deepEqual(reader.query("SELECT count(*) AS n FROM oauthClient").get(), { n: 1 });
  }));

test("proposal planning aborted by runtime shutdown still records its ABORTED audit", () =>
  withKernel(async ({ dir }) => {
    const runtime = await openRuntime(
      readConfig({
        PA_ALLOW_OPEN: "1",
        PA_SERVER_DATA_DIR: dir,
        PA_SEMANTIC_PACKAGE_DIR: join(dir, "package"),
        PA_SEMANTIC_DATA_DIR: join(dir, "data"),
      }),
    );
    const admin = await runtime.identity.session(new Headers());
    const defined = await runtime.kernel.metrics.defineMetric(
      admin,
      filteredHeadcount("active", "job_level = 'P5'", "P5 在职人数"),
    );
    assert.ok(defined.ok);
    const certify = sharedToolSurface({
      kernel: runtime.kernel,
      boards: runtime.boards,
      terms: runtime.terms,
      exports: runtime.exports,
    })
      .modelToolsFor(admin)
      .find((tool) => tool.name === "certify_metric");
    assert.ok(certify?.propose);
    const { gate } = runtime.kernel;
    const originalRun = gate.run.bind(gate);
    const entered = Promise.withResolvers<void>();
    gate.run = (envelope, work) =>
      originalRun(envelope, async (signal) => {
        entered.resolve();
        await untilAborted(signal);
        return work(signal);
      });
    const pending = certify.propose(
      admin,
      {
        metric_id: defined.metric_id,
        id: "p5_headcount",
        version: "1.0.0",
        checks: [{ ...ORG_A_OCTOBER, group_by: ["org_name"], expect: 4 }],
      },
      { channel: "web" },
    );
    const outcome = await Promise.race([entered.promise.then(() => "entered" as const), pending]);
    assert.equal(outcome, "entered", JSON.stringify(outcome));
    const closed = runtime.close();
    await assert.rejects(pending, aborted);
    await closed;
    using reader = openSqlite(join(dir, "app.db"), { readonly: true });
    assert.deepEqual(
      reader
        .query("SELECT action, outcome, error_code FROM kernel_audit_log WHERE action = ?")
        .all("tool.certify_metric"),
      [{ action: "tool.certify_metric", outcome: "error", error_code: "ABORTED" }],
    );
  }));

test("runtime close bounds a stuck agent close within settleTimeoutMs", () =>
  withKernel(async ({ dir }) => {
    const runtime = await openRuntime(
      readConfig({
        PA_ALLOW_OPEN: "1",
        PA_SERVER_DATA_DIR: dir,
        PA_SEMANTIC_PACKAGE_DIR: join(dir, "package"),
        PA_SEMANTIC_DATA_DIR: join(dir, "data"),
        PA_AGENT_BASE_URL: "http://127.0.0.1:1/v1",
        PA_AGENT_API_KEY: "test",
        PA_AGENT_MODEL: "test",
      }),
    );
    assert.ok(runtime.agent);
    runtime.agent.close = () => new Promise<void>(() => {});
    const started = performance.now();
    await runtime.close({ settleTimeoutMs: 60 });
    assert.ok(performance.now() - started < 500);
  }));
