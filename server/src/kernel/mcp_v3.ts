import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import type { Principal } from "../engine/access_control.ts";
import type { KernelService } from "./service.ts";
import {
  CRYSTAL_CARD_URI,
  createKernelToolSurface,
  type KernelTool,
  type KernelToolOutcome,
} from "./tools.ts";

const ui = { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } };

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

// Card UIs read `_meta.payload`; hosts keep `_meta` out of the model context.
function toCallResult(outcome: KernelToolOutcome) {
  if (!outcome.ok)
    return {
      isError: true,
      content: [{ type: "text" as const, text: JSON.stringify(outcome.error) }],
    };
  return {
    structuredContent: outcome.structured,
    content: [{ type: "text" as const, text: outcome.text }],
    ...(outcome.payload !== undefined && { _meta: { payload: outcome.payload } }),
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
  service: KernelService,
  authenticated: boolean,
  webDir: string,
): Promise<Response> {
  const surface = createKernelToolSurface(service);
  return createMcpHandler(() => {
    const server = new McpServer(
      { name: "pa-next", version: "0.1.0" },
      { instructions: surface.instructions },
    );
    const securitySchemes = authenticated
      ? [{ type: "oauth2", scopes: ["mcp"] }]
      : [{ type: "noauth" }];
    for (const tool of surface.allTools) {
      const config = {
        title: tool.title,
        description: tool.description,
        annotations: tool.annotations,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        _meta: toolMeta(tool, securitySchemes),
      };
      const handler = async (input: Record<string, unknown>) =>
        toCallResult(await tool.execute(principal, input));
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
