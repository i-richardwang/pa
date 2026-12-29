import { TrustBadgeSchema as trustBadge, type KernelDiagnostic } from "@pa/kernel";
import { agentScope, isPercent, type CrystalBoxPayload } from "@pa/kernel/protocol";
import type {
  AttributionPayload,
  BaselineComparison,
  MetricDefinitionDoc,
  CardHostContext,
  CardPayload,
  CsvExportResult,
  DimensionValues,
} from "@pa/kernel/protocol";
import { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import type { RecordCell, ProposalEffect, WriteChange } from "../protocol/agent.ts";
import {
  describeDiagnosticsFailure,
  describeKernelError,
  KernelRequestError,
  type DescribedKernelError,
} from "./errors.ts";
import type { ExecutionEnvelope } from "./execution.ts";
import {
  cardDimensionValuesInput,
  certifyInput,
  explainInput,
  metricRecipeInput,
  queryInput,
  rerunCardInput,
  saveViewInput,
} from "./inputs.ts";
import { type CatalogDeps, catalogInput, catalogSize, lookupInput } from "./catalog_service.ts";
import { defineInput } from "./metric_definition.ts";
import type { KernelBoardService } from "./boards.ts";
import type { KernelService } from "./service.ts";
import {
  compactComparisonForAgent,
  compactRow,
  formatAttributionForAgent,
  formatQueryForAgent,
  recordRow,
} from "./agent_format.ts";
import { boardInput, boardWrite } from "./board_actions.ts";
import { SUPPRESSED_MARK } from "./card_actions.ts";
import { EXPORT_TICKET_TTL_MS, type ExportTicketStore } from "./export_tickets.ts";
import {
  commitWrite,
  type Plan,
  requireDigest,
  reword,
  store,
  WRITE_CONTROLS,
  type WriteControls,
  type WriteRequest,
} from "./write_plan.ts";

export const KERNEL_AGENT_INSTRUCTIONS =
  '需要字段、口径、配方、视图、看板或某次运行的依据时用 catalog 的 inspect，写内联公式或指标定义前用 include_guide。用 lookup 核对组织及筛选值。临时探索、派生计算或单源汇总直接在 query.metrics 中用 aggregate 简写或 inline 完整 DAG，并与官方指标自由并排组合；需要跨分析复用公式或后续认证为官方指标时用 define_metric（支持直接写 steps、aggregate，或用 from_run / from_view 从已有卡片或视图显式提取局部指标），派生时在官方配方上改动并保留未改动步骤的 ID。统一用 query 求值、切片、趋势、对照与展示卡片（支持 from 已有 run_id 继续调整，省略 compare_to 继承可重放对照——业务对照、基线和指标切片，一次性 run 与 latest 不自动继承；传 null 取消对照）。需要特定图表（折线、柱状、多指标柱线组合、排行/差值条、透视矩阵）时在 presentation.plot 中指定，基于已有 run_id 换图直接用 query({ from: run_id, presentation }) 且只引用 plottable_measures 中的原始列名。query 与 explain 默认向用户展示卡片，中间核对步骤设 present=false，只展示支撑结论的卡片。已展示卡片时直接写关键结论、异常点与驱动因素，不要把卡片数据整张手抄成 Markdown 表格，仅在小规模跨卡片并排对照时用紧凑简表。仅当你能执行本地命令或脚本、须分析完整 CSV 时才用 create_export，绝不手抄大表或用截断预览外推。正文写给业务读者，指标与维度用中文名称，不写字段名、参数名或内部标识。只依据工具结果与口径作答，绝不编数，绝不对多行结果做人工心算。同比、环比用 compare_to 的 yoy、mom，前年同期传 {shift:{years:-2}}，固定对照传 {clock:"2024-11"}。同比涨幅前五传 compare_to=yoy、sort=[{column:指标列名,direction:"desc",value:"delta"}]、limit=5，百分比差值按百分点读，非百分比相对变化用 pct_change。业务对照随 save_view 保留，动态追踪用 live。其他统计交给内核。追问由什么驱动、贡献或构成时，对单时点卡片或其对比卡片用 explain，各维度独立拆解同一总量，禁止跨维度相加或称某维度解释了总变化的百分之几。<suppressed> 表示受保护而隐藏，禁止反推或将空结果当成 0。按用户意图用 save_view 保存视图（随视图保留局部指标，不自动登记个人指标），用 board 编排看板。遇到报错严格按 disposition 与 next_action 行动：disposition=ask_user 时先请用户选择，未经明确选择不得改变统计量、替换排名、取消限制或猜测指标调用。disposition=retry_with_fix 时仅在保持原问题含义的前提下按 suggestion 修正计算并继续推进；disposition=retry_later（服务繁忙或查询排队已满）时不要修改入参，稍后原样重试一次，仍失败则如实说明；disposition=stop_and_explain（权限、数据源/字段授权、实名或强匿名红线）时停止该受限部分查询并中性提示核对权限——当用户仅询问未授权组织或指标、未询问已授权范围时直接拒答，禁止调用工具或主动展示已授权组织数据“作为参考”（仅当用户同句还明确问了其他已授权子项时，才返回已授权子项并对无权部分明确拒答）。用户明确要看名单或构成记录时，用 query 保留人群条件查询对应统计量，传 present: {records:true}，多指标用 present: {records:["指标列名"]}，不按姓名或工号分组。只问统计量时不展开。按 record_actions 区分人员名单（people）、构成记录（records）与分母队列（denominator）。不可用时只说明原因，不编造名单。外部客户端请求名单时直接提供对应的 url，缺少直达地址时可用 console_url 查看汇总。';

export const CRYSTAL_CARD_URI = "ui://pa/crystal.html";

/** `model` tools serve any agent; `app` tools serve only card UIs and never reach a model. */
export type KernelToolVisibility = "model" | "app";

/** What a call does to stored state, from least to most grave. */
const EFFECTS = ["read", "mutate", "destructive"] as const;
export type KernelToolEffect = (typeof EFFECTS)[number];

export interface KernelToolAnnotations {
  readOnlyHint: boolean;
  idempotentHint: boolean;
  destructiveHint: boolean;
  openWorldHint: boolean;
}

/** A write planned in full and not carried out, or why it would be refused. */
export type KernelToolProposal =
  | {
      ok: true;
      change: WriteChange;
      /** The request to plan it from again. It may name what a later reader must not see. */
      input: Record<string, unknown>;
      /** Data sources actually read while planning this write. */
      readonly accessedSources: readonly string[];
      /** This very write in other words, where `change` lists them as editable; plans nothing. */
      reword(overrides: Readonly<Record<string, unknown>>): KernelToolProposal;
      /** Carries this very write out, as a call of its own with its own `envelope`. */
      commit(envelope?: ExecutionEnvelope): Promise<KernelToolOutcome>;
      /** Records an error when confirmation fails after planning (e.g. digest conflict) before commit. */
      auditFailure(envelope: ExecutionEnvelope, errorCode: string): Promise<void>;
    }
  | { ok: false; error: DescribedKernelError };

/**
 * A tool call result. `text` and `structured` may enter a model context; `card` and `data` are
 * private to the card UI, the only channel for full cards, candidate values and CSV content.
 */
export type KernelToolOutcome =
  | {
      ok: true;
      structured: Record<string, unknown>;
      text: string;
      /** What storage keeps in place of a `text` that holds a short-lived credential. */
      persistedText?: string;
      /** The card the call shows, with what its controls may offer its viewer. */
      card?: { payload: CardPayload; context?: CardHostContext; records?: RecordCell[] };
      /** What an open card asked for besides a card. */
      data?:
        | DimensionValues
        | BaselineComparison
        | CsvExportResult
        | AttributionPayload
        | MetricDefinitionDoc;
      referencedRuns?: string[];
      /** How many entries a search matched, kept with the call's audit entry only. */
      matched?: number;
      /** Data sources read directly by the tool call, kept with the call's audit entry only. */
      accessed_sources?: string[];
    }
  | { ok: false; error: DescribedKernelError };

export interface KernelTool<I extends z.ZodObject = z.ZodObject> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly adminOnly?: boolean;
  readonly visibility: KernelToolVisibility;
  /** Every effect some call of the tool has; `annotations` follow from them. */
  readonly effects: readonly KernelToolEffect[];
  readonly annotations: KernelToolAnnotations;
  readonly inputSchema: I;
  readonly outputSchema: z.ZodType<Record<string, unknown>>;
  /** Renders the Crystal card resource with the `card` of the tool's outcome. */
  readonly card?: { resourceUri: string; invoking: string; invoked: string };
  /** The effect of a call with `input`; one the tool would refuse counts as its gravest. */
  classifyEffect(input: unknown): KernelToolEffect;
  /**
   * Validates `input` against `inputSchema` and resolves failures to the steering
   * `{ code, disposition, next_action }` error; only the caller's own cancellation throws. Each
   * call takes its own `envelope`.
   */
  execute(
    principal: Principal,
    input: unknown,
    envelope?: ExecutionEnvelope,
  ): Promise<KernelToolOutcome>;
  /**
   * Plans what `execute` would do with `input` and changes nothing; only tools that write have it.
   * Fails with the same steering errors, and only a failure leaves an audit entry.
   */
  propose?(
    principal: Principal,
    input: unknown,
    envelope?: ExecutionEnvelope,
  ): Promise<KernelToolProposal>;
}

