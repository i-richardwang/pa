import type {
  McpUiDownloadFileRequest,
  McpUiHostCapabilities,
  McpUiMessageRequest,
  McpUiToolResultNotification,
} from "@modelcontextprotocol/ext-apps";
import {
  agentHandoffPrompt,
  isRecord,
  type CrystalDimensionOption,
  type BaselineComparison,
  BaselineComparisonSchema,
  type ClockSpec,
  type CrystalAgentHandoff,
  type CrystalBoxPayload,
  CrystalBoxPayloadSchema,
  type CsvExportResult,
  type ViewFilter,
  CsvExportResultSchema,
} from "@pa/kernel/protocol";
import type { z } from "zod";

type ToolResult = Partial<
  Pick<McpUiToolResultNotification["params"], "content" | "structuredContent" | "_meta" | "isError">
>;

export type Delivered<T> = { ok: true; value: T } | { ok: false; error: string };

export type CardEdit =
  | { compare_to: "yoy" | "mom" | undefined }
  | { sort: string[]; limit: number | null }
  | { clock: ClockSpec }
  | { params: Record<string, unknown> }
  | { group_by: string[] }
  | { filters: ViewFilter[] };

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

export const deliverCsv = (result: ToolResult): Delivered<CsvExportResult> =>
  deliver(result, CsvExportResultSchema, "导出 CSV 失败。", "导出内容的数据格式无效。");

/** Reads the per-run widget capability token delivered exclusively through private `_meta`. */
export function widgetTokenFrom(result: ToolResult): string | null {
  const token = result._meta?.widget_token;
  return typeof token === "string" && token.length > 0 ? token : null;
}

export function widgetDimensions(result: ToolResult): CrystalDimensionOption[] | undefined {
  const context = result._meta?.widget_context;
  if (!isRecord(context) || !Array.isArray(context.dimensions)) return undefined;
  return context.dimensions.flatMap((d) => {
    if (!isRecord(d) || typeof d.key !== "string" || typeof d.title !== "string") return [];
    const ordered = d.ordered_values;
    return [
      {
        key: d.key,
        title: d.title,
        ...(Array.isArray(ordered) &&
          ordered.every((v) => typeof v === "string") && { ordered_values: ordered }),
      },
    ];
  });
}
export function sliceControls(
  payload: CrystalBoxPayload,
  rerun: (edit: CardEdit) => void,
  knownDimensions?: readonly CrystalDimensionOption[],
) {
  const dimensions = payload.param_defs.find((p) => p.type === "dimensions");
  const dimensionOptions =
    knownDimensions ??
    payload.columns.filter((c) => c.role === "dimension").map(({ key, title }) => ({ key, title }));
  const filters = payload.view_spec?.filters;
  return {
    dimensionOptions,
    onEditGroupBy: (group_by: string[]) =>
      rerun(
        !payload.view_spec && dimensions
          ? { params: { [dimensions.name]: group_by } }
          : { group_by },
      ),
    onRemoveFilter: filters
      ? (index: number) => rerun({ filters: filters.filter((_, i) => i !== index) })
      : undefined,
  };
}

export function rerunArguments(
  runId: string,
  edit: CardEdit,
  widgetToken?: string | null,
  comparison?: CrystalBoxPayload["comparison"],
): Record<string, unknown> {
  return {
    run_id: runId,
    ...(widgetToken ? { widget_token: widgetToken } : {}),
    ...(!("compare_to" in edit) &&
      (comparison?.kind === "yoy" || comparison?.kind === "mom") && {
        compare_to: comparison.kind,
      }),
    ...edit,
  };
}

/** Sends the handoff into the host conversation, or copies it when the host cannot take messages. */
export async function handOffToAgent(
  host: CrystalActionHost,
  handoff: CrystalAgentHandoff,
  clipboard: Pick<Clipboard, "writeText"> | undefined,
): Promise<"sent" | "copied"> {
  const text = agentHandoffPrompt(handoff);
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
