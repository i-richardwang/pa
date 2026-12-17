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
import { semanticGovernance } from "../src/engine/semantic_governance.ts";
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
  rows?: number,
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
      const { services, identity, handlers } = protocolFixture(config, db, engine, accounts);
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
  }, rows);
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
test("MCP logs each rejected tool input or execution once and ignores unknown tools", async () => {
  await fixture(false, async ({ base, db, services }) => {
    const errors = db.prepare(
      "SELECT capability, outcome, error_code, duration_ms FROM usage_log ORDER BY rowid",
    );
    const cases = [
      ["run_query", {}, "VALIDATION_ERROR"],
      ["show_record_card", { run_id: "missing" }, "VALIDATION_ERROR"],
      ["run_query", { query: { ...query, dimensions: ["missing"] } }, "VALIDATION_ERROR"],
      ["show_result_card", { run_id: "missing" }, "NOT_FOUND"],
    ] as const;
    for (const [index, [name, args, expected]] of cases.entries()) {
      const result = await rpcResult(await rpc(base, "tools/call", { name, arguments: args }));
      assert.equal(result.isError, true);
      const rows = errors.all();
      assert.equal(rows.length, index + 1);
      z.object({
        capability: z.literal(name),
        outcome: z.literal("error"),
        error_code: z.literal(expected),
        duration_ms: z.int().nonnegative(),
      }).parse(rows[index]);
    }
    const inspect = services.query.inspectRecords;
    services.query.inspectRecords = (async () => ({ rows: [], truncated: false })) as never;
    try {
      const badSummary = await rpcResult(
        await rpc(base, "tools/call", {
          name: "show_record_card",
          arguments: { run_id: "r1", column: "n", cell_coordinates: {} },
        }),
      );
      assert.equal(badSummary.isError, true);
      const rows = errors.all();
      assert.equal(rows.length, cases.length + 1);
      z.object({
        capability: z.literal("show_record_card"),
        outcome: z.literal("error"),
        error_code: z.literal("VALIDATION_ERROR"),
        duration_ms: z.int().nonnegative(),
      }).parse(rows.at(-1));
    } finally {
      services.query.inspectRecords = inspect;
    }
    const unknown = await rpcEnvelope(
      await rpc(base, "tools/call", { name: "unknown_tool", arguments: {} }),
    );
    assert.ok(unknown.error);
    assert.equal(errors.all().length, cases.length + 1);
  });
});

test("MCP batch calls record validation outcomes independently", async () => {
  await fixture(false, async ({ base, db }) => {
    const calls = [
      { name: "search_catalog", arguments: {} },
      { name: "search_catalog", arguments: { terms: 1 } },
      { name: "show_result_card", arguments: {} },
    ];
    const response = await post(
      base,
      "/mcp",
      calls.map((params, id) => ({ id, jsonrpc: "2.0", method: "tools/call", params })),
      { Accept: "application/json, text/event-stream" },
    );
    assert.equal(response.status, 200, await response.text());
    const rows = db
      .prepare("SELECT capability, outcome, error_code FROM usage_log ORDER BY capability, outcome")
      .all();
    assert.deepEqual(
      rows.map((row) => Object.assign({}, row)),
      [
        { capability: "search_catalog", outcome: "error", error_code: "VALIDATION_ERROR" },
        { capability: "search_catalog", outcome: "ok", error_code: null },
        { capability: "show_result_card", outcome: "error", error_code: "VALIDATION_ERROR" },
      ],
    );
  });
});