export interface KernelToolSurface {
  readonly instructions: string;
  modelToolsFor(principal: Principal): readonly KernelTool[];
  readonly appTools: readonly KernelTool[];
}

const jsonObject = z.record(z.string(), z.unknown());
const runIdArgs = z.strictObject({ run_id: z.string().min(1) });

const groupingOutput = {
  group_by: z.array(z.string()),
  required_group_by: z.array(z.string()).optional(),
  degenerate_terms: z
    .array(
      z.strictObject({
        measure: z.string(),
        title: z.string(),
        reason: z.string(),
        operation: z.enum(["/", "-"]),
        whole_measure: z.boolean(),
      }),
    )
    .optional(),
};
function requestedCells(
  payload: CrystalBoxPayload,
  present: z.infer<typeof queryInput>["present"],
): RecordCell[] | undefined {
  if (typeof present !== "object") return;
  const keys = payload.columns.filter((c) => c.role === "measure").map((c) => c.key);
  const measures = present.records === true ? keys : [...new Set(present.records)];
  const invalid = (message: string) =>
    new KernelRequestError(
      400,
      "VALIDATION_ERROR",
      message,
      undefined,
      "保留原口径，使用 from 引用返回的 run_id 修正展示请求。目标不明确时先请用户选择。",
      { runId: payload.run_id },
    );
  if (present.records === true ? keys.length !== 1 : measures.some((key) => !keys.includes(key)))
    throw invalid(`请用 present.records 数组指定指标列，可选 ${keys.join("、")}`);
  if (!present.row && payload.rows.length === 0) return;
  const row = recordRow(payload, present.row);
  if (row === undefined)
    throw invalid(
      "请限定到一个人群和时点。只有明确查看整体且存在整体行时，才传入 present.row = overall。",
    );
  return measures.map((measure) => ({ measure, row }));
}

