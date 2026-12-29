import { peerAddress } from "../trusted_proxies.ts";
import { EntityIdSchema } from "@pa/kernel/protocol";
import { z } from "zod";
import { streamAgentResponse } from "../agent/http.ts";
import type { Config } from "../config.ts";
import { isLoginPath } from "../core/login.ts";
import { describeError } from "../core/contracts.ts";
import { serveKernelMcp } from "../kernel/mcp.ts";
import {
  ForbiddenError,
  NotFoundError,
  PlatformError,
  ValidationError,
} from "../platform/errors.ts";
import { getSharedRuntime, type Runtime } from "../runtime.ts";

export const REQUEST_BODY_LIMIT = 1024 * 1024;
function enforceOrigin(request: Request, config: Config) {
  const origin = request.headers.get("Origin");
  if (origin && !config.allowedOrigins.includes(origin))
    throw new ForbiddenError("请求来源未获授权");
}
export function applySecurityHeaders(headers: Headers) {
  headers.set(
    "Cache-Control",
    headers.get("content-type")?.startsWith("text/event-stream")
      ? "no-cache, no-store, no-transform"
      : "no-store",
  );
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
}
function applyCorsHeaders(headers: Headers, request: Request, config: Config) {
  const origin = request.headers.get("Origin");
  headers.append("Vary", "Origin");
  if (!origin || !config.allowedOrigins.includes(origin)) return;
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Credentials", "true");
  headers.set("Access-Control-Allow-Methods", "GET, HEAD, POST, PATCH, DELETE, OPTIONS");
  headers.set(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, Accept, MCP-Protocol-Version, MCP-Session-Id, MCP-Wire-Codec, Last-Event-ID, DPoP",
  );
  headers.set(
    "Access-Control-Expose-Headers",
    "WWW-Authenticate, MCP-Session-Id, MCP-Protocol-Version, MCP-Wire-Codec, DPoP-Nonce",
  );
}
async function readBody(request: Request) {
  const tooLarge = () => new PlatformError(413, "请求内容超过大小限制");
  if (Number(request.headers.get("Content-Length")) > REQUEST_BODY_LIMIT) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > REQUEST_BODY_LIMIT) {
        void reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
async function readJsonObject(request: Request) {
  try {
    return z.record(z.string(), z.unknown()).parse(await request.json());
  } catch {
    throw new ValidationError("请求内容必须是 JSON 对象");
  }
}
type Dependencies = Pick<
  Runtime,
  | "config"
  | "db"
  | "kernel"
  | "lifecycle"
  | "boards"
  | "terms"
  | "exports"
  | "widgetSecret"
  | "agent"
  | "identity"
  | "auth"
>;
type Action = (r: Request, rt: Dependencies) => Response | Promise<Response>;

async function agentAccess(req: Request, { agent, identity }: Dependencies) {
  const principal = await identity.session(req.headers);
  if (!agent) throw new PlatformError(503, "未配置内置智能体模型，探索页以指标与视图速选模式运行");
  return { principal, agent };
}
async function readTurnRequest(req: Request) {
  if (!req.headers.get("Content-Type")?.startsWith("application/json"))
    throw new PlatformError(415, "对话请求须使用 application/json");
  return readJsonObject(req);
}
const TURN_PATH = /^\/api\/agent\/turns(?:\/(\d{1,15})\/(stream|cancel))?$/;
const EXPORT_PATH = /^\/api\/exports\/([A-Za-z0-9_-]{20,128})$/;
/** One answer for a ticket that never was, is used up, or no longer opens its run. */
const exportGone = () => new NotFoundError("链接无效或已使用，请重新生成");
const isPrefetch = ({ headers }: Request) =>
  ["Purpose", "Sec-Purpose"].some((name) => /prefetch/i.test(headers.get(name) ?? ""));

/** Names a download in full (RFC 5987), beside an ASCII form for clients that read only that. */
function attachment(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
function handler(
  action: Action,
  methods: readonly string[],
  runtime: () => Promise<Dependencies>,
  mcp = false,
) {
  return async (request: Request, clientAddress = peerAddress.getStore()) => {
    let config: Config | undefined, response: Response;
    try {
      const rt = await runtime();
      config = rt.config;
      enforceOrigin(request, config);
      if (request.method === "OPTIONS") response = new Response(null, { status: 204 });
      else if (!methods.includes(request.method))
        response = new Response(null, { status: 405, headers: { Allow: methods.join(", ") } });
      else {
        const headers = new Headers(request.headers);
        if (clientAddress) headers.set("x-pa-peer-ip", clientAddress);
        else headers.delete("x-pa-peer-ip");
        const body = await readBody(request);
        response = await rt.lifecycle.run(() =>
          action(
            new Request(request.url, {
              method: request.method,
              headers,
              body,
              signal: rt.lifecycle.signalFor(request.signal),
            }),
            rt,
          ),
        );
      }
    } catch (error) {
      const failure = describeError(error);
      response = Response.json(
        mcp
          ? { jsonrpc: "2.0", id: null, error: { code: -32000, message: failure.error.message } }
          : { error: failure.error },
        { status: failure.status },
      );
    }
    const headers = new Headers(response.headers);
    applySecurityHeaders(headers);
    if (config) applyCorsHeaders(headers, request, config);
    if (mcp && config && response.status === 401 && !headers.has("WWW-Authenticate"))
      headers.set(
        "WWW-Authenticate",
        `Bearer resource_metadata="${config.baseUrl}/.well-known/oauth-protected-resource/mcp", scope="mcp"`,
      );
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}
const authPath =
  /^\/api\/auth\/(sign-out|get-session|jwks|oauth2\/(authorize|consent|continue|token|introspect|revoke|userinfo|register|public-client|end-session)|\.well-known\/[a-z0-9.-]+)$/;
export function createProtocolHandlers(runtime: () => Promise<Dependencies>) {
  return {
    handleHealthz: () => Response.json({ ok: true }),
    handleReadyz: handler(
      async (_req, rt) => {
        try {
          rt.db.prepare("SELECT 1").get();
          await rt.kernel.publications.ready();
          return Response.json({ ok: true });
        } catch {
          return Response.json({ ok: false }, { status: 503 });
        }
      },
      ["GET", "HEAD"],
      runtime,
    ),
    handleMcp: handler(
      (req, rt) =>
        rt.identity.mcp(req, (p) =>
          serveKernelMcp(
            req,
            p,
            { kernel: rt.kernel, boards: rt.boards, terms: rt.terms, exports: rt.exports },
            !!rt.auth,
            rt.config.webDir,
            rt.widgetSecret,
          ),
        ),
      ["GET", "POST", "DELETE"],
      runtime,
      true,
    ),
    /** Turns that outlive their request: start one, follow its events, stop it. */
    handleAgentTurns: handler(
      async (req, rt) => {
        const { agent, principal } = await agentAccess(req, rt);
        const { pathname, searchParams } = new URL(req.url);
        const route = TURN_PATH.exec(pathname);
        if (!route) throw new NotFoundError("对话接口不存在");
        const turnId = Number(route[1]);
        const method = route[2] === "stream" ? "GET" : "POST";
        if (req.method !== method)
          return new Response(null, { status: 405, headers: { Allow: method } });
        if (route[2] === "cancel") return Response.json(await agent.cancel(principal, turnId));
        if (route[2] !== "stream")
          return Response.json(await agent.start(principal, await readTurnRequest(req)));
        // A reconnecting `EventSource` repeats its first URL, so what it saw last takes precedence.
        const seen = req.headers.get("Last-Event-ID") || searchParams.get("after_seq") || 0;
        const afterSeq = z.coerce.number().int().min(0).safeParse(seen);
        if (!afterSeq.success) throw new ValidationError("after_seq 须为非负整数");
        return streamAgentResponse(
          (signal) => agent.follow(principal, turnId, afterSeq.data, signal),
          req.signal,
        );
      },
      ["GET", "POST"],
      runtime,
    ),
    /**
     * One download of an export ticket. The ticket stands in for a session, so the account it was
     * issued to is authorized again as it is now. Only `GET` gets this far, so that a client asking
     * for the headers alone leaves the ticket unused.
     */
    handleExportDownload: handler(
      async (req, { exports, identity, kernel }) => {
        const ticket = EXPORT_PATH.exec(new URL(req.url).pathname)?.[1];
        if (!ticket) throw exportGone();
        if (isPrefetch(req)) throw new ForbiddenError("预加载请求不会下载文件");
        const held = exports.tickets.consume(ticket);
        if (!held) throw exportGone();
        try {
          const principal = await identity.resolvePrincipal(held.userId);
          // Open mode resolves every id to the local administrator.
          if (principal.userId !== held.userId) throw exportGone();
          const { content, filename, mime_type } = await kernel.queries.exportCsv(
            principal,
            { run_id: held.runId },
            { signal: req.signal, channel: held.channel },
          );
          const body = Buffer.from(content, "utf8");
          return new Response(body, {
            headers: {
              "Content-Type": mime_type,
              "Content-Length": String(body.byteLength),
              "Content-Disposition": attachment(filename),
              "X-Robots-Tag": "noindex",
            },
          });
        } catch (error) {
          if (req.signal.aborted || describeError(error).status >= 500) throw error;
          throw exportGone();
        }
      },
      ["GET"],
      runtime,
    ),
    handleWellKnown: handler(
      (req, { auth }) => {
        if (!auth || !new URL(req.url).pathname.startsWith("/.well-known/"))
          throw new NotFoundError("元数据不可用");
        return auth.handler(req);
      },
      ["GET", "HEAD"],
      runtime,
    ),
    handleAuth: handler(
      async (req, { auth, config }) => {
        const path = new URL(req.url).pathname;
        if (
          !auth ||
          (!authPath.test(path) && !(req.method === "POST" && isLoginPath(config.authMode, path)))
        )
          throw new NotFoundError("认证接口不可用");
        if (req.method === "POST" && path === "/api/auth/oauth2/public-client") {
          const input = z
            .strictObject({ client_id: EntityIdSchema, oauth_query: z.string().min(1) })
            .parse(await readJsonObject(req));
          return Response.json(
            await auth.api.getOAuthClientPublicPrelogin({ body: input, headers: req.headers }),
          );
        }
        return auth.handler(req);
      },
      ["GET", "POST"],
      runtime,
    ),
  };
}
export const {
  handleHealthz,
  handleReadyz,
  handleMcp,
  handleAgentTurns,
  handleExportDownload,
  handleWellKnown,
  handleAuth,
} = createProtocolHandlers(getSharedRuntime);
