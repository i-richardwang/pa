import { describe, expect, jest, test } from "bun:test";
import {
  agentHandoffPrompt,
  type CrystalAgentHandoff,
  type CrystalBoxPayload,
  type CsvExportResult,
} from "@pa/kernel/protocol";
import {
  type BrowserDownload,
  type CrystalActionHost,
  cardArguments,
  crystalToolError,
  deliverBaseline,
  deliverCard,
  deliverCsv,
  deliverDimensionValues,
  extractErrorMessage,
  handOffToAgent,
  saveCsv,
  widgetContextFrom,
  widgetTokenFrom,
} from "./crystal_actions.ts";

const payload: CrystalBoxPayload = {
  run_id: "run-2",
  view_spec: {
    id: "view_00000000",
    title: "派生在职人数",
    space: "personal",
    metrics: [{ unit_id: "headcount_derived", version: "1" }],
  },
  trust_badge: "derived",
  unit_id: "headcount_derived",
  unit_version: "1",
  title: "派生在职人数",
  clock: { kind: "point", at: "2026-11" },
  publication_version: "v1",
  effective_watermarks: {},
  columns: [
    { key: "org", title: "组织", scalar: "string", role: "dimension", suppressible: false },
    { key: "hc", title: "人数", scalar: "number", role: "measure", suppressible: true },
  ],
  rows: [{ org: { value: "Org A" }, hc: { value: 3 } }],
  meta: {
    vintage: "v1",
    clock_points: ["2026-11"],
    effective_watermarks: {},
    censored_counts: [],
    suppressed_cell_count: 0,
  },
  narrative: {
    title: "派生在职人数",
    trust_badge: "derived",
    caliber: { metrics: [], scope: [], filters: [], time_and_org: "", notices: [], watermarks: [] },
    effective_dates: {},
    steps: [],
  },
  hybrid_unit: {
    id: "headcount_derived",
    title: "派生在职人数",
    version: "1",
    status: "derived",
    space: "personal",
    params: [],
    steps: [{ id: "base", op: "scan", source: "staff", time: "at(clock)" }],
    output: "base",
  },
  params: {},
  param_defs: [],
  can_drilldown: false,
};

const handoff: CrystalAgentHandoff = {
  run_id: "run-2",
  title: "派生在职人数",
  trust_badge: "derived",
  unit_id: "headcount_derived",
  unit_version: "1",
  clock: { kind: "point", at: "2026-11" },
  params: { hire_year: 2025 },
};

const csv: CsvExportResult = {
  run_id: "run-2",
  filename: "派生在职人数_run2.csv",
  mime_type: "text/csv; charset=utf-8",
  content: "﻿组织,人数\r\nOrg A,3\r\n",
  row_count: 1,
};

const textResult = (text: string) => ({
  isError: true,
  content: [{ type: "text" as const, text }],
});