const queryOutput = z.looseObject({
  ...groupingOutput,
  ok: z.literal(true),
  run_id: z.string(),
  trust_badge: trustBadge,
  title: z.string(),
  publication_version: z.string(),
  stale: z.literal(true).optional(),
  columns: z.array(jsonObject),
  rows: z.array(jsonObject),
  returned_rows: z.number(),
  total_rows: z.number(),
  truncated: z.boolean(),
  truncation_reason: z.enum(["row_limit", "size_limit"]).optional(),
  truncation_note: z.string().optional(),
  console_url: z.string().optional(),
  record_actions: z.array(
    z.union([
      z.strictObject({
        measure: z.string(),
        kind: z.enum(["people", "records", "denominator"]),
        url: z.string().optional(),
      }),
      z.strictObject({
        measure: z.string(),
        unavailable: z.enum(["permission", "stale", "unsupported", "suppressed", "empty"]),
      }),
    ]),
  ),
});
const exportOutput = z.looseObject({
  ok: z.literal(true),
  run_id: z.string(),
  download_url: z.string(),
  expires_at: z.string(),
  expires_in_seconds: z.number(),
  single_use: z.literal(true),
  filename: z.string(),
  row_count: z.number(),
  columns: z.array(jsonObject),
  overall_row: jsonObject.optional(),
  comparison: jsonObject.optional(),
  notes: z.array(z.string()),
});
const explainOutput = z.looseObject({
  ok: z.literal(true),
  run_id: z.string(),
  base_run_id: z.string(),
  mode: z.enum(["change", "structure"]),
  measure: jsonObject,
  current_total: z.number(),
  dimensions: z.array(jsonObject),
});
const cardOutput = z.strictObject({
  run_id: z.string(),
  title: z.string(),
  trust_badge: trustBadge,
  ...groupingOutput,
});
const baselineSummary = z.strictObject({
  derived_run_id: z.string(),
  baseline_run_id: z.string(),
  parent: z.strictObject({ id: z.string(), version: z.string(), title: z.string() }),
  delta_count: z.number(),
  suppressed_delta_count: z.number(),
});
const dimensionValuesSummary = z.strictObject({
  run_id: z.string(),
  column: z.string(),
  value_count: z.number(),
});
const attributionSummary = z.strictObject({
  run_id: z.string(),
  base_run_id: z.string(),
  dimension_count: z.number(),
});
function modelChange(change: WriteChange): WriteChange {
  if (change.kind !== "metric.define" && change.kind !== "metric.certify") return change;
  const { sql: _, ...summary } = change;
  return summary;
}

const recipeSummary = z.strictObject({
  run_id: z.string(),
  measure: z.string(),
  unit_id: z.string(),
  version: z.string(),
});
const csvSummary = z.strictObject({
  run_id: z.string(),
  filename: z.string(),
  row_count: z.number(),
});

function annotationsFromEffects(effects: readonly KernelToolEffect[]): KernelToolAnnotations {
  const readOnlyHint = effects.every((e) => e === "read");
  return {
    readOnlyHint,
    idempotentHint: readOnlyHint,
    destructiveHint: effects.includes("destructive"),
    openWorldHint: false,
  };
}
const archiving = ({ action }: { action?: string }): ProposalEffect =>
  action === "archive" ? "destructive" : "mutate";

function cardSummary(card: CrystalBoxPayload) {
  const { run_id, title, trust_badge } = card;
  const { group_by, required_group_by, degenerate_terms } = agentScope(card);
  return cardOutput.parse({
    run_id,
    title,
    trust_badge,
    group_by,
    required_group_by,
    degenerate_terms,
  });
}

