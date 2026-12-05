import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createServer } from "node:http";
import type { SemanticQuery } from "@pa/semantic";
import { z } from "zod";
import { readConfig } from "../src/config.ts";
import { localAdmin, openAuth, resolvePrincipalFromUser } from "../src/core/auth.ts";
import type { createServices } from "../src/core/services.ts";
import { UnauthorizedError } from "../src/engine/errors.ts";
import { protocolFixture } from "./protocol_fixture.ts";
import { openSqlite, type SqliteDatabase } from "../src/storage/sqlite.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { withSample } from "./engine_fixture.ts";

const query: SemanticQuery = {
  time: { kind: "latest_month" },
  dimensions: ["org"],
  columns: [{ kind: "metric", key: "n", metric: "n" }],
};
async function fixture(
  secure: boolean,
  fn: (f: {
    base: string;
    db: SqliteDatabase;
    auth?: Awaited<ReturnType<typeof openAuth>>["auth"];
    webDir: string;
    identity: ReturnType<typeof protocolFixture>["identity"];
    services: ReturnType<typeof createServices>;
  }) => Promise<void>,
) {
  await withSample(async (engine, dir) => {
    let handle: (request: Request, peer?: string) => Promise<Response>;
    const server = createServer(async (req, res) => {
      try {
        const headers = new Headers();
        for (let i = 0; i < req.rawHeaders.length; i += 2)
          headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const response = await handle(
          new Request(`http://${req.headers.host}${req.url}`, {
            method: req.method,
            headers,
            body: chunks.length ? Buffer.concat(chunks) : undefined,
          }),
          req.socket.remoteAddress,
        );
        res.statusCode = response.status;
        response.headers.forEach((value, key) => {
          if (key !== "set-cookie") res.setHeader(key, value);
        });
        res.setHeader("set-cookie", response.headers.getSetCookie());
        res.end(Buffer.from(await response.arrayBuffer()));
      } catch (error) {
        res.destroy(error instanceof Error ? error : undefined);
      }
    }).listen(0, "127.0.0.1");
    const db = await openSqlite(":memory:");
    let accounts: Awaited<ReturnType<typeof openAuth>> | undefined;
    try {
      if (!server.listening) await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const base = `http://127.0.0.1:${address.port}`;
      const config = readConfig({
        PA_BASE_URL: base,
        PA_WEB_DIR: join(dir, "web"),
        PA_SERVER_DATA_DIR: dir,
        ...(secure ? { PA_AUTH_SECRET: randomBytes(32).toString("hex") } : { PA_ALLOW_OPEN: "1" }),
      });
      await migrateDatabase(db);
      const authErrors: string[] = [];
      accounts = secure
        ? await openAuth(config, {
            level: "warn",
            log: (_level, message, ...args) => {
              if (
                message === "Failed to validate API key:" &&
                args[0]?.body?.code === "INVALID_API_KEY"
              )
                return;
              authErrors.push(message);
            },
          })
        : undefined;
      const webDir = join(dir, "web");
      await mkdir(join(webDir, "widget"), { recursive: true });
      for (const kind of ["result", "records"])
        await writeFile(join(webDir, "widget", `${kind}.html`), `<title>${kind}</title>`);
      const { services, identity, handlers } = protocolFixture(config, db, engine, accounts?.auth);
      handle = async (request, peer) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/mcp") return handlers.handleMcp(request, peer);
        if (pathname.startsWith("/.well-known/")) return handlers.handleWellKnown(request, peer);
        if (pathname.startsWith("/api/auth/")) return handlers.handleAuth(request, peer);
        if (pathname.startsWith("/export/")) return handlers.handleExportDownload(request, peer);
        if (pathname === "/readyz") return handlers.handleReadyz(request, peer);
        return new Response(null, { status: 404 });
      };
      await fn({ db, base, auth: accounts?.auth, services, identity, webDir });
      assert.deepEqual(authErrors, []);
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        if ("closeAllConnections" in server) server.closeAllConnections();
      });
      accounts?.db.close();
      db.close();
    }
  });
}
async function json(response: Response, expected = 200) {
  const text = await response.text();
  assert.equal(response.status, expected, text.slice(0, 600));
  return JSON.parse(text);
}
function post(base: string, path: string, input: unknown, headers: Record<string, string> = {}) {
  return fetch(base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base, ...headers },
    body: JSON.stringify(input),
  });
}
function rpc(base: string, method: string, params: unknown, token?: string) {
  return post(
    base,
    "/mcp",
    { jsonrpc: "2.0", id: 1, method, params },
    {
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  );
}
async function rpcEnvelope(response: Response) {
  const body = await response.text();
  assert.equal(response.status, 200, body);
  return JSON.parse(
    body.startsWith("{")
      ? body
      : body
          .split("\n")
          .find((l) => l.startsWith("data:"))!
          .slice(5),
  );
}
async function rpcResult(response: Response) {
  const data = await rpcEnvelope(response);
  assert.ok(!data.error, JSON.stringify(data.error));
  return data.result;
}
async function oauthToken(base: string, cookie: string) {
  const metadata = await json(await fetch(`${base}/.well-known/oauth-protected-resource/mcp`));
  assert.equal(metadata.resource, `${base}/mcp`);
  const issuer = new URL(metadata.authorization_servers[0]);
  const discovery = await json(
    await fetch(`${base}/.well-known/oauth-authorization-server${issuer.pathname}`),
  );
  const redirect_uri = `${base}/callback`,
    resource = `${base}/mcp`;
  const reg = await json(
    await post(base, new URL(discovery.registration_endpoint).pathname, {
      client_name: "PA test",
      scope: "mcp",
      redirect_uris: [redirect_uri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
    }),
    201,
  );
  const verifier = randomBytes(32).toString("base64url");
  const url = new URL(discovery.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: reg.client_id,
    redirect_uri,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource,
    scope: "mcp",
    state: "test-consent-state",
  }).toString();
  const redirect = await fetch(url, { headers: { cookie }, redirect: "manual" });
  const location =
    redirect.headers.get("location") ??
    z.object({ redirect: z.literal(true), url: z.string() }).parse(await json(redirect)).url;
  const consent = new URL(location, base);
  assert.equal(consent.pathname, "/consent");
  const details = await json(
    await post(base, "/api/auth/oauth2/public-client", {
      client_id: reg.client_id,
      oauth_query: consent.searchParams.toString(),
    }),
  );
  assert.equal(details.client_name, "PA test");
  assert.equal(details.client_id, reg.client_id);
  const decision = await json(
    await post(
      base,
      "/api/auth/oauth2/consent",
      { accept: true, oauth_query: consent.searchParams.toString() },
      { cookie },
    ),
  );
  const callback = new URL(decision.url);
  assert.equal(callback.searchParams.get("state"), "test-consent-state");
  const code = callback.searchParams.get("code");
  assert.ok(code);
  const tokens = await json(
    await fetch(discovery.token_endpoint, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        redirect_uri,
        client_id: reg.client_id,
        code,
        code_verifier: verifier,
        resource,
      }),
    }),
  );
  return z.string().min(1).parse(tokens.access_token);
}
test("Open mode serves MCP tools, widgets and CSV exports over Streamable HTTP", async () => {
  assert.throws(() => readConfig({}), /PA_AUTH_SECRET/);
  await fixture(false, async ({ base, db, webDir, services }) => {
    assert.equal((await json(await fetch(`${base}/readyz`))).ok, true);
    const list = await rpcResult(await rpc(base, "tools/list", {}));
    for (const tool of list.tools) assert.equal(tool.inputSchema.type, "object", tool.name);
    const names = list.tools.map((t: { name: string }) => t.name);
    assert.equal(names.length, 9);
    for (const tool of list.tools) {
      assert.equal(tool.annotations.openWorldHint, false);
      assert.ok(tool.outputSchema);
    }
    const card = list.tools.find((t: { name: string }) => t.name === "show_result_card");
    assert.equal(card.annotations.readOnlyHint, true);
    assert.equal(card.annotations.idempotentHint, true);
    assert.equal(card._meta["openai/outputTemplate"], card._meta.ui.resourceUri);
    const call = async (name: string, input: unknown) => {
      assert.ok(names.includes(name));
      const r = await rpcResult(await rpc(base, "tools/call", { name, arguments: input }));
      assert.ok(!r.isError, JSON.stringify(r.content));
      return r.structuredContent;
    };
    assert.ok((await call("search_catalog", { terms: ["org"] })).dimensions.length);
    assert.equal((await call("list_dimension_values", { dimension: "org" })).values.length, 2);
    const run = await call("run_query", { query });
    assert.equal(run.explore_url, `${base}/explore?from_run=${run.run_id}`);
    assert.deepEqual(
      list.tools.find((t: { name: string }) => t.name === "inspect_records")._meta.ui.visibility,
      ["app"],
    );
    const args = {
      run_id: run.run_id,
      metric: "n",
      cell_coordinates: { org: "org" },
    };
    for (const name of ["inspect_records", "show_record_card"]) {
      const result = await rpcResult(await rpc(base, "tools/call", { name, arguments: args }));
      assert.equal(result.structuredContent.total_matched, 3);
      assert.equal(result._meta.payload.rows.length, 3);
      assert.deepEqual(
        Object.keys(result.structuredContent).sort(),
        (name === "inspect_records"
          ? ["record_set_id", "title", "total_matched", "offset", "limit", "has_more", "data_as_of"]
          : ["record_set_id", "title", "total_matched", "data_as_of"]
        ).sort(),
      );
      assert.doesNotMatch(
        JSON.stringify([result.content, result.structuredContent]),
        /rows|record_id|employee_name|employee_id/,
      );
    }
    const exported = await call("export_csv", { run_id: run.run_id });
    const csv = await fetch(exported.download_url);
    assert.equal(csv.headers.get("cache-control"), "no-store");
    assert.match(await csv.text(), /org/);
    const report = await call("manage_report", {
      action: "save",
      query,
      name: "MCP",
      visibility: "shared",
    });
    assert.equal(report.reports[0].revision, 1);
    assert.equal(
      (await call("submit_gap_feedback", { ask: "Gap", detail: "Need another measure" })).status,
      "open",
    );
    for (const kind of ["result", "records"]) {
      const uri = `ui://pa/${kind}.html`;
      const resource = await rpcResult(await rpc(base, "resources/read", { uri }));
      assert.deepEqual(resource.contents[0]._meta.ui, {
        prefersBorder: false,
        csp: { connectDomains: [], resourceDomains: [] },
      });
      assert.deepEqual(
        resource.contents.map(
          ({ uri, mimeType, text }: { uri: string; mimeType: string; text: string }) => ({
            uri,
            mimeType,
            text,
          }),
        ),
        [{ uri, mimeType: "text/html;profile=mcp-app", text: `<title>${kind}</title>` }],
      );
    }
    await unlink(join(webDir, "widget", "records.html"));
    const missing = await rpc(base, "resources/read", { uri: "ui://pa/records.html" });
    const envelope = await rpcEnvelope(missing);
    assert.equal(envelope.result, undefined);
    assert.match(envelope.error.message, /卡片资源尚未构建/);
    const display = await call("show_result_card", { run_id: run.run_id });
    assert.equal(display.explore_url, run.explore_url);
    assert.equal(display.run_id, run.run_id);
    assert.equal(db.prepare("SELECT id FROM query_run").all().length, 1);
    assert.deepEqual(
      {
        ...(db
          .prepare("SELECT row_count FROM export_audit WHERE outcome='downloaded'")
          .get() as object),
      },
      { row_count: run.result.rows.length },
    );
    const saved = report.reports[0];
    assert.throws(
      () => services.reports.restoreRevision(localAdmin, saved.id, 1, 2),
      /Revision changed/,
    );
    const competing = await Promise.allSettled(
      ["First", "Second"].map(async (name) =>
        services.reports.update(localAdmin, saved.id, { name }, 1),
      ),
    );
    assert.deepEqual(competing.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
    const restored = services.reports.restoreRevision(localAdmin, saved.id, 1, 2);
    assert.equal(restored.revision, 3);
    assert.deepEqual(restored.query_ir, query);
    assert.equal(db.prepare("SELECT DISTINCT capability FROM usage_log").all().length, 9);
    assert.deepEqual(
      { ...(db.prepare("SELECT outcome,row_count FROM record_projection_audit").get() as object) },
      { outcome: "ok", row_count: 3 },
    );
    assert.deepEqual(
      db
        .prepare("SELECT outcome FROM export_audit ORDER BY id")
        .all()
        .map((r) => (r as { outcome: string }).outcome),
      ["created", "downloaded"],
    );
    assert.equal(
      (db.prepare("SELECT length(token_hash) AS n FROM export_ticket").get() as { n: number }).n,
      64,
    );
  });
});
test("Live session, API key and OAuth authorization, revocation and ban across all entrances", () =>
  fixture(true, async ({ base, services, auth, identity }) => {
    assert.ok(auth);
    const password = randomBytes(18).toString("base64url"),
      email = "fixture@example.com";
    const user = await services.users.create(localAdmin, {
      name: "Fixture",
      email,
      password,
      role: "admin",
      orgScope: { kind: "all" },
    });
    const login = await post(base, "/api/auth/sign-in/email", { email, password });
    assert.equal(login.status, 200, await login.text());
    const cookie = login.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    assert.ok(cookie);
    const own = { cookie };
    const current = () => identity.session(new Headers(own));
    const principal = await current();
    assert.equal(principal.role, "admin");
    const accounts = await services.users.list(principal, { limit: 1 });
    assert.equal(accounts.users[0].id, user.id);
    const authorization = { role: "viewer", orgScope: { kind: "all" }, sensitiveScopes: [] };
    await assert.rejects(
      services.users.updateAuthorization(principal, user.id, authorization),
      /管理员权限/,
    );
    await assert.rejects(
      services.users.create(localAdmin, {
        ...authorization,
        name: "Visitor",
        email: "visitor@example.com",
        password,
        sensitiveScopes: ["restricted_metrics"],
      }),
    );
    const page = await services.users.list(localAdmin, {
      search: "fixture",
      role: "admin",
      sort: "email",
      order: "asc",
      page: 1,
      page_size: 1,
    });
    assert.equal(page.total, 1);
    assert.equal(page.users[0].id, user.id);
    assert.deepEqual((await services.users.list(localAdmin, { page: 2, page_size: 1 })).users, []);
    await assert.rejects(services.users.list(localAdmin, { page_size: 0 }));
    const key = await services.keys.create(principal, { name: "Agent", expires_in_days: 30 });
    assert.ok(key.expires_at);
    assert.ok(
      Math.abs(Date.parse(key.expires_at) - Date.parse(key.created_at) - 30 * 86400000) < 2000,
    );
    assert.match(key.key, /^pa_/);
    const keys = await services.keys.list(principal);
    assert.equal(keys[0].id, key.id);
    assert.ok(!("key" in keys[0]));
    assert.equal((await rpc(base, "tools/list", {})).status, 401);
    const token = await oauthToken(base, cookie);
    for (const credential of [key.key, token])
      assert.ok((await rpcResult(await rpc(base, "tools/list", {}, credential))).tools.length);
    const run = await services.query.runQuery(principal, query);
    const ticket = services.query.createExportTicket(principal, { run_id: run.run_id });
    assert.match(await (await fetch(ticket.download_url, { headers: own })).text(), /org/);
    assert.match(
      await (
        await fetch(ticket.download_url, { headers: { Authorization: `Bearer ${key.key}` } })
      ).text(),
      /org/,
    );
    await assert.rejects(services.users.setBanned(principal, user.id, true), /own account/);
    const revoke = await services.keys.create(principal, { name: "Revoke" });
    await services.keys.revoke(principal, revoke.id);
    assert.equal((await rpc(base, "tools/list", {}, revoke.key)).status, 401);
    await services.users.updateAuthorization(localAdmin, user.id, {
      role: "viewer",
      orgScope: { kind: "scoped", organizations: ["org"] },
      sensitiveScopes: [],
    });
    assert.equal((await current()).role, "viewer");
    await assert.rejects(services.users.list(await current()), /Access denied/);
    for (const credential of [key.key, token]) {
      const r = await rpcResult(
        await rpc(
          base,
          "tools/call",
          { name: "list_dimension_values", arguments: { dimension: "org" } },
          credential,
        ),
      );
      assert.deepEqual(r.structuredContent.values, ["org"]);
    }
    const bearerDownload = await fetch(ticket.download_url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(bearerDownload.status, 200);
    assert.doesNotMatch(await bearerDownload.text(), /=1\+1/);
    const narrowedCsv = await fetch(ticket.download_url, { headers: own });
    assert.equal(narrowedCsv.status, 200);
    assert.doesNotMatch(await narrowedCsv.text(), /=1\+1/);
    const ctx = await auth.$context;
    // Retain the original session to exercise the live ban check independently of session deletion.
    await ctx.internalAdapter.updateUser(user.id, {
      banned: true,
      banExpires: new Date(Date.now() + 60000),
    });
    await assert.rejects(current(), UnauthorizedError);
    assert.equal((await fetch(ticket.download_url, { headers: own })).status, 401);
    assert.equal(
      (await fetch(ticket.download_url, { headers: { Authorization: `Bearer ${key.key}` } }))
        .status,
      401,
    );
    for (const credential of [key.key, token])
      assert.equal((await rpc(base, "tools/list", {}, credential)).status, 401);
    await ctx.internalAdapter.updateUser(user.id, { banExpires: new Date(Date.now() - 60000) });
    assert.equal((await current()).userId, user.id);
    await services.users.setBanned(localAdmin, user.id, true, "Disabled");
    assert.equal((await rpc(base, "tools/list", {}, key.key)).status, 401);
    await services.users.setBanned(localAdmin, user.id, false);
    await services.users.resetPassword(localAdmin, user.id, `${password}x`);
    assert.equal(
      (await post(base, "/api/auth/sign-in/email", { email, password: `${password}x` })).status,
      200,
    );
  }));
test("Unprovisioned accounts default to empty scope, expired bans and bootstrap admins resolve", () =>
  withSample(async (engine) => {
    const db = await openSqlite(":memory:");
    try {
      await migrateDatabase(db);
      const u = { id: "example", email: "u@example.com", name: "U" };
      assert.deepEqual(resolvePrincipalFromUser(db, u, engine.catalog).orgScope, {
        kind: "scoped",
      });
      assert.equal(
        resolvePrincipalFromUser(db, { ...u, role: "admin" }, engine.catalog).role,
        "admin",
      );
      assert.throws(
        () => resolvePrincipalFromUser(db, { ...u, banned: true }, engine.catalog),
        UnauthorizedError,
      );
    } finally {
      db.close();
    }
  }));