describe("crystal_actions", () => {
  test("工具失败优先展示诊断中的中文原因，其次是报错信息", () => {
    const steering = JSON.stringify({
      code: "KERNEL_DIAGNOSTICS",
      disposition: "retry_with_fix",
      next_action: "请按 diagnostics[].suggestion 修正",
      message: "分析单元未通过内核校验",
      diagnostics: [
        { code: "CLOCK_INVALID", message: "观察时钟 clock 不合法", suggestion: "…" },
        { code: "CLOCK_INVALID", message: "观察时钟 clock 不合法", suggestion: "…" },
      ],
    });
    expect(crystalToolError(textResult(steering), "兜底")).toBe("观察时钟 clock 不合法");
    expect(
      crystalToolError(
        textResult(JSON.stringify({ code: "NOT_FOUND", message: "分析结果不存在" })),
        "兜底",
      ),
    ).toBe("分析结果不存在");
    expect(crystalToolError(textResult("纯文本错误"), "兜底")).toBe("纯文本错误");
    // What the code or the network says is not for the reader, however it arrives.
    for (const technical of [
      "Internal error: ECONNREFUSED 127.0.0.1:5432",
      JSON.stringify({ message: "fetch failed" }),
      JSON.stringify({ message: "x", diagnostics: [{ message: "Unexpected token" }] }),
    ])
      expect(crystalToolError(textResult(technical), "兜底")).toBe("兜底");
    expect(crystalToolError({ isError: true, content: [] }, "兜底")).toBe("兜底");
  });

  test("重算、基线与导出结果只从私有 _meta.payload 读取并校验", () => {
    expect(deliverCard({ _meta: { payload } })).toEqual({ ok: true, value: payload });
    expect(deliverCard({ structuredContent: payload as never })).toEqual({
      ok: false,
      error: "重算后的结果无法显示，请重试。",
    });
    expect(deliverCard(textResult(JSON.stringify({ message: "无权访问" })))).toEqual({
      ok: false,
      error: "无权访问",
    });
    const comparison = {
      derived_run_id: "run-2",
      baseline_run_id: "run-base",
      parent: { id: "headcount_by_org", version: "1", title: "在职人数" },
      baseline: { ...payload, run_id: "run-base", trust_badge: "certified" },
      comparison: {
        kind: "baseline",
        comparable: true,
        current_label: "当前结果",
        reference_label: "官方指标「在职人数」",
        formula: "current - reference",
        reference_run_id: "run-base",
        reference_clock: payload.clock,
        reference_row_count: 2,
        deltas: [],
        suppressed_delta_count: 1,
      },
    };
    expect(deliverBaseline({ _meta: { payload: comparison } }).ok).toBe(true);
    expect(
      deliverBaseline({
        _meta: {
          payload: { ...comparison, comparison: { ...comparison.comparison, deltas: "x" } },
        },
      }).ok,
    ).toBe(false);
    expect(deliverCsv({ _meta: { payload: csv } })).toEqual({ ok: true, value: csv });
    expect(deliverCsv({ _meta: { payload: { ...csv, mime_type: "text/html" } } }).ok).toBe(false);
  });

  test("widgetTokenFrom 仅从 _meta.widget_token 提取非空字符串凭证", () => {
    expect(widgetTokenFrom({ _meta: { widget_token: "tok_123" } })).toBe("tok_123");
    expect(widgetTokenFrom({ _meta: { widget_token: "" } })).toBeNull();
    expect(widgetTokenFrom({ _meta: { widget_token: 42 } })).toBeNull();
    expect(widgetTokenFrom({ structuredContent: { widget_token: "leak" } })).toBeNull();
    expect(widgetTokenFrom({})).toBeNull();
  });

  test("卡片工具参数原样携带编辑补丁与卡片凭证，不替宿主补对比", () => {
    expect(cardArguments("run-2", "tok_abc", { column: "level" })).toEqual({
      run_id: "run-2",
      widget_token: "tok_abc",
      column: "level",
    });
    const clock = {
      kind: "range" as const,
      grain: "month" as const,
      from: "2026-01",
      to: "2026-03",
    };
    expect(cardArguments("run-2", "tok_abc", { clock, sort: ["-hc"], limit: null })).toEqual({
      run_id: "run-2",
      widget_token: "tok_abc",
      clock,
      sort: ["-hc"],
      limit: null,
    });
    expect(cardArguments("run-2", "tok_abc", { compare_to: null })).toEqual({
      run_id: "run-2",
      widget_token: "tok_abc",
      compare_to: null,
    });
  });

  test("候选值只从私有 _meta.payload 读取并校验", () => {
    const values = { column: "level", values: ["P5", "P6", null], truncated: true };
    expect(deliverDimensionValues({ _meta: { payload: values } })).toEqual({
      ok: true,
      value: values,
    });
    expect(deliverDimensionValues({ structuredContent: values as never }).ok).toBe(false);
    expect(deliverDimensionValues(textResult(JSON.stringify({ message: "无权访问" })))).toEqual({
      ok: false,
      error: "无权访问",
    });
  });

  test("宿主上下文整体校验：维度目录、组织层级与可加指标随卡片下发，残缺即视为没有", () => {
    const context = {
      dimensions: [
        { key: "level", title: "职级", scalar: "string", groupable: true, ordered_values: ["A"] },
      ],
      org_hierarchy: ["dept_l1", "dept_l2"],
      membership_only: false,
      org_directory: {
        organizations: ["Org A"],
        departments: [
          {
            department_id: "D1",
            department_name: "研发部",
            department_id_path: "/D1",
            organization: "Org A",
            parent_id: null,
          },
        ],
      },
      available_metrics: [{ id: "headcount", title: "在职人数" }],
    };
    expect(widgetContextFrom({ _meta: { widget_context: context } })).toEqual(context as never);
    expect(widgetContextFrom({ _meta: { widget_context: { dimensions: [{}] } } })).toBeNull();
    expect(widgetContextFrom({ structuredContent: { widget_context: context } })).toBeNull();
    expect(widgetContextFrom({})).toBeNull();
  });

  test("写给读者的异常消息优先，空消息与技术性消息回退", () => {
    expect(extractErrorMessage(new Error("MCP error -32001: Request timed out"), "默认")).toBe(
      "默认",
    );
    expect(extractErrorMessage(new Error(" 超时 "), "默认")).toBe("超时");
    expect(extractErrorMessage("  ", "默认")).toBe("默认");
    expect(extractErrorMessage(null, "默认")).toBe("默认");
  });

  test("让 AI 调整：宿主支持消息时直接发送，否则复制紧凑上下文", async () => {
    const prompt = agentHandoffPrompt(handoff);
    expect(prompt).toContain("run_id：run-2");
    expect(prompt).toContain("「派生在职人数」（基于官方派生 · headcount_derived v1）");
    expect(prompt).toContain('观察时钟：{"kind":"point","at":"2026-11"}');
    expect(prompt).toContain('参数：{"hire_year":2025}');

    const sent: unknown[] = [];
    const copied: string[] = [];
    const clipboard = async (text: string) => copied.push(text) > 0;
    const messaging: CrystalActionHost = {
      getHostCapabilities: () => ({ message: {} }),
      sendMessage: async (params) => {
        sent.push(params);
        return {};
      },
    };
    expect(await handOffToAgent(messaging, handoff, clipboard)).toBe("sent");
    expect(sent).toEqual([{ role: "user", content: [{ type: "text", text: prompt }] }]);
    expect(copied).toEqual([]);

    const rejecting: CrystalActionHost = {
      ...messaging,
      sendMessage: async () => ({ isError: true }),
    };
    expect(await handOffToAgent(rejecting, handoff, clipboard)).toBe("copied");
    const unreachable: CrystalActionHost = {
      ...messaging,
      sendMessage: async () => {
        throw new Error("Request timed out");
      },
    };
    expect(await handOffToAgent(unreachable, handoff, clipboard)).toBe("copied");
    const silent: CrystalActionHost = {
      getHostCapabilities: () => ({}),
      sendMessage: messaging.sendMessage,
    };
    expect(await handOffToAgent(silent, handoff, clipboard)).toBe("copied");
    expect(copied).toEqual([prompt, prompt, prompt]);
    expect(sent.length).toBe(1);
    await expect(handOffToAgent(silent, handoff, async () => false)).rejects.toThrow("也不能复制");
  });

  test("导出 CSV 优先走宿主下载桥，否则以带 BOM 的 Blob 触发浏览器下载", async () => {
    const downloads: unknown[] = [];
    const bridge: CrystalActionHost = {
      getHostCapabilities: () => ({ downloadFile: {} }),
      downloadFile: async (params) => {
        downloads.push(params);
        return {};
      },
    };
    const clicks: { href: string; download: string }[] = [];
    const revoked: string[] = [];
    let blob: Blob | undefined;
    const browser: BrowserDownload = {
      document: {
        body: { append: () => undefined } as unknown as HTMLElement,
        createElement: (() => {
          const link = {
            href: "",
            download: "",
            rel: "",
            style: { display: "" },
            click: () => clicks.push({ href: link.href, download: link.download }),
            remove: () => undefined,
          };
          return link;
        }) as unknown as Document["createElement"],
      },
      url: {
        createObjectURL: (value) => {
          blob = value as Blob;
          return "blob:csv";
        },
        revokeObjectURL: (href) => void revoked.push(href),
      },
    };
    expect(await saveCsv(bridge, csv, browser)).toBe("host");
    expect(downloads).toEqual([
      {
        contents: [
          {
            type: "resource",
            resource: {
              uri: `file:///${encodeURIComponent(csv.filename)}`,
              mimeType: "text/csv; charset=utf-8",
              text: csv.content,
            },
          },
        ],
      },
    ]);
    expect(clicks).toEqual([]);
    await expect(
      saveCsv({ ...bridge, downloadFile: async () => ({ isError: true }) }, csv, browser),
    ).rejects.toThrow("下载被拒绝或已取消。");

    jest.useFakeTimers();
    try {
      expect(await saveCsv({ getHostCapabilities: () => ({}) }, csv, browser)).toBe("browser");
      jest.advanceTimersByTime(999);
      expect(revoked).toEqual([]);
      jest.advanceTimersByTime(1);
      expect(revoked).toEqual(["blob:csv"]);
    } finally {
      jest.useRealTimers();
    }
    expect(clicks).toEqual([{ href: "blob:csv", download: csv.filename }]);
    expect(blob?.type.replace(/\s/g, "")).toBe("text/csv;charset=utf-8");
    expect(new Uint8Array(await blob!.arrayBuffer()).slice(0, 3)).toEqual(
      new Uint8Array([0xef, 0xbb, 0xbf]),
    );
  });
});