test("Open mode serves MCP tools, widgets and CSV exports over Streamable HTTP", async () => {
  assert.throws(() => readConfig({}), /PA_AUTH_SECRET/);
  await fixture(false, async ({ base, db, webDir, services }) => {
    assert.equal((await json(await fetch(`${base}/readyz`))).ok, true);
    const list = await rpcResult(await rpc(base, "tools/list", {}));
    for (const tool of list.tools) {
      assert.equal(tool.inputSchema.type, "object", tool.name);
      for (const combinator of ["anyOf", "oneOf", "allOf"])
        assert.equal(Object.hasOwn(tool.inputSchema, combinator), false, tool.name);
    }
    const runQueryTool = list.tools.find((t: { name: string }) => t.name === "run_query");
    assert.match(runQueryTool.inputSchema.properties.query.properties.org_filter.description, /\S/);
    type JsonSchema = {
      properties: Record<string, JsonSchema & { const?: string }>;
      oneOf: JsonSchema[];
      enum?: string[];
      required?: string[];
    };
    const metricColumn = (
      runQueryTool.inputSchema.properties.query.properties.columns.items as JsonSchema
    ).oneOf.find((option) => option.properties.kind.const === "metric");
    const columnTimes = metricColumn?.properties.time.oneOf ?? [];
    assert.ok(columnTimes.length);
    for (const option of columnTimes) {
      assert.equal(Object.hasOwn(option.properties, "compare"), false);
      if (option.properties.grain) assert.deepEqual(option.properties.grain.enum, ["total"]);
    }
    const selections = columnTimes.find((option) => option.properties.kind.const === "observation")
      ?.properties.selection.oneOf;
    assert.deepEqual(selections?.map((option) => option.properties.kind.const).sort(), [
      "as_of",
      "latest",
      "occurrence",
    ]);
    assert.ok(selections?.every((option) => !Object.hasOwn(option.properties, "compare_id")));
    const sorts = (runQueryTool.inputSchema.properties.query.properties.sort as JsonSchema).oneOf;
    assert.deepEqual(
      sorts.map((option) => [option.properties.kind.const, Object.keys(option.properties).sort()]),
      [
        ["dimension", ["dimension", "direction", "kind", "limit"]],
        ["column", ["column", "direction", "kind", "limit"]],
      ],
    );
    const sortLimit = (kind: string) =>
      sorts.find((option) => option.properties.kind.const === kind)?.properties.limit;
    assert.deepEqual(Object.keys(sortLimit("dimension")?.properties ?? {}), ["count"]);
    assert.deepEqual(Object.keys(sortLimit("column")?.properties ?? {}).sort(), ["count", "level"]);
    assert.deepEqual(sortLimit("column")?.required, ["count"]);
    const recordCard = list.tools.find((t: { name: string }) => t.name === "show_record_card");
    assert.deepEqual(Object.keys(recordCard.inputSchema.properties).sort(), [
      "cell_coordinates",
      "column",
      "run_id",
      "summary",
    ]);
    const names = list.tools.map((t: { name: string }) => t.name);
    assert.equal(names.length, 10);
    for (const tool of list.tools) {
      assert.equal(tool.annotations.openWorldHint, false);
      assert.ok(tool.outputSchema);
      assert.match(tool.title, /\p{Script=Han}/u, tool.name);
      assert.equal(
        tool._meta["openai/widgetAccessible"],
        ["inspect_records", "export_csv"].includes(tool.name) ? true : undefined,
      );
    }
    const card = list.tools.find((t: { name: string }) => t.name === "show_result_card");
    assert.equal(card.annotations.readOnlyHint, true);
    assert.equal(card.annotations.idempotentHint, true);
    assert.equal(card._meta["openai/outputTemplate"], card._meta.ui.resourceUri);
    for (const tool of list.tools.filter((t: { name: string }) => t.name.startsWith("show_")))
      assert.equal(tool._meta["ui/resourceUri"], tool._meta.ui.resourceUri);
    const annotations = (name: string) =>
      list.tools.find((t: { name: string }) => t.name === name).annotations;
    assert.deepEqual(annotations("find_reports"), {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    assert.deepEqual(annotations("manage_report"), {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    });
    const call = async (name: string, input: unknown) => {
      assert.ok(names.includes(name));
      const r = await rpcResult(await rpc(base, "tools/call", { name, arguments: input }));
      assert.ok(!r.isError, JSON.stringify(r.content));
      return r.structuredContent;
    };
    assert.ok((await call("search_catalog", { terms: ["org"] })).dimensions.length);
    assert.equal((await call("list_dimension_values", { dimension: "org" })).values.length, 2);
    const customTitle = "Caller title for private work";
    const run = await call("run_query", {
      query: {
        ...query,
        org_filter: { department_ids: ["p"] },
        columns: [{ kind: "metric", key: "n", metric: "n", title: customTitle }],
      },
    });
    assert.equal(run.result.rows[0].n, 2);
    assert.equal(run.explore_url, `${base}/explore?from_run=${run.run_id}`);
    assert.deepEqual(
      list.tools.find((t: { name: string }) => t.name === "inspect_records")._meta.ui.visibility,
      ["app"],
    );
    const cell = { column: "n", cell_coordinates: { org: "org" } };
    for (const [name, args] of [
      ["inspect_records", { ...cell, source: { kind: "run", run_id: run.run_id } }],
      ["show_record_card", { ...cell, run_id: run.run_id }],
    ] as const) {
      const result = await rpcResult(await rpc(base, "tools/call", { name, arguments: args }));
      assert.equal(result.structuredContent.total_matched, 2);
      assert.equal(result._meta.payload.rows.length, 2);
      assert.deepEqual(
        result._meta.locator,
        name === "show_record_card" ? { ...cell, run_id: run.run_id } : undefined,
      );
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
    const exportTool = await rpcResult(
      await rpc(base, "tools/call", {
        name: "export_csv",
        arguments: { run_id: run.run_id },
      }),
    );
    assert.ok(!exportTool.isError);
    const exported = exportTool.structuredContent;
    assert.ok(
      exportTool.content.some(
        (item: { type: string; uri?: string }) =>
          item.type === "resource_link" && item.uri === exported.resource_uri,
      ),
    );
    const { resourceTemplates } = await rpcResult(await rpc(base, "resources/templates/list", {}));
    assert.ok(
      resourceTemplates.some(
        (template: { name: string; uriTemplate: string; mimeType: string }) =>
          template.name === "export_csv" &&
          template.uriTemplate === "pa://export/{ticket}" &&
          template.mimeType === "text/csv; charset=utf-8",
      ),
    );
    const exportedResource = await rpcResult(
      await rpc(base, "resources/read", { uri: exported.resource_uri }),
    );
    assert.equal(exportedResource.contents[0].mimeType, "text/csv; charset=utf-8");
    assert.match(exportedResource.contents[0].text, /org/);
    const csv = await fetch(exported.download_url);
    assert.equal(csv.headers.get("cache-control"), "no-store");
    const body = await csv.text();
    assert.match(body, /org,2/);
    assert.doesNotMatch(body, /=1[+]1/);
    const report = await call("manage_report", {
      operation: {
        action: "save",
        name: "MCP",
        visibility: "shared",
        source: { kind: "query", query },
      },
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
    const usage = services.usage.summary(localAdmin, { capability: "show_result_card" });
    assert.equal(usage.recent_logs[0].subject_label, "Measure、org");
    assert.ok(!JSON.stringify(db.prepare("SELECT * FROM usage_log").all()).includes(customTitle));
    assert.equal(db.prepare("SELECT id FROM query_run").all().length, 1);
    assert.deepEqual(
      {
        ...(db
          .prepare("SELECT row_count FROM export_audit WHERE outcome='downloaded'")
          .get() as object),
      },
      { row_count: run.result.rows.length },
    );
    const invalidInput = await rpcResult(
      await rpc(base, "tools/call", {
        name: "list_dimension_values",
        arguments: { dimension: 123 },
      }),
    );
    assert.equal(invalidInput.isError, true);
    assert.match(
      invalidInput.content[0].text,
      /^Input validation error: Invalid arguments for tool list_dimension_values: .*[\u4e00-\u9fff]/,
    );
    const saved = report.reports[0];
    assert.throws(
      () => services.reports.restoreRevision(localAdmin, saved.id, 1, 2),
      /文档版本已更新/,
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
    const found = await call("find_reports", { search: "MCP" });
    assert.equal(found.reports[0].id, saved.id);
    assert.equal(db.prepare("SELECT DISTINCT capability FROM usage_log").all().length, 10);
    assert.deepEqual(
      { ...(db.prepare("SELECT outcome,row_count FROM record_projection_audit").get() as object) },
      { outcome: "ok", row_count: 2 },
    );
    assert.deepEqual(
      db
        .prepare("SELECT outcome FROM export_audit ORDER BY id")
        .all()
        .map((r) => (r as { outcome: string }).outcome),
      ["created", "downloaded", "downloaded"],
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
    const authorization = {
      role: "viewer" as const,
      orgScope: { kind: "all" as const },
      sensitiveScopes: [],
    };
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
    const userTwo = await services.users.create(principal, {
      ...authorization,
      name: "Second caller",
      email: "second@example.com",
      password,
    });
    const second = {
      ...principal,
      ...authorization,
      userId: userTwo.id,
      name: userTwo.name,
      email: userTwo.email,
    } as const;
    for (const caller of [principal, principal, second])
      services.feedback.submit(caller, { ask: "Shared feedback" });
    services.feedback.submit(second, { ask: "Other feedback" });
    services.feedback.resolve(principal, "Other feedback", {
      status: "rejected",
      note: "Out of scope",
    });
    const pageOne = await services.feedback.listGrouped(principal, {
      sort: "count",
      order: "desc",
      limit: 1,
    });
    assert.deepEqual([pageOne.total, pageOne.limit, pageOne.offset], [2, 1, 0]);
    assert.equal(pageOne.groups[0].count, 3);
    assert.deepEqual(
      new Set(
        pageOne.groups[0].callers?.map(({ user_id, name, email }) =>
          [user_id, name, email].join("/"),
        ),
      ),
      new Set([
        [user.id, user.name, user.email].join("/"),
        [second.userId, second.name, second.email].join("/"),
      ]),
    );
    const pageTwo = await services.feedback.listGrouped(principal, {
      sort: "status",
      order: "asc",
      offset: 1,
      limit: 1,
    });
    assert.equal(pageTwo.groups[0].status, "rejected");
    assert.equal((await services.feedback.listGrouped(principal, { status: "open" })).total, 1);
    await services.users.setBanned(principal, second.userId, true);
    assert.equal(
      (await services.users.list(principal, { sort: "banned", order: "desc" })).users[0].id,
      second.userId,
    );
    assert.equal(
      (await services.users.list(principal, { sort: "banned", order: "asc" })).users[0].id,
      principal.userId,
    );

    const edited = services.reports.create(principal, { name: "Authenticated report", query });
    const [revision] = await services.reports.listRevisions(principal, edited.id);
    assert.equal(revision.editor_name, principal.name);
    assert.equal(revision.editor_email, principal.email);

    const run = await services.query.runQuery(principal, query);
    const ticket = services.query.createExportTicket(principal, { run_id: run.run_id });
    assert.match(await (await fetch(ticket.download_url, { headers: own })).text(), /org/);
    assert.equal((await rpc(base, "resources/read", { uri: ticket.resource_uri })).status, 401);
    const resource = await rpcResult(
      await rpc(base, "resources/read", { uri: ticket.resource_uri }, token),
    );
    assert.match(resource.contents[0].text, /org/);
    const otherSession = await post(base, "/api/auth/sign-in/email", {
      email: second.email,
      password,
    });
    assert.equal(otherSession.status, 403);
    await services.users.setBanned(principal, second.userId, false);
    const otherKey = await services.keys.create(second, { name: "Other key" });
    const inaccessible = await rpcEnvelope(
      await rpc(base, "resources/read", { uri: ticket.resource_uri }, otherKey.key),
    );
    assert.match(inaccessible.error.message, /导出凭证不存在/);
    assert.match(
      await (
        await fetch(ticket.download_url, { headers: { Authorization: `Bearer ${key.key}` } })
      ).text(),
      /org/,
    );
    await assert.rejects(
      services.users.setBanned(principal, user.id, true),
      /不能停用当前登录账号/,
    );
    const revoke = await services.keys.create(principal, { name: "Revoke" });
    await services.keys.revoke(principal, revoke.id);
    assert.equal((await rpc(base, "tools/list", {}, revoke.key)).status, 401);
    await services.users.updateAuthorization(localAdmin, user.id, {
      role: "viewer",
      orgScope: { kind: "scoped", organizations: ["org"] },
      sensitiveScopes: [],
    });
    assert.equal((await current()).role, "viewer");
    await assert.rejects(services.users.list(await current()), /当前账号无权执行此操作/);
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
    await ctx.internalAdapter.deleteUser(second.userId);
    const feedback = await services.feedback.listGrouped(principal, { sort: "count" });
    assert.deepEqual(
      feedback.groups[0].callers?.map((caller) => caller.user_id),
      [principal.userId],
    );
  }));
test("Unprovisioned accounts default to empty scope, expired bans and bootstrap admins resolve", () =>
  withSample(async (engine) => {
    const db = await openSqlite(":memory:");
    try {
      await migrateDatabase(db);
      const u = { id: "example", email: "u@example.com", name: "U" };
      assert.deepEqual(
        resolvePrincipalFromUser(db, u, semanticGovernance(engine.catalog)).orgScope,
        {
          kind: "scoped",
        },
      );
      assert.equal(
        resolvePrincipalFromUser(db, { ...u, role: "admin" }, semanticGovernance(engine.catalog))
          .role,
        "admin",
      );
      assert.throws(
        () =>
          resolvePrincipalFromUser(db, { ...u, banned: true }, semanticGovernance(engine.catalog)),
        UnauthorizedError,
      );
    } finally {
      db.close();
    }
  }));

test("MCP limits model rows while cards, report saves from runs, and CSV retain the full result", () =>
  fixture(
    false,
    async ({ base, services }) => {
      const large: SemanticQuery = {
        ...query,
        dimensions: ["segment"],
        org_filter: { organizations: ["org"] },
        sort: { kind: "column", column: "n", direction: "desc" },
      };
      const call = async (name: string, args: unknown) =>
        rpcResult(await rpc(base, "tools/call", { name, arguments: args }));
      const full = await call("run_query", {
        query: large,
        presentation: { type: "table", columns: [] },
      });
      assert.ok(!full.isError, JSON.stringify(full.content));
      const run = full.structuredContent;
      assert.equal(run.result.rows.length, 200);
      assert.equal(run.total_rows, 263);
      assert.equal(run.truncated_for_model, true);
      const ranked = await call("run_query", {
        query: {
          ...large,
          columns: [{ kind: "metric", key: "dimension", metric: "n" }],
          sort: { kind: "column", column: "dimension", direction: "desc", limit: { count: 3 } },
        },
        presentation: { type: "table", columns: [] },
      });
      assert.ok(!ranked.isError, JSON.stringify(ranked.content));
      assert.equal(ranked.structuredContent.result.rows.length, 3);
      const card = await call("show_result_card", { run_id: run.run_id });
      assert.equal(card._meta.payload.result.rows.length, 263);
      assert.deepEqual(card._meta.payload.result.rows.slice(0, 200), run.result.rows);
      assert.ok(!Object.hasOwn(card.structuredContent, "result"));
      assert.equal(services.query.getQueryRun(localAdmin, run.run_id).metadata.row_count, 263);

      const saved = await call("manage_report", {
        operation: {
          action: "save",
          name: "From run",
          source: { kind: "run", run_id: run.run_id },
        },
      });
      assert.ok(!saved.isError, JSON.stringify(saved.content));
      const report = saved.structuredContent.reports[0];
      assert.deepEqual(report.query_ir, large);
      assert.deepEqual(report.presentation, { type: "table", columns: [] });
      const explicit = await call("manage_report", {
        operation: {
          action: "save",
          name: "Custom view",
          source: { kind: "run", run_id: run.run_id },
          presentation: { type: "bar", x: "segment" },
        },
      });
      assert.deepEqual(explicit.structuredContent.reports[0].presentation, {
        type: "bar",
        x: "segment",
      });
      const ofTwoSources = await call("manage_report", {
        operation: {
          action: "save",
          name: "Invalid",
          source: { kind: "run", run_id: run.run_id, query },
        },
      });
      assert.ok(ofTwoSources.isError);
      const lineStack = await call("run_query", {
        query,
        presentation: { type: "line", stack: true },
      });
      assert.ok(lineStack.isError);
      const scoped = { ...query, org_filter: { department_ids: ["p"] } };
      const replacement = await call("run_query", {
        query: scoped,
        presentation: { type: "bar", x: "org" },
      });
      const updated = await call("manage_report", {
        operation: {
          action: "update",
          report_id: report.id,
          if_revision: 1,
          source: { kind: "run", run_id: replacement.structuredContent.run_id },
        },
      });
      assert.deepEqual(updated.structuredContent.reports[0].query_ir, scoped);
      assert.deepEqual(updated.structuredContent.reports[0].presentation, {
        type: "bar",
        x: "org",
      });
      const runId = replacement.structuredContent.run_id;
      const stored = services.query.getQueryRun(localAdmin, runId);
      assert.deepEqual(stored.query.org_filter, scoped.org_filter);
      assert.equal(Object.hasOwn(stored.metadata, "org_filter"), false);
      const board = services.boards.create(localAdmin, { name: "Scoped tile" });
      services.boards.addReport(localAdmin, board.id, report.id, board.revision);
      assert.deepEqual(services.boards.tileQuery(localAdmin, board.id, report.id).query, scoped);
      const tile = await services.boards.runTile(localAdmin, board.id, report.id);
      assert.deepEqual(tile.query, scoped);
      assert.equal(tile.result.rows[0].n, 263);
      assert.deepEqual(
        (
          await services.boards.runTile(localAdmin, board.id, report.id, {
            org_filter: { organizations: ["outside"] },
          })
        ).result.rows,
        [],
      );
      const projection = await services.query.inspectRecords(localAdmin, {
        source: { kind: "run", run_id: tile.run_id },
        column: "n",
        cell_coordinates: { org: "org" },
      });
      assert.equal(projection.total_matched, 263);
      const archived = await call("manage_report", {
        operation: { action: "archive", report_id: report.id, if_revision: 2 },
      });
      assert.equal(archived.structuredContent.reports[0].revision, 3);
      assert.equal(
        (await call("find_reports", { scope: "archived" })).structuredContent.reports[0].id,
        report.id,
      );
      const restored = await call("manage_report", {
        operation: { action: "restore", report_id: report.id, if_revision: 3 },
      });
      assert.equal(restored.structuredContent.reports[0].revision, 4);
      assert.equal(
        (await call("find_reports", { scope: "archived" })).structuredContent.reports.length,
        0,
      );
      const exportResult = await call("export_csv", { run_id: run.run_id });
      const contents = await rpcResult(
        await rpc(base, "resources/read", { uri: exportResult.structuredContent.resource_uri }),
      );
      assert.equal(contents.contents[0].text.trim().split("\n").length, 264);
    },
    263,
  ));

test("MCP CSV resources count streamed UTF-8 bytes and cancel above 10 MiB", () =>
  fixture(false, async ({ base, services }) => {
    const max = 10 * 1024 * 1024;
    const chunk = new TextEncoder().encode("中".repeat(Math.floor(max / 3)));
    const overflow = new Uint8Array([0x61, 0x62]);
    const uri = "pa://export/test";
    let cancelled = 0;
    let pulled = 0;
    function stream(tail: Uint8Array) {
      const chunks = [chunk.subarray(0, 1), chunk.subarray(1), tail];
      let index = 0;
      return new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulled++;
            if (index < chunks.length) controller.enqueue(chunks[index++]);
            else controller.close();
          },
          cancel() {
            cancelled++;
          },
        },
        { highWaterMark: 0 },
      );
    }
    services.query.downloadExport = async () => stream(overflow.subarray(0, 1));
    const success = await rpcResult(await rpc(base, "resources/read", { uri }));
    assert.equal(Buffer.byteLength(success.contents[0].text, "utf8"), max);
    assert.ok(success.contents[0].text.startsWith("中"));
    assert.equal(cancelled, 0);
    pulled = 0;
    services.query.downloadExport = async () => stream(overflow);
    const rejected = await rpcEnvelope(await rpc(base, "resources/read", { uri }));
    assert.match(rejected.error.message, /10 MiB.*download_url/);
    assert.equal(cancelled, 1);
    assert.equal(pulled, 3);

    const http = await fetch(`${base}/export/test`);
    assert.equal(http.status, 200);
    assert.equal((await http.arrayBuffer()).byteLength, max + 1);
    assert.equal(cancelled, 1);
  }));