const replied = (value: Record<string, unknown>): KernelToolOutcome => ({
  ok: true,
  structured: value,
  text: JSON.stringify(value),
});
const diagnosed = (diagnostics: KernelDiagnostic[]): KernelToolOutcome => ({
  ok: false,
  error: describeDiagnosticsFailure(diagnostics),
});

type ToolDefinition<I extends z.ZodObject> = Omit<
  KernelTool<I>,
  "annotations" | "effects" | "classifyEffect" | "execute" | "propose"
>;

/** Defines tools over `kernel`; every call of one leaves an audit entry, a refused one included. */
function toolDefiner(kernel: KernelService) {
  /** Runs `work`; a failure becomes a steering error, a cancellation throws. */
  const attempt = async <R>(
    envelope: ExecutionEnvelope,
    work: () => Promise<R>,
  ): Promise<R | { ok: false; error: DescribedKernelError }> => {
    try {
      envelope.signal?.throwIfAborted();
      return await work();
    } catch (error) {
      if (envelope.signal?.aborted) throw error;
      return { ok: false, error: describeKernelError(error) };
    }
  };

  function defineTool<I extends z.ZodObject>({
    run,
    ...definition
  }: ToolDefinition<I> & {
    run: (
      principal: Principal,
      input: z.infer<I>,
      envelope: ExecutionEnvelope,
    ) => Promise<KernelToolOutcome>;
  }): KernelTool {
    return {
      ...definition,
      effects: ["read"],
      annotations: annotationsFromEffects(["read"]),
      classifyEffect: () => "read",
      execute: (principal, input, envelope = {}) =>
        auditTool(kernel, principal, envelope, definition.name, () =>
          attempt(envelope, () =>
            run(principal, definition.inputSchema.parse(input) as z.infer<I>, envelope),
          ),
        ),
    };
  }

  /**
   * A tool whose calls write. One plan stands behind all three ways to use it: a dry run and a
   * proposal show its change, and a call carries it out.
   */
  function defineWriteTool<I extends z.ZodObject, T>({
    writes,
    effectOf = () => writes[0],
    write,
    reply,
    outputSchema,
    ...tool
  }: Omit<ToolDefinition<I>, "outputSchema"> & {
    outputSchema: z.ZodObject;
    /** Every effect a call that is carried out may have, the usual one first. */
    writes: readonly [ProposalEffect, ...ProposalEffect[]];
    /** Tells the calls of a tool with several effects apart. */
    effectOf?: (input: z.infer<I>) => ProposalEffect;
    write: (principal: Principal, input: z.infer<I>) => WriteRequest<T>;
    reply: (value: T) => Record<string, unknown>;
  }): KernelTool {
    const inputSchema = tool.inputSchema.safeExtend(WRITE_CONTROLS);
    const effects = ["read", ...writes] as const;
    const asked = (principal: Principal, raw: unknown) => {
      const { dry_run, expect_digest, ...input } = inputSchema.parse(raw) as WriteControls &
        z.infer<I>;
      return { dry_run, expect_digest, request: write(principal, input as unknown as z.infer<I>) };
    };
    const review = async (
      { plan }: WriteRequest<T>,
      expected: string | undefined,
      envelope: ExecutionEnvelope,
    ) => {
      envelope.signal?.throwIfAborted();
      const planned = await plan(envelope);
      envelope.signal?.throwIfAborted();
      requireDigest(planned, expected);
      return planned;
    };
    const proposal = (
      principal: Principal,
      entry: WriteRequest<T>["entry"],
      plan: Plan<T>,
      input: Record<string, unknown>,
      plannedSources: readonly string[],
    ): KernelToolProposal => ({
      ok: true,
      change: plan.change,
      input,
      accessedSources: plannedSources,
      reword: (overrides) => {
        try {
          const reworded = reword(plan, overrides);
          const words = Object.keys(overrides).map((field) => [
            field,
            reworded.wording[field as keyof typeof reworded.wording] ?? "",
          ]);
          const request = { ...input, ...Object.fromEntries(words) };
          return proposal(principal, entry, reworded, request, plannedSources);
        } catch (error) {
          return { ok: false, error: describeKernelError(error) };
        }
      },
      commit: (envelope = {}) => {
        if (plannedSources.length) kernel.audit.recordAccessedSources(envelope, plannedSources);
        return auditTool(kernel, principal, envelope, tool.name, () =>
          attempt(envelope, async () =>
            replied(
              reply(
                await kernel.audit.audited(principal, envelope, entry, () =>
                  store(plan, kernel.work, envelope.signal),
                ),
              ),
            ),
          ),
        );
      },
      auditFailure: async (envelope, errorCode) => {
        if (plannedSources.length) kernel.audit.recordAccessedSources(envelope, plannedSources);
        await kernel.audit.auditedUnlessClaimed(
          principal,
          envelope,
          { action: `tool.${tool.name}` },
          async () => ({ value: undefined, audit: { outcome: "error", error_code: errorCode } }),
        );
      },
    });
    return {
      ...tool,
      inputSchema,
      outputSchema: outputSchema.partial().extend({
        dry_run: z.literal(true).optional(),
        change: jsonObject.optional(),
      }),
      effects,
      annotations: annotationsFromEffects(effects),
      classifyEffect: (input) => {
        const parsed = inputSchema.safeParse(input);
        if (!parsed.success) return EFFECTS.findLast((e) => writes.some((w) => w === e))!;
        return (parsed.data as WriteControls).dry_run
          ? "read"
          : effectOf(parsed.data as z.infer<I>);
      },
      execute: (principal, input, envelope = {}) =>
        auditTool(kernel, principal, envelope, tool.name, () =>
          attempt(envelope, async () => {
            const { dry_run, expect_digest, request } = asked(principal, input);
            return replied(
              dry_run
                ? {
                    dry_run: true,
                    change: modelChange((await review(request, expect_digest, envelope)).change),
                  }
                : reply(await commitWrite(kernel, principal, envelope, request, expect_digest)),
            );
          }),
        ),
      propose: async (principal, input, envelope = {}) => {
        let planned: KernelToolProposal;
        try {
          planned = await attempt(envelope, async () => {
            const { expect_digest, request } = asked(principal, input);
            const { dry_run: _, expect_digest: __, ...kept } = input as Record<string, unknown>;
            const plan = await review(request, expect_digest, envelope);
            return proposal(
              principal,
              request.entry,
              plan,
              kept,
              kernel.audit.accessedSourcesOf(envelope),
            );
          });
        } catch (error) {
          await kernel.audit
            .auditedUnlessClaimed(principal, envelope, { action: `tool.${tool.name}` }, () =>
              Promise.reject(error),
            )
            .catch(() => {});
          throw error;
        }
        if (!planned.ok) {
          await auditTool(kernel, principal, envelope, tool.name, async () => planned);
        } else if (planned.accessedSources.length && !envelope.proposalId) {
          await kernel.audit.auditedUnlessClaimed(
            principal,
            envelope,
            { action: `tool.${tool.name}` },
            async () => ({
              value: undefined,
              audit: { accessed_sources: [...planned.accessedSources] },
            }),
          );
        }
        return planned;
      },
    };
  }

  return { defineTool, defineWriteTool };
}

