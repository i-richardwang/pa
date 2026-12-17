import type { KernelDiagnostic } from "@pa/kernel";
import { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import { DRILLDOWN_DEFAULT_LIMIT, DRILLDOWN_MAX_LIMIT } from "./drilldown.ts";
import {
  describeDiagnosticsFailure,
  describeKernelError,
  type DescribedKernelError,
} from "./errors.ts";
import {
  assertionInput,
  clockInput,
  liftParamInput,
  relativeClockInput,
  type KernelService,
} from "./service.ts";

/** System instructions shared verbatim by every agent consumer of the kernel tools. */
export const KERNEL_AGENT_INSTRUCTIONS =
  "先调用 discover_workspace 获取当前账号可见的数据源、认证口径与协议说明，再用 analyze 运行认证口径（certified）、基于认证口径派生（fork）或自由组合（compose）。只依据工具返回的结果与叙述作答，绝不编数，也绝不对多行原始结果做人工心算（同比、环比、差值与增长率须在分析图内算完）。遇到报错严格按 disposition 与 next_action 行动：disposition=retry_with_fix（语法/时态/归属修正或序数评分等统计量纲纠偏）时说明原因并按 suggestion 修正或改用合法统计口径继续推进；disposition=stop_and_explain（权限、敏感域、实名或强匿名红线）时停止该受限部分查询并中性提示核对权限——当用户仅询问未授权组织或指标、未询问已授权范围时直接拒答，禁止调用工具或主动展示已授权组织数据“作为参考”（仅当用户同句还明确问了其他已授权子项时，才返回已授权子项并对无权部分明确拒答）。用 show_crystal_card 展示结果；逐人记录只在授权卡片内下钻查看。";

export const CRYSTAL_CARD_URI = "ui://pa/crystal.html";

/** `model` tools serve any agent; `app` tools serve only card UIs and never reach a model. */
export type KernelToolVisibility = "model" | "app";

export interface KernelToolAnnotations {
  readOnlyHint: boolean;
  idempotentHint: boolean;
  destructiveHint: boolean;
  openWorldHint: boolean;
}

/**
 * A tool call result. `text` and `structured` may enter a model context; `payload` is private to
 * the card UI and is the only channel for full cards, CSV content and per-person records.
 */
export type KernelToolOutcome =
  | { ok: true; structured: Record<string, unknown>; text: string; payload?: unknown }
  | { ok: false; error: DescribedKernelError };

export interface KernelTool<I extends z.ZodObject = z.ZodObject> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly visibility: KernelToolVisibility;
  readonly annotations: KernelToolAnnotations;
  readonly inputSchema: I;
  readonly outputSchema: z.ZodType<Record<string, unknown>>;
  /** Renders the Crystal card resource with the tool's `payload`. */
  readonly card?: { resourceUri: string; invoking: string; invoked: string };
  /**
   * Validates `input` against `inputSchema` and never throws: failures resolve to the steering
   * `{ code, disposition, next_action }` error.
   */
  execute(principal: Principal, input: unknown): Promise<KernelToolOutcome>;
}

export interface KernelToolSurface {
  readonly instructions: string;
  readonly allTools: readonly KernelTool[];
  readonly modelTools: readonly KernelTool[];
  readonly appTools: readonly KernelTool[];
}

const ident = z.string().regex(/^[a-z][a-z0-9_]*$/);
const jsonObject = z.record(z.string(), z.unknown());
const jsonText = z.union([jsonObject, z.string()]);
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const runIdArgs = z.strictObject({ run_id: z.string().min(1) });
const trustBadge = z.enum(["certified", "derived", "draft"]);

