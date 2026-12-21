import { describe, expect, test } from "bun:test";
import {
  agentHandoffPrompt,
  type CrystalAgentHandoff,
  type CrystalBoxPayload,
  type CsvExportResult,
} from "@pa/kernel/protocol";
import {
  type BrowserDownload,
  type CrystalActionHost,
  crystalToolError,
  deliverBaseline,
  deliverCard,
  deliverCsv,
  handOffToAgent,
  rerunArguments,
  saveCsv,
  sliceControls,
  widgetDimensions,
  widgetTokenFrom,
} from "./crystal_actions.ts";

const payload: CrystalBoxPayload = {
  run_id: "run-2",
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
  test("分组去重、切换整体和删除单个筛选均直接发起带凭证的卡片重算", () => {
    const card: CrystalBoxPayload = {
      ...payload,
      param_defs: [{ name: "by", title: "分组", type: "dimensions", default: ["org", "level"] }],
      view_spec: {
        id: "headcount",
        title: "人数",
        space: "personal",
        metrics: [{ unit_id: payload.unit_id }],
        filters: [
          { column: "org", op: "eq", value: "A" },
          { column: "level", op: "neq", value: "P6" },
        ],
      },
    };
    const calls: Record<string, unknown>[] = [];
    const send = (edit: Parameters<typeof rerunArguments>[1]) => {
      calls.push(rerunArguments(card.run_id, edit, "token"));
    };
    const controls = sliceControls(card, send);
    expect(controls.dimensionOptions).toEqual([{ key: "org", title: "组织" }]);
    controls.onEditGroupBy([]);
    controls.onEditGroupBy(["level"]);
    controls.onRemoveFilter!(0);
    const paramOnly = sliceControls({ ...card, view_spec: undefined }, send);
    expect(paramOnly.onRemoveFilter).toBeUndefined();
    paramOnly.onEditGroupBy(["org"]);
    const overallView: CrystalBoxPayload = {
      ...card,
      columns: card.columns.filter((c) => c.role !== "dimension"),
      param_defs: [],
      view_spec: { ...card.view_spec!, group_by: [] },
    };
    expect(sliceControls(overallView, send, controls.dimensionOptions).dimensionOptions).toEqual(
      controls.dimensionOptions,
    );
    const common = { run_id: card.run_id, widget_token: "token" };
    expect(calls).toEqual([
      { ...common, group_by: [] },
      { ...common, group_by: ["level"] },
      { ...common, filters: [{ column: "level", op: "neq", value: "P6" }] },
      { ...common, params: { by: ["org"] } },
    ]);
  });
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
    expect(crystalToolError({ isError: true, content: [] }, "兜底")).toBe("兜底");
  });

  test("重算、基线与导出结果只从私有 _meta.payload 读取并校验", () => {
    expect(deliverCard({ _meta: { payload } })).toEqual({ ok: true, value: payload });
    expect(deliverCard({ structuredContent: payload as never })).toEqual({
      ok: false,
      error: "重算结果的数据格式无效。",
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
        current_label: "当前派生",
        reference_label: "官方 v1《在职人数》",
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

  test("胶囊编辑只携带被修改的时钟或参数，并透传卡片凭证", () => {
    expect(rerunArguments("run-2", { clock: { kind: "latest" } })).toEqual({
      run_id: "run-2",
      clock: { kind: "latest" },
    });
    expect(rerunArguments("run-2", { params: { level: "P6" } }, "tok_abc")).toEqual({
      run_id: "run-2",
      widget_token: "tok_abc",
      params: { level: "P6" },
    });
    expect(rerunArguments("run-2", { clock: { kind: "point", at: "2026-10" } }, null)).toEqual({
      run_id: "run-2",
      clock: { kind: "point", at: "2026-10" },
    });
  });

  test("让 Agent 调整：宿主支持消息时直接发送，否则复制紧凑上下文", async () => {
    const prompt = agentHandoffPrompt(handoff);
    expect(prompt).toContain("run_id：run-2");
    expect(prompt).toContain("《派生在职人数》（基于官方派生 · headcount_derived v1）");
    expect(prompt).toContain('观察时钟：{"kind":"point","at":"2026-11"}');
    expect(prompt).toContain('参数：{"hire_year":2025}');

    const sent: unknown[] = [];
    const copied: string[] = [];
    const clipboard = { writeText: async (text: string) => void copied.push(text) };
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
    const silent: CrystalActionHost = {
      getHostCapabilities: () => ({}),
      sendMessage: messaging.sendMessage,
    };
    expect(await handOffToAgent(silent, handoff, clipboard)).toBe("copied");
    expect(copied).toEqual([prompt, prompt]);
    expect(sent.length).toBe(1);
    await expect(handOffToAgent(silent, handoff, undefined)).rejects.toThrow("无法写入剪贴板");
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

    expect(await saveCsv({ getHostCapabilities: () => ({}) }, csv, browser)).toBe("browser");
    expect(clicks).toEqual([{ href: "blob:csv", download: csv.filename }]);
    expect(blob?.type.replace(/\s/g, "")).toBe("text/csv;charset=utf-8");
    expect(new Uint8Array(await blob!.arrayBuffer()).slice(0, 3)).toEqual(
      new Uint8Array([0xef, 0xbb, 0xbf]),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(revoked).toEqual(["blob:csv"]);
  });
});

test("每次使用当前运行的受治理中文维度目录，包括未分组卡片与空目录", () => {
  const dimensions = [{ key: "level", title: "职级", ordered_values: ["A", "B"] }];
  const fromMeta = widgetDimensions({ _meta: { widget_context: { dimensions } } });
  expect(fromMeta).toEqual(dimensions);
  expect(sliceControls({ ...payload, columns: [] }, () => {}, fromMeta).dimensionOptions).toEqual(
    dimensions,
  );
  expect(sliceControls(payload, () => {}, []).dimensionOptions).toEqual([]);
  expect(widgetDimensions({ _meta: { widget_context: { dimensions: [{}, null] } } })).toEqual([]);
});
test("时间、同比环比、排序和条数直接传给重算工具，切换条件保留对比", () => {
  const comparison = { kind: "mom" } as NonNullable<CrystalBoxPayload["comparison"]>;
  const common = { run_id: "r", widget_token: "t" };
  for (const kind of ["yoy", "mom"] as const)
    expect(rerunArguments("r", { compare_to: kind }, "t")).toEqual({ ...common, compare_to: kind });
  const clock = { kind: "range" as const, grain: "month" as const, from: "2026-01", to: "2026-03" };
  expect(rerunArguments("r", { clock }, "t", comparison)).toEqual({
    ...common,
    clock,
    compare_to: "mom",
  });
  expect(rerunArguments("r", { sort: ["-hc"], limit: 10 }, "t", comparison)).toEqual({
    ...common,
    sort: ["-hc"],
    limit: 10,
    compare_to: "mom",
  });
  expect(rerunArguments("r", { sort: [], limit: null }, "t")).toEqual({
    ...common,
    sort: [],
    limit: null,
  });
  expect(
    JSON.parse(JSON.stringify(rerunArguments("r", { compare_to: undefined }, "t", comparison))),
  ).toEqual(common);
});

test("宿主按结果 run_id 重建整张卡片，避免沿用同一指标上一次的本地状态", async () => {
  const keyedByRun = (source: string) =>
    /<CrystalBoxCard\b[^>]*\bkey=\{state\.payload\.run_id\}/.test(source);
  expect(keyedByRun("<CrystalBoxCard key={state.payload.run_id} />")).toBe(true);
  expect(keyedByRun("<CrystalBoxCard key={state.payload.unit_id} />")).toBe(false);
  expect(keyedByRun("<CrystalBoxCard payload={state.payload} />")).toBe(false);
  expect(keyedByRun(await Bun.file(new URL("./crystal_widget.tsx", import.meta.url)).text())).toBe(
    true,
  );
});