/** Records a tool call that crossed no audit boundary of its own, such as a refused one. */
export function auditTool(
  kernel: KernelService,
  principal: Principal,
  envelope: ExecutionEnvelope,
  tool: string,
  execute: () => Promise<KernelToolOutcome>,
): Promise<KernelToolOutcome> {
  const entry = { action: `tool.${tool}` };
  return kernel.audit.auditedUnlessClaimed<KernelToolOutcome>(
    principal,
    envelope,
    entry,
    async () => {
      const value = await execute();
      if (!value.ok) {
        const { code, diagnostics } = value.error;
        const error_code = code === "KERNEL_DIAGNOSTICS" ? (diagnostics?.[0]?.code ?? code) : code;
        return { value, audit: { outcome: "error", error_code } };
      }
      const { run_id } = value.structured;
      return {
        value,
        audit: {
          run_id: typeof run_id === "string" ? run_id : undefined,
          row_count: value.matched,
          ...(value.accessed_sources && { accessed_sources: value.accessed_sources }),
        },
      };
    },
  );
}

/** Where one-time downloads are served and what holds their tickets. */
export interface ExportDeps {
  /** The configured public address, never one a request names. */
  baseUrl: string;
  tickets: ExportTicketStore;
}

const EXPORT_NOTES = [
  "链接 10 分钟内有效、仅可下载一次，请勿转发他人。",
  `“${SUPPRESSED_MARK}”表示受最小样本量保护而隐藏，不是 0 也不是空值，勿直接转为 0 求和。`,
  "以 = + - @ 开头的文本单元格带有防 Excel 公式注入的 ' 前缀。",
  "维度编码列建议按字符串读取（如 dtype=str），避免丢失前导零。",
];
const RATE_NOTE =
  "百分比列用小数原值，0.01 即 1%，差值 0.01 即 1 个百分点。百分比列标明 value_unit 为 percent。";
const BLANK_COMPARISON_NOTE =
  "对比列留空表示没有可计算的结果（数值受保护、仅一侧有该分组，或参照为零、为空），不是 0。";
const UNSAVED_LINK = "（一次性下载链接未持久保存，如需下载请重新调用 create_export）";

