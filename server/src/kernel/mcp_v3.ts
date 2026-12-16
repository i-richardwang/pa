import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import type { Principal } from "../engine/access_control.ts";
import { DRILLDOWN_DEFAULT_LIMIT, DRILLDOWN_MAX_LIMIT } from "./drilldown.ts";
import { describeKernelError } from "./errors.ts";
import type { KernelService } from "./service.ts";

const CRYSTAL_URI = "ui://pa/crystal.html";
const ui = { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } };

const INSTRUCTIONS =
  "先调用 discover_workspace 获取当前账号可见的数据源、认证口径与协议说明，再用 analyze 运行认证口径（certified）、基于认证口径派生（fork）或自由组合（compose）。只依据返回的结果与叙述作答；遇到治理诊断按 suggestion 修正，不要猜测字段或口径。请求因权限或治理规则无法合法满足时，明确拒绝并列出原因与可行替代，不要自动执行未经用户确认的降级查询。用 show_crystal_card 展示结果；逐人记录只在授权卡片内下钻查看。";

const ident = z.string().regex(/^[a-z][a-z0-9_]*$/);
const jsonObject = z.record(z.string(), z.unknown());
const jsonText = z.union([z.string(), jsonObject]);
const clock = jsonText.describe(
  '观察时钟：{"kind":"point","at":"2026-11"}、{"kind":"latest"}、{"kind":"series","points":[...]} 或 {"kind":"range","from":"2026-01","to":"2026-11","grain":"month"}（按周 range 使用 YYYY-MM-DD 与 grain:"week"）',
);
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const discoverInput = z.strictObject({
  search: z.string().max(200).optional().describe("按标题或 ID 过滤数据源、认证口径和制品"),
  include_instructions: z.boolean().optional().describe("是否返回协议与治理说明，默认返回"),
});
const analyzeInput = z.strictObject({
  mode: z.enum(["certified", "fork", "compose"]),
  unit_id: ident.optional().describe("certified：认证单元 ID"),
  version: z.string().optional().describe("certified：版本，缺省为最新"),
  parent_id: ident.optional().describe("fork：父认证单元 ID"),
  parent_version: z.string().optional(),
  patches: z
    .union([z.string(), z.array(jsonObject)])
    .optional()
    .describe("fork：Strict-Op Hybrid 补丁数组"),
  title: z
    .string()
    .max(200)
    .optional()
    .describe("仅用于 fork：派生结果标题（compose 请写在 query.title 内）"),
  query: jsonText
    .optional()
    .describe("compose：Strict-Op Hybrid 分析单元 { title, steps, output? }"),
  clock,
  params: jsonText.optional().describe("参数取值，键为参数名"),
});
const inspectInput = z.strictObject({
  run_id: z.string().min(1),
  cell_coordinates: z.record(ident, scalar).describe("单元格坐标，键须与汇总分组维度完全一致"),
  clock_label: z.string().optional().describe("多观察时点结果中的时点标签"),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(DRILLDOWN_MAX_LIMIT).optional(),
});
const crystallizeInput = z.strictObject({
  run_id: z.string().optional().describe("已运行结果的 run_id，与 query 二选一"),
  query: jsonText.optional().describe("Strict-Op Hybrid 草稿单元，与 run_id 二选一"),
  id: ident,
  title: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  version: z.string().min(1).max(40),
  lift_params: z
    .array(jsonObject)
    .optional()
    .describe("提升为参数的字面量 { name, type, title, value }"),
  assertions: z
    .array(jsonObject)
    .min(1)
    .describe(
      "回归断言 { id, description, clock, params?, row_where?: { <dim>: <val> }, column, expect: <number>, tolerance? }；多行结果须用 row_where 定位目标行",
    ),
  validation_clock: clock,
  sample_params: jsonObject.optional(),
});
const manageInput = z.strictObject({
  action: z.enum(["save", "list", "get", "check_drift", "run", "archive"]),
  run_id: z.string().optional().describe("save：要保存的 run_id"),
  artifact_id: z.string().optional().describe("get / check_drift / run / archive：制品 ID"),
  title: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
  visibility: z.enum(["private", "shared"]).optional(),
  logic_mode: z.enum(["pinned", "follow"]).optional().describe("口径锁定：固定版本或跟随最新"),
  vintage_mode: z.enum(["pinned", "latest"]).optional().describe("数据版本锁定"),
  clock_mode: z.enum(["fixed", "relative"]).optional().describe("观察时钟锁定"),
  relative_clock: jsonObject
    .optional()
    .describe('{"kind":"latest"} 或 {"kind":"trailing","count":12,"unit":"month"}'),
  pin_mode: z
    .enum(["pinned", "latest"])
    .optional()
    .describe("run：pinned 按各项锁定重跑；latest 将口径与数据版本都切到最新"),
  logic_override: z
    .enum(["pinned", "latest"])
    .optional()
    .describe("run：单独覆盖口径锁定，优先于 pin_mode"),
  vintage_override: z
    .enum(["pinned", "latest"])
    .optional()
    .describe("run：单独覆盖数据版本锁定；pinned 在锁定的历史版本上重放"),
  clock_override: z
    .enum(["fixed", "relative"])
    .optional()
    .describe("run：单独覆盖观察时钟；relative 按所选数据版本的水位解析"),
  search: z.string().max(200).optional(),
});

