import { KernelBoardService } from "../src/kernel/boards.ts";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { unlink } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { test } from "bun:test";
import { z } from "zod";
import type { AgentModelProvider } from "../src/agent/index.ts";
import { createLoginMailer } from "../src/core/login_mail.ts";
import { readConfig } from "../src/config.ts";
import {
  type Accounts,
  API_KEY_RATE_LIMIT_MAX,
  API_KEY_RATE_LIMIT_WINDOW_MS,
  localAdmin,
  openAuth,
  resolvePrincipalFromUser,
} from "../src/core/auth.ts";
import { REQUEST_BODY_LIMIT } from "../src/interfaces/protocol_handlers.ts";
import { ExportTicketStore } from "../src/kernel/export_tickets.ts";
import type { KernelService } from "../src/kernel/service.ts";
import { createKernelToolSurface } from "../src/kernel/tools.ts";
import { UnauthorizedError } from "../src/platform/errors.ts";
import type { AgentEvent } from "../src/protocol/index.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import { agentFor, call as callTool, say, scripted, untilAborted } from "./agent_fixture.ts";
import { PACK_IDS, VINTAGE_1, withKernel } from "./kernel_fixture.ts";
import { protocolFixture } from "./protocol_fixture.ts";

const MODEL_TOOLS = [
  "board",
  "catalog",
  "certify_metric",
  "create_export",
  "define_metric",
  "explain",
  "lookup",
  "query",
  "save_view",
];
const APP_TOOLS = [
  "compare_baseline",
  "explain_card",
  "export_csv",
  "list_dimension_values",
  "metric_recipe",
  "rerun_card",
];
const HEADCOUNT = { metrics: ["headcount_by_org"], clock: "2026-10" };

interface Harness {
  base: string;
  db: SqliteDatabase;
  service: KernelService;
  webDir: string;
  accounts?: Accounts;
  identity: ReturnType<typeof protocolFixture>["identity"];
  services: ReturnType<typeof protocolFixture>["services"];
}

/**
 * Serves the real protocol handlers over a Node HTTP server, streaming response bodies as they
 * are produced; `secure` enables accounts, `provider` configures the built-in agent.
 */
async function fixture(
  options: {
    secure: boolean;
    provider?: AgentModelProvider;
    oauthCimd?: string;
    mailer?: import("../src/core/login.ts").LoginDependencies["mailer"];
  },
  fn: (h: Harness) => Promise<void>,
) {
  await withKernel(async ({ db, service, dir, webDir }) => {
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
        const reader = response.body?.getReader();
        for (let next = await reader?.read(); next && !next.done; next = await reader?.read())
          res.write(next.value);
        res.end();
      } catch (error) {
        res.destroy(error instanceof Error ? error : undefined);
      }
    }).listen(0, "127.0.0.1");
    let accounts: Accounts | undefined;
    try {
      if (!server.listening) await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const base = `http://127.0.0.1:${address.port}`;
      const config = readConfig({
        PA_BASE_URL: base,
        PA_OAUTH_CIMD: options.oauthCimd,
        ...(options.mailer && {
          PA_AUTH_MODE: "email_otp",
          PA_AUTH_EMAIL_ALLOWED_DOMAINS: "example.test, example.com",
          PA_SMTP_HOST: "smtp.example.test",
          PA_SMTP_FROM: "pa@example.test",
        }),
        PA_WEB_DIR: webDir,
        PA_SERVER_DATA_DIR: dir,
        PA_ALLOWED_ORIGINS: "https://host.example",
        ...(options.secure
          ? { PA_AUTH_SECRET: randomBytes(32).toString("hex") }
          : { PA_ALLOW_OPEN: "1" }),
      });
      const authErrors: string[] = [];
      accounts = options.secure
        ? await openAuth(
            config,
            {
              level: "warn",
              log: (_level, message, ...args) => {
                if (
                  message === "Failed to validate API key:" &&
                  ["INVALID_API_KEY", "RATE_LIMITED"].includes(args[0]?.body?.code)
                )
                  return;
                authErrors.push(message);
              },
            },
            { appDb: db, mailer: options.mailer },
          )
        : undefined;
      const exports = { baseUrl: config.baseUrl, tickets: new ExportTicketStore() };
      const agent =
        options.provider &&
        agentFor(service, db, options.provider, {
          surface: createKernelToolSurface({
            kernel: service,
            boards: new KernelBoardService({ db, kernel: service }),
            exports,
          }),
          resolvePrincipal: (userId) => identity.resolvePrincipal(userId),
        });
      const { identity, services, handlers } = protocolFixture(
        config,
        db,
        service,
        accounts,
        agent,
        exports,
      );
      handle = async (request, peer) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/mcp") return handlers.handleMcp(request, peer);
        if (pathname.startsWith("/api/agent/")) return handlers.handleAgentTurns(request, peer);
        if (pathname.startsWith("/api/exports/"))
          return handlers.handleExportDownload(request, peer);
        if (pathname.startsWith("/.well-known/")) return handlers.handleWellKnown(request, peer);
        if (pathname.startsWith("/api/auth/")) return handlers.handleAuth(request, peer);
        if (pathname === "/readyz") return handlers.handleReadyz(request, peer);
        if (pathname === "/healthz") return handlers.handleHealthz();
        return new Response(null, { status: 404 });
      };
      await fn({ base, db, service, webDir, accounts, identity, services });
      assert.deepEqual(authErrors, []);
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        if ("closeAllConnections" in server) server.closeAllConnections();
      });
      accounts?.db.close();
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
    body: typeof input === "string" ? input : JSON.stringify(input),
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
      : (body
          .split("\n")
          .find((l) => l.startsWith("data:"))
          ?.slice(5) ?? "{}"),
  );
}
async function rpcResult(response: Response) {
  const data = await rpcEnvelope(response);
  assert.ok(!data.error, JSON.stringify(data.error));
  return data.result;
}
const toolCall = async (base: string, name: string, args: unknown, token?: string) =>
  rpcResult(await rpc(base, "tools/call", { name, arguments: args }, token));

/** Parses SSE text, checking each frame's event name mirrors its payload type. */
const frames = (text: string) =>
  text
    .split("\n\n")
    .filter(Boolean)
    .map((frame) => {
      const fields = Object.fromEntries(
        frame
          .split("\n")
          .map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 2)]),
      );
      const event = JSON.parse(fields.data!) as AgentEvent;
      assert.equal(fields.event, event.type);
      return { id: fields.id === undefined ? undefined : Number(fields.id), event };
    });
