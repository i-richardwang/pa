import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createMcpHandler,
  McpServer,
  type ServerContext,
  type StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import { describeKernelError, kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope } from "./execution.ts";
import { DEFAULT_RUN_TTL_MS } from "./inputs.ts";
import {
  auditTool,
  CRYSTAL_CARD_URI,
  sharedToolSurface,
  type SurfaceDeps,
  type KernelTool,
  type KernelToolOutcome,
} from "./tools.ts";

const ui = { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } };
const { version } = createRequire(import.meta.url)("../../package.json") as { version: string };
const FALLBACK_WIDGET_SECRET = deriveWidgetSecret(process.env.PA_AUTH_SECRET);
const SCOPES = ["rerun_card", "compare_baseline", "export_csv", "list_dimension_values"] as const;
type WidgetScope = (typeof SCOPES)[number];
const WIDGET_TOKEN_FORBIDDEN = "该操作仅限已打开的分析卡片发起，缺少有效卡片凭证";

/** Derives a process-stable MCP widget capability secret from `authSecret`, or random in open mode. */
export function deriveWidgetSecret(authSecret?: string): string {
  return authSecret
    ? createHmac("sha256", authSecret).update("pa:mcp:widget-capability:v1").digest("hex")
    : randomBytes(32).toString("hex");
}

function signature(secret: string, userId: string, runId: string, claims: string) {
  return createHmac("sha256", secret)
    .update(JSON.stringify([userId, runId, claims]))
    .digest("base64url");
}
export function signWidgetToken(
  secret: string,
  userId: string,
  runId: string,
  scopes: readonly WidgetScope[] = SCOPES,
  now = Date.now(),
  ttlMs = DEFAULT_RUN_TTL_MS,
) {
  const claims = Buffer.from(JSON.stringify({ expires_at: now + ttlMs, scopes })).toString(
    "base64url",
  );
  return `${claims}.${signature(secret, userId, runId, claims)}`;
}
export function verifyWidgetToken(
  secret: string,
  userId: string,
  runId: string,
  token: unknown,
  tool: string,
  now = Date.now(),
) {
  if (typeof token !== "string" || token.length > 1024 || !runId || !SCOPES.some((s) => s === tool))
    return false;
  const [claims, mac, ...rest] = token.split(".");
  if (!claims || !mac || rest.length) return false;
  const expected = Buffer.from(signature(secret, userId, runId, claims));
  const supplied = Buffer.from(mac);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return false;
  const { expires_at, scopes } = JSON.parse(Buffer.from(claims, "base64url").toString());
  return (
    Number.isSafeInteger(expires_at) &&
    now < expires_at &&
    Array.isArray(scopes) &&
    scopes.includes(tool)
  );
}
const widgetCache = new Map<string, string>();
async function widgetHtml(path: string): Promise<string> {
  const cached = process.env.NODE_ENV === "production" && widgetCache.get(path);
  if (cached) return cached;
  const html = await readFile(path, "utf8").catch(() => {
    throw new Error("卡片资源尚未构建");
  });
  if (process.env.NODE_ENV === "production") widgetCache.set(path, html);
  return html;
}

// Card UIs read `_meta.payload`, `_meta.widget_token` and `_meta.widget_context`; hosts keep `_meta` out of the model context.
function toCallResult(
  outcome: KernelToolOutcome,
  toolName: string,
  widgetTokenFor: (runId: string) => string,
) {
  if (!outcome.ok)
    return {
      isError: true,
      content: [{ type: "text" as const, text: JSON.stringify(outcome.error) }],
    };
  const widgetToken =
    (toolName === "query" || toolName === "rerun_card") &&
    outcome.payload !== null &&
    typeof outcome.payload === "object" &&
    "run_id" in outcome.payload &&
    typeof (outcome.payload as { run_id: unknown }).run_id === "string"
      ? widgetTokenFor((outcome.payload as { run_id: string }).run_id)
      : undefined;
  return {
    structuredContent: outcome.structured,
    content: [{ type: "text" as const, text: outcome.text }],
    ...(toolName === "query" &&
      outcome.payload === undefined && { _meta: { suppressed_card: true } }),
    ...(outcome.payload !== undefined && {
      _meta: {
        payload: outcome.payload,
        ...(widgetToken !== undefined && {
          widget_token: widgetToken,
          widget_context: outcome.context,
        }),
      },
    }),
  };
}

