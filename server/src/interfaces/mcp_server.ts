import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createMcpHandler,
  McpServer,
  ResourceTemplate,
  type StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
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
    const resultCardInput = z.strictObject({ run_id: name });
    const resultCardOutput = z.object({ explore_url: z.url(), run_id: name });
    function loggedInput<Input, Output>(
      tool: keyof typeof capabilityTitles,
      schema: StandardSchemaWithJSON<Input, Output>,
    ): StandardSchemaWithJSON<Input, Output> {
      const standard = schema["~standard"];
      return {
        "~standard": {
          ...standard,
          async validate(input, options) {
            const start = performance.now();
            const result = await standard.validate(input, options);
            if (result.issues) {
              s.usage.log(p, tool, "error", performance.now() - start, {
                error_code: "VALIDATION_ERROR",
              });
            }
            return result;
          },
        },
      };
    }
    function registerCapability<Input>(
      id: keyof Capabilities,
      cap: {
        title: string;
        description: string;
        inputSchema: StandardSchemaWithJSON<unknown, Input>;
        outputSchema: StandardSchemaWithJSON;
        run: (
          p: Principal,
          input: Input,
        ) => Promise<
          | { ok: true; value: Record<string, unknown> }
          | { ok: false; error: ReturnType<typeof describeError>["error"] }
        >;
      },
    ) {
      server.registerTool(
        id,
        {
          title: cap.title,
          description: cap.description,
          annotations: annotations(id),
          inputSchema: loggedInput(id, cap.inputSchema),
          outputSchema: id === "inspect_records" ? pageSummary : cap.outputSchema,
          _meta: {
            securitySchemes,
            ...((id === "inspect_records" || id === "export_csv") && {
              "openai/widgetAccessible": true,
            }),
            ...(id === "inspect_records" && { ui: { visibility: ["app"] } }),
          },
        },
        async (input) => {
          const result = await cap.run(p, input);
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
              ...(typeof value.resource_uri === "string"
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
    const registrations = {
      search_catalog: () => registerCapability("search_catalog", caps.search_catalog),
      list_dimension_values: () =>
        registerCapability("list_dimension_values", caps.list_dimension_values),
      run_query: () => registerCapability("run_query", caps.run_query),
      inspect_records: () => registerCapability("inspect_records", caps.inspect_records),
      export_csv: () => registerCapability("export_csv", caps.export_csv),
      find_reports: () => registerCapability("find_reports", caps.find_reports),
      manage_report: () => registerCapability("manage_report", caps.manage_report),
      submit_gap_feedback: () =>
        registerCapability("submit_gap_feedback", caps.submit_gap_feedback),
    } satisfies Record<keyof Capabilities, () => void>;
    for (const register of Object.values(registrations)) register();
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
    function registerCard<
      Input,
      Output extends Record<string, unknown>,
      Payload extends Record<string, unknown>,
    >(options: {
      kind: "result" | "records";
      tool: "show_result_card" | "show_record_card";
      resourceDescription: string;
      widgetDescription: string;
      toolDescription: string;
      inputSchema: StandardSchemaWithJSON<unknown, Input>;
      outputSchema: z.ZodType<Output>;
      load: (input: Input) => Promise<{
        payload: Payload;
        locator?: RecordCardInput;
        structured: unknown;
        telemetry: Parameters<Services["usage"]["log"]>[4];
      }>;
    }) {
      const uri = `ui://pa/${options.kind}.html`;
      registerAppResource(
        server,
        options.kind,
        uri,
        { _meta: { ui }, description: options.resourceDescription },
        async () => {
          const html = await widgetHtml(join(webDir, "widget", `${options.kind}.html`));
          return {
            contents: [
              {
                uri,
                mimeType: RESOURCE_MIME_TYPE,
                text: html,
                _meta: {
                  ui,
                  "openai/widgetDescription": options.widgetDescription,
                  "openai/widgetPrefersBorder": false,
                  "openai/widgetCSP": { connect_domains: [], resource_domains: [] },
                },
              },
            ],
          };
        },
      );
      registerAppTool(
        server,
        options.tool,
        {
          title: capabilityTitles[options.tool],
          description: options.toolDescription,
          inputSchema: loggedInput(options.tool, options.inputSchema),
          outputSchema: options.outputSchema,
          annotations: annotations("show"),
          _meta: {
            securitySchemes,
            "openai/outputTemplate": uri,
            "openai/toolInvocation/invoking": "正在打开卡片",
            "openai/toolInvocation/invoked": "卡片已就绪",
            ui: { resourceUri: uri, visibility: ["model"] },
          },
        },
        async (input) => {
          const start = performance.now();
          try {
            const { payload, locator, structured, telemetry } = await options.load(input);
            const structuredContent = options.outputSchema.parse(structured);
            s.usage.log(p, options.tool, "ok", performance.now() - start, telemetry);
            return {
              content: [{ type: "text" as const, text: "卡片已就绪。" }],
              _meta: { payload, ...(locator && { locator }) },
              structuredContent,
            };
          } catch (e) {
            const { error } = describeError(e);
            s.usage.log(p, options.tool, "error", performance.now() - start, {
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
    registerCard({
      kind: "result",
      tool: "show_result_card",
      resourceDescription: "分析结果",
      widgetDescription: "呈现完整分析结果和期间口径",
      toolDescription: "打开查询结果卡片。",
      inputSchema: resultCardInput,
      outputSchema: resultCardOutput,
      async load({ run_id }) {
        const result = await s.query.getRunForDisplay(p, run_id);
        return {
          payload: result,
          structured: { run_id: result.run_id, explore_url: result.explore_url },
          telemetry: {
            subject: queryUsageSubject(result.query),
            row_count: result.result.rows.length,
          },
        };
      },
    });
    registerCard({
      kind: "records",
      tool: "show_record_card",
      resourceDescription: "单元格明细",
      widgetDescription: "展示授权的构成记录",
      toolDescription: "在卡片中查看一个指标单元格的授权构成记录。",
      inputSchema: recordCardInput,
      outputSchema: summary,
      async load(locator) {
        const { run_id, ...cell } = locator;
        const result = await s.query.inspectRecords(p, {
          source: { kind: "run", run_id },
          ...cell,
        });
        return {
          payload: result,
          locator,
          structured: result,
          telemetry: { row_count: result.rows.length, truncated: result.truncated },
        };
      },
    });
    return server;
  }).fetch(request);
}
