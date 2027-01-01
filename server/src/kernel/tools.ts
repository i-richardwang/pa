import { TrustBadgeSchema as trustBadge, type KernelDiagnostic } from "@pa/kernel";
import {
  PRODUCT_NAME,
  PRODUCT_SLUG,
  RecordCellsSchema,
  RecordKindSchema,
  recordKind,
  agentScope,
  isPercent,
  type CrystalBoxPayload,
} from "@pa/kernel/protocol";
import type {
  AttributionPayload,
  BaselineComparison,
  MetricDefinitionDoc,
  CardHostContext,
  RecordCell,
  CsvExportResult,
  DimensionValues,
} from "@pa/kernel/protocol";
import { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import type { ProposalEffect, WriteChange } from "../protocol/agent.ts";
import {
  describeDiagnosticsFailure,
  describeKernelError,
  KernelRequestError,
  kernelErrors,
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
  describeBoardForAgent,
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
  type Plan,
  requireDigest,
  reword,
  store,
  WRITE_CONTROLS,
  type WriteControls,
  type WriteRequest,
} from "./write_plan.ts";

export const KERNEL_AGENT_INSTRUCTIONS = `你是 ${PRODUCT_NAME} 分析助手，所有数字和结论必须来自 ${PRODUCT_NAME} 工具结果与口径。

## 工作流
- 尚未读取目录或目录可能过时时，先无参调用 \`catalog\` 获取可见指标、视图、数据源、看板和业务术语；需要字段、口径、配方、视图或某次运行的依据时用 \`catalog\` 的 \`inspect\`，编写自定义公式或指标定义前先用 \`include_guide\` 查阅语法。
- 不确定组织全名、部门层级或筛选取值时，先用 \`lookup\` 核对，再传入查询。
- 统一用 \`query\` 做取数、切片、趋势、排名、同比/环比（\`compare_to\`）和展示卡片；基于已有视图或 \`run_id\` 续查、增减筛选或换图时，直接传 \`from\`。
- 追问“由什么驱动、贡献或构成”时，对单时点卡片或对比卡片调用 \`explain\`。
- \`query\` 和 \`explain\` 默认向用户展示卡片；仅作中间核对的步骤设 \`present: false\`，只把支撑结论的卡片呈现在前台。
- 仅当你具备本地命令或脚本执行环境、且需要处理完整表格（如结果被截断）时才调用 \`create_export\`，不要用截断预览外推整体。

## 指标、视图与看板
- 临时探索或单次派生直接在 \`query.metrics\` 里使用简写或内联配方，并可与官方指标并排组合；需要跨分析复用或后续认证为官方指标时用 \`define_metric\`（基于官方指标派生时保留未改动步骤的 ID）。
- 按用户意图用 \`save_view\` 保存视图（持续追踪选 \`live\`，定格结果选 \`snapshot\`，自定义锁定选 \`custom\`），用 \`board\` 编排看板或报告。

## 数据纪律与表达
- 面向业务读者写作：指标和维度统一用中文名称，不写字段名、参数名或内部标识。
- 回答聚焦核心结论、关键数字和主要异常或驱动因素；结果卡已承载完整明细，除非用户明确要求用表格或清单列出全部内容，不要把多行结果逐条照抄到正文。
- 严格依据工具结果和口径作答，绝不编数，绝不对多行结果做人工心算；跨期对比、排行和统计统一交给内核计算。
- 百分比的差值按百分点读，非百分比的相对变化用 \`pct_change\`。
- \`<suppressed>\` 表示受隐私保护而隐藏，禁止反推；空结果可能是权限裁剪或数据未发布所致，禁止当成 0。
- 若返回标记 \`scope_changed: true\`，说明账号组织权限已相对原卡片变化，须按 \`scope_changed_note\` 区分覆盖人群，勿把不同权限范围的数字混读或相减。
- \`explain\` 各维度独立拆解同一总量，禁止跨维度相加，也不要说某维度解释了总变化的百分之几。

## 名单与构成记录
- 仅在用户明确要看名单或构成记录时，在 \`query\` 中保留人群条件并传 \`present: {records:true}\`，名单加 \`kind:"people"\`，查带目标人群条件的人数，不用占比的分母代替；构成记录加 \`kind:"records"\`，仅明确要分母时用 \`kind:"denominator"\`。多指标传列名数组，绝不按姓名或工号分组；只问统计量时不展开。
- 按 \`record_actions\` 区分人员名单（\`people\`）、构成记录（\`records\`）与分母队列（\`denominator\`）；不可用时只说明原因，不编造名单。
- 外部客户端用 \`console_url\` 打开本次回答，包含 \`requested_records\` 指定的全部明细位置。单项链接见 \`record_actions\`。

## 报错与权限红线
严格按报错返回的 \`disposition\` 与 \`next_action\` 行动：
- \`disposition=ask_user\`：先请用户选择；未经明确选择，不得改变统计量、替换排名、取消限制或猜测指标调用。
- \`disposition=retry_with_fix\`：在不改变原问题含义的前提下，按 \`suggestion\` 修正后继续推进。
- \`disposition=retry_later\`：服务繁忙或排队已满，不要修改入参，稍后原样重试一次；仍失败则如实说明。
- \`disposition=stop_and_explain\`：触发权限、授权或匿名红线时，立即停止该受限部分查询并中性提示核对权限。当用户仅询问未授权组织或指标、未询问已授权范围时直接拒答，禁止调用工具或主动展示已授权组织数据“作为参考”（仅当同句还明确问了其他已授权子项时，才返回已授权子项并对无权部分明确拒答）。`;

export const CRYSTAL_CARD_URI = `ui://${PRODUCT_SLUG}/crystal.html`;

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
      card?:
        | { payload: CrystalBoxPayload; context?: CardHostContext; records?: RecordCell[] }
        | { payload: AttributionPayload; context?: never; records?: never };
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
  /** Model-facing replacement guidance when an `app` tool is miscalled directly by a model. */
  readonly alternative?: string;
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
const exportInput = z.strictObject({
  run_id: z.string().min(1).describe("要导出完整聚合结果的查询 run_id"),
});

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
  scopeChanged?: "preserved" | "recomputed",
): RecordCell[] | undefined {
  if (typeof present !== "object") return;
  const keys = payload.columns.filter((c) => c.role === "measure").map((c) => c.key);
  const measures = present.records === true ? keys : [...new Set(present.records)];
  const scopeNote =
    scopeChanged === "recomputed"
      ? " 注意：当前账号的组织权限已相对原卡片变化，该新结果已按当前最新权限重新计算。"
      : "";
  const invalid = (message: string) =>
    new KernelRequestError(
      400,
      "VALIDATION_ERROR",
      message,
      undefined,
      `保留原口径，使用 from 引用返回的 run_id 修正展示请求。目标不明确时先请用户选择。${scopeNote}`,
      { runId: payload.run_id },
    );
  if (present.records === true ? keys.length !== 1 : measures.some((key) => !keys.includes(key)))
    throw invalid(`请用 present.records 数组指定指标列，可选 ${keys.join("、")}`);
  const targets = measures.map((measure) => {
    const column = payload.columns.find((c) => c.key === measure)!;
    const live = recordKind(column.drilldown, present.row);
    const basis = column.record_basis;
    if (basis === "denominator" && present.kind !== "denominator")
      throw invalid(
        `${measure} 只能提供分母记录。要看目标人群，请改查带人群条件的人数指标。仅当用户明确要求分母时指定 kind: "denominator"。`,
      );
    const kind = present.kind ?? live;
    if (!kind)
      throw invalid(
        `${measure} 当前没有可用的明细操作，请按用户意图明确指定 present.kind（people 或 records）。`,
      );
    if (live && live !== kind)
      throw invalid(
        `${measure} 当前提供的是${live === "people" ? "人员名单" : "构成记录"}，与请求的 ${kind} 不符，请核对指标和人群条件。`,
      );
    if (
      !live &&
      basis &&
      ((kind === "denominator" && basis !== kind) || (kind === "people" && basis === "records"))
    )
      throw invalid(`${measure} 的统计口径与请求的 ${kind} 不符，请核对指标和人群条件。`);
    return { measure, kind };
  });
  if (!present.row && !payload.rows.length) return;
  const row = recordRow(payload, present.row);
  if (row === undefined) {
    const rowSummary =
      payload.rows.length === 0 ? "当前查询返回 0 行" : `当前结果共有 ${payload.rows.length} 行`;
    if (present.row === "overall") {
      throw invalid(
        `${rowSummary}且不存在整体汇总行（overall_row），无法使用 present.row = "overall" 查看整体明细；请改用 filters、org_scope 或单时点 clock 限定到单行后再查看。`,
      );
    }
    throw invalid(
      payload.overall_row
        ? `${rowSummary}（存在整体汇总行 overall_row），无法直接定位单行明细。若用户明确要看整体名单，可用 from: "${payload.run_id}" 传 present: ${JSON.stringify({ ...present, row: "overall" })}；若要看单个分组或时点，请先限定到 1 行。`
        : `${rowSummary}（无整体汇总行 overall_row），请先用 filters、org_scope 或单时点 clock 将结果限定到 1 行后再查看明细。`,
    );
  }
  return targets.map(({ measure, kind }) => ({ measure, row, kind }));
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
  requested_records: RecordCellsSchema.optional(),
  record_actions: z.array(
    z.union([
      z.strictObject({
        measure: z.string(),
        kind: RecordKindSchema,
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
  console_url: z.string().optional(),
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

function requiresDigestConfirmation(change: WriteChange): boolean {
  return change.kind === "board.write" && Boolean(change.unscoped_text);
}

function unscopedBoardConfirmation(change: WriteChange) {
  return kernelErrors.confirmationRequired(
    "该操作将向团队共享看板写入静态文字（标题、说明或 Markdown 正文会向所有查看者原样展示，不随权限裁剪），提交前须经用户确认实际受众和正文内容。",
    "请向用户展示 change 中的实际受众（visibility）及将公开展示的文字内容，取得用户明确同意后，原样重新调用 board 并传入 expect_digest: change.digest。",
    modelChange(change),
  );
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
      kernel.lifecycle.signal.throwIfAborted();
      envelope.signal?.throwIfAborted();
      return await work();
    } catch (error) {
      if (kernel.lifecycle.signal.aborted || envelope.signal?.aborted) throw error;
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
            if (dry_run) {
              return replied({
                dry_run: true,
                change: modelChange((await review(request, expect_digest, envelope)).change),
              });
            }
            const stored = await kernel.audit.audited(
              principal,
              envelope,
              request.entry,
              async () => {
                const planned = await review(request, expect_digest, envelope);
                if (expect_digest === undefined && requiresDigestConfirmation(planned.change)) {
                  throw unscopedBoardConfirmation(planned.change);
                }
                return store(planned, kernel.work, envelope.signal);
              },
            );
            return replied(reply(stored));
          }),
        ),
      propose: (principal, input, envelope = {}) =>
        kernel.audit.auditedUnlessClaimed<KernelToolProposal>(
          principal,
          envelope,
          { action: `tool.${tool.name}` },
          async () => {
            const planned = await attempt(envelope, async () => {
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
            if (!planned.ok) {
              return {
                value: planned,
                audit: { outcome: "error", error_code: toolErrorCode(planned.error) },
              };
            }
            if (planned.accessedSources.length && !envelope.proposalId) {
              return {
                value: planned,
                audit: { accessed_sources: [...planned.accessedSources] },
              };
            }
            return { value: planned, audit: null };
          },
        ),
    };
  }

  return { defineTool, defineWriteTool };
}

function toolErrorCode({ code, diagnostics }: DescribedKernelError): string {
  return code === "KERNEL_DIAGNOSTICS" ? (diagnostics?.[0]?.code ?? code) : code;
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
        return { value, audit: { outcome: "error", error_code: toolErrorCode(value.error) } };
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
const OVERALL_ROW_NOTE =
  "CSV 仅包含分组明细行，不含整体汇总行；整体数值请直接读取返回中的 overall_row。";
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
        "查看当前账号可见的分析目录、对象详情与公式语法。无参调用返回可见的官方视图、指标、数据源、个人指标、已存视图、看板与业务术语；传 inspect 按需查看字段、口径、配方、看板原件或某次运行的依据与可用维度（controls.dimensions）；写自定义公式或指标定义前传 include_guide: true 获取语法手册。查找具体组织、部门或筛选取值请用 lookup。",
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
        "在当前账号授权范围内查找真实的组织名称、部门层级（department_id）以及维度字段的合法筛选取值，再传入 query 避免写错值或查空。组织和部门结果对应 query.org_scope（填 organizations 或 department_ids），维度取值结果对应 query.filters；对已有卡片查维度候选值可直接传 dimensions[].from: run_id。至少传 orgs 或 dimensions 之一；查看表结构、指标或术语请用 catalog。",
      visibility: "model",
      inputSchema: lookupInput,
      outputSchema: z.looseObject({}),
      run: async (p, input, envelope) => {
        const { found, matched, accessed_sources } = await service.catalog.lookupEntities(
          p,
          input,
          envelope,
        );
        const referencedRuns = [
          ...new Set(input.dimensions?.flatMap((d) => (d.from ? [d.from] : [])) ?? []),
        ];
        return {
          ...replied(found),
          matched,
          accessed_sources,
          ...(referencedRuns.length && { referencedRuns }),
        };
      },
    }),
    defineWriteTool({
      name: "define_metric",
      title: "定义个人指标",
      description:
        "新建个人指标（省略 metric_id，可选传 id_hint 指定前缀）或为已有个人指标发布新版本（传 metric_id，不存在则报错），便于跨分析复用或后续由管理员认证为官方指标。支持 4 种互斥来源：steps（多步自定义公式，编写前先调 catalog({ include_guide: true }) 查语法）、aggregate（单源简写）、from_run 或 from_view（从已有卡片/视图提取局部指标）。传 based_on 可建立基于官方指标的派生血缘并支持对比官方口径；临时单次探索直接写在 query.metrics 中即可，无需登记。",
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
        "执行数据分析查询并生成结果卡片：用 metrics 发起新查询（可自由混查官方/个人指标、单源 aggregate 简写或 inline 自定义公式），或用 from 基于已有视图 / run_id 续查、增减筛选或加对比（省略的条件自动继承，传 null 清除，增减筛选推荐用 filters: { add?, remove? }）。支持分组、筛选、排行、同比/环比、基线与群体对照（差值统一为当前减参照）。默认自动推荐展示方式；只需换图时传 from: run_id 与 presentation 即可复用已有计算、无需重算。结果默认展示卡片，中间核对传 present: false；仅在用户明确要看名单或构成记录时传 present: { records: true | [列名] }。不超过 100 行且 ≤24,000 字符时返回全量数据，超限时至多预览前 30 行（本地脚本需处理完整 CSV 时对 run_id 调 create_export）。不确定指标或字段用 catalog，不确定组织或筛选值用 lookup，追问驱动因素对 run_id 调 explain。",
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
        const records = requestedCells(result.payload, input.present, result.scope_changed);
        const structured = formatQueryForAgent(result.payload, {
          records,
          card_presented: present,
          scope_changed: result.scope_changed,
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
              "为指定 run_id 的完整聚合结果签发一次性 CSV 下载链接（UTF-8 带 BOM，10 分钟内有效，下载一次即失效），并返回列元信息、整体汇总与读取注意事项。仅当你具备本地命令或脚本执行环境、且需要处理完整表格（如 query 结果被截断）时调用；不要把链接转发给用户，无本地环境时请引导用户通过卡片或 console_url 查看与导出。",
            visibility: "model",
            inputSchema: exportInput,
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
                  comparison: compactComparisonForAgent(
                    comparison,
                    payload.columns,
                    Boolean(payload.view_spec.compare_to),
                  ),
                }),
                notes: [
                  ...EXPORT_NOTES,
                  ...(overall_row ? [OVERALL_ROW_NOTE] : []),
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
        "对已有单时点卡片或对比卡片做归因拆解：单时点拆解构成占比或相对整体的偏离，对比卡片拆解差值贡献（比率类拆为自身变化与结构变化）。不支持多时点趋势卡，需先用 query 选定单时点（要解释变化时再对该单时点加 compare_to）后再拆解。各维度独立拆解同一整体，结果不可跨维度相加。",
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
          baseUrl: exports?.baseUrl,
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
        '将指定 run_id 的分析结果保存为可复用的已存视图，或归档已有视图（action: "archive" + view_id）。保存时会自动保留局部指标与业务对照（comparison.persists_on_save 为 true 时）；若原卡片含一次性诊断对比（persists_on_save 为 false），须经用户确认仅保存当前侧并传 drop_comparison: true，不会静默丢弃对比。不自动登记个人指标（跨分析复用请用 define_metric）。策略三选一：live（默认，跟随最新数据与时钟，全官方指标同步口径升级）、snapshot（定格当前结果）或 custom（配合 advanced_pins 显式指定）。',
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
              "创建、追加瓦片、修订、定稿或归档看板与报告（仅看板所有者可修改）。修订（revise）前先用 catalog({ inspect: { boards: [board_id] } }) 读取最新 revision、tile_id 与段落定位（paragraphs），并将同一看板的文字润色、替换视图和调序合并为一次 revise 提交。传入 run_id 添加或替换瓦片时会自动保存视图（仅支持可持久化的业务对照，不自动登记个人指标）。向团队共享看板写入静态文字（创建共享看板、追加 Markdown 或修订共享正文）须经用户确认实际受众与正文，直调时传 expect_digest 提交。",
            visibility: "model",
            writes: ["mutate", "destructive"],
            effectOf: archiving,
            inputSchema: boardInput,
            outputSchema: z.looseObject({ board_id: z.string() }),
            write: (p, input) => boardWrite(service, p, boards, input),
            reply: (board) => ({ board_id: board.id, board: describeBoardForAgent(board) }),
          }),
        ]
      : []),
    defineWriteTool({
      name: "certify_metric",
      title: "发布为官方指标",
      description:
        "（仅管理员）将个人指标按原计算逻辑发布为不可变的官方认证指标。须通过 checks 核对外部已确认的真实数据（或由系统自动留底最新结果；参数无默认值或最新结果为空/受保护时 checks 必填）。发布后该版本逻辑不可更改。",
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
        "（仅供卡片界面调用，模型请用 query 传 from: run_id）按卡片原 run_id 覆盖条件重算，在当前账号权限与治理策略下重新校验并返回新卡片。",
      visibility: "app",
      alternative: "请改用 query，传 from: 原 run_id 并附带要调整的条件。",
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
        "（仅供卡片界面调用，模型请用 lookup 传 dimensions[].from: run_id）按卡片 run_id 及其组织范围列出某筛选维度的合法候选值。",
      visibility: "app",
      alternative: "请改用 lookup 的 dimensions（支持传 from: run_id）查找维度合法筛选值。",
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
      description:
        '（仅供卡片界面调用，模型请用 query 传 compare_to: "baseline"）以派生结果的观察时钟与共有参数对比其官方父指标。',
      visibility: "app",
      alternative: '请改用 query，传 from: 原 run_id 与 compare_to: "baseline"。',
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
      description:
        "（仅供卡片界面调用，模型请用 catalog 的 inspect.run_id + measure）返回卡片某指标列的作者配方。",
      visibility: "app",
      alternative: "请改用 catalog，传 inspect: { run_id, measure } 查看指标配方。",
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
      description:
        "（仅供卡片界面调用，模型请用 explain）按可用维度拆解卡片总量或对比差值，返回完整归因结果。",
      visibility: "app",
      alternative: "请改用 explain 并传入同一 run_id。",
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
      description:
        "（仅供卡片界面调用，模型需本地处理 CSV 请用 create_export）导出卡片聚合结果；受最小样本量保护的单元格导出为“—”。",
      visibility: "app",
      alternative: "请改用 create_export 并传入同一 run_id。",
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
