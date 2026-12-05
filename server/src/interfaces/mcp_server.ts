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
export function serveMcp(
  request: Request,
  p: Principal,
  caps: Capabilities,
  s: Services,
  authenticated: boolean,
  webDir: string,
) {
  return createMcpHandler(() => {
    const server = new McpServer({ name: "pa", version: "0.2.0" });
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
        { description: kind === "result" ? "分析结果" : "单元格明细" },
        async () => {
          const html = await readFile(join(webDir, "widget", `${kind}.html`), "utf8").catch(
            (error: unknown) => {
              throw new Error(`Widget resource unavailable: ${kind}`, { cause: error });
            },
          );
          return { contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }] };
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
          _meta: { securitySchemes, ui: { resourceUri: uri, visibility: ["model"] } },
        },
        async (input: unknown) => {
          try {
            const result = records
              ? await s.query.inspectRecords(p, caps.inspect_records.inputSchema.parse(input))
              : await s.query.replayQueryRun(p, z.object({ run_id: name }).parse(input).run_id);
            return {
              content: [{ type: "text" as const, text: "卡片已就绪。" }],
              _meta: { payload: result },
              ...("explore_url" in result
                ? { structuredContent: { explore_url: result.explore_url } }
                : { structuredContent: summary.parse(result) }),
            };
          } catch (e) {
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
