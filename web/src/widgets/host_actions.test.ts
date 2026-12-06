import { describe, expect, test } from "bun:test";
import type { RecordsPage } from "@pa/semantic";
import {
  type ActionHost,
  exportRunCsv,
  inspectRecords,
  openExploreUrl,
  parseHttpUrl,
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

  test.each([
    {
      scenario: "structured resource takes priority",
      capabilities: { downloadFile: {}, openLinks: {} },
      expected: ["ticket", "download"],
    },
    {
      scenario: "resource link content supplies the URI",
      capabilities: { downloadFile: {} },
      contentLink: true,
      expected: ["ticket", "download"],
    },
    {
      scenario: "links are the only supported transport",
      capabilities: { openLinks: {} },
      expected: ["ticket", "open"],
    },
    {
      scenario: "missing resource falls back to HTTP",
      capabilities: { downloadFile: {}, openLinks: {} },
      noResource: true,
      expected: ["ticket", "open"],
    },
    {
      scenario: "bridge failure opens the same ticket",
      capabilities: { downloadFile: {}, openLinks: {} },
      bridgeError: new Error("Host bridge disconnected"),
      expected: ["ticket", "download", "open"],
    },
    {
      scenario: "download refusal is terminal",
      capabilities: { downloadFile: {}, openLinks: {} },
      refused: true,
      failure: /被拒绝或已取消/,
      expected: ["ticket", "download"],
    },
    {
      scenario: "download cancellation is terminal",
      capabilities: { downloadFile: {}, openLinks: {} },
      bridgeError: new DOMException("User cancelled", "AbortError"),
      failure: /User cancelled/,
      expected: ["ticket", "download"],
    },
    {
      scenario: "abort after ticket prevents host side effects",
      capabilities: { downloadFile: {}, openLinks: {} },
      abortAfterTicket: true,
      failure: /Aborted after ticket/,
      expected: ["ticket"],
    },
    {
      scenario: "unsupported host skips ticket creation",
      capabilities: {},
      failure: /不支持文件下载/,
      expected: [],
    },
    {
      scenario: "invalid HTTP link is rejected",
      capabilities: { openLinks: {} },
      noResource: true,
      invalidUrl: true,
      failure: /缺少有效的下载链接/,
      expected: ["ticket"],
    },
    {
      scenario: "server error preserves its message",
      capabilities: { downloadFile: {} },
      toolError: true,
      failure: /Run unavailable/,
      expected: ["ticket"],
    },
  ])("$scenario", async (scenario) => {
    const delivery: string[] = [];
    const controller = new AbortController();
    const uri = "pa://export/token-1";
    const url = "https://pa.example.com/export/token-1";
    const host = createHost({
      getHostCapabilities: () => scenario.capabilities,
      callServerTool: async (params, options) => {
        delivery.push("ticket");
        expect(params).toEqual({ name: "export_csv", arguments: { run_id: "run_1" } });
        expect(options?.signal).toBe(controller.signal);
        if (scenario.abortAfterTicket) controller.abort(new Error("Aborted after ticket"));
        if (scenario.toolError)
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify({ code: "NOT_FOUND", message: "Run unavailable" }),
              },
            ],
          };
        return {
          structuredContent: {
            download_url: scenario.invalidUrl ? "javascript:alert(1)" : url,
            ...(!scenario.noResource && !scenario.contentLink && { resource_uri: uri }),
          },
          content: scenario.contentLink ? [{ type: "resource_link", uri, name: "export.csv" }] : [],
        };
      },
      downloadFile: async ({ contents }) => {
        delivery.push("download");
        expect(contents).toEqual([
          {
            type: "resource_link",
            uri,
            name: "pa_export.csv",
            mimeType: "text/csv; charset=utf-8",
          },
        ]);
        if (scenario.bridgeError) throw scenario.bridgeError;
        return { isError: scenario.refused };
      },
      openLink: async ({ url: opened }) => {
        delivery.push("open");
        expect(opened).toBe(url);
        return {};
      },
    });
    const promise = exportRunCsv(host, "run_1", { signal: controller.signal });
    if (scenario.failure) await expect(promise).rejects.toThrow(scenario.failure);
    else await promise;
    expect(delivery).toEqual([...scenario.expected]);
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
