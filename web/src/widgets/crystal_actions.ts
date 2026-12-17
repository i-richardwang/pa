import type {
  McpUiDownloadFileRequest,
  McpUiHostCapabilities,
  McpUiMessageRequest,
  McpUiToolResultNotification,
} from "@modelcontextprotocol/ext-apps";
import {
  type BaselineComparison,
  BaselineComparisonSchema,
  type ClockSpec,
  type CrystalBoxPayload,
  CrystalBoxPayloadSchema,
  type CsvExportResult,
  CsvExportResultSchema,
} from "@pa/kernel/protocol";
import type { CrystalAgentHandoff } from "@pa/result-view";
import type { z } from "zod";

type ToolResult = Partial<
  Pick<McpUiToolResultNotification["params"], "content" | "structuredContent" | "_meta" | "isError">
>;

export type Delivered<T> = { ok: true; value: T } | { ok: false; error: string };

export type CardEdit = { clock: ClockSpec } | { params: Record<string, unknown> };

export type CrystalActionHost = {
  getHostCapabilities: () => McpUiHostCapabilities | undefined;
  sendMessage?: (params: McpUiMessageRequest["params"]) => Promise<{ isError?: boolean }>;
  downloadFile?: (params: McpUiDownloadFileRequest["params"]) => Promise<{ isError?: boolean }>;
};

export type BrowserDownload = {
  document: Pick<Document, "createElement" | "body">;
  url: Pick<typeof URL, "createObjectURL" | "revokeObjectURL">;
};

const TRUST_LABEL = { certified: "官方认证", derived: "基于官方派生", draft: "探索草稿" } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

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

export const deliverCsv = (result: ToolResult): Delivered<CsvExportResult> =>
  deliver(result, CsvExportResultSchema, "导出 CSV 失败。", "导出内容的数据格式无效。");

export function rerunArguments(runId: string, edit: CardEdit): Record<string, unknown> {
  return "clock" in edit
    ? { run_id: runId, clock: edit.clock }
    : { run_id: runId, params: edit.params };
}

/** Follow-up prompt carrying only the card's structural handle, never result rows. */
export function agentPrompt(handoff: CrystalAgentHandoff): string {
  const params = Object.keys(handoff.params).length ? JSON.stringify(handoff.params) : "无";
  return [
    "请基于这张 PA 分析卡片继续调整分析结构：",
    `- 卡片：《${handoff.title}》（${TRUST_LABEL[handoff.trust_badge]} · ${handoff.unit_id} v${handoff.unit_version}）`,
    `- run_id：${handoff.run_id}`,
    `- 观察时钟：${JSON.stringify(handoff.clock)}`,
    `- 参数：${params}`,
    "如需改变分析结构（新增筛选、按其他维度拆分、叠加对照组等），请用 analyze 的 fork 或 compose 完成；若我尚未说明具体调整，请先向我确认。",
  ].join("\n");
}

/** Sends the handoff into the host conversation, or copies it when the host cannot take messages. */
export async function handOffToAgent(
  host: CrystalActionHost,
  handoff: CrystalAgentHandoff,
  clipboard: Pick<Clipboard, "writeText"> | undefined,
): Promise<"sent" | "copied"> {
  const text = agentPrompt(handoff);
  if (host.getHostCapabilities()?.message && host.sendMessage) {
    const sent = await host.sendMessage({ role: "user", content: [{ type: "text", text }] });
    if (!sent.isError) return "sent";
  }
  if (!clipboard) throw new Error("当前客户端无法发送消息，也无法写入剪贴板。");
  await clipboard.writeText(text);
  return "copied";
}

export function browserDownload(csv: CsvExportResult, browser: BrowserDownload): void {
  const href = browser.url.createObjectURL(new Blob([csv.content], { type: csv.mime_type }));
  const link = browser.document.createElement("a");
  link.href = href;
  link.download = csv.filename;
  link.rel = "noopener";
  link.style.display = "none";
  browser.document.body.append(link);
  link.click();
  link.remove();
  // Revoking synchronously can cancel the download that click() just started in some browsers.
  setTimeout(() => browser.url.revokeObjectURL(href), 0);
}

/** Saves through the host's download bridge when offered; sandboxed frames may block `<a download>`. */
export async function saveCsv(
  host: CrystalActionHost,
  csv: CsvExportResult,
  browser: BrowserDownload,
): Promise<void> {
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
    return;
  }
  browserDownload(csv, browser);
}