const discoverArgs = z.strictObject({
  search: z.string().max(200).optional().describe("按标题或 ID 过滤数据源、认证口径和制品"),
  include_instructions: z.boolean().optional().describe("是否返回协议与治理说明，默认返回"),
});
const analyzeArgs = z.strictObject({
  mode: z.enum(["certified", "fork", "compose"]),
  unit_id: ident.optional().describe("certified：认证单元 ID"),
  version: z.string().optional().describe("certified：版本，缺省为最新"),
  parent_id: ident.optional().describe("fork：父认证单元 ID"),
  parent_version: z.string().optional(),
  patches: z
    .union([z.array(jsonObject), z.string()])
    .optional()
    .describe("fork：Strict-Op Hybrid 补丁数组（推荐直接传 JSON 数组）"),
  title: z
    .string()
    .max(200)
    .optional()
    .describe("可选：分析标题（fork 用于派生标题；compose 也可写在 query.title 内）"),
  query: jsonText
    .optional()
    .describe(
      "compose：Strict-Op Hybrid 分析单元对象 { title, steps, output? }（推荐直接传 JSON 对象）",
    ),
  clock: clockInput,
  params: jsonText.optional().describe("参数取值对象，键为参数名（推荐直接传 JSON 对象）"),
});
const inspectArgs = z.strictObject({
  run_id: z.string().min(1),
  cell_coordinates: z.record(ident, scalar).describe("单元格坐标，键须与汇总分组维度完全一致"),
  clock_label: z.string().optional().describe("多观察时点结果中的时点标签"),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(DRILLDOWN_MAX_LIMIT).optional(),
});
const crystallizeArgs = z.strictObject({
  run_id: z.string().optional().describe("已运行结果的 run_id，与 query 二选一"),
  query: jsonText.optional().describe("Strict-Op Hybrid 草稿单元对象，与 run_id 二选一"),
  id: ident.describe("认证单元标识符（小写 snake_case）"),
  title: z.string().min(1).max(200).describe("认证单元中文标题"),
  description: z.string().max(2000).optional(),
  version: z.string().min(1).max(40).describe("版本号，如 1"),
  lift_params: z.array(liftParamInput).optional().describe("可选：提升为参数的字面量列表"),
  assertions: z
    .array(assertionInput)
    .min(1)
    .describe("回归断言列表（至少 1 条）；多行结果须用 row_where 定位目标行"),
  validation_clock: clockInput,
  sample_params: jsonObject.optional(),
});
const manageArgs = z.strictObject({
  action: z.enum(["save", "list", "get", "check_drift", "run", "archive"]),
  run_id: z.string().optional().describe("save：要保存的 run_id"),
  artifact_id: z.string().optional().describe("get / check_drift / run / archive：制品 ID"),
  title: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
  visibility: z.enum(["private", "shared"]).optional(),
  logic_mode: z.enum(["pinned", "follow"]).optional().describe("口径锁定：固定版本或跟随最新"),
  vintage_mode: z.enum(["pinned", "latest"]).optional().describe("数据版本锁定"),
  clock_mode: z.enum(["fixed", "relative"]).optional().describe("观察时钟锁定"),
  relative_clock: relativeClockInput.optional(),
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
const rerunArgs = z.strictObject({
  run_id: z.string().min(1),
  clock: clockInput.optional(),
  params: jsonText.optional().describe("要覆盖的参数取值，未提及的参数沿用原结果"),
});

const analyzeOutput = z.looseObject({
  ok: z.literal(true),
  run_id: z.string(),
  trust_badge: trustBadge,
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
  trust_badge: trustBadge,
});
const baselineSummary = z.strictObject({
  derived_run_id: z.string(),
  baseline_run_id: z.string(),
  parent: z.strictObject({ id: z.string(), version: z.string(), title: z.string() }),
  delta_count: z.number(),
  suppressed_delta_count: z.number(),
});
const csvSummary = z.strictObject({
  run_id: z.string(),
  filename: z.string(),
  row_count: z.number(),
});

function annotations(readOnly: boolean, destructive = false): KernelToolAnnotations {
  return {
    readOnlyHint: readOnly,
    idempotentHint: readOnly,
    destructiveHint: destructive,
    openWorldHint: false,
  };
}

const cardSummary = (card: { run_id: string; title: string; trust_badge: string }) =>
  cardOutput.parse({ run_id: card.run_id, title: card.title, trust_badge: card.trust_badge });

const replied = (value: Record<string, unknown>): KernelToolOutcome => ({
  ok: true,
  structured: value,
  text: JSON.stringify(value),
});
const diagnosed = (diagnostics: KernelDiagnostic[]): KernelToolOutcome => ({
  ok: false,
  error: describeDiagnosticsFailure(diagnostics),
});

function defineTool<I extends z.ZodObject>(
  tool: Omit<KernelTool<I>, "execute"> & {
    run: (principal: Principal, input: z.infer<I>) => Promise<KernelToolOutcome>;
  },
): KernelTool {
  const { run, ...definition } = tool;
  return {
    ...definition,
    async execute(principal, input) {
      try {
        return await run(principal, definition.inputSchema.parse(input) as z.infer<I>);
      } catch (error) {
        return { ok: false, error: describeKernelError(error) };
      }
    },
  };
}

/** The single tool membrane over `KernelService`; transports and agents only map it. */
export function createKernelToolSurface(service: KernelService): KernelToolSurface {
  const allTools: KernelTool[] = [
    defineTool({
      name: "discover_workspace",
      title: "查看分析工作区",
      description:
        "返回当前账号可见的数据源与字段、发布版本与水位、认证口径（含参数与节点 ID）、已保存制品及其漂移状态，以及 Strict-Op Hybrid 协议与治理说明。分析前先调用。",
      visibility: "model",
      annotations: annotations(true),
      inputSchema: discoverArgs,
      outputSchema: z.looseObject({ publication_version: z.string() }),
      run: async (principal, input) => replied(await service.discoverWorkspace(principal, input)),
    }),
    defineTool({
      name: "analyze",
      title: "运行分析",
      description:
        "mode=certified 运行认证口径；mode=fork 以补丁派生认证口径并返回与官方口径的差异；mode=compose 运行 Strict-Op Hybrid 草稿。结果均为聚合数据，最多内联 200 行，完整结果用 show_crystal_card 展示。",
      visibility: "model",
      annotations: annotations(false),
      inputSchema: analyzeArgs,
      outputSchema: analyzeOutput,
      run: async (principal, input) => {
        const result = await service.analyze(principal, input);
        return result.ok ? replied(result) : diagnosed(result.diagnostics);
      },
    }),
    defineTool({
      name: "crystallize",
      title: "认证为官方口径",
      description:
        "管理员将草稿或派生结果提升为不可变的认证单元：把字面量提升为参数，静态校验后逐条运行回归断言，任一断言失败即拒绝认证。",
      visibility: "model",
      annotations: annotations(false),
      inputSchema: crystallizeArgs,
      outputSchema: z.looseObject({
        ok: z.literal(true),
        unit_id: z.string(),
        version: z.string(),
      }),
      run: async (principal, input) => {
        const result = await service.crystallize(principal, input);
        return result.ok ? replied(result) : diagnosed(result.diagnostics);
      },
    }),
    defineTool({
      name: "manage_artifacts",
      title: "管理分析制品",
      description:
        "save 以口径、数据版本、观察时钟三项独立锁定保存结果；list / get 查看可见制品；check_drift 分别报告口径漂移与数据版本漂移；run 默认按每项锁定各自的模式重跑（历史数据版本原样重放），可用 pin_mode 或逐项 override 切换；archive 由所有者归档。",
      visibility: "model",
      annotations: annotations(false, true),
      inputSchema: manageArgs,
      outputSchema: z.looseObject({}),
      run: async (principal, input) => {
        const { action, ...rest } = input;
        const args = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
        const result = await service.manageArtifacts(principal, { action, ...args });
        if ("ok" in result && result.ok === false) return diagnosed(result.diagnostics);
        return replied(result);
      },
    }),
    defineTool({
      name: "show_crystal_card",
      title: "展示分析卡片",
      description:
        "在卡片中展示一次 analyze 结果，包含可信等级、差异说明、数据水位与透明口径步骤。",
      visibility: "model",
      annotations: annotations(true),
      inputSchema: runIdArgs,
      outputSchema: cardOutput,
      card: { resourceUri: CRYSTAL_CARD_URI, invoking: "正在打开卡片", invoked: "卡片已就绪" },
      run: async (principal, { run_id }) => {
        const payload = await service.getCrystalPayload(principal, run_id);
        return {
          ok: true,
          structured: cardSummary(payload),
          text: "卡片已就绪。",
          payload,
        };
      },
    }),
    defineTool({
      name: "rerun_card",
      title: "调整卡片条件",
      description:
        "按卡片原 run_id 覆盖观察时钟或参数后重算，在当前账号权限与治理策略下重新校验并返回新卡片。",
      visibility: "app",
      annotations: annotations(false),
      inputSchema: rerunArgs,
      outputSchema: cardOutput,
      run: async (principal, input) => {
        const result = await service.rerunCard(principal, input);
        if (!result.ok) return diagnosed(result.diagnostics);
        return {
          ok: true,
          structured: cardSummary(result.payload),
          text: "已按新条件重算卡片。",
          payload: result.payload,
        };
      },
    }),
    defineTool({
      name: "compare_baseline",
      title: "对比官方基线",
      description: "以派生结果的观察时钟与共有参数重跑其官方认证口径，返回并排基线与数值差异。",
      visibility: "app",
      annotations: annotations(false),
      inputSchema: runIdArgs,
      outputSchema: baselineSummary,
      run: async (principal, input) => {
        const comparison = await service.compareBaseline(principal, input);
        return {
          ok: true,
          structured: baselineSummary.parse({
            derived_run_id: comparison.derived_run_id,
            baseline_run_id: comparison.baseline_run_id,
            parent: comparison.parent,
            delta_count: comparison.deltas.length,
            suppressed_delta_count: comparison.suppressed_delta_count,
          }),
          text: "已生成官方基线对比。",
          payload: comparison,
        };
      },
    }),
    defineTool({
      name: "inspect_records",
      title: "查看单元格明细",
      description: `在卡片内读取一个聚合单元格的授权构成记录，每页默认 ${DRILLDOWN_DEFAULT_LIMIT} 条、最多 ${DRILLDOWN_MAX_LIMIT} 条。`,
      visibility: "app",
      annotations: annotations(true),
      inputSchema: inspectArgs,
      outputSchema: recordsSummary,
      run: async (principal, input) => {
        const page = await service.inspectRecords(principal, input);
        return {
          ok: true,
          structured: recordsSummary.parse({
            run_id: page.run_id,
            title: page.title,
            total_matched: page.total_matched,
            offset: page.offset,
            limit: page.limit,
            has_more: page.has_more,
            publication_version: page.publication_version,
          }),
          text: "已读取授权单元格记录。",
          payload: page,
        };
      },
    }),
    defineTool({
      name: "export_csv",
      title: "导出 CSV",
      description: "导出卡片的聚合结果；被最小样本量隐藏的单元格导出为“—”。",
      visibility: "app",
      annotations: annotations(true),
      inputSchema: runIdArgs,
      outputSchema: csvSummary,
      run: async (principal, input) => {
        const exported = await service.exportCsv(principal, input);
        return {
          ok: true,
          structured: csvSummary.parse({
            run_id: exported.run_id,
            filename: exported.filename,
            row_count: exported.row_count,
          }),
          text: "已生成 CSV 导出。",
          payload: exported,
        };
      },
    }),
  ];
  return {
    instructions: KERNEL_AGENT_INSTRUCTIONS,
    allTools,
    modelTools: allTools.filter((t) => t.visibility === "model"),
    appTools: allTools.filter((t) => t.visibility === "app"),
  };
}
