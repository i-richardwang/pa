import type {
  McpUiDownloadFileRequest,
  McpUiHostCapabilities,
  McpUiOpenLinkRequest,
} from "@modelcontextprotocol/ext-apps/app-with-deps";
import type { RecordsPage } from "@pa/semantic";
import { z } from "zod";
import { deliverRecordsPage, extractToolError, type ToolResult } from "./result_delivery.ts";

export type ActionHost = {
  getHostCapabilities: () => McpUiHostCapabilities | undefined;
  callServerTool: (
    params: { name: string; arguments?: Record<string, unknown> },
    options?: { signal?: AbortSignal },
  ) => Promise<ToolResult>;
  downloadFile: (params: McpUiDownloadFileRequest["params"]) => Promise<{ isError?: boolean }>;
  openLink: (params: McpUiOpenLinkRequest["params"]) => Promise<{ isError?: boolean }>;
};

export type ExportDelivery = "download_file" | "open_link";

const exportTicketSchema = z.object({
  download_url: z.string().min(1),
  expires_at: z.string().optional(),
});

export function parseHttpUrl(raw: string): URL | null {
  try {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const isRelativePath = trimmed.startsWith("/") && !trimmed.startsWith("//");
    const base = isRelativePath && typeof document !== "undefined" ? document.baseURI : undefined;
    const url = base ? new URL(trimmed, base) : new URL(trimmed);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

export function resolveExportDelivery(
  host: Pick<ActionHost, "getHostCapabilities">,
): ExportDelivery | undefined {
  const capabilities = host.getHostCapabilities();
  if (capabilities?.downloadFile) return "download_file";
  if (capabilities?.openLinks) return "open_link";
  return undefined;
}

function buildCsvFileName(runId: string, label?: string): string {
  const cleaned = label
    ?.replace(/[\\/:*?"<>|\r\n]+/g, "_")
    .trim()
    .slice(0, 48);
  const stem = cleaned || `pa_${runId.slice(0, 8)}`;
  return stem.endsWith(".csv") ? stem : `${stem}.csv`;
}

export async function exportRunCsv(
  host: ActionHost,
  runId: string,
  options: { label?: string; signal?: AbortSignal } = {},
): Promise<void> {
  const delivery = resolveExportDelivery(host);
  if (!delivery) {
    throw new Error("当前客户端不支持文件下载或打开外部链接。");
  }
  const result = await host.callServerTool(
    { name: "export_csv", arguments: { run_id: runId } },
    options.signal ? { signal: options.signal } : undefined,
  );
  if (result.isError) {
    throw new Error(extractToolError(result, "导出 CSV 失败。"));
  }
  const parsed = exportTicketSchema.safeParse(result.structuredContent);
  const url = parsed.success ? parseHttpUrl(parsed.data.download_url) : null;
  if (!url) {
    throw new Error("导出结果缺少有效的下载链接。");
  }
  if (delivery === "download_file") {
    const download = await host.downloadFile({
      contents: [
        {
          type: "resource_link",
          uri: url.href,
          name: buildCsvFileName(runId, options.label),
          mimeType: "text/csv; charset=utf-8",
        },
      ],
    });
    if (download.isError) throw new Error("下载被拒绝或已取消。");
    return;
  }
  const opened = await host.openLink({ url: url.href });
  if (opened.isError) throw new Error("无法打开下载链接。");
}

export async function openExploreUrl(
  host: Pick<ActionHost, "getHostCapabilities" | "openLink">,
  rawUrl: string,
): Promise<void> {
  const url = parseHttpUrl(rawUrl);
  if (!url) throw new Error("控制台链接无效。");
  if (!host.getHostCapabilities()?.openLinks) {
    throw new Error("当前客户端不支持打开外部链接。");
  }
  const result = await host.openLink({ url: url.href });
  if (result.isError) throw new Error("无法打开控制台链接。");
}

export async function inspectRecords(
  host: Pick<ActionHost, "callServerTool">,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<RecordsPage> {
  const result = await host.callServerTool(
    { name: "inspect_records", arguments: args },
    signal ? { signal } : undefined,
  );
  const delivered = deliverRecordsPage(result);
  if (!delivered.ok) throw new Error(delivered.error);
  return delivered.payload;
}
