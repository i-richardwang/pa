import type {
  McpUiDownloadFileRequest,
  McpUiHostCapabilities,
  McpUiOpenLinkRequest,
} from "@modelcontextprotocol/ext-apps";
import type { RecordsPage } from "@pa/semantic";
import { z } from "zod";
import { createRequestCoordinator, isAbortError } from "./request_coordinator.ts";
import { deliverRecordsPage, extractToolError } from "./result_delivery.ts";

export type ActionHost = {
  getHostCapabilities: () => McpUiHostCapabilities | undefined;
  callServerTool: (
    params: { name: string; arguments?: Record<string, unknown> },
    options?: { signal?: AbortSignal },
  ) => Promise<Parameters<typeof extractToolError>[0]>;
  downloadFile?: (params: McpUiDownloadFileRequest["params"]) => Promise<{ isError?: boolean }>;
  openLink: (params: McpUiOpenLinkRequest["params"]) => Promise<{ isError?: boolean }>;
};

const exportTicketSchema = z.object({
  download_url: z.string().optional().catch(undefined),
  resource_uri: z.string().optional().catch(undefined),
});
const exportResourceUri = z.string().regex(/^pa:\/\/export\/[\w-]+$/);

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

export function snapshotHostTransports(
  host: Pick<ActionHost, "downloadFile" | "openLink">,
  capabilities: McpUiHostCapabilities | undefined,
) {
  return {
    downloadFile: capabilities?.downloadFile ? host.downloadFile?.bind(host) : undefined,
    openLink: capabilities?.openLinks ? host.openLink.bind(host) : undefined,
  };
}

export async function exportRunCsv(
  host: ActionHost,
  runId: string,
  options: { signal?: AbortSignal } = {},
): Promise<void> {
  const { signal } = options;
  signal?.throwIfAborted();
  const { downloadFile, openLink } = snapshotHostTransports(host, host.getHostCapabilities());
  if (!downloadFile && !openLink) {
    throw new Error("当前客户端不支持文件下载或打开外部链接。");
  }
  const result = await host.callServerTool(
    { name: "export_csv", arguments: { run_id: runId } },
    signal ? { signal } : undefined,
  );
  signal?.throwIfAborted();
  if (result.isError) {
    throw new Error(extractToolError(result, "导出 CSV 失败。"));
  }
  const ticket = exportTicketSchema.safeParse(result.structuredContent).data;
  const downloadUrl =
    typeof ticket?.download_url === "string" ? parseHttpUrl(ticket.download_url) : null;
  const resourceUri =
    exportResourceUri.safeParse(ticket?.resource_uri).data ??
    result.content
      ?.filter((item) => item.type === "resource_link")
      .map((item) => exportResourceUri.safeParse(item.uri).data)
      .find((uri) => uri !== undefined);
  if (downloadFile && resourceUri) {
    let download: { isError?: boolean } | undefined;
    try {
      download = await downloadFile({
        contents: [
          {
            type: "resource_link",
            uri: resourceUri,
            name: "pa_export.csv",
            mimeType: "text/csv; charset=utf-8",
          },
        ],
      });
    } catch (error) {
      if (isAbortError(error, signal) || !downloadUrl || !openLink) {
        throw error;
      }
    }
    if (download) {
      if (download.isError) throw new Error("下载被拒绝或已取消。");
      return;
    }
  }
  if (!downloadUrl) throw new Error("导出结果缺少有效的下载链接。");
  if (!openLink) {
    throw new Error("当前客户端不支持打开下载链接。");
  }
  signal?.throwIfAborted();
  const opened = await openLink({ url: downloadUrl.href });
  if (opened.isError) throw new Error("无法打开下载链接。");
}

export function createCsvExporter(host: ActionHost) {
  const requests = createRequestCoordinator();
  return {
    async run(runId: string) {
      const request = requests.begin();
      if (!request) return;
      try {
        await exportRunCsv(host, runId, { signal: request.signal });
      } catch (error) {
        if (!request.signal.aborted) throw error;
      }
    },
    invalidate: requests.invalidate,
    close: requests.close,
  };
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