const analyzeOutput = z.looseObject({
  ok: z.literal(true),
  run_id: z.string(),
  trust_badge: z.enum(["certified", "derived", "draft"]),
  title: z.string(),
  publication_version: z.string(),
  columns: z.array(jsonObject),
  rows: z.array(jsonObject),
  total_rows: z.number(),
  truncated: z.boolean(),
  can_drilldown: z.boolean(),
});
const recordsSummary = z.strictObject({
  run_id: z.string(),
  title: z.string(),
  total_matched: z.number(),
  offset: z.number(),
  limit: z.number(),
  has_more: z.boolean(),
  publication_version: z.string(),
});
const cardOutput = z.strictObject({
  run_id: z.string(),
  title: z.string(),
  trust_badge: z.enum(["certified", "derived", "draft"]),
});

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

function failure(error: unknown) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify(describeKernelError(error)) }],
  };
}

function diagnosticsFailure(diagnostics: unknown) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          code: "KERNEL_DIAGNOSTICS",
          message: "分析单元未通过内核校验，请按 suggestion 修正后重试",
          diagnostics,
        }),
      },
    ],
  };
}

function reply(value: Record<string, unknown>) {
  return {
    structuredContent: value,
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
  };
}

function annotations(readOnly: boolean, destructive = false) {
  return {
    readOnlyHint: readOnly,
    idempotentHint: readOnly,
    destructiveHint: destructive,
    openWorldHint: false,
  };
}

