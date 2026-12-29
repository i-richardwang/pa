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
import { consoleRunUrl, isAttribution } from "@pa/kernel/protocol";
import { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import { type DescribedKernelError, describeKernelError, kernelErrors } from "./errors.ts";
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
const SCOPES = [
  "rerun_card",
  "compare_baseline",
  "explain_card",
  "metric_recipe",
  "export_csv",
  "list_dimension_values",
] as const;
type WidgetScope = (typeof SCOPES)[number];
const WIDGET_TOKEN_FORBIDDEN = "这张卡片已过期，请在对话里重新查询";

const CARD_TOOL_ALTERNATIVES: Record<WidgetScope, string> = {
  rerun_card: "请改用 query，传 from: 原 run_id 并附带要调整的条件。",
  list_dimension_values: "请改用 lookup 的 dimensions 查找维度合法筛选值。",
  compare_baseline: '请改用 query，传 from: 原 run_id 与 compare_to: "baseline"。',
  metric_recipe: "请改用 catalog，传 inspect: { run_id, measure } 查看指标配方。",
  explain_card: "请改用 explain 并传入同一 run_id。",
  export_csv: "请改用 create_export 并传入同一 run_id。",
};

/** The refusal of a card tool: a card is told its token ran out, a model which tool is its own. */
function cardToolRefusal(tool: string, token: unknown): DescribedKernelError {
  if (typeof token === "string" && token.trim())
    return describeKernelError(kernelErrors.forbidden(WIDGET_TOKEN_FORBIDDEN));
  const message =
    tool === "export_csv"
      ? "该工具仅供卡片界面使用；如需在对话中导出完整 CSV 文件，请调用 create_export。"
      : "该工具仅供卡片界面使用，请勿直接调用。";
  return {
    ...describeKernelError(kernelErrors.forbidden(message)),
    // Nothing the caller may not see was asked for, so the advice to check permissions is wrong.
    disposition: "retry_with_fix",
    next_action:
      CARD_TOOL_ALTERNATIVES[tool as WidgetScope] ??
      "请改用 query、explain 等模型工具完成同样的分析。",
  };
}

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
  tool: KernelTool,
  widgetTokenFor: (runId: string) => string,
  baseUrl?: string,
) {
  if (!outcome.ok)
    return {
      isError: true,
      content: [{ type: "text" as const, text: JSON.stringify(outcome.error) }],
    };
  const { card, data } = outcome;
  // A card arrives with the capability its own controls act under; an attribution's act on the
  // card it explains.
  const meta = card
    ? {
        payload: card.payload,
        widget_token: widgetTokenFor(
          isAttribution(card.payload) ? card.payload.base_run_id : card.payload.run_id,
        ),
        widget_context:
          card.context && baseUrl && !isAttribution(card.payload)
            ? { ...card.context, console_url: consoleRunUrl(baseUrl, card.payload.run_id) }
            : card.context,
      }
    : data
      ? { payload: data }
      : tool.card && { suppressed_card: true };
  return {
    structuredContent: outcome.structured,
    content: [{ type: "text" as const, text: outcome.text }],
    ...(meta && { _meta: meta }),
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

interface McpOptions {
  authenticated: boolean;
  webDir: string;
  widgetSecret?: string;
  /** Aborts every call of the server, as the client going away does. */
  signal?: AbortSignal;
}

/** An MCP server of the kernel tool surface and the Crystal card resource, for one caller. */
export function createKernelMcpServer(
  principal: Principal,
  deps: SurfaceDeps,
  { authenticated, webDir, widgetSecret = FALLBACK_WIDGET_SECRET, signal: closed }: McpOptions,
): McpServer {
  const { kernel } = deps;
  const surface = sharedToolSurface(deps);
  const origin = deps.exports?.baseUrl;
  const server = new McpServer(
    {
      name: "pa",
      version,
      title: "PA 人员分析",
      icons: origin
        ? [{ src: `${origin}/icon-192.png`, mimeType: "image/png", sizes: ["192x192"] }]
        : undefined,
    },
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
      inputSchema: advertised(inputSchema),
      outputSchema: tool.outputSchema,
      _meta: toolMeta(tool, securitySchemes),
    };
    const reply = (outcome: KernelToolOutcome) =>
      toCallResult(
        outcome,
        tool,
        (runId) =>
          signWidgetToken(
            widgetSecret,
            principal.userId,
            runId,
            SCOPES,
            Date.now(),
            kernel.runTtlMs,
          ),
        origin,
      );
    const handler = (input: unknown, { mcpReq }: ServerContext) =>
      kernel.lifecycle.run(async () => {
        const signal = kernel.lifecycle.signalFor(closed, mcpReq.signal);
        const envelope: ExecutionEnvelope = { signal, channel: "mcp" };
        let args = input;
        if (tool.visibility === "app") {
          const { widget_token: token, ...rest } =
            typeof input === "object" && input !== null && !Array.isArray(input)
              ? (input as Record<string, unknown>)
              : {};
          const runId = typeof rest.run_id === "string" ? rest.run_id : "";
          if (!verifyWidgetToken(widgetSecret, principal.userId, runId, token, tool.name)) {
            const error = cardToolRefusal(tool.name, token);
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
      });
    if (tool.card) registerAppTool(server, tool.name, config, handler);
    else server.registerTool(tool.name, config, handler);
  }
  registerAppResource(
    server,
    "crystal",
    CRYSTAL_CARD_URI,
    {
      _meta: { ui },
      description: "PA 透明口径分析结果卡片（展示图表、数据表、可信等级、口径与数据水位）",
    },
    async () => ({
      contents: [
        {
          uri: CRYSTAL_CARD_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: await widgetHtml(join(webDir, "widget", "crystal.html")),
          _meta: {
            ui,
            "openai/widgetDescription":
              "展示人员分析结果图表与数据表，附带可信等级、业务口径与数据水位",
            "openai/widgetPrefersBorder": false,
            "openai/widgetCSP": { connect_domains: [], resource_domains: [] },
          },
        },
      ],
    }),
  );
  return server;
}

/** The MCP endpoint. */
export function serveKernelMcp(
  request: Request,
  principal: Principal,
  deps: SurfaceDeps,
  authenticated: boolean,
  webDir: string,
  widgetSecret?: string,
): Promise<Response> {
  const options = { authenticated, webDir, widgetSecret, signal: request.signal };
  return createMcpHandler(() => createKernelMcpServer(principal, deps, options)).fetch(request);
}
