import { describe, expect, test } from "bun:test";
import type {
  McpUiDownloadFileRequest,
  McpUiOpenLinkRequest,
} from "@modelcontextprotocol/ext-apps/app-with-deps";
import type { RecordsPage } from "@pa/semantic";
import {
  type ActionHost,
  exportRunCsv,
  inspectRecords,
  openExploreUrl,
  parseHttpUrl,
  resolveExportDelivery,
} from "./host_actions.ts";

function createHost(overrides: Partial<ActionHost> = {}): ActionHost {
  return {
    getHostCapabilities: () => ({}),
    callServerTool: async () => ({ content: [] }),
    downloadFile: async () => ({}),
    openLink: async () => ({}),
    ...overrides,
  };
}

describe("host_actions", () => {
  test("parseHttpUrl 只接受 http/https 协议", () => {
    expect(parseHttpUrl("https://pa.example.com/explore?from_run=r1")?.href).toBe(
      "https://pa.example.com/explore?from_run=r1",
    );
    expect(parseHttpUrl("http://localhost:8788/export/tok")?.href).toBe(
      "http://localhost:8788/export/tok",
    );
    expect(parseHttpUrl("javascript:alert(1)")).toBeNull();
    expect(parseHttpUrl("data:text/csv,a,b")).toBeNull();
    expect(parseHttpUrl("not a url")).toBeNull();
  });

  test("导出能力优先使用 downloadFile，其次回退到 openLinks", () => {
    expect(
      resolveExportDelivery(
        createHost({ getHostCapabilities: () => ({ downloadFile: {}, openLinks: {} }) }),
      ),
    ).toBe("download_file");
    expect(
      resolveExportDelivery(createHost({ getHostCapabilities: () => ({ openLinks: {} }) })),
    ).toBe("open_link");
    expect(resolveExportDelivery(createHost())).toBeUndefined();
  });

  test("宿主支持 downloadFile 时调用 export_csv 并提交 resource_link", async () => {
    let calledTool: { name: string; arguments?: Record<string, unknown> } | undefined;
    let downloaded: McpUiDownloadFileRequest["params"] | undefined;

    await exportRunCsv(
      createHost({
        getHostCapabilities: () => ({ downloadFile: {}, openLinks: {} }),
        callServerTool: async (params) => {
          calledTool = params;
          return {
            structuredContent: {
              download_url: "https://pa.example.com/export/token-1",
              expires_at: "2026-12-05T10:00:00.000Z",
            },
          };
        },
        downloadFile: async (params) => {
          downloaded = params;
          return {};
        },
      }),
      "run_12345678",
      { label: "在职人数 / 部门" },
    );

    expect(calledTool).toEqual({ name: "export_csv", arguments: { run_id: "run_12345678" } });
    expect(downloaded).toEqual({
      contents: [
        {
          type: "resource_link",
          uri: "https://pa.example.com/export/token-1",
          name: "在职人数 _ 部门.csv",
          mimeType: "text/csv; charset=utf-8",
        },
      ],
    });
  });

  test("宿主仅支持 openLinks 时通过 openLink 打开导出链接", async () => {
    let opened: McpUiOpenLinkRequest["params"] | undefined;

    await exportRunCsv(
      createHost({
        getHostCapabilities: () => ({ openLinks: {} }),
        callServerTool: async () => ({
          structuredContent: {
            download_url: "https://pa.example.com/export/token-2",
            expires_at: "2026-12-05T10:00:00.000Z",
          },
        }),
        openLink: async (params) => {
          opened = params;
          return {};
        },
      }),
      "run_99",
    );

    expect(opened).toEqual({ url: "https://pa.example.com/export/token-2" });
  });

  test("export_csv 返回服务端错误时保留原始错误文本", async () => {
    await expect(
      exportRunCsv(
        createHost({
          getHostCapabilities: () => ({ downloadFile: {} }),
          callServerTool: async () => ({
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify({ code: "NOT_FOUND", message: "Run unavailable" }),
              },
            ],
          }),
        }),
        "run_missing",
      ),
    ).rejects.toThrow("Run unavailable");
  });

  test("导出下载被拒绝或返回非法协议链接时明确报错", async () => {
    await expect(
      exportRunCsv(
        createHost({
          getHostCapabilities: () => ({ downloadFile: {} }),
          callServerTool: async () => ({
            structuredContent: { download_url: "https://pa.example.com/export/ok" },
          }),
          downloadFile: async () => ({ isError: true }),
        }),
        "run_1",
      ),
    ).rejects.toThrow("被拒绝或已取消");

    await expect(
      exportRunCsv(
        createHost({
          getHostCapabilities: () => ({ downloadFile: {} }),
          callServerTool: async () => ({
            structuredContent: { download_url: "javascript:alert(1)" },
          }),
        }),
        "run_1",
      ),
    ).rejects.toThrow("缺少有效的下载链接");

    await expect(exportRunCsv(createHost(), "run_1")).rejects.toThrow("不支持文件下载");
  });

  test("openExploreUrl 校验协议并调用宿主 openLink", async () => {
    let openedUrl = "";
    await openExploreUrl(
      createHost({
        getHostCapabilities: () => ({ openLinks: {} }),
        openLink: async ({ url }) => {
          openedUrl = url;
          return {};
        },
      }),
      "https://pa.example.com/explore?from_run=run_1",
    );
    expect(openedUrl).toBe("https://pa.example.com/explore?from_run=run_1");

    await expect(
      openExploreUrl(
        createHost({ getHostCapabilities: () => ({ openLinks: {} }) }),
        "javascript:void(0)",
      ),
    ).rejects.toThrow("链接无效");

    await expect(
      openExploreUrl(
        createHost({
          getHostCapabilities: () => ({ openLinks: {} }),
          openLink: async () => ({ isError: true }),
        }),
        "https://pa.example.com/explore?from_run=run_1",
      ),
    ).rejects.toThrow("无法打开控制台链接");
  });

  test("inspectRecords 透传 AbortSignal 并保留服务端错误信息", async () => {
    const controller = new AbortController();
    let seenSignal: AbortSignal | undefined;
    const samplePage: RecordsPage = {
      record_set_id: "rs_emp",
      title: "在职人员名单",
      period_label: "2026-07",
      description: "在职员工明细",
      fields: [{ member: "employee_name", title: "姓名" }],
      rows: [{ employee_name: "张三" }],
      total_matched: 1,
      offset: 0,
      limit: 25,
      has_more: false,
      data_as_of: "2026-07",
      data_changed: false,
    };

    const page = await inspectRecords(
      createHost({
        callServerTool: async (_params, options) => {
          seenSignal = options?.signal;
          return { _meta: { payload: samplePage } };
        },
      }),
      { run_id: "r1", cell_coordinates: {} },
      controller.signal,
    );
    expect(seenSignal).toBe(controller.signal);
    expect(page).toEqual(samplePage);

    await expect(
      inspectRecords(
        createHost({
          callServerTool: async () => ({
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  code: "FORBIDDEN",
                  message: "Record projection unavailable",
                }),
              },
            ],
          }),
        }),
        { run_id: "r1", cell_coordinates: {} },
      ),
    ).rejects.toThrow("Record projection unavailable");
  });
});