async function sseEvents(response: Response): Promise<AgentEvent[]> {
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
  return frames(await response.text()).map(({ event }) => event);
}
const startTurn = (base: string, body: unknown, headers: Record<string, string> = {}) =>
  post(base, "/api/agent/turns", body, headers);
const followTurn = (base: string, turnId: number, headers: Record<string, string> = {}) =>
  fetch(`${base}/api/agent/turns/${turnId}/stream`, { headers });

async function oauthToken(
  base: string,
  login: string | ((query: string) => Promise<{ cookie: string; url: string }>),
) {
  let cookie = typeof login === "string" ? login : "";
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
  let consent = new URL(location, base);
  if (typeof login === "function") {
    assert.equal(consent.pathname, "/login");
    const result = await login(consent.search.slice(1));
    cookie = result.cookie;
    consent = new URL(result.url, base);
  }
  assert.equal(consent.pathname, "/consent");
  const details = await json(
    await post(base, "/api/auth/oauth2/public-client", {
      client_id: reg.client_id,
      oauth_query: consent.searchParams.toString(),
    }),
  );
  assert.equal(details.client_name, "PA test");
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

test("open mode serves the kernel tools and Crystal widget over Streamable HTTP at /mcp", () =>
  fixture({ secure: false }, async ({ base, service, webDir }) => {
    assert.throws(() => readConfig({}), /PA_AUTH_SECRET/);
    assert.deepEqual(await json(await fetch(`${base}/healthz`)), { ok: true });
    assert.deepEqual(await json(await fetch(`${base}/readyz`)), { ok: true });

    const { tools } = await rpcResult(await rpc(base, "tools/list", {}));
    assert.deepEqual(
      tools.map((t: { name: string }) => t.name).sort(),
      [...APP_TOOLS, ...MODEL_TOOLS].sort(),
    );
    for (const tool of tools) {
      assert.equal(tool.inputSchema.type, "object", tool.name);
      assert.match(tool.title, /\p{Script=Han}/u, tool.name);
      assert.deepEqual(tool._meta.securitySchemes, [{ type: "noauth" }], tool.name);
      assert.equal(tool.annotations.openWorldHint, false, tool.name);
      if (APP_TOOLS.includes(tool.name)) assert.equal(tool.annotations.readOnlyHint, true);
      if (APP_TOOLS.includes(tool.name)) assert.deepEqual(tool._meta.ui.visibility, ["app"]);
    }

    const discovered = await toolCall(base, "catalog", {});
    assert.equal(discovered.structuredContent.publication_version, VINTAGE_1);
    const analyzed = await toolCall(base, "query", HEADCOUNT);
    assert.ok(!analyzed.isError, JSON.stringify(analyzed.content));
    const runId = analyzed.structuredContent.run_id as string;
    const card = analyzed;
    assert.equal(card._meta.payload.trust_badge, "certified");
    assert.ok(card._meta.widget_context.dimensions.length > 0);
    assert.ok(!JSON.stringify(card._meta.widget_context).includes("employee_name"));
    const widgetToken = card._meta.widget_token as string;
    assert.equal(typeof widgetToken, "string");
    assert.equal(
      JSON.stringify([card.content, card.structuredContent]).includes(widgetToken),
      false,
    );

    // Real-name drilldown is physically absent from /mcp; aggregate app tools require widget_token.
    const drillAttempt = await rpcEnvelope(
      await rpc(base, "tools/call", {
        name: "inspect_records",
        arguments: { run_id: runId, measure: "headcount", row: 0 },
      }),
    );
    assert.ok(drillAttempt.error ?? drillAttempt.result?.isError);
    const missingToken = await toolCall(base, "export_csv", { run_id: runId });
    assert.equal(missingToken.isError, true);
    assert.equal(JSON.parse(missingToken.content[0].text).code, "FORBIDDEN");
    const exported = await toolCall(base, "export_csv", {
      run_id: runId,
      widget_token: widgetToken,
    });
    assert.equal(exported.isError, undefined, JSON.stringify(exported));
    assert.match(exported._meta.payload.content, /Org A,6/);

    assert.equal((await toolCall(base, "query", { mode: "certified" })).isError, true);
    const unknown = await rpcEnvelope(
      await rpc(base, "tools/call", { name: "run_query", arguments: {} }),
    );
    assert.ok(unknown.error ?? unknown.result?.isError);

    const widget = await rpcResult(
      await rpc(base, "resources/read", { uri: "ui://pa-studio/crystal.html" }),
    );
    assert.deepEqual(
      widget.contents.map((c: { uri: string; mimeType: string; text: string }) => [
        c.uri,
        c.mimeType,
        c.text,
      ]),
      [["ui://pa-studio/crystal.html", "text/html;profile=mcp-app", "<title>crystal</title>"]],
    );
    await unlink(join(webDir, "widget", "crystal.html"));
    const missing = await rpcEnvelope(
      await rpc(base, "resources/read", { uri: "ui://pa-studio/crystal.html" }),
    );
    assert.match(missing.error.message, /卡片资源尚未构建/);

    // Every MCP execution lands in the kernel audit log under the resolved principal.
    const audit = service.audit.getAuditOverview(localAdmin);
    assert.ok(audit.by_action.some((a) => a.action === "query" && a.errors === 0));
    assert.ok(audit.by_action.some((a) => a.action === "export_csv" && a.errors === 0));
    assert.deepEqual(
      audit.by_user.map((u) => u.user_id),
      [localAdmin.userId],
    );
  }));

test("protocol handlers enforce origin, CORS, methods, body limits and security headers", () =>
  fixture({ secure: false }, async ({ base }) => {
    const foreign = await post(
      base,
      "/mcp",
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      {
        Origin: "https://evil.example",
        Accept: "application/json, text/event-stream",
      },
    );
    assert.equal(foreign.status, 403);
    assert.deepEqual(await foreign.json(), {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32000, message: "请求来源未获授权" },
    });
    assert.equal(foreign.headers.get("access-control-allow-origin"), null);

    const preflight = await fetch(`${base}/mcp`, {
      method: "OPTIONS",
      headers: { Origin: "https://host.example" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "https://host.example");
    assert.equal(preflight.headers.get("access-control-allow-credentials"), "true");
    assert.match(preflight.headers.get("access-control-expose-headers") ?? "", /MCP-Session-Id/);

    const listed = await rpc(base, "tools/list", {});
    assert.equal(listed.headers.get("cache-control"), "no-cache, no-store, no-transform");
    assert.equal(listed.headers.get("x-content-type-options"), "nosniff");
    assert.equal(listed.headers.get("referrer-policy"), "no-referrer");

    const put = await fetch(`${base}/mcp`, { method: "PUT", headers: { Origin: base } });
    assert.equal(put.status, 405);
    assert.equal(put.headers.get("allow"), "GET, POST, DELETE");
    assert.equal((await fetch(`${base}/api/agent/turns`, { method: "PUT" })).status, 405);

    const oversized = await post(base, "/api/agent/turns", "x".repeat(REQUEST_BODY_LIMIT + 1));
    assert.equal((await json(oversized, 413)).error.code, "LIMIT_EXCEEDED");

    // Without accounts there is no OAuth metadata, and no auth endpoints.
    assert.equal((await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).status, 404);
    assert.equal((await post(base, "/api/auth/sign-in/email", {})).status, 404);
  }));

test("/api/agent/turns answers 503 without a configured model and streams SSE with one", async () => {
  await fixture({ secure: false }, async ({ base }) => {
    const unavailable = await startTurn(base, { message: "现在有多少人？" });
    assert.equal(unavailable.headers.get("cache-control"), "no-store");
    const body = await json(unavailable, 503);
    assert.equal(body.error.code, "SERVICE_UNAVAILABLE");
    assert.match(body.error.message, /未配置内置智能体模型/);
  });

  const { provider, requests } = scripted([
    () => [say("先查看工作区。"), callTool("catalog", {})],
    () => [callTool("query", HEADCOUNT)],
    () => [say("Org A 在职 6 人。")],
  ]);
  await fixture({ secure: false, provider }, async ({ base, db }) => {
    const wrongType = await post(base, "/api/agent/turns", "message=hi", {
      "Content-Type": "text/plain",
    });
    assert.equal((await json(wrongType, 415)).error.code, "VALIDATION_ERROR");

    const started = await json(await startTurn(base, { message: "Org A 现在有多少人？" }));
    const stream = await followTurn(base, started.turn_id);
    assert.equal(stream.headers.get("cache-control"), "no-cache, no-store, no-transform");
    const events = await sseEvents(stream);
    const statuses = events.flatMap((e) =>
      e.type === "tool_status" ? [`${e.tool}:${e.status}`] : [],
    );
    assert.deepEqual(statuses, [
      "catalog:running",
      "catalog:succeeded",
      "query:running",
      "query:succeeded",
    ]);
    const card = events.find((e) => e.type === "card_ref");
    assert.ok(card?.type === "card_ref");
    assert.equal(card.trust_badge, "certified");
    assert.equal(events.at(-1)?.type, "done");
    const snapshot = events.at(-2);
    assert.ok(snapshot?.type === "snapshot");
    assert.equal(snapshot.turn.content, "Org A 在职 6 人。");

    // The model saw exactly the MCP model tools and never an app-only drilldown surface.
    assert.deepEqual(
      requests[0]!.tools.map((t) => t.name).sort(),
      [...MODEL_TOOLS, "ask_user"].sort(),
    );
    const persisted = JSON.stringify([
      db.prepare("SELECT * FROM kernel_agent_turn").all(),
      requests.map((r) => r.messages),
    ]);
    assert.doesNotMatch(persisted, /Person \d\d/);

    const malformed = await startTurn(base, { session_id: started.session_id });
    assert.equal((await json(malformed, 400)).error.code, "VALIDATION_ERROR");
  });
});

test("a turn started over HTTP outlives its connection, resumes by event id and stops on request", () => {
  const { promise, resolve: release } = Promise.withResolvers<void>();
  const { provider } = scripted([
    async function* () {
      yield say("先说一半，");
      await promise;
      yield say("再说完。");
    },
    async function* (_request, signal) {
      yield say("部分回复");
      await untilAborted(signal);
    },
  ]);
  return fixture({ secure: false, provider }, async ({ base }) => {
    const turns = `${base}/api/agent/turns`;
    const start = (input: object) => post(base, "/api/agent/turns", input);
    const started = await json(await start({ message: "在职人数", idempotency_key: "k1" }));
    assert.deepEqual(Object.keys(started).sort(), ["session_id", "status", "title", "turn_id"]);
    assert.equal(started.status, "running");
    assert.deepEqual(
      await json(await start({ message: "在职人数", idempotency_key: "k1" })),
      started,
    );
    const busy = await start({ message: "再问", session_id: started.session_id });
    assert.equal((await json(busy, 409)).error.code, "SESSION_BUSY");

    const url = `${turns}/${started.turn_id}/stream`;
    const leaving = new AbortController();
    const reader = (await fetch(url, { signal: leaving.signal })).body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("先说一半") || !text.endsWith("\n\n"))
      text += decoder.decode((await reader.read()).value, { stream: true });
    leaving.abort();
    await reader.read().catch(() => {});
    const seen = frames(text).at(-1)!.id!;
    release();

    // The browser repeats the URL it first asked for, so the id it reports wins.
    const resumed = await fetch(`${url}?after_seq=0`, { headers: { "Last-Event-ID": `${seen}` } });
    assert.equal(resumed.headers.get("cache-control"), "no-cache, no-store, no-transform");
    const rest = frames(await resumed.text());
    const ids = rest.flatMap(({ id }) => id ?? []);
    assert.deepEqual(
      ids,
      ids.map((_, i) => seen + 1 + i),
    );
    const last = rest.slice(-2).map(({ event }) => event);
    assert.ok(last[0]?.type === "snapshot" && last[1]?.type === "done");
    assert.equal(last[0].turn.content, "先说一半，再说完。");

    const next = await json(await start({ message: "继续", session_id: started.session_id }));
    const cancel = (id: unknown) => post(base, `/api/agent/turns/${id}/cancel`, {});
    assert.equal((await json(await cancel(next.turn_id))).status, "cancelled");

    for (const [response, status] of [
      [await cancel(999), 404],
      [await fetch(`${turns}/999/stream`), 404],
      [await fetch(`${turns}/x/stream`), 404],
      [await fetch(`${turns}/${next.turn_id}/rows`), 404],
      [await fetch(`${url}?after_seq=-1`), 400],
      [await start({ message: "" }), 400],
      [await start({ message: "继续", handoff: { run_id: "missing" } }), 409],
      [await post(base, "/api/agent/turns", "x", { "Content-Type": "text/plain" }), 415],
    ] as const)
      assert.ok((await json(response, status)).error.message, String(status));
    const wrong = await fetch(turns);
    assert.deepEqual([wrong.status, wrong.headers.get("allow")], [405, "POST"]);
  });
});

test("suspending an account ends the turn it left running", () => {
  const { promise, resolve: release } = Promise.withResolvers<void>();
  const { provider, requests } = scripted([
    async function* () {
      await promise;
      yield callTool("query", HEADCOUNT);
    },
  ]);
  return fixture({ secure: true, provider }, async ({ base, db, services }) => {
    const password = randomBytes(18).toString("base64url"),
      email = "leaver@example.com";
    const user = await services.users.create(localAdmin, {
      name: "Leaver",
      email,
      password,
      role: "admin",
      orgScope: { kind: "all" },
      packIds: [PACK_IDS.full],
    });
    assert.equal((await post(base, "/api/agent/turns", { message: "你好" })).status, 401);
    const login = await post(base, "/api/auth/sign-in/email", { email, password });
    const cookie = login.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    assert.match(cookie, /(?:^|; )(?:__Secure-)?pa-studio\.session_token=/);
    await json(await post(base, "/api/agent/turns", { message: "在职人数" }, { cookie }));
    await services.users.setBanned(localAdmin, user.id, true);
    release();
    const outcome = () =>
      Object.values(
        db
          .prepare("SELECT status, error_code FROM kernel_agent_turn WHERE role = 'assistant'")
          .get() as Record<string, unknown>,
      );
    while (outcome()[0] === "running") await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(outcome(), ["failed", "PERMISSION_CHANGED"]);
    assert.equal(requests.length, 1);
  });
});

test("session, API key and OAuth authorize every entrance; revocation and bans apply live", () => {
  const { provider } = scripted([() => [say("你好")], () => [say("再见")]]);
  return fixture({ secure: true, provider }, async ({ base, services, accounts, identity }) => {
    assert.ok(accounts);
    const password = randomBytes(18).toString("base64url"),
      email = "fixture@example.com";
    const user = await services.users.create(localAdmin, {
      name: "Fixture",
      email,
      password,
      role: "admin",
      orgScope: { kind: "all" },
      packIds: [PACK_IDS.full],
    });
    const login = await post(base, "/api/auth/sign-in/email", { email, password });
    assert.equal(login.status, 200, await login.text());
    const cookie = login.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    assert.match(cookie, /(?:^|; )(?:__Secure-)?pa-studio\.session_token=/);
    assert.ok(cookie);
    const current = () => identity.session(new Headers({ cookie }));
    const principal = await current();
    assert.equal(principal.role, "admin");

    // /mcp demands a bearer credential and points clients at its protected-resource metadata.
    const anonymous = await rpc(base, "tools/list", {});
    assert.equal(anonymous.status, 401);
    assert.match(
      anonymous.headers.get("www-authenticate") ?? "",
      /resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource\/mcp"/,
    );
    const key = await services.keys.create(principal, { name: "Agent", expires_in_days: 30 });
    assert.match(key.key, /^pa_/);
    assert.ok(key.expires_at);
    assert.ok(
      Math.abs(Date.parse(key.expires_at) - Date.parse(key.created_at) - 30 * 86400000) < 2000,
    );
    const keys = await services.keys.list(principal);
    assert.equal(keys[0]?.id, key.id);
    assert.ok(!("key" in keys[0]!));
    const token = await oauthToken(base, cookie);
    for (const credential of [key.key, token]) {
      const { tools } = await rpcResult(await rpc(base, "tools/list", {}, credential));
      assert.equal(tools.length, MODEL_TOOLS.length + APP_TOOLS.length);
      assert.deepEqual(tools[0]._meta.securitySchemes, [{ type: "oauth2", scopes: ["mcp"] }]);
      const workspace = await toolCall(base, "catalog", {}, credential);
      assert.equal(workspace.structuredContent.publication_version, VINTAGE_1);
    }

    // A download link needs no credential of its own, and answers to the account's live grant.
    const { structuredContent: counted } = await toolCall(base, "query", HEADCOUNT, key.key);
    const exportLink = async () => {
      const made = await toolCall(base, "create_export", { run_id: counted.run_id }, key.key);
      return made.structuredContent.download_url as string;
    };
    const downloaded = await fetch(await exportLink());
    assert.equal(downloaded.status, 200);
    assert.match(await downloaded.text(), /Org A,6/);
    const outstanding = await exportLink();

    // The agent route is a browser surface: only the session cookie authorizes it.
    assert.equal((await startTurn(base, { message: "你好" })).status, 401);
    assert.equal(
      (await startTurn(base, { message: "你好" }, { Authorization: `Bearer ${key.key}` })).status,
      401,
    );
    const turn = await json(await startTurn(base, { message: "你好" }, { cookie }));
    assert.equal((await followTurn(base, turn.turn_id)).status, 401);
    await sseEvents(await followTurn(base, turn.turn_id, { cookie }));

    // Sessions belong to their owner: another account can neither continue nor follow them.
    const second = await services.users.create(principal, {
      name: "Second caller",
      email: "second@example.com",
      password,
      role: "user",
      orgScope: { kind: "scoped", organizations: ["Org B"] },
      packIds: [PACK_IDS.standard],
    });
    const secondLogin = await post(base, "/api/auth/sign-in/email", {
      email: second.email,
      password,
    });
    const secondCookie = secondLogin.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    for (const hijack of [
      await startTurn(
        base,
        { session_id: turn.session_id, message: "继续" },
        { cookie: secondCookie },
      ),
      await followTurn(base, turn.turn_id, { cookie: secondCookie }),
    ])
      assert.equal((await json(hijack, 404)).error.code, "NOT_FOUND");

    // Banning blocks sign-in, then lifting it restores access.
    await services.users.setBanned(principal, second.id, true);
    assert.equal(
      (await post(base, "/api/auth/sign-in/email", { email: second.email, password })).status,
      403,
    );
    await services.users.setBanned(principal, second.id, false);
    await assert.rejects(
      services.users.setBanned(principal, user.id, true),
      /不能停用当前登录账号/,
    );

    const revoked = await services.keys.create(principal, { name: "Revoke" });
    await services.keys.revoke(principal, revoked.id);
    assert.equal((await rpc(base, "tools/list", {}, revoked.key)).status, 401);

    // Authorization changes apply to live sessions and bearer credentials on their next request.
    await services.users.updateAuthorization(localAdmin, user.id, {
      role: "user",
      orgScope: { kind: "scoped", organizations: ["Org A"] },
      packIds: [PACK_IDS.standard],
      revision: user.revision,
    });
    assert.equal((await current()).role, "user");
    assert.equal((await fetch(outstanding)).status, 404);
    await assert.rejects(services.users.list(await current()), /当前账号无权执行此操作/);
    for (const credential of [key.key, token]) {
      const analyzed = await toolCall(base, "query", HEADCOUNT, credential);
      assert.deepEqual(
        analyzed.structuredContent.rows.map((r: { org_name: string }) => r.org_name),
        ["Org A"],
      );
      const drill = await rpcEnvelope(
        await rpc(
          base,
          "tools/call",
          {
            name: "inspect_records",
            arguments: {
              run_id: analyzed.structuredContent.run_id,
              measure: "headcount",
              row: 0,
            },
          },
          credential,
        ),
      );
      assert.ok(drill.error ?? drill.result?.isError);
      const unauthExport = await toolCall(
        base,
        "export_csv",
        { run_id: analyzed.structuredContent.run_id },
        credential,
      );
      assert.equal(unauthExport.isError, true);
      assert.equal(JSON.parse(unauthExport.content[0].text).code, "FORBIDDEN");
    }

    // A live ban rejects the retained session, the API key and the OAuth token alike.
    const ctx = await accounts.auth.$context;
    await ctx.internalAdapter.updateUser(user.id, {
      banned: true,
      banExpires: new Date(Date.now() + 60000),
    });
    await assert.rejects(current(), UnauthorizedError);
    assert.equal((await startTurn(base, { message: "你好" }, { cookie })).status, 401);
    for (const credential of [key.key, token])
      assert.equal((await rpc(base, "tools/list", {}, credential)).status, 401);
    await ctx.internalAdapter.updateUser(user.id, { banExpires: new Date(Date.now() - 60000) });
    assert.equal((await current()).userId, user.id);
    // The conversation held under the wider grant stays locked; a new one opens.
    const { session_id } = turn;
    await json(await startTurn(base, { session_id, message: "再见" }, { cookie }), 403);
    const resumed = await json(await startTurn(base, { message: "再见" }, { cookie }));
    const farewell = await sseEvents(await followTurn(base, resumed.turn_id, { cookie }));
    assert.equal(farewell.at(-1)?.type, "done");

    await services.users.setBanned(localAdmin, user.id, true, "Disabled");
    assert.equal((await rpc(base, "tools/list", {}, key.key)).status, 401);
    await services.users.setBanned(localAdmin, user.id, false);
    assert.equal((await rpc(base, "tools/list", {}, token)).status, 401);
    const assertRevoked = () => {
      for (const table of ["oauthAccessToken", "oauthRefreshToken", "apikey"]) {
        const owner = table === "apikey" ? "referenceId" : "userId";
        assert.equal(
          accounts.db.prepare(`SELECT id FROM ${table} WHERE ${owner}=?`).all(user.id).length,
          0,
        );
      }
    };
    assertRevoked();
    const loginAfterBan = await post(base, "/api/auth/sign-in/email", { email, password });
    const afterBanCookie = loginAfterBan.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const freshToken = await oauthToken(base, afterBanCookie);
    assert.equal((await rpc(base, "tools/list", {}, freshToken)).status, 200);
    const replacement = await services.keys.create(principal, { name: "Replacement" });
    await services.users.resetPassword(localAdmin, user.id, `${password}x`);
    assertRevoked();
    assert.equal((await rpc(base, "tools/list", {}, freshToken)).status, 401);
    assert.equal((await rpc(base, "tools/list", {}, replacement.key)).status, 401);
    assert.equal(
      (await post(base, "/api/auth/sign-in/email", { email, password: `${password}x` })).status,
      200,
    );
  });
});

type KeyLimit = {
  rateLimitTimeWindow: number;
  rateLimitMax: number;
  requestCount: number;
  lastRequest: string | null;
};
/** Keys of one administrator, with their stored limits and the status `/mcp` answers them with. */
async function limitedKeys({ base, services, accounts }: Harness) {
  const { db } = accounts!;
  const { id } = await services.users.create(localAdmin, {
    name: "Fixture",
    email: "fixture@example.com",
    password: randomBytes(18).toString("base64url"),
    role: "admin",
    orgScope: { kind: "all" },
  });
  const owner = { ...localAdmin, userId: id };
  return {
    db,
    issue: (name: string) => services.keys.create(owner, { name }),
    limit: (key: { id: string }): KeyLimit => ({
      ...(db
        .prepare(
          "SELECT rateLimitTimeWindow, rateLimitMax, requestCount, lastRequest FROM apikey WHERE id = ?",
        )
        .get(key.id) as KeyLimit),
    }),
    setLimit: (key: { id: string }, limit: KeyLimit) =>
      db
        .prepare(
          "UPDATE apikey SET rateLimitTimeWindow = ?, rateLimitMax = ?, requestCount = ?, lastRequest = ? WHERE id = ?",
        )
        .run(
          limit.rateLimitTimeWindow,
          limit.rateLimitMax,
          limit.requestCount,
          limit.lastRequest,
          key.id,
        ),
    async calls(key: { key: string }, count: number) {
      const statuses: number[] = [];
      for (let i = 0; i < count; i++) {
        const response = await rpc(base, "tools/list", {}, key.key);
        await response.text();
        statuses.push(response.status);
      }
      return statuses;
    },
  };
}

test("an API key carries an agent's many calls and takes the service's own limit", () =>
  fixture({ secure: true }, async (harness) => {
    const { issue, limit, calls } = await limitedKeys(harness);
    const key = await issue("Agent");
    assert.deepEqual(await calls(key, 15), Array(15).fill(200));
    const { lastRequest, ...stored } = limit(key);
    assert.ok(lastRequest);
    assert.deepEqual(stored, {
      rateLimitTimeWindow: API_KEY_RATE_LIMIT_WINDOW_MS,
      rateLimitMax: API_KEY_RATE_LIMIT_MAX,
      requestCount: 15,
    });
  }));

test("auth migration 0002 frees keys locked by the plugin's default and leaves chosen limits alone", () =>
  fixture({ secure: true }, async (harness) => {
    const { db, issue, limit, setLimit, calls } = await limitedKeys(harness);
    const [legacy, custom, daily] = [
      await issue("Legacy"),
      await issue("Custom"),
      await issue("Daily"),
    ];
    const used = { requestCount: 10, lastRequest: new Date().toISOString() };
    const day = 86_400_000;
    setLimit(legacy, { rateLimitTimeWindow: day, rateLimitMax: 10, ...used });
    const chosen = { rateLimitTimeWindow: 300_000, rateLimitMax: 50, ...used };
    setLimit(custom, chosen);
    const perDay = { rateLimitTimeWindow: day, rateLimitMax: 1000, ...used };
    setLimit(daily, perDay);
    assert.deepEqual(await calls(legacy, 1), [429]);

    db.prepare("DELETE FROM schema_migrations WHERE version >= 2").run();
    assert.deepEqual(
      await migrateDatabase(db, resolve("server/src/storage/auth_migrations")),
      [2, 3],
    );
    assert.deepEqual(limit(legacy), {
      rateLimitTimeWindow: API_KEY_RATE_LIMIT_WINDOW_MS,
      rateLimitMax: API_KEY_RATE_LIMIT_MAX,
      requestCount: 0,
      lastRequest: null,
    });
    assert.deepEqual([limit(custom), limit(daily)], [chosen, perDay]);
    assert.deepEqual(await calls(legacy, 15), Array(15).fill(200));
  }));

test("a key past its limit is refused until it has been idle for its window", () =>
  fixture({ secure: true }, async (harness) => {
    const { issue, limit, setLimit, calls } = await limitedKeys(harness);
    const key = await issue("Capped");
    setLimit(key, { ...limit(key), rateLimitMax: 3 });
    assert.deepEqual(await calls(key, 5), [200, 200, 200, 429, 429]);
    const idle = new Date(Date.now() - API_KEY_RATE_LIMIT_WINDOW_MS - 1000).toISOString();
    setLimit(key, { ...limit(key), lastRequest: idle });
    assert.deepEqual(await calls(key, 4), [200, 200, 200, 429]);
  }));

test("unprovisioned accounts default to an empty scope; bootstrap admins hold no implicit data packs", () =>
  withKernel(async ({ db, service }) => {
    const governance = service.catalog.governance();
    const u = { id: "example", email: "u@example.com", name: "U" };
    assert.deepEqual(resolvePrincipalFromUser(db, u, governance), {
      userId: "example",
      email: "u@example.com",
      name: "U",
      role: "user",
      orgScope: { kind: "scoped" },
      packIds: [],
      packs: [],
      fieldGrants: [],
      drilldownSources: [],
    });
    const admin = resolvePrincipalFromUser(db, { ...u, role: "admin" }, governance);
    assert.equal(admin.role, "admin");
    assert.deepEqual(admin.orgScope, { kind: "all" });
    assert.deepEqual(admin.packIds, []);
    assert.deepEqual(admin.drilldownSources, []);
    assert.throws(
      () => resolvePrincipalFromUser(db, { ...u, banned: true }, governance),
      UnauthorizedError,
    );
    assert.equal(
      resolvePrincipalFromUser(
        db,
        { ...u, banned: true, banExpires: new Date(Date.now() - 1000) },
        governance,
      ).role,
      "user",
    );
    assert.throws(() => resolvePrincipalFromUser(db, { id: 1 }, governance), UnauthorizedError);
  }));

test("OAuth and OpenID discovery offer dynamic registration and advertise CIMD only on opt-in", async () => {
  assert.throws(() => readConfig({ PA_ALLOW_OPEN: "1", PA_OAUTH_CIMD: "yes" }), /PA_OAUTH_CIMD/);
  for (const oauthCimd of [undefined, "0", "1"]) {
    await fixture({ secure: true, oauthCimd }, async ({ base }) => {
      for (const path of [
        "/.well-known/oauth-authorization-server/api/auth",
        "/api/auth/.well-known/openid-configuration",
      ]) {
        const metadata = await json(await fetch(base + path));
        assert.equal(metadata.client_id_metadata_document_supported ?? false, oauthCimd === "1");
        assert.equal(metadata.registration_endpoint, `${base}/api/auth/oauth2/register`);
      }
    });
  }
});

test("dynamic registration limits a peer even with changing client-supplied peer headers", () =>
  fixture({ secure: true }, async ({ base }) => {
    const register = (i: number) =>
      post(
        base,
        "/api/auth/oauth2/register",
        {
          redirect_uris: ["http://localhost:8080/callback"],
          client_name: "Local",
          token_endpoint_auth_method: "none",
        },
        { "x-pa-peer-ip": `192.0.2.${i}` },
      );
    for (let n = 0; n < 10; n++) assert.notEqual((await register(n)).status, 429);
    const blocked = await register(11);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get("retry-after"), "60");
  }));