function toolMeta(tool: KernelTool, securitySchemes: unknown[]): Record<string, unknown> {
  if (tool.card)
    return {
      securitySchemes,
      "openai/outputTemplate": tool.card.resourceUri,
      "openai/toolInvocation/invoking": tool.card.invoking,
      "openai/toolInvocation/invoked": tool.card.invoked,
      ui: { resourceUri: tool.card.resourceUri, visibility: [tool.visibility] },
    };
  if (tool.visibility === "app")
    return { securitySchemes, "openai/widgetAccessible": true, ui: { visibility: ["app"] } };
  return { securitySchemes };
}

/**
 * `schema` as `tools/list` advertises it, admitting every value: the SDK answers an argument its
 * schema rejects with plain text and never calls the tool, which steers and audits such a call.
 */
function advertised(schema: z.ZodObject): StandardSchemaWithJSON<unknown, unknown> {
  const { version, vendor, jsonSchema } = schema["~standard"];
  return { "~standard": { version, vendor, jsonSchema, validate: (value) => ({ value }) } };
}

/** The MCP endpoint: registers the kernel tool surface and the Crystal card resource. */
export function serveKernelMcp(
  request: Request,
  principal: Principal,
  deps: SurfaceDeps,
  authenticated: boolean,
  webDir: string,
  widgetSecret: string = FALLBACK_WIDGET_SECRET,
): Promise<Response> {
  const kernel = "kernel" in deps ? deps.kernel : deps;
  const surface = sharedToolSurface(deps);
  return createMcpHandler(() => {
    const server = new McpServer({ name: "pa", version }, { instructions: surface.instructions });
    const securitySchemes = authenticated
      ? [{ type: "oauth2", scopes: ["mcp"] }]
      : [{ type: "noauth" }];
    for (const tool of [...surface.modelToolsFor(principal), ...surface.appTools]) {
      const inputSchema =
        tool.visibility === "app"
          ? tool.inputSchema.extend({
              widget_token: z.string().optional().describe("已打开分析卡片持有的能力凭证"),
            })
          : tool.inputSchema;
      const config = {
        title: tool.title,
        description: tool.description,
        annotations: tool.annotations,
        inputSchema: advertised(inputSchema),
        outputSchema: tool.outputSchema,
        _meta: toolMeta(tool, securitySchemes),
      };
      const reply = (outcome: KernelToolOutcome) =>
        toCallResult(outcome, tool.name, (runId) =>
          signWidgetToken(
            widgetSecret,
            principal.userId,
            runId,
            SCOPES,
            Date.now(),
            kernel.runTtlMs,
          ),
        );
      const handler = async (input: unknown, { mcpReq }: ServerContext) => {
        // The transport closes `request.signal`; the client cancels one call through `mcpReq`.
        const signal = AbortSignal.any([request.signal, mcpReq.signal]);
        const envelope: ExecutionEnvelope = { signal, channel: "mcp" };
        let args = input;
        if (tool.visibility === "app") {
          const { widget_token: token, ...rest } =
            typeof input === "object" && input !== null && !Array.isArray(input)
              ? (input as Record<string, unknown>)
              : {};
          const runId = typeof rest.run_id === "string" ? rest.run_id : "";
          if (!verifyWidgetToken(widgetSecret, principal.userId, runId, token, tool.name)) {
            const error = describeKernelError(kernelErrors.forbidden(WIDGET_TOKEN_FORBIDDEN));
            return reply(
              await auditTool(kernel, principal, envelope, tool.name, async () => ({
                ok: false,
                error,
              })),
            );
          }
          args = rest;
        }
        return reply(await tool.execute(principal, args, envelope));
      };
      if (tool.card) registerAppTool(server, tool.name, config, handler);
      else server.registerTool(tool.name, config, handler);
    }
    registerAppResource(
      server,
      "crystal",
      CRYSTAL_CARD_URI,
      { _meta: { ui }, description: "透明口径分析结果" },
      async () => ({
        contents: [
          {
            uri: CRYSTAL_CARD_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: await widgetHtml(join(webDir, "widget", "crystal.html")),
            _meta: {
              ui,
              "openai/widgetDescription": "呈现分析结果、可信等级、口径步骤与数据水位",
              "openai/widgetPrefersBorder": false,
              "openai/widgetCSP": { connect_domains: [], resource_domains: [] },
            },
          },
        ],
      }),
    );
    return server;
  }).fetch(request);
}
