import type {
  McpUiDownloadFileRequest,
  McpUiHostCapabilities,
  McpUiMessageRequest,
  McpUiToolResultNotification,
} from "@modelcontextprotocol/ext-apps";
import {
  agentHandoffPrompt,
  type AttributionPayload,
  AttributionPayloadSchema,
  type BaselineComparison,
  BaselineComparisonSchema,
  type CanonicalHybridUnit,
  type CardHostContext,
  CardHostContextSchema,
  type CrystalAgentHandoff,
  type CrystalBoxPayload,
  CrystalBoxPayloadSchema,
  type CsvExportResult,
  CsvExportResultSchema,
  type DimensionValues,
  DimensionValuesSchema,
  HybridUnitSchema,
  isRecord,
  RankingConflictSchema,
} from "@pa/kernel/protocol";
import { z } from "zod";

type ToolResult = Partial<
  Pick<McpUiToolResultNotification["params"], "content" | "structuredContent" | "_meta" | "isError">
>;

export type Delivered<T> = { ok: true; value: T } | { ok: false; error: string };

export type CrystalActionHost = {
  getHostCapabilities: () => McpUiHostCapabilities | undefined;
  sendMessage?: (params: McpUiMessageRequest["params"]) => Promise<{ isError?: boolean }>;
  downloadFile?: (params: McpUiDownloadFileRequest["params"]) => Promise<{ isError?: boolean }>;
};

export type BrowserDownload = {
  document: Pick<Document, "createElement" | "body">;
  url: Pick<typeof URL, "createObjectURL" | "revokeObjectURL">;
};

/** PA words what its readers see in Chinese; any other text comes from the code or the network. */
const forReaders = (text: string) => /\p{Script=Han}/u.test(text);

/** What a failed kernel tool call says: its error envelope, or plain text. */
function failureOf(result: ToolResult): unknown {
  const raw = result.content?.find((block) => block.type === "text")?.text?.trim();
  try {
    return JSON.parse(raw ?? "");
  } catch {
    return raw;
  }
}

export function rankingConflict(result: ToolResult) {
  const failure = result.isError && failureOf(result);
  if (
    !isRecord(failure) ||
    failure.disposition !== "ask_user" ||
    !Array.isArray(failure.diagnostics)
  )
    return;
  const first = failure.diagnostics[0];
  if (isRecord(first)) return RankingConflictSchema.safeParse(first.ranking).data;
}

/** Whether the card may no longer act: its token ran out, or its reader lost access to it. */
export function refusesCard(result: ToolResult): boolean {
  const failure = result.isError && failureOf(result);
  return isRecord(failure) && failure.code === "FORBIDDEN";
}

/**
 * User-facing message of a failed kernel tool call: the diagnostics' own Chinese messages when
 * present, since the envelope `message` is phrased for calling agents.
 */
export function crystalToolError(result: ToolResult, fallback: string): string {
  const parsed = failureOf(result);
  if (typeof parsed === "string") return forReaders(parsed) ? parsed : fallback;
  if (!isRecord(parsed)) return fallback;
  const diagnostics = Array.isArray(parsed.diagnostics)
    ? parsed.diagnostics.flatMap((d) =>
        isRecord(d) && typeof d.message === "string" && forReaders(d.message)
          ? [d.message.trim()]
          : [],
      )
    : [];
  if (diagnostics.length) return [...new Set(diagnostics)].join("；");
  return typeof parsed.message === "string" && forReaders(parsed.message)
    ? parsed.message.trim()
    : fallback;
}

// Full cards, definitions, comparisons and CSV content arrive only through the private `_meta.payload`.
function deliver<T>(
  result: ToolResult,
  schema: z.ZodType<T>,
  fallback: string,
  invalid: string,
): Delivered<T> {
  if (result.isError) return { ok: false, error: crystalToolError(result, fallback) };
  const parsed = schema.safeParse(result._meta?.payload);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: invalid };
}

export const deliverCard = (result: ToolResult): Delivered<CrystalBoxPayload> =>
  deliver(
    result,
    CrystalBoxPayloadSchema,
    "无法按新条件重算卡片。",
    "重算后的结果无法显示，请重试。",
  );

const recipeSchema = z.strictObject({ recipe: HybridUnitSchema }).transform(({ recipe }) => recipe);