test("registration limits track a bounded number of addresses, forgetting the oldest first", () =>
  fixture({ secure: true }, async ({ accounts }) => {
    const register = async (peer: string) =>
      (
        await accounts!.auth.handler(
          new Request("http://127.0.0.1:8788/api/auth/oauth2/register", {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-pa-peer-ip": peer },
            body: "{}",
          }),
        )
      ).status;
    const exhaust = async (peer: string) => {
      for (let n = 0; n < 10; n++) assert.notEqual(await register(peer), 429);
      assert.equal(await register(peer), 429);
    };
    await exhaust("oldest");
    await exhaust("newer");
    // With these two, the 2048th address still fits and the next one takes the oldest's place.
    for (let n = 0; n < 2046; n++) await register(`flood-${n}`);
    assert.equal(await register("oldest"), 429);
    await register("one-too-many");
    assert.equal(await register("newer"), 429);
    assert.notEqual(await register("oldest"), 429);
  }));

test("a full client table frees abandoned registrations instead of locking registration out", () =>
  fixture({ secure: true }, async ({ base, accounts, services }) => {
    assert.ok(accounts);
    const { db } = accounts;
    const register = () =>
      post(base, "/api/auth/oauth2/register", {
        redirect_uris: ["http://localhost:8080/callback"],
        client_name: "Local",
        token_endpoint_auth_method: "none",
      });
    const count = (where = "1") =>
      (db.prepare(`SELECT count(*) AS n FROM oauthClient WHERE ${where}`).get() as { n: number }).n;
    const fill = (prefix: string, total: number, createdAt: string, userId: string | null) =>
      db
        .prepare(
          `WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < ?2)
           INSERT INTO oauthClient(id, clientId, redirectUris, createdAt, userId)
           SELECT ?1 || i, ?1 || i, '[]', ?3, ?4 FROM seq`,
        )
        .run(prefix, total, createdAt, userId);
    const now = Date.now();
    const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();
    const DAY = 86_400_000;
    const owner = (
      await services.users.create(localAdmin, {
        name: "Owner",
        email: "owner@example.com",
        password: randomBytes(18).toString("base64url"),
        role: "user",
        orgScope: { kind: "scoped" },
      })
    ).id;

    // Fresh registrations are inside the grace window: a full table of them still refuses.
    fill("fresh_", 10_000, iso(-60_000), null);
    assert.equal((await register()).status, 429);
    assert.equal(count(), 10_000);

    db.prepare("DELETE FROM oauthClient").run();
    fill("stale_", 9_996, iso(-2 * DAY), null);
    fill("owned_", 1, iso(-2 * DAY), owner);
    fill("live_", 2, iso(-2 * DAY), null);
    fill("expired_", 1, iso(-2 * DAY), null);
    const token = db.prepare(
      "INSERT INTO oauthRefreshToken(id, token, clientId, userId, expiresAt, createdAt, revoked, scopes) VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, 'mcp')",
    );
    token.run("t_live", "live_1", owner, iso(DAY), iso(-DAY), null);
    token.run("t_expired", "expired_1", owner, iso(-1000), iso(-DAY), null);
    token.run("t_revoked", "stale_1", owner, iso(DAY), iso(-DAY), iso(-1000));
    db.prepare(
      "INSERT INTO oauthAccessToken(id, token, clientId, userId, expiresAt, createdAt, scopes) VALUES ('a_live', 'a_live', 'live_2', ?, ?, ?, 'mcp')",
    ).run(owner, iso(DAY), iso(-DAY));
    assert.equal(count(), 10_000);

    assert.equal((await register()).status, 201);
    assert.equal(count("clientId LIKE 'stale_%' OR clientId LIKE 'expired_%'"), 0);
    assert.equal(count("clientId LIKE 'live_%' OR clientId LIKE 'owned_%'"), 3);
    assert.equal(count(), 4);
  }));