/** The single tool membrane over `KernelService`; transports and agents only map it. */
export interface SurfaceDeps {
  kernel: KernelService;
  boards?: KernelBoardService;
  terms?: CatalogDeps["terms"];
  exports?: ExportDeps;
}
export function createKernelToolSurface(deps: SurfaceDeps): KernelToolSurface {
  const { kernel: service, boards, exports } = deps;
  const { defineTool, defineWriteTool } = toolDefiner(service);
  const modelTools: KernelTool[] = [
    defineTool({
      name: "catalog",
      title: "浏览目录",
      description:
        "无参返回可见指标、视图、数据源和术语。inspect 按需查看详情，metrics 返回口径与作者配方，run_id 返回该次运行的口径与依据，加 measure 附该列指标的配方。两者的 controls.dimensions 列出可筛选字段，其中 groupable 表示可分组。include_guide 获取语法。",
      visibility: "model",
      inputSchema: catalogInput,
      outputSchema: z.looseObject({}),
      run: async (p, input, envelope) => {
        if (
          input.inspect ||
          (input.include_guide && input.search === undefined && input.domain === undefined)
        )
          return {
            ...replied(await service.catalog.inspectCatalog(p, input, deps, envelope)),
            ...(input.inspect?.run_id && { referencedRuns: [input.inspect.run_id] }),
          };
        const found = await service.catalog.browseCatalog(p, input, deps);
        return { ...replied(found), ...(input.search && { matched: catalogSize(found) }) };
      },
    }),
    defineTool({
      name: "lookup",
      title: "查找组织与筛选值",
      description:
        "在账号授权范围内查找组织、部门和合法筛选值。orgs.sources 限定共同适用的数据源，parent 只查直属下级。standalone 列出 organizations 中有分类或适用范围说明的独立项。",
      visibility: "model",
      inputSchema: lookupInput,
      outputSchema: z.looseObject({}),
      run: async (p, input, envelope) => {
        const { found, matched, accessed_sources } = await service.catalog.lookupEntities(
          p,
          input,
          envelope,
        );
        return { ...replied(found), matched, accessed_sources };
      },
    }),
    defineWriteTool({
      name: "define_metric",
      title: "定义个人指标",
      description:
        "登记或修订个人指标。支持互斥来源：Strict-Op Hybrid steps、aggregate 单源简写，或通过 from_run / from_view 从已有卡片/视图显式提取局部指标。based_on 指定官方父指标以生成派生及差异；传已有个人 metric_id 可新增版本。",
      visibility: "model",
      writes: ["mutate"],
      inputSchema: defineInput,
      outputSchema: z.looseObject({ metric_id: z.string(), version: z.string() }),
      write: (p, input) => service.metrics.definition(p, input),
      reply: (metric) => metric,
    }),
    defineTool({
      name: "query",
      title: "查询数据",
      description:
        "用 metrics 或 from 求值。用户要名单时传 present: {records:true}，多指标用 records 列名数组。metrics 每项可为具名指标 ID / { unit_id, version?, local?, as?, params?, measures? }、单源简写 { aggregate, params?, as?, measures? } 或完整 DAG { inline, params?, as?, measures? }，可自由并排混查。params 只传业务参数，group_by 统一分组，新查询省略时取最小合法粒度（通常为整体）。degenerate_terms 提示同值相除或相减。支持分组、筛选、排序、Top N、对照（from 已有 run_id 时省略 compare_to 继承可重放对照——业务对照、基线和指标切片，一次性 run 与 latest 不自动继承；传 null 取消对照），filters 默认 eq，差值为当前减参照。默认按结果自动推荐展示方式，需要特定图表（折线、柱状、柱线组合、排行/差值条、透视矩阵）时用 presentation.plot 指定，基于已有 run_id 换图传 from: run_id 与 presentation 且只引用 plottable_measures 中的原始列名。结果≤100行且≤24000字符时全量返回，否则至多预览前30行；需本地脚本处理完整CSV时用create_export。",
      visibility: "model",
      inputSchema: queryInput,
      outputSchema: queryOutput,
      card: { resourceUri: CRYSTAL_CARD_URI, invoking: "正在查询", invoked: "查询完成" },
      run: async (p, input, envelope) => {
        const present = input.present !== false;
        const result = await service.queries.runAlgebraicQuery(
          p,
          input,
          { hostContext: present },
          envelope,
        );
        if (!result.ok) return diagnosed(result.diagnostics);
        const records = requestedCells(result.payload, input.present);
        const structured = formatQueryForAgent(result.payload, {
          records,
          card_presented: present,
          baseUrl: exports?.baseUrl,
        });
        return {
          ok: true,
          structured,
          text: JSON.stringify(structured),
          ...(present && {
            card: { payload: result.payload, context: result.context, ...(records && { records }) },
          }),
        };
      },
    }),
    ...(exports
      ? [
          defineTool({
            name: "create_export",
            title: "生成 CSV 下载链接",
            description:
              "为指定 run_id 的完整聚合结果签发一次性 CSV 下载链接（10 分钟内有效，下载一次即作废）。仅当你具备本地命令或脚本执行环境需落盘分析时调用；无本地执行环境时，请引导用户通过结果卡片或控制台导出。",
            visibility: "model",
            inputSchema: runIdArgs,
            outputSchema: exportOutput,
            run: async (p, { run_id }, envelope) => {
              const prepared = await service.queries.prepareExport(p, run_id, envelope);
              const { payload, filename, columns } = prepared;
              const { ticket, expiresAt } = exports.tickets.issue({
                userId: p.userId,
                runId: run_id,
                channel: envelope.channel ?? "mcp",
              });
              const { comparison } = payload;
              const { overall_row } = prepared;
              const result = {
                ok: true,
                run_id,
                download_url: `${exports.baseUrl}/api/exports/${ticket}`,
                expires_at: new Date(expiresAt).toISOString(),
                expires_in_seconds: Math.round(EXPORT_TICKET_TTL_MS / 1000),
                single_use: true,
                filename,
                row_count: prepared.row_count,
                encoding: "utf-8-sig",
                suppressed_mark: SUPPRESSED_MARK,
                suppressed_cell_count: payload.meta.suppressed_cell_count,
                columns: columns.map(({ key, title, role, scalar, quantity, value_unit }) => ({
                  key,
                  title,
                  role,
                  scalar,
                  ...(quantity && { quantity }),
                  ...(value_unit && { value_unit }),
                })),
                ...(overall_row && { overall_row: compactRow(overall_row, columns) }),
                ...(comparison && {
                  comparison: compactComparisonForAgent(comparison, payload.columns),
                }),
                notes: [
                  ...EXPORT_NOTES,
                  ...(columns.some(isPercent) ? [RATE_NOTE] : []),
                  ...(columns.length > payload.columns.length ? [BLANK_COMPARISON_NOTE] : []),
                ],
              };
              return {
                ...replied(result),
                persistedText: JSON.stringify({ ...result, download_url: UNSAVED_LINK }),
                referencedRuns: [run_id],
              };
            },
          }),
        ]
      : []),
    defineTool({
      name: "explain",
      title: "归因拆解",
      description:
        "单期拆解可加构成或加权偏离，对比拆解差值贡献。指定 dimensions 只算所选维度，省略时扫描分类维度。各维度独立，不能相加。top_n 仅截取代表分组，合计覆盖全量。",
      visibility: "model",
      inputSchema: explainInput,
      outputSchema: explainOutput,
      card: { resourceUri: CRYSTAL_CARD_URI, invoking: "正在拆解", invoked: "拆解完成" },
      run: async (p, input, envelope) => {
        const payload = await service.attributions.explain(p, input, envelope);
        const present = input.present !== false;
        const structured = formatAttributionForAgent(payload, {
          card_presented: present,
          top_n: input.top_n,
        });
        return {
          ok: true,
          structured,
          text: JSON.stringify(structured),
          ...(present && { card: { payload } }),
        };
      },
    }),
    defineWriteTool({
      name: "save_view",
      title: "保存或归档视图",
      description:
        "按 run_id 保存视图（保留局部指标与业务对照，诊断对比不随视图保存，不自动登记个人指标；需跨分析复用公式请用 define_metric 提取）。live 跟随最新数据与时钟，仅官方指标跟随口径升级，snapshot 固定三项。归档传 view_id。",
      visibility: "model",
      writes: ["mutate", "destructive"],
      effectOf: archiving,
      inputSchema: saveViewInput,
      outputSchema: z.looseObject({ view_id: z.string() }),
      write: (p, input) => service.views.byIntent(p, input),
      reply: (view) => ({ view_id: view.id, view }),
    }),
    ...(boards
      ? [
          defineWriteTool({
            name: "board",
            title: "编排看板",
            description:
              "创建、修订、追加、定稿或归档看板和报告。修订先用 catalog({inspect:{boards:[id]}}) 读原件。revise 传 board_id、revision，可组合 edits、replacements、order，一次提交。edits 只润色文字，沿用数据依据。每项填 tile_id、paragraph（块内从 1 起的普通段序号，paragraph_lines 列出起始行）、before（完整原段 Markdown）、after（改后单段）。replacements 每项填原 tile_id 和新 view_id 或 run_id（可带 presentation），仅换本页引用。order 按最终阅读顺序列出全部原 tile_id 各一次，网格沿用原格位，不可用项不动。创建时 layout_mode 选 grid（网格，按 width 排版）或 document（报告，按数组顺序）。preset 控制数据策略，dashboard 可动态追踪，report 只容纳固定视图。freeze_report 定稿并保留排版。add_tile 必传非空 tiles 数组，每项填 run_id 保存为视图瓦片（保留局部指标与业务对照，不自动登记个人指标），也可填 view_id 或 markdown。",
            visibility: "model",
            writes: ["mutate", "destructive"],
            effectOf: archiving,
            inputSchema: boardInput,
            outputSchema: z.looseObject({ board_id: z.string() }),
            write: (p, input) => boardWrite(service, p, boards, input),
            reply: (board) => ({ board_id: board.id, board }),
          }),
        ]
      : []),
    defineWriteTool({
      name: "certify_metric",
      title: "发布为官方指标",
      description:
        "把个人指标原样盖章为不可变官方版本，不改计算方法。checks 填外部已核对的数值，多行结果须用 row_where 指明一行，时钟不接受 last_N_*。",
      visibility: "model",
      adminOnly: true,
      writes: ["mutate"],
      inputSchema: certifyInput,
      outputSchema: z.looseObject({ unit_id: z.string() }),
      write: (p, input) => service.metrics.certification(p, input),
      reply: (certified) => certified,
    }),
  ];
  const appTools: KernelTool[] = [
    defineTool({
      name: "rerun_card",
      title: "调整卡片条件",
      description:
        "按卡片原 run_id 覆盖观察时钟、参数、指标、分组、筛选、排序、条数、组织范围或对照后重算，在当前账号权限与治理策略下重新校验并返回新卡片。",
      visibility: "app",
      inputSchema: rerunCardInput,
      outputSchema: cardOutput,
      run: async (principal, input, envelope) => {
        const result = await service.queries.rerunCard(
          principal,
          input,
          { hostContext: true },
          envelope,
        );
        if (!result.ok) return diagnosed(result.diagnostics);
        return {
          ok: true,
          structured: cardSummary(result.payload),
          text: "已按新条件重算卡片。",
          card: { payload: result.payload, context: result.context },
        };
      },
    }),
    defineTool({
      name: "list_dimension_values",
      title: "列出筛选候选值",
      description:
        "按卡片 run_id 及其组织范围列出一个筛选维度的候选取值，受数据源与字段授权、强匿名安全切片与最小样本量保护。",
      visibility: "app",
      inputSchema: cardDimensionValuesInput,
      outputSchema: dimensionValuesSummary,
      run: async (principal, input, envelope) => {
        const data = await service.queries.listCardDimensionValues(principal, input, envelope);
        return {
          ok: true,
          structured: dimensionValuesSummary.parse({
            run_id: input.run_id,
            column: input.column,
            value_count: data.values.length,
          }),
          text: "已列出筛选候选值。",
          data,
        };
      },
    }),
    defineTool({
      name: "compare_baseline",
      title: "对比官方指标",
      description: "以派生结果的观察时钟与共有参数重跑其官方指标，返回并排结果与数值差异。",
      visibility: "app",
      inputSchema: runIdArgs,
      outputSchema: baselineSummary,
      run: async (principal, input, envelope) => {
        const comparison = await service.queries.compareBaseline(principal, input, envelope);
        return {
          ok: true,
          structured: baselineSummary.parse({
            derived_run_id: comparison.derived_run_id,
            baseline_run_id: comparison.baseline_run_id,
            parent: comparison.parent,
            delta_count: comparison.comparison.deltas.length,
            suppressed_delta_count: comparison.comparison.suppressed_delta_count,
          }),
          text: "已生成与官方指标的对比。",
          data: comparison,
        };
      },
    }),
    defineTool({
      name: "metric_recipe",
      title: "查看指标配方",
      description: "返回卡片某个指标列所属指标的作者配方，按当前账号权限重新校验。",
      visibility: "app",
      inputSchema: metricRecipeInput,
      outputSchema: recipeSummary,
      run: async (principal, input, envelope) => {
        const doc = await service.queries.metricRecipe(principal, input, envelope);
        return {
          ok: true,
          structured: recipeSummary.parse({
            ...input,
            unit_id: doc.recipe.id,
            version: doc.recipe.version,
          }),
          text: "已取得指标配方。",
          data: doc,
        };
      },
    }),
    defineTool({
      name: "explain_card",
      title: "拆解卡片总量",
      description: "按可用维度拆解卡片某个指标列的总量，或对比卡片的差值，返回完整归因结果。",
      visibility: "app",
      inputSchema: explainInput.pick({ run_id: true, measure: true, dimensions: true }),
      outputSchema: attributionSummary,
      run: async (principal, input, envelope) => {
        const attribution = await service.attributions.explain(principal, input, envelope);
        return {
          ok: true,
          structured: attributionSummary.parse({
            run_id: attribution.run_id,
            base_run_id: attribution.base_run_id,
            dimension_count: attribution.dimensions.length,
          }),
          text: "已生成归因拆解。",
          data: attribution,
        };
      },
    }),
    defineTool({
      name: "export_csv",
      title: "导出 CSV",
      description: "导出卡片的聚合结果；被最小样本量隐藏的单元格导出为“—”。",
      visibility: "app",
      inputSchema: runIdArgs,
      outputSchema: csvSummary,
      run: async (principal, input, envelope) => {
        const exported = await service.queries.exportCsv(principal, input, envelope);
        return {
          ok: true,
          structured: csvSummary.parse({
            run_id: exported.run_id,
            filename: exported.filename,
            row_count: exported.row_count,
          }),
          text: "已生成 CSV 导出。",
          data: exported,
        };
      },
    }),
  ];
  return {
    instructions: KERNEL_AGENT_INSTRUCTIONS,
    modelToolsFor: (principal) =>
      modelTools.filter((t) => !t.adminOnly || principal.role === "admin"),
    appTools,
  };
}

const shared = new WeakMap<
  KernelService,
  Omit<SurfaceDeps, "kernel"> & { surface: KernelToolSurface }
>();
export function sharedToolSurface(deps: SurfaceDeps) {
  const { kernel, boards, terms, exports } = deps;
  const hit = shared.get(kernel);
  if (hit && hit.boards === boards && hit.terms === terms && hit.exports === exports)
    return hit.surface;
  const surface = createKernelToolSurface(deps);
  shared.set(kernel, { surface, boards, terms, exports });
  return surface;
}
