import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import { describeKernelError, kernelErrors } from "./errors.ts";

import {
  CRYSTAL_CARD_URI,
  createKernelToolSurface,
  type SurfaceDeps,
  type KernelTool,
  type KernelToolOutcome,
} from "./tools.ts";

const ui = { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } };
const FALLBACK_WIDGET_SECRET = randomBytes(32).toString("hex");
const WIDGET_TOKEN_FORBIDDEN = "该操作仅限已打开的分析卡片发起，缺少有效卡片凭证";

/** Derives a process-stable MCP widget capability secret from `authSecret`, or random in open mode. */
export function deriveWidgetSecret(authSecret?: string): string {
  return authSecret
    ? createHmac("sha256", authSecret).update("pa:mcp:widget-capability:v1").digest("hex")
    : randomBytes(32).toString("hex");
}

/** Signs a per-user, per-run capability token delivered only via `_meta.widget_token`. */
export function signWidgetToken(secret: string, userId: string, runId: string): string {
  return createHmac("sha256", secret)
    .update(`${userId.length}:${userId}\0${runId.length}:${runId}`)
    .digest("base64url");
}

/** Constant-time verification of a widget capability token bound to `(userId, runId)`. */
export function verifyWidgetToken(
  secret: string,
  userId: string,
  runId: string,
  token: unknown,
): boolean {
  if (typeof token !== "string" || !token || !runId) return false;
  const expected = signWidgetToken(secret, userId, runId);
  const actual = Buffer.from(token, "utf8");
  const target = Buffer.from(expected, "utf8");
  return actual.length === target.length && timingSafeEqual(actual, target);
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

// Card UIs read `_meta.payload` and `_meta.widget_token`; hosts keep `_meta` out of the model context.
function toCallResult(
  outcome: KernelToolOutcome,
  toolName: string,
  userId: string,
  widgetSecret: string,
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
      ? signWidgetToken(widgetSecret, userId, (outcome.payload as { run_id: string }).run_id)
      : undefined;
  return {
    structuredContent: outcome.structured,
    content: [{ type: "text" as const, text: outcome.text }],
    ...(toolName === "query" &&
      outcome.payload === undefined && { _meta: { suppressed_card: true } }),
    ...(outcome.payload !== undefined && {
      _meta: {
        payload: outcome.payload,
        ...(widgetToken !== undefined && { widget_token: widgetToken }),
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

/** PA Next MCP endpoint: registers the kernel tool surface and the Crystal card resource. */
export function serveKernelMcp(
  request: Request,
  principal: Principal,
  deps: SurfaceDeps,
  authenticated: boolean,
  webDir: string,
  widgetSecret: string = FALLBACK_WIDGET_SECRET,
): Promise<Response> {
  const surface = createKernelToolSurface(deps);
  return createMcpHandler(() => {
    const server = new McpServer(
      { name: "pa-next", version: "0.1.0" },
      { instructions: surface.instructions },
    );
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
        inputSchema,
        outputSchema: tool.outputSchema,
        _meta: toolMeta(tool, securitySchemes),
      };
      const handler = async (input: Record<string, unknown>) => {
        let args: Record<string, unknown> = input;
        if (tool.visibility === "app") {
          const { widget_token: token, ...rest } = input;
          const runId = typeof rest.run_id === "string" ? rest.run_id : "";
          if (!verifyWidgetToken(widgetSecret, principal.userId, runId, token)) {
            return toCallResult(
              {
                ok: false,
                error: describeKernelError(kernelErrors.forbidden(WIDGET_TOKEN_FORBIDDEN)),
              },
              tool.name,
              principal.userId,
              widgetSecret,
            );
          }
          args = rest;
        }
        return toCallResult(
          await tool.execute(principal, args),
          tool.name,
          principal.userId,
          widgetSecret,
        );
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