/** Self-describing PA Next MCP endpoint over the kernel service; only protocol mapping lives here. */
export function serveKernelMcp(
  request: Request,
  principal: Principal,
  service: KernelService,
  authenticated: boolean,
  webDir: string,
): Promise<Response> {
  return createMcpHandler(() => {
    const server = new McpServer(
      { name: "pa-next", version: "0.1.0" },
      { instructions: INSTRUCTIONS },
    );
    const securitySchemes = authenticated
      ? [{ type: "oauth2", scopes: ["mcp"] }]
      : [{ type: "noauth" }];

    server.registerTool(
      "discover_workspace",
      {
        title: "查看分析工作区",
        description:
          "返回当前账号可见的数据源与字段、发布版本与水位、认证口径（含参数与节点 ID）、已保存制品及其漂移状态，以及 Strict-Op Hybrid 协议与治理说明。分析前先调用。",
        annotations: annotations(true),
        inputSchema: discoverInput,
        outputSchema: z.looseObject({ publication_version: z.string() }),
        _meta: { securitySchemes },
      },
      async (input) => {
        try {
          return reply(await service.discoverWorkspace(principal, input));
        } catch (error) {
          return failure(error);
        }
      },
    );

    server.registerTool(
      "analyze",
      {
        title: "运行分析",
        description:
          "mode=certified 运行认证口径；mode=fork 以补丁派生认证口径并返回与官方口径的差异；mode=compose 运行 Strict-Op Hybrid 草稿。结果均为聚合数据，最多内联 200 行，完整结果用 show_crystal_card 展示。",
        annotations: annotations(false),
        inputSchema: analyzeInput,
        outputSchema: analyzeOutput,
        _meta: { securitySchemes },
      },
      async (input) => {
        try {
          const result = await service.analyze(principal, input);
          return result.ok ? reply(result) : diagnosticsFailure(result.diagnostics);
        } catch (error) {
          return failure(error);
        }
      },
    );

    server.registerTool(
      "inspect_records",
      {
        title: "查看单元格明细",
        description: `在卡片内读取一个聚合单元格的授权构成记录，每页默认 ${DRILLDOWN_DEFAULT_LIMIT} 条、最多 ${DRILLDOWN_MAX_LIMIT} 条。`,
        annotations: annotations(true),
        inputSchema: inspectInput,
        outputSchema: recordsSummary,
        _meta: {
          securitySchemes,
          "openai/widgetAccessible": true,
          ui: { visibility: ["app"] },
        },
      },
      async (input) => {
        try {
          const page = await service.inspectRecords(principal, input);
          return {
            structuredContent: recordsSummary.parse({
              run_id: page.run_id,
              title: page.title,
              total_matched: page.total_matched,
              offset: page.offset,
              limit: page.limit,
              has_more: page.has_more,
              publication_version: page.publication_version,
            }),
            content: [{ type: "text" as const, text: "已读取授权单元格记录。" }],
            _meta: { payload: page },
          };
        } catch (error) {
          return failure(error);
        }
      },
    );

    server.registerTool(
      "crystallize",
      {
        title: "认证为官方口径",
        description:
          "管理员将草稿或派生结果提升为不可变的认证单元：把字面量提升为参数，静态校验后逐条运行回归断言，任一断言失败即拒绝认证。",
        annotations: annotations(false),
        inputSchema: crystallizeInput,
        outputSchema: z.looseObject({
          ok: z.literal(true),
          unit_id: z.string(),
          version: z.string(),
        }),
        _meta: { securitySchemes },
      },
      async (input) => {
        try {
          const result = await service.crystallize(principal, input);
          if (result.ok) return reply(result);
          return diagnosticsFailure(result.diagnostics);
        } catch (error) {
          return failure(error);
        }
      },
    );

    server.registerTool(
      "manage_artifacts",
      {
        title: "管理分析制品",
        description:
          "save 以口径、数据版本、观察时钟三项独立锁定保存结果；list / get 查看可见制品；check_drift 分别报告口径漂移与数据版本漂移；run 默认按每项锁定各自的模式重跑（历史数据版本原样重放），可用 pin_mode 或逐项 override 切换；archive 由所有者归档。",
        annotations: annotations(false, true),
        inputSchema: manageInput,
        outputSchema: z.looseObject({}),
        _meta: { securitySchemes },
      },
      async (input) => {
        try {
          const { action, ...rest } = input;
          const args = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
          const result = await service.manageArtifacts(principal, { action, ...args });
          if ("ok" in result && result.ok === false) return diagnosticsFailure(result.diagnostics);
          return reply(result);
        } catch (error) {
          return failure(error);
        }
      },
    );

    registerAppResource(
      server,
      "crystal",
      CRYSTAL_URI,
      { _meta: { ui }, description: "透明口径分析结果" },
      async () => ({
        contents: [
          {
            uri: CRYSTAL_URI,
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

    registerAppTool(
      server,
      "show_crystal_card",
      {
        title: "展示分析卡片",
        description:
          "在卡片中展示一次 analyze 结果，包含可信等级、差异说明、数据水位与透明口径步骤。",
        inputSchema: z.strictObject({ run_id: z.string().min(1) }),
        outputSchema: cardOutput,
        annotations: annotations(true),
        _meta: {
          securitySchemes,
          "openai/outputTemplate": CRYSTAL_URI,
          "openai/toolInvocation/invoking": "正在打开卡片",
          "openai/toolInvocation/invoked": "卡片已就绪",
          ui: { resourceUri: CRYSTAL_URI, visibility: ["model"] },
        },
      },
      async ({ run_id }) => {
        try {
          const payload = await service.getCrystalPayload(principal, run_id);
          return {
            structuredContent: cardOutput.parse({
              run_id: payload.run_id,
              title: payload.title,
              trust_badge: payload.trust_badge,
            }),
            content: [{ type: "text" as const, text: "卡片已就绪。" }],
            _meta: { payload },
          };
        } catch (error) {
          return failure(error);
        }
      },
    );
    return server;
  }).fetch(request);
}
