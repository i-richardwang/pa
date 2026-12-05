import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import type { Capabilities } from "../capabilities/registry.ts";
import type { Principal } from "../engine/access_control.ts";
import type { Services } from "../core/services.ts";
import { name } from "@pa/semantic";
import { describeError } from "../core/contracts.ts";
const ui = { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } };
const widgetCache = new Map<string, string>();
async function widgetHtml(path: string) {
  const cached = process.env.NODE_ENV === "production" && widgetCache.get(path);
  if (cached) return cached;
  const html = await readFile(path, "utf8").catch(() => {
    throw new Error("卡片资源尚未构建");
  });
  if (process.env.NODE_ENV === "production") widgetCache.set(path, html);
  return html;
}
function annotations(id: string) {
  const readonly = !["run_query", "manage_report", "export_csv", "submit_gap_feedback"].includes(
    id,
  );
  return {
    readOnlyHint: readonly,
    idempotentHint: readonly,
    destructiveHint: id === "manage_report",
    openWorldHint: false,
  };
}
export function serveMcp(
  request: Request,
  p: Principal,
  caps: Capabilities,
  s: Services,
  authenticated: boolean,
  webDir: string,
) {
  return createMcpHandler(() => {
    const server = new McpServer(
      { name: "pa", version: "0.2.0" },
      {
        instructions:
          "先检索可见指标与期间，再执行语义查询。使用结果卡片展示分析，构成记录仅在授权的明细卡片内显示。",
      },
    );
    const securitySchemes = authenticated
      ? [{ type: "oauth2", scopes: ["mcp"] }]
      : [{ type: "noauth" }];
    const summary = caps.inspect_records.outputSchema.pick({
      record_set_id: true,
      title: true,
      total_matched: true,
      data_as_of: true,
    });
    const pageSummary = summary.extend(
      caps.inspect_records.outputSchema.pick({ offset: true, limit: true, has_more: true }).shape,
    );
    for (const [id, cap] of Object.entries(caps)) {
      server.registerTool(
        id,
        {
          description: cap.description,
          annotations: annotations(id),
          inputSchema: cap.inputSchema,
          outputSchema: id === "inspect_records" ? pageSummary : cap.outputSchema,
          _meta: {
            securitySchemes,
            ...(id === "inspect_records" && { ui: { visibility: ["app"] } }),
          },
        },
        async (input: unknown) => {
          const result = await cap.invoke(p, input);
          if (!result.ok)
            return {
              isError: true,
              content: [{ type: "text" as const, text: JSON.stringify(result.error) }],
            };
          if (id === "inspect_records")
            return {
              structuredContent: pageSummary.parse(result.value),
              content: [{ type: "text" as const, text: "已读取授权单元格记录。" }],
              _meta: { payload: result.value },
            };
          return {
            structuredContent: result.value,
            content: [{ type: "text" as const, text: JSON.stringify(result.value) }],
          };
        },
      );
    }
    for (const kind of ["result", "records"] as const) {
      const uri = `ui://pa/${kind}.html`;
      registerAppResource(
        server,
        kind,
        uri,
        { _meta: { ui }, description: kind === "result" ? "分析结果" : "单元格明细" },
        async () => {
          const html = await widgetHtml(join(webDir, "widget", `${kind}.html`));
          return {
            contents: [
              {
                uri,
                mimeType: RESOURCE_MIME_TYPE,
                text: html,
                _meta: {
                  ui,
                  "openai/widgetDescription":
                    kind === "result" ? "呈现完整分析结果和期间口径" : "展示授权的构成记录",
                  "openai/widgetPrefersBorder": false,
                  "openai/widgetCSP": { connect_domains: [], resource_domains: [] },
                },
              },
            ],
          };
        },
      );
      const records = kind === "records";
      server.registerTool(
        records ? "show_record_card" : "show_result_card",
        {
          description: records ? "在卡片中查看授权单元格明细。" : "打开查询结果卡片。",
          inputSchema: records
            ? caps.inspect_records.inputSchema
            : z.strictObject({ run_id: name }),
          outputSchema: records ? summary : z.object({ explore_url: z.url(), run_id: name }),
          annotations: annotations("show"),
          _meta: {
            securitySchemes,
            "openai/outputTemplate": uri,
            "openai/widgetAccessible": true,
            "openai/toolInvocation/invoking": "正在打开卡片",
            "openai/toolInvocation/invoked": "卡片已就绪",
            ui: { resourceUri: uri, visibility: ["model"] },
          },
        },
        async (input: unknown) => {
          const start = performance.now();
          const tool = records ? "show_record_card" : "show_result_card";
          try {
            const result = records
              ? await s.query.inspectRecords(p, caps.inspect_records.inputSchema.parse(input))
              : await s.query.getRunForDisplay(p, z.object({ run_id: name }).parse(input).run_id);
            s.usage.log(p, tool, "ok", performance.now() - start);
            return {
              content: [{ type: "text" as const, text: "卡片已就绪。" }],
              _meta: { payload: result },
              ...("explore_url" in result
                ? { structuredContent: { run_id: result.run_id, explore_url: result.explore_url } }
                : { structuredContent: summary.parse(result) }),
            };
          } catch (e) {
            s.usage.log(p, tool, "error", performance.now() - start);
            return {
              isError: true,
              content: [{ type: "text" as const, text: JSON.stringify(describeError(e).error) }],
            };
          }
        },
      );
    }
    return server;
  }).fetch(request);
}
