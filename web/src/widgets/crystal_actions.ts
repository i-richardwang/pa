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
  type CardHostContext,
  CardHostContextSchema,
  type CrystalAgentHandoff,
  type CrystalBoxPayload,
  CrystalBoxPayloadSchema,
  type CsvExportResult,
  CsvExportResultSchema,
  type DimensionValues,
  DimensionValuesSchema,
  isRecord,
} from "@pa/kernel/protocol";
import type { z } from "zod";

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

/**
 * User-facing message of a failed kernel tool call: the diagnostics' own Chinese messages when
 * present, since the envelope `message` is phrased for calling agents.
 */
export function crystalToolError(result: ToolResult, fallback: string): string {
  const raw = result.content?.find((block) => block.type === "text")?.text?.trim();
  if (!raw) return fallback;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw;
  }
  if (!isRecord(parsed)) return fallback;
  const diagnostics = Array.isArray(parsed.diagnostics)
    ? parsed.diagnostics.flatMap((d) =>
        isRecord(d) && typeof d.message === "string" && d.message.trim() ? [d.message.trim()] : [],
      )
    : [];
  if (diagnostics.length) return [...new Set(diagnostics)].join("；");
  return typeof parsed.message === "string" && parsed.message.trim()
    ? parsed.message.trim()
    : fallback;
}

// Full cards, comparisons and CSV content arrive only through the private `_meta.payload`.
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
  deliver(result, CrystalBoxPayloadSchema, "无法按新条件重算卡片。", "重算结果的数据格式无效。");

export const deliverBaseline = (result: ToolResult): Delivered<BaselineComparison> =>
  deliver(result, BaselineComparisonSchema, "无法运行官方基线。", "官方基线对比的数据格式无效。");

export const deliverAttribution = (result: ToolResult): Delivered<AttributionPayload> =>
  deliver(result, AttributionPayloadSchema, "无法完成归因拆解。", "归因结果的数据格式无效。");

export const deliverCsv = (result: ToolResult): Delivered<CsvExportResult> =>
  deliver(result, CsvExportResultSchema, "导出 CSV 失败。", "导出内容的数据格式无效。");

export const deliverDimensionValues = (result: ToolResult): Delivered<DimensionValues> =>
  deliver(result, DimensionValuesSchema, "无法加载候选值。", "候选值的数据格式无效。");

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
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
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
  if (!(await copy(text))) throw new Error("当前客户端无法发送消息，也无法写入剪贴板。");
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