const sendCodePath = "/api/auth/email-otp/send-verification-otp";
const verifyCodePath = "/api/auth/sign-in/email-otp";

test("work email requires explicit mail and domain configuration even with local demo enabled", () => {
  const env = {
    PA_ALLOW_OPEN: "1",
    PA_AUTH_MODE: "email_otp",
    PA_SMTP_HOST: "smtp.example.test",
    PA_SMTP_FROM: "pa@example.test",
    PA_AUTH_EMAIL_ALLOWED_DOMAINS: "example.test",
  };
  assert.throws(() => readConfig(env), /PA_AUTH_SECRET/);
  const secure = { ...env, PA_AUTH_SECRET: randomBytes(32).toString("hex") };
  for (const domains of [
    undefined,
    "",
    "*.example.test",
    "example.test,",
    "@example.test",
    "example.test.",
    "127.0.0.1",
  ])
    assert.throws(
      () => readConfig({ ...secure, PA_AUTH_EMAIL_ALLOWED_DOMAINS: domains }),
      /PA_AUTH_EMAIL_ALLOWED_DOMAINS/,
    );
  assert.throws(() => readConfig({ ...secure, PA_SMTP_HOST: "" }), /PA_SMTP_HOST/);
  assert.equal(readConfig(secure).authMode, "email_otp");
});

