import { afterEach, describe, expect, test } from "bun:test";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import type { AgentEvent } from "@pa/server/console-protocol";
import { parseSseFrames, streamAgentTurn } from "./agent_stream";
import { AppClientError } from "./errors";

const validPayload: CrystalBoxPayload = {
  run_id: "run_1",
  view_spec: {
    id: "view_00000000",
    title: "在职人数",
    space: "official",
    metrics: [{ unit_id: "active_headcount", version: "1" }],
  },
  trust_badge: "certified",
  unit_id: "active_headcount",
  unit_version: "1",
  title: "在职人数",
  clock: { kind: "point", at: "2026-11" },
  publication_version: "2026.11.01",
  effective_watermarks: { employee_snapshot: "2026-11" },
  columns: [
    { key: "org", title: "组织", scalar: "string", role: "dimension", suppressible: false },
    { key: "hc", title: "人数", scalar: "number", role: "measure", suppressible: true },
  ],
  rows: [{ org: { value: "研发中心" }, hc: { value: 42 } }],
  meta: {
    vintage: "2026.11.01",
    clock_points: ["2026-11"],
    effective_watermarks: { employee_snapshot: "2026-11" },
    censored_counts: [],
    suppressed_cell_count: 0,
  },
  narrative: {
    title: "在职人数",
    trust_badge: "certified",
    caliber: { metrics: [], scope: [], filters: [], time_and_org: "", notices: [], watermarks: [] },
    effective_dates: {},
    steps: ["读取快照"],
  },
  hybrid_unit: {
    id: "active_headcount",
    title: "在职人数",
    version: "1",
    status: "certified",
    space: "certified",
    params: [],
    steps: [{ id: "base", op: "scan", source: "employee_snapshot", time: "at(clock)" }],
    output: "base",
  },
  params: {},
  param_defs: [],
  can_drilldown: true,
};

function sseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("parseSseFrames", () => {
  test("解析并校验全部合法事件帧，保留未结束的尾部", () => {
    const { events, rest } = parseSseFrames(
      'event: session\ndata: {"session_id":"s1","title":"在职人数"}\n\n' +
        'event: tool_status\ndata: {"call_id":"c1","tool":"analyze","title":"运行分析","status":"running"}\n\n' +
        `event: card\ndata: ${JSON.stringify({ run_id: "run_1", payload: validPayload })}\n\n` +
        'event: text_delta\ndata: {"delta":"你好"}\n\n' +
        "event: done\ndata: {",
    );
    expect(events).toEqual([
      { type: "session", session_id: "s1", title: "在职人数" },
      { type: "tool_status", call_id: "c1", tool: "analyze", title: "运行分析", status: "running" },
      { type: "card", run_id: "run_1", payload: validPayload },
      { type: "text_delta", delta: "你好" },
    ]);
    expect(rest).toBe("event: done\ndata: {");
  });

  test("严格丢弃未知事件、损坏 JSON、字段缺失、类型失配与非法卡片载荷", () => {
    const { events } = parseSseFrames(
      "event: ping\ndata: {}\r\n\r\n" +
        "event: card\ndata: not-json\r\n\r\n" +
        'event: session\ndata: {"title":"缺少 session_id"}\r\n\r\n' +
        'event: tool_status\ndata: {"call_id":"c1","tool":"analyze","title":"运行","status":"unknown"}\r\n\r\n' +
        'event: card\ndata: {"run_id":"r1","payload":{"bad":true}}\r\n\r\n' +
        'event: text_delta\ndata: {"type":"error","delta":"mismatch"}\r\n\r\n' +
        'event: done\ndata: {"run_ids":"not-an-array"}\r\n\r\n' +
        'event: done\r\ndata: {"run_ids":["r1"]}\r\n\r\n',
    );
    expect(events).toEqual([{ type: "done", run_ids: ["r1"] }]);
  });
});

describe("streamAgentTurn", () => {
  test("正常收到 done 事件时完成流式读取", async () => {
    globalThis.fetch = (async () =>
      new Response(
        sseStream([
          'event: session\ndata: {"session_id":"s1","title":"提问"}\n\n',
          'event: text_delta\ndata: {"delta":"结果"}\n\n',
          'event: done\ndata: {"session_id":"s1","run_ids":[]}\n\n',
        ]),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      )) as unknown as typeof fetch;

    const received: AgentEvent[] = [];
    await streamAgentTurn({ message: "提问" }, { onEvent: (event) => received.push(event) });
    expect(received.map((e) => e.type)).toEqual(["session", "text_delta", "done"]);
  });

  test("流在收到 done 前意外 EOF 时抛出 502 AppClientError", async () => {
    globalThis.fetch = (async () =>
      new Response(sseStream(['event: text_delta\ndata: {"delta":"半截内容"}\n\n']), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      })) as unknown as typeof fetch;

    const received: AgentEvent[] = [];
    let caught: unknown;
    try {
      await streamAgentTurn({ message: "提问" }, { onEvent: (event) => received.push(event) });
    } catch (error) {
      caught = error;
    }
    expect(received).toEqual([{ type: "text_delta", delta: "半截内容" }]);
    expect(caught).toBeInstanceOf(AppClientError);
    expect((caught as AppClientError).status).toBe(502);
    expect((caught as AppClientError).message).toBe("AI 助手流式连接异常中断，请重试");
  });

  test("主动 abort 结束时不会误报 EOF 错误", async () => {
    const controller = new AbortController();
    globalThis.fetch = (async () => {
      controller.abort();
      return new Response(sseStream(['event: text_delta\ndata: {"delta":"已停止"}\n\n']), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;

    const received: AgentEvent[] = [];
    await streamAgentTurn(
      { message: "提问" },
      { signal: controller.signal, onEvent: (event) => received.push(event) },
    );
    expect(received).toEqual([{ type: "text_delta", delta: "已停止" }]);
  });

  test("非 2xx 响应抛出解析后的 AppClientError", async () => {
    globalThis.fetch = (async () =>
      Response.json(
        { error: { code: "SERVICE_UNAVAILABLE", message: "未配置内置AI 助手" } },
        { status: 503 },
      )) as unknown as typeof fetch;

    await expect(
      streamAgentTurn({ message: "提问" }, { onEvent: () => undefined }),
    ).rejects.toMatchObject({ status: 503, message: "未配置内置AI 助手" });
  });
});
