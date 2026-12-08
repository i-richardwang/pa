import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createMcpHandler, McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import type { Capabilities } from "../capabilities/registry.ts";
import type { Principal } from "../engine/access_control.ts";
import type { Services } from "../core/services.ts";
import { name, recordCardInput, type RecordCardInput } from "@pa/semantic";
import { describeError } from "../core/contracts.ts";
import { capabilityTitles, queryUsageSubject } from "../core/usage_service.ts";
import { LimitExceededError } from "../engine/errors.ts";
const MCP_EXPORT_MAX_BYTES = 10 * 1024 * 1024;
const csvMime = "text/csv; charset=utf-8";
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
async function readExportResource(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const chunks: string[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MCP_EXPORT_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new LimitExceededError(
          MCP_EXPORT_MAX_BYTES,
          bytes,
          "CSV 超过 MCP 资源的 10 MiB 上限，请使用 export_csv 返回的 download_url 流式下载。",
        );
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join("");
  } finally {
    reader.releaseLock();
  }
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
          "先检索可见目录与期间，再执行语义查询。只依据当前目录和查询结果作答，不凭记忆补写指标、口径或数值。描述对比变化时沿用结果中的对照标签。空值（含未发布、未观测与受保护单元格）不等于 0。使用结果卡片展示分析，构成记录仅在授权的明细卡片内显示。",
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
    const showRecords = ({ run_id, ...cell }: RecordCardInput) =>
      s.query.inspectRecords(p, { source: { kind: "run", run_id }, ...cell });
    for (const [id, cap] of Object.entries(caps)) {
      server.registerTool(
        id,
        {
          title: cap.title,
          description: cap.description,
          annotations: annotations(id),
          inputSchema: cap.inputSchema,
          outputSchema: id === "inspect_records" ? pageSummary : cap.outputSchema,
          _meta: {
            securitySchemes,
            ...((id === "inspect_records" || id === "export_csv") && {
              "openai/widgetAccessible": true,
            }),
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
          const { value } = result;
          return {
            structuredContent: value,
            content: [
              { type: "text" as const, text: JSON.stringify(value) },
              ...("resource_uri" in value
                ? [
                    {
                      type: "resource_link" as const,
                      uri: value.resource_uri,
                      name: "pa_export.csv",
                      title: "下载 CSV",
                      mimeType: csvMime,
                    },
                  ]
                : []),
            ],
          };
        },
      );
    }
    server.registerResource(
      "export_csv",
      new ResourceTemplate("pa://export/{ticket}", { list: undefined }),
      { title: "下载 CSV", mimeType: csvMime },
      async (uri, { ticket }) => {
        const stream = await s.query.downloadExport(p, name.parse(ticket));
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: csvMime,
              text: await readExportResource(stream),
            },
          ],
        };
      },
    );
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
      const tool = records ? "show_record_card" : "show_result_card";
      registerAppTool(
        server,
        tool,
        {
          title: capabilityTitles[tool],
          description: records
            ? "在卡片中查看一个指标单元格的授权构成记录。"
            : "打开查询结果卡片。",
          inputSchema: records ? recordCardInput : z.strictObject({ run_id: name }),
          outputSchema: records ? summary : z.object({ explore_url: z.url(), run_id: name }),
          annotations: annotations("show"),
          _meta: {
            securitySchemes,
            "openai/outputTemplate": uri,
            "openai/toolInvocation/invoking": "正在打开卡片",
            "openai/toolInvocation/invoked": "卡片已就绪",
            ui: { resourceUri: uri, visibility: ["model"] },
          },
        },
        async (input: unknown) => {
          const start = performance.now();
          try {
            const locator = records ? recordCardInput.parse(input) : undefined;
            const result = locator
              ? await showRecords(locator)
              : await s.query.getRunForDisplay(p, z.object({ run_id: name }).parse(input).run_id);
            s.usage.log(
              p,
              tool,
              "ok",
              performance.now() - start,
              "explore_url" in result
                ? { subject: queryUsageSubject(result.query), row_count: result.result.rows.length }
                : {
                    row_count: result.rows.length,
                    truncated: result.truncated,
                  },
            );
            return {
              content: [{ type: "text" as const, text: "卡片已就绪。" }],
              _meta: { payload: result, ...(locator && { locator }) },
              ...("explore_url" in result
                ? { structuredContent: { run_id: result.run_id, explore_url: result.explore_url } }
                : { structuredContent: summary.parse(result) }),
            };
          } catch (e) {
            const { error } = describeError(e);
            s.usage.log(p, tool, "error", performance.now() - start, {
              error_code: error.code,
            });
            return {
              isError: true,
              content: [{ type: "text" as const, text: JSON.stringify(error) }],
            };
          }
        },
      );
    }
    return server;
  }).fetch(request);
}