test("email OTP only admits provisioned members; revocation, resend and attempt limits survive code rotation", async () => {
  let online = true;
  const delivered: { email: string; otp: string }[] = [];
  await fixture(
    {
      secure: true,
      mailer: {
        available: async () => online,
        send: async (email, otp) => {
          delivered.push({ email, otp });
        },
      },
    },
    async ({ base, accounts, services, identity }) => {
      assert.ok(accounts);
      const { db } = accounts;
      const email = "person@example.test";
      const send = (to = email) => post(base, sendCodePath, { email: to, type: "sign-in" });
      const verify = (otp: string) => post(base, verifyCodePath, { email, otp });
      const u = await services.users.create(localAdmin, { email, name: "Fixture" });
      assert.equal(
        (await post(base, "/api/auth/sign-in/email", { email, password: "disabled" })).status,
        404,
      );
      assert.equal(
        (await post(base, sendCodePath, { email, type: "forget-password" })).status,
        400,
      );
      assert.equal(
        (await post(base, "/api/auth/email-otp/check-verification-otp", { email })).status,
        404,
      );
      for (const to of ["unknown@example.test", "someone@outside.test"])
        assert.deepEqual(await json(await send(to)), { success: true });
      await accounts.auth.api.createUser({
        body: { email: "incomplete@example.test", name: "Incomplete" },
      });
      await send("incomplete@example.test");
      assert.equal(delivered.length, 0);
      assert.equal(db.prepare("SELECT * FROM verification").all().length, 0);
      online = false;
      for (const to of [email, "unknown@example.test"]) assert.equal((await send(to)).status, 503);
      online = true;
      await Promise.all([send(" Person@EXAMPLE.test "), send()]);
      assert.equal(delivered.length, 1);
      const first = delivered[0]!;
      assert.equal(first.email, email);
      assert.match(first.otp, /^\d{6}$/);
      assert.ok(
        !JSON.stringify(db.prepare("SELECT value FROM verification").all()).includes(
          `${first.otp}:`,
        ),
      );
      await services.users.setBanned(localAdmin, u.id, true);
      assert.deepEqual(await json(await send()), { success: true });
      assert.equal((await verify(first.otp)).status, 400);
      assert.equal(delivered.length, 1);
      await services.users.setBanned(localAdmin, u.id, false);
      assert.equal((await verify(first.otp)).status, 400);
      assert.equal(
        (
          db.prepare("SELECT emailVerified AS verified FROM user WHERE id=?").get(u.id) as {
            verified: number;
          }
        ).verified,
        0,
      );
      const advance = () =>
        db.prepare("UPDATE login_attempt SET at_ms=at_ms-61000 WHERE user_id=?").run(u.id);
      for (let i = 0; i < 2; i++) {
        advance();
        await send();
        assert.equal(db.prepare("SELECT id FROM verification").all().length, 1);
        const wrong = delivered.at(-1)!.otp === "000000" ? "111111" : "000000";
        for (let j = 0; j < 5; j++) assert.equal((await verify(wrong)).status, 400);
      }
      assert.equal(delivered.length, 3);
      advance();
      await send();
      assert.equal(delivered.length, 3);
      db.prepare("UPDATE login_attempt SET at_ms=at_ms-901000").run();
      await send();
      assert.equal(delivered.length, 4);
      const otp = delivered.at(-1)!.otp;
      const results = await Promise.all([verify(otp), verify(otp)]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
      const headers = new Headers({
        cookie: results
          .find((r) => r.ok)!
          .headers.getSetCookie()[0]!
          .split(";")[0]!,
      });
      const principal = await identity.session(headers);
      assert.equal(principal.userId, u.id);
      assert.deepEqual(principal.packIds, []);
      // Simulate a visit two days later without sleeping or changing the system clock.
      db.prepare("UPDATE session SET expiresAt=? WHERE userId=?").run(
        new Date(Date.now() + 5 * 86400000).toISOString(),
        u.id,
      );
      const renewed: string[] = [];
      await identity.session(headers, (value) => renewed.push(value));
      assert.ok(renewed.some((value) => value.includes("Max-Age=604800")));
      advance();
      await send();
      const expired = delivered.at(-1)!.otp;
      db.prepare("UPDATE verification SET expiresAt=?").run(new Date(0).toISOString());
      assert.equal((await verify(expired)).status, 400);
      advance();
      await send();
      const fresh = delivered.at(-1)!.otp;
      const revoke = services.users.revokeCredentials(localAdmin, u.id);
      const issue = services.keys.create(
        principal,
        { name: "queued" },
        { envelope: { channel: "web" }, headers },
      );
      await Promise.all([revoke, assert.rejects(issue, UnauthorizedError)]);
      assert.deepEqual(await services.keys.list(principal), []);
      assert.equal((await verify(fresh)).status, 400);
      await assert.rejects(identity.session(headers), UnauthorizedError);
    },
  );
});

test("signed MCP authorization continues through OTP login; revoking access also forgets consent", async () => {
  let code = "";
  await fixture(
    {
      secure: true,
      mailer: {
        available: async () => true,
        send: async (_email, otp) => {
          code = otp;
        },
      },
    },
    async ({ base, accounts, services }) => {
      const email = "owner@example.test";
      const member = await services.users.create(localAdmin, {
        email,
        name: "Owner",
        role: "admin",
      });
      const token = await oauthToken(base, async (oauth_query) => {
        await json(await post(base, sendCodePath, { email, type: "sign-in" }));
        assert.ok(code);
        const r = await post(base, verifyCodePath, { email, otp: code, oauth_query });
        const { redirect, url } = await json(r);
        assert.equal(redirect, true);
        return {
          url,
          cookie: r.headers
            .getSetCookie()
            .map((c) => c.split(";")[0])
            .join("; "),
        };
      });
      assert.equal((await rpc(base, "tools/list", {}, token)).status, 200);
      const consents = () =>
        accounts!.db.prepare("SELECT id FROM oauthConsent WHERE userId=?").all(member.id);
      assert.ok(consents().length);
      await services.users.revokeCredentials(localAdmin, member.id);
      assert.equal(consents().length, 0);
      assert.equal((await rpc(base, "tools/list", {}, token)).status, 401);
    },
  );
});

test("OTP request checks apply before membership, independently of NODE_ENV", async () => {
  const mailer = {
    available: async () => true,
    send: async () => {
      throw new Error("unexpected delivery");
    },
  };
  await fixture({ secure: true, mailer }, async ({ base, services }) => {
    const active = "member@example.test";
    const stopped = "off@example.test";
    const absent = "unknown@example.test";
    await services.users.create(localAdmin, { name: "Member", email: active });
    const off = await services.users.create(localAdmin, { name: "Off", email: stopped });
    await services.users.setBanned(localAdmin, off.id, true);
    const verify = (email: string) =>
      post(base, verifyCodePath, {
        email,
        otp: "123456",
        oauth_query: "client_id=fixture&sig=expired",
      });
    const send = (email: string) => post(base, sendCodePath, { email, type: "sign-in" });
    for (const email of [active, stopped, absent]) {
      assert.deepEqual(await json(await verify(email), 400), {
        error: {
          code: "VALIDATION_ERROR",
          message: "授权请求签名无效或已过期，请从客户端重新连接",
        },
      });
    }
    for (let i = 3; i < 120; i++) assert.equal((await verify(absent)).status, 400);
    for (let i = 0; i < 120; i++) assert.equal((await send(absent)).status, 200);
    for (const email of [active, stopped, absent]) {
      for (const run of [verify, send])
        assert.deepEqual(await json(await run(email), 429), { code: "TOO_MANY_REQUESTS" });
    }
  });
});

test("a gateway outage is visible across resend windows before issuing codes or spending member quota", async () => {
  let now = 0;
  let online = false;
  let probes = 0;
  let deliveries = 0;
  const mailer = createLoginMailer(
    { host: "smtp.example.test", port: 587, auth: undefined, from: "pa@example.test" },
    {
      verify: async () => {
        probes++;
        if (!online) throw Object.assign(new Error("gateway unavailable"), { code: "ETLS" });
      },
      deliver: async () => {
        deliveries++;
      },
    },
    () => now,
  );
  await fixture({ secure: true, mailer }, async ({ services, base, accounts }) => {
    const email = "member@example.test";
    await services.users.create(localAdmin, { name: "Member", email });
    const send = (email: string) => post(base, sendCodePath, { email, type: "sign-in" });
    for (let attempt = 0; attempt < 3; attempt++) {
      for (const to of [email, "other@example.test"])
        assert.deepEqual(await json(await send(to), 503), { code: "MAIL_UNAVAILABLE" });
      now += 60_000;
    }
    assert.equal(probes, 3);
    assert.equal(deliveries, 0);
    assert.equal(accounts!.db.prepare("SELECT * FROM login_attempt").all().length, 0);
    assert.equal(accounts!.db.prepare("SELECT * FROM verification").all().length, 0);
    online = true;
    await json(await send(email));
    assert.equal(deliveries, 1);
  });
});