export const deliverMetricRecipe = (result: ToolResult): Delivered<CanonicalHybridUnit> =>
  deliver(result, recipeSchema, "无法读取指标定义。", "指标定义无法显示，请重试。");

export const deliverBaseline = (result: ToolResult): Delivered<BaselineComparison> =>
  deliver(
    result,
    BaselineComparisonSchema,
    "官方指标暂时算不出来，请重试。",
    "官方指标对比无法显示，请重试。",
  );

export const deliverAttribution = (result: ToolResult): Delivered<AttributionPayload> =>
  deliver(result, AttributionPayloadSchema, "无法完成归因拆解。", "归因结果无法显示，请重试。");

export const deliverCsv = (result: ToolResult): Delivered<CsvExportResult> =>
  deliver(result, CsvExportResultSchema, "导出 CSV 失败。", "导出内容不完整，请重新导出。");

export const deliverDimensionValues = (result: ToolResult): Delivered<DimensionValues> =>
  deliver(result, DimensionValuesSchema, "无法加载候选值。", "候选值无法显示，请重试。");

/** Reads the per-run widget capability token delivered exclusively through private `_meta`. */
export function widgetTokenFrom(result: ToolResult): string | null {
  const token = result._meta?.widget_token;
  return typeof token === "string" && token.length > 0 ? token : null;
}

/** What the card may offer beyond its own payload, delivered beside it through private `_meta`. */
export function widgetContextFrom(result: ToolResult): CardHostContext | null {
  const parsed = CardHostContextSchema.safeParse(result._meta?.widget_context);
  return parsed.success ? parsed.data : null;
}

/** Arguments of an app tool bound to the card on screen. */
export function cardArguments(
  runId: string,
  widgetToken: string,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  return { run_id: runId, widget_token: widgetToken, ...extra };
}

export function extractErrorMessage(error: unknown, fallback: string): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return forReaders(text) ? text.trim() : fallback;
}

async function sendPrompt(host: CrystalActionHost, text: string): Promise<boolean> {
  if (!host.getHostCapabilities()?.message || !host.sendMessage) return false;
  try {
    const sent = await host.sendMessage({ role: "user", content: [{ type: "text", text }] });
    return !sent.isError;
  } catch {
    return false;
  }
}

/** Sends the handoff into the host conversation, or copies it when the host does not take it. */
export async function handOffToAgent(
  host: CrystalActionHost,
  handoff: CrystalAgentHandoff,
  copy: (text: string) => Promise<boolean>,
): Promise<"sent" | "copied"> {
  const text = agentHandoffPrompt(handoff);
  if (await sendPrompt(host, text)) return "sent";
  if (!(await copy(text)))
    throw new Error("这里不能发送消息，也不能复制。请直接在对话里说明想怎么调整。");
  return "copied";
}

/** How long the browser gets to start reading a blob before its address is revoked. */
const DOWNLOAD_START_MS = 1000;

function browserDownload(csv: CsvExportResult, browser: BrowserDownload): void {
  const href = browser.url.createObjectURL(new Blob([csv.content], { type: csv.mime_type }));
  const link = browser.document.createElement("a");
  link.href = href;
  link.download = csv.filename;
  link.rel = "noopener";
  link.style.display = "none";
  browser.document.body.append(link);
  link.click();
  link.remove();
  // Revoking too early cancels the download that click() just started in some browsers.
  setTimeout(() => browser.url.revokeObjectURL(href), DOWNLOAD_START_MS);
}

/** Saves through the host's download bridge when offered; sandboxed frames may block `<a download>`. */
export async function saveCsv(
  host: CrystalActionHost,
  csv: CsvExportResult,
  browser: BrowserDownload,
): Promise<"host" | "browser"> {
  if (host.getHostCapabilities()?.downloadFile && host.downloadFile) {
    const result = await host.downloadFile({
      contents: [
        {
          type: "resource",
          resource: {
            uri: `file:///${encodeURIComponent(csv.filename)}`,
            mimeType: csv.mime_type,
            text: csv.content,
          },
        },
      ],
    });
    if (result.isError) throw new Error("下载被拒绝或已取消。");
    return "host";
  }
  browserDownload(csv, browser);
  return "browser";
}
