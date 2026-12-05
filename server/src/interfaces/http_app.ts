import { randomUUID } from "node:crypto";
import { clientIp } from "../trusted_proxies.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { serveStatic } from "@hono/node-server/serve-static";
import type { HttpBindings } from "@hono/node-server";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import type { Config } from "../config.ts";
import { createAuthentication, type Auth } from "../core/auth.ts";
import type { Principal } from "../engine/access_control.ts";
import {
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from "../engine/errors.ts";
import type { DuckDbEngine } from "../engine/snapshot_manager.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import {
  boardCreate,
  boardPatch,
  describeError,
  queryInput,
  reportCreate,
  reportPatch,
  revision,
} from "../core/contracts.ts";
import { feedbackInput, termCreate } from "../core/governance_service.ts";
import { createServices } from "../core/services.ts";
import { createCapabilities } from "../capabilities/registry.ts";
import { name } from "@pa/semantic";
import { serveMcp } from "./mcp_server.ts";

export type AppDeps = {
  config: Config;
  db: SqliteDatabase;
  engine: DuckDbEngine;
  auth?: Auth;
  webDir?: string;
};
async function body(c: Context) {
  const text = await c.req.text();
  try {
    return z.record(z.string(), z.unknown()).parse(JSON.parse(text || "{}"));
  } catch {
    throw new ValidationError("Expected JSON object");
  }
}
export function createHttpApp({ config, db, engine, auth, webDir = config.webDir }: AppDeps) {
  const app = new Hono<{
    Bindings: HttpBindings;
    Variables: { principal: Principal; requestId: string };
  }>();
  const s = createServices(db, engine, config.baseUrl, auth),
    caps = createCapabilities(s, config.baseUrl);
  const identity = createAuthentication(config, db, engine.catalog, auth);
  app.onError((e, c) => {
    const { status, error } = describeError(e);
    if (status >= 500)
      console.error(
        `[${c.var.requestId}] ${c.req.method} ${c.req.routePath} ${e.name}: ${error.message}`,
      );
    if (c.req.path === "/mcp" && status === 401) {
      c.header(
        "WWW-Authenticate",
        `Bearer resource_metadata="${config.baseUrl}/.well-known/oauth-protected-resource/mcp", scope="mcp"`,
      );
      return c.json(
        { jsonrpc: "2.0", id: null, error: { code: -32000, message: error.message } },
        401,
      );
    }
    return c.json({ error }, status as ContentfulStatusCode);
  });
  app.use("*", async (c, next) => {
    const requestId = randomUUID().slice(0, 8);
    c.header("X-Request-Id", requestId);
    c.set("requestId", requestId);
    const origin = c.req.header("Origin");
    if (origin && !config.allowedOrigins.includes(origin))
      throw new ForbiddenError("Untrusted origin");
    const addr = clientIp(
      c.env?.incoming?.socket.remoteAddress,
      c.req.header("X-Forwarded-For"),
      config.trustedProxies,
    );
    if (addr) c.req.raw.headers.set("x-pa-peer-ip", addr);
    else c.req.raw.headers.delete("x-pa-peer-ip");
    await next();
  });
  const cross = cors({
    origin: (o) => (config.allowedOrigins.includes(o) ? o : undefined),
    credentials: true,
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "HEAD", "OPTIONS"],
    exposeHeaders: [
      "WWW-Authenticate",
      "Mcp-Session-Id",
      "Mcp-Protocol-Version",
      "Mcp-Wire-Codec",
      "DPoP-Nonce",
    ],
  });
  for (const path of ["/mcp", "/.well-known/*", "/api/auth/*", "/api/*"]) app.use(path, cross);
  app.get("/healthz", (c) => c.json({ ok: true }));
  app.get("/readyz", async (c) => {
    try {
      db.prepare("SELECT 1").get();
      return c.json(await engine.health());
    } catch {
      return c.json({ ok: false }, 503);
    }
  });
  if (auth) {
    app.post("/api/auth/oauth2/public-client", async (c) => {
      await identity.session(c.req.raw.headers);
      const input = z
        .strictObject({ client_id: name, oauth_query: z.string().min(1) })
        .parse(await body(c));
      return c.json(
        await auth.api.getOAuthClientPublicPrelogin({ body: input, headers: c.req.raw.headers }),
      );
    });
    app.on(["HEAD", "GET"], "/.well-known/*", (c) => auth.handler(c.req.raw));
    // Account administration and API-key writes go through the app's live authorization.
    app.on(["GET", "POST"], "/api/auth/*", (c) => {
      const path = c.req.path.slice("/api/auth/".length);
      if (
        !/^(sign-in\/email|sign-out|get-session|jwks|oauth2\/(authorize|consent|continue|token|introspect|revoke|userinfo|register|public-client|end-session)|\.well-known\/[a-z0-9.-]+)$/.test(
          path,
        )
      )
        throw new NotFoundError("Auth route unavailable");
      return auth.handler(c.req.raw);
    });
  }
  app.use("/mcp", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });
  app.all("/mcp", (c) =>
    identity.mcp(c.req.raw, (p) => serveMcp(c.req.raw, p, caps, s, !!auth, webDir)),
  );
  app.get("/export/:ticket", async (c) => {
    const p = await identity.exportDownload(c.req.raw.headers);
    const stream = await s.query.downloadExport(p, c.req.param("ticket"));
    return new Response(stream, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="pa_export.csv"',
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  });
  app.use("/api/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.set("principal", await identity.session(c.req.raw.headers));
    await next();
  });
  app.get("/api/me", (c) => c.json(c.var.principal));
  app.get("/api/catalog", (c) => c.json(s.catalog.getCatalog(c.var.principal)));
  app.get("/api/catalog/org-directory", (c) =>
    c.json(s.catalog.getCatalog(c.var.principal).org_directory),
  );
  app.get("/api/catalog/capability-map", (c) =>
    c.json(s.catalog.getCapabilityMap(c.var.principal)),
  );
  app.get("/api/catalog/values", async (c) =>
    c.json(
      await s.catalog.listDimensionValues(
        c.var.principal,
        name.parse(c.req.query("dimension")),
        c.req.query("contains"),
      ),
    ),
  );
  app.post("/api/query/run", async (c) => {
    const i = queryInput.parse(await body(c));
    return c.json(await s.query.runQuery(c.var.principal, i.query, i.presentation, i.org_filter));
  });
  app.get("/api/query/runs", (c) => c.json(s.query.listQueryRuns(c.var.principal, c.req.query())));
  app.get("/api/query/runs/:id", (c) =>
    c.json(s.query.getQueryRun(c.var.principal, c.req.param("id"))),
  );
  app.post("/api/query/runs/:id/replay", async (c) =>
    c.json(await s.query.replayQueryRun(c.var.principal, c.req.param("id"))),
  );
  app.post("/api/query/records", async (c) =>
    c.json(await s.query.inspectRecords(c.var.principal, await body(c))),
  );
  app.post("/api/query/export", async (c) =>
    c.json(
      s.query.createExportTicket(c.var.principal, { run_id: name.parse((await body(c)).run_id) }),
    ),
  );
  app.get("/api/reports", (c) => c.json(s.reports.list(c.var.principal, c.req.query())));
  app.post("/api/reports", async (c) =>
    c.json(s.reports.create(c.var.principal, reportCreate.parse(await body(c))), 201),
  );
  app.get("/api/reports/:id", (c) => c.json(s.reports.get(c.var.principal, c.req.param("id"))));
  app.patch("/api/reports/:id", async (c) => {
    const { if_revision, ...patch } = reportPatch
      .extend({ if_revision: revision })
      .parse(await body(c));
    return c.json(s.reports.update(c.var.principal, c.req.param("id"), patch, if_revision));
  });
  app.get("/api/reports/:id/revisions", (c) =>
    c.json(s.reports.listRevisions(c.var.principal, c.req.param("id"))),
  );
  app.post("/api/reports/:id/revisions/:rev/restore", async (c) =>
    c.json(
      s.reports.restoreRevision(
        c.var.principal,
        c.req.param("id"),
        Number(c.req.param("rev")),
        revision.parse((await body(c)).if_revision),
      ),
    ),
  );
  for (const action of ["archive", "restore"] as const)
    app.post(`/api/reports/:id/${action}`, async (c) =>
      c.json(
        s.reports[action](
          c.var.principal,
          c.req.param("id"),
          revision.parse((await body(c)).if_revision),
        ),
      ),
    );
  app.post("/api/reports/:id/run", async (c) =>
    c.json(await s.reports.run(c.var.principal, c.req.param("id"), await body(c))),
  );
  app.get("/api/boards", (c) => c.json(s.boards.list(c.var.principal, c.req.query())));
  app.post("/api/boards", async (c) =>
    c.json(s.boards.create(c.var.principal, boardCreate.parse(await body(c))), 201),
  );
  app.get("/api/boards/:id", (c) => c.json(s.boards.get(c.var.principal, c.req.param("id"))));
  app.patch("/api/boards/:id", async (c) => {
    const { if_revision, ...patch } = boardPatch
      .extend({ if_revision: revision })
      .parse(await body(c));
    return c.json(s.boards.update(c.var.principal, c.req.param("id"), patch, if_revision));
  });
  app.post("/api/boards/:id/reports", async (c) => {
    const i = await body(c);
    return c.json(
      s.boards.addReport(
        c.var.principal,
        c.req.param("id"),
        name.parse(i.report_id),
        revision.parse(i.if_revision),
      ),
    );
  });
  for (const action of ["archive", "restore"] as const)
    app.post(`/api/boards/:id/${action}`, async (c) =>
      c.json(
        s.boards[action](
          c.var.principal,
          c.req.param("id"),
          revision.parse((await body(c)).if_revision),
        ),
      ),
    );
  app.post("/api/boards/:id/tiles/:report/run", async (c) =>
    c.json(
      await s.boards.runTile(
        c.var.principal,
        c.req.param("id"),
        c.req.param("report"),
        await body(c),
      ),
    ),
  );
  app.get("/api/terms", (c) =>
    c.json(
      c.req.query("scope") === "admin"
        ? s.businessTerms.listAdmin(c.var.principal)
        : s.catalog.searchCatalog(c.var.principal).terms,
    ),
  );
  app.post("/api/terms", async (c) =>
    c.json(s.businessTerms.create(c.var.principal, termCreate.parse(await body(c))), 201),
  );
  app.patch("/api/terms/:id", async (c) =>
    c.json(s.businessTerms.update(c.var.principal, c.req.param("id"), await body(c))),
  );
  for (const action of ["archive", "restore"] as const)
    app.post(`/api/terms/:id/${action}`, (c) =>
      c.json(s.businessTerms[action](c.var.principal, c.req.param("id"))),
    );
  app.post("/api/feedback", async (c) =>
    c.json(s.feedback.submit(c.var.principal, feedbackInput.parse(await body(c))), 201),
  );
  app.get("/api/feedback", (c) => c.json(s.feedback.listGrouped(c.var.principal, c.req.query())));
  app.post("/api/feedback/:key/resolve", async (c) =>
    c.json(s.feedback.resolve(c.var.principal, c.req.param("key"), await body(c))),
  );
  app.get("/api/admin/usage", (c) => c.json(s.usage.summary(c.var.principal, c.req.query())));
  app.get("/api/admin/users", async (c) =>
    c.json(await s.users.list(c.var.principal, c.req.query())),
  );
  app.post("/api/admin/users", async (c) =>
    c.json(await s.users.create(c.var.principal, await body(c)), 201),
  );
  app.patch("/api/admin/users/:id/authorization", async (c) =>
    c.json(await s.users.updateAuthorization(c.var.principal, c.req.param("id"), await body(c))),
  );
  app.post("/api/admin/users/:id/reset-password", async (c) =>
    c.json(
      await s.users.resetPassword(c.var.principal, c.req.param("id"), (await body(c)).password),
    ),
  );
  app.post("/api/admin/users/:id/ban", async (c) => {
    const i = z.object({ banned: z.boolean(), reason: z.string().optional() }).parse(await body(c));
    return c.json(await s.users.setBanned(c.var.principal, c.req.param("id"), i.banned, i.reason));
  });
  app.get("/api/keys", async (c) => c.json(await s.keys.list(c.var.principal)));
  app.post("/api/keys", async (c) =>
    c.json(await s.keys.create(c.var.principal, name.parse((await body(c)).name)), 201),
  );
  app.delete("/api/keys/:id", async (c) =>
    c.json(await s.keys.revoke(c.var.principal, c.req.param("id"))),
  );
  app.all("/api/*", () => {
    throw new NotFoundError("Endpoint unavailable");
  });
  app.all("/.well-known/*", () => {
    throw new NotFoundError("Metadata unavailable");
  });
  if (auth)
    app.on(
      "GET",
      [
        "/boards",
        "/boards/:id",
        "/reports",
        "/reports/:id",
        "/explore",
        "/catalog",
        "/admin",
        "/consent",
        "/",
      ],
      async (c, next) => {
        try {
          await identity.session(c.req.raw.headers);
        } catch (e) {
          if (!(e instanceof UnauthorizedError)) throw e;
          const u = new URL(c.req.url);
          return c.redirect(`/login?${new URLSearchParams({ redirect: u.pathname + u.search })}`);
        }
        return next();
      },
    );
  app.get("*", serveStatic({ root: webDir }));
  app.get("*", async (c) => {
    if (c.req.path.split("/").at(-1)?.includes(".")) throw new NotFoundError("File unavailable");
    return c.html(await readFile(join(webDir, "index.html"), "utf8"));
  });
  return app;
}
