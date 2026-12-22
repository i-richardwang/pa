import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import type { AgentProposal, AgentStreamEvent, AgentTurnView } from "@pa/server/console-protocol";
import { attributionOf } from "../../tests/agent_harness";
import { cancelAgentTurn, followAgentTurn, parseSseFrames, startAgentTurn } from "./agent_stream";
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
const originalSetTimeout = globalThis.setTimeout;
/** Every pause the client asked for, in milliseconds; none is actually waited out. */
let pauses: number[] = [];
beforeEach(() => {
  pauses = [];
  globalThis.setTimeout = ((run: () => void, ms = 0) => {
    pauses.push(ms);
    return originalSetTimeout(run, 0);
  }) as unknown as typeof setTimeout;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalSetTimeout;
});

const frame = (event: AgentStreamEvent) => {
  const { type, seq, ...data } = event;
  return `${seq === undefined ? "" : `id: ${seq}\n`}event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
};

/** Answers successive requests with `replies`, and records what was asked. */
function serve(...replies: (Response | Error | (() => Response))[]) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const reply = replies.shift();
    if (!reply) throw new Error("unexpected request");
    if (reply instanceof Error) throw reply;
    return typeof reply === "function" ? reply() : reply;
  }) as unknown as typeof fetch;
  return calls;
}
const stream = (...events: AgentStreamEvent[]) =>
  new Response(sseStream(events.map(frame)), {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });

const proposal: AgentProposal = {
  id: "p1",
  turn_id: 7,
  tool: "save_view",
  effect: "mutate",
  title: "保存视图",
  preview: [{ label: "标题", value: "在职人数" }],
  input: { run_id: "run_1" },
  status: "pending",
  created_at: "2026-12-22T00:00:00Z",
};
const turn = (status: AgentTurnView["status"]): AgentTurnView => ({
  id: 7,
  role: "assistant",
  content: "在职 42 人",
  created_at: "2026-12-22T00:00:00Z",
  cards: [{ run_id: "run_1", unavailable: false, stale_publication: true, payload: validPayload }],
  status,
  trace: [
    { kind: "reasoning", text: "先看目录" },
    {
      kind: "tool",
      call_id: "c1",
      tool: "query",
      title: "查询",
      status: "succeeded",
      duration_ms: 120,
      evidence_id: "E1",
    },
  ],
  brief: [
    {
      kind: "prose",
      markdown: "在职 42 人",
      citations: [{ evidence_id: "E1", offset: 7 }],
      numbers: [
        {
          start: 3,
          end: 5,
          status: "verified",
          evidence_id: "E1",
          cell: { row_index: 0, col_key: "hc" },
        },
        { start: 0, end: 1, status: "unverified" },
      ],
    },
    { kind: "exhibit", evidence_id: "E1" },
    { kind: "proposal", proposal_id: "p1" },
  ],
  evidence: [
    {
      evidence_id: "E1",
      run_id: "run_1",
      title: "在职人数",
      trust_badge: "certified",
      row_count: 1,
      presented: true,
    },
    {
      evidence_id: "E2",
      run_id: "attr_1",
      base_run_id: "run_1",
      title: "在职人数 · 归因拆解",
      trust_badge: "certified",
      row_count: 2,
      presented: false,
    },
  ],
  proposals: [proposal],
  followups: [
    { run_id: "run_1", label: "看同比", prompt: "看同比", kind: "compare_to", compare_to: "yoy" },
    {
      run_id: "run_1",
      label: "按职级",
      prompt: "按职级",
      kind: "group_by",
      group_by: ["job_level"],
    },
    { run_id: "run_1", label: "对比官方", prompt: "对比官方", kind: "baseline" },
    { run_id: "run_1", label: "归因拆解", prompt: "由什么构成", kind: "explain" },
  ],
});
const attribution = attributionOf("attr_1", "run_1");
const done: AgentStreamEvent = { type: "done", session_id: "s1", run_ids: ["run_1"] };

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

  test("解析每一种轮次事件及其序号", () => {
    const all: AgentStreamEvent[] = [
      { type: "turn_state", turn_id: 7, status: "running", seq: 1 },
      { type: "reasoning_delta", delta: "想", seq: 2 },
      { type: "text_delta", delta: "先查", seq: 3 },
      { type: "step_classified", kind: "trace", seq: 4 },
      {
        type: "tool_status",
        call_id: "c1",
        tool: "query",
        title: "查询",
        status: "failed",
        duration_ms: 0,
        seq: 5,
      },
      { type: "evidence", evidence_id: "E1", run_id: "run_1", seq: 6 },
      { type: "card", run_id: "run_1", payload: validPayload, seq: 7 },
      { type: "proposal", proposal, seq: 8 },
      { type: "step_classified", kind: "brief", blocks: turn("running").brief!, seq: 9 },
      { type: "exhibit", evidence_id: "E1", card: turn("running").cards[0]!, seq: 10 },
      {
        type: "exhibit",
        evidence_id: "E2",
        card: { run_id: "run_2", unavailable: true, reason: "无权查看" },
        seq: 11,
      },
      {
        type: "clarification",
        question: "哪个口径？",
        options: [
          { label: "月末", prompt: "按月末" },
          { label: "平均", prompt: "按平均" },
        ],
        seq: 12,
      },
      { type: "card", run_id: "attr_1", payload: attribution, seq: 13 },
      {
        type: "exhibit",
        evidence_id: "E3",
        card: { run_id: "attr_1", unavailable: false, payload: attribution },
        seq: 14,
      },
      { type: "error", code: "AGENT_ERROR", message: "失败", seq: 15 },
      { type: "session", session_id: "s1", title: "提问" },
      { type: "snapshot", turn: turn("completed") },
      done,
    ];
    expect(parseSseFrames(all.map(frame).join(""))).toEqual({ events: all, rest: "" });
  });

  test("严格丢弃未知事件、损坏 JSON、字段缺失、类型失配与非法卡片载荷", () => {
    const { events } = parseSseFrames(
      "event: ping\ndata: {}\r\n\r\n" +
        "event: card\ndata: not-json\r\n\r\n" +
        'event: session\ndata: {"title":"缺少 session_id"}\r\n\r\n' +
        'event: tool_status\ndata: {"call_id":"c1","tool":"analyze","title":"运行","status":"unknown"}\r\n\r\n' +
        'event: tool_status\ndata: {"call_id":"c1","tool":"analyze","title":"运行","status":"failed","duration_ms":-1}\r\n\r\n' +
        'event: card\ndata: {"run_id":"r1","payload":{"bad":true}}\r\n\r\n' +
        'event: text_delta\ndata: {"type":"error","delta":"mismatch"}\r\n\r\n' +
        'event: done\ndata: {"run_ids":"not-an-array"}\r\n\r\n' +
        'event: done\r\ndata: {"run_ids":["r1"]}\r\n\r\n',
    );
    expect(events).toEqual([{ type: "done", run_ids: ["r1"] }]);
  });
});

describe("startAgentTurn / cancelAgentTurn", () => {
  const receipt = { session_id: "s1", title: "提问", turn_id: 7, status: "running" as const };

  test("提交完整上下文并返回轮次回执", async () => {
    const calls = serve(Response.json(receipt), Response.json({ ...receipt, status: "cancelled" }));
    const input = {
      session_id: "s1",
      message: "提问",
      idempotency_key: "k1",
      handoff: { run_id: "run_1" },
      context: { board_id: "b1", mentions: [{ kind: "metric" as const, id: "active_headcount" }] },
    };
    expect(await startAgentTurn(input)).toEqual(receipt);
    expect(calls[0]!.url).toBe("/api/agent/turns");
    expect(calls[0]!.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual(input);

    expect((await cancelAgentTurn(7)).status).toBe("cancelled");
    expect(calls[1]!.url).toBe("/api/agent/turns/7/cancel");
    expect(calls[1]!.init?.body).toBeUndefined();
  });

  test("非 2xx 响应抛出解析后的 AppClientError，无法识别的回执同样报错", async () => {
    serve(
      Response.json(
        { error: { code: "SESSION_BUSY", message: "该会话仍在回答" } },
        { status: 409 },
      ),
      new Response("bad gateway", { status: 502 }),
      Response.json({ turn_id: "7" }),
    );
    const start = () => startAgentTurn({ message: "提问", idempotency_key: "k1" });
    await expect(start()).rejects.toMatchObject({ status: 409, code: "SESSION_BUSY" });
    await expect(start()).rejects.toMatchObject({ status: 502, code: "INTERNAL_ERROR" });
    await expect(start()).rejects.toBeInstanceOf(AppClientError);
  });
});

describe("followAgentTurn", () => {
  const follow = async (options: { afterSeq?: number; signal?: AbortSignal } = {}) => {
    const received: AgentStreamEvent[] = [];
    await followAgentTurn(7, { ...options, onEvent: (event) => received.push(event) });
    return received;
  };

  test("读到 done 即结束，不再重连", async () => {
    const calls = serve(
      stream(
        { type: "text_delta", delta: "结果", seq: 4 },
        { type: "snapshot", turn: turn("completed") },
        done,
      ),
    );
    expect((await follow({ afterSeq: 3 })).map((e) => e.type)).toEqual([
      "text_delta",
      "snapshot",
      "done",
    ]);
    expect(calls.map((c) => c.url)).toEqual(["/api/agent/turns/7/stream?after_seq=3"]);
    expect(pauses).toEqual([]);
  });

  test("连接中断或网络错误后从最后收到的序号续读，不重复也不遗漏", async () => {
    const calls = serve(
      stream(
        { type: "text_delta", delta: "半", seq: 1 },
        { type: "text_delta", delta: "截", seq: 2 },
      ),
      new TypeError("network"),
      new Response("bad gateway", { status: 502 }),
      stream({ type: "text_delta", delta: "内容", seq: 3 }, done),
    );
    const received = await follow();
    expect(received.flatMap((e) => (e.type === "text_delta" ? [e.delta] : [])).join("")).toBe(
      "半截内容",
    );
    expect(calls.map((c) => c.url.split("=")[1])).toEqual(["0", "2", "2", "2"]);
    expect(pauses).toEqual([400, 1000, 2000]);
  });

  test("其他进程运行的轮次以快照轮询，直到结束", async () => {
    const running = () => stream({ type: "snapshot", turn: turn("running") });
    serve(
      ...Array.from({ length: 6 }, () => running),
      stream({ type: "snapshot", turn: turn("completed") }, done),
    );
    const received = await follow();
    expect(received).toHaveLength(8);
    expect(pauses).toEqual(Array(6).fill(1500));
  });

  test("一直无法恢复时报错，而权限或不存在的错误立即抛出", async () => {
    const calls = serve(...Array.from({ length: 5 }, () => () => new Response(sseStream([]))));
    await expect(follow()).rejects.toMatchObject({
      status: 502,
      message: "与 AI 助手的连接已中断，请刷新后查看结果",
    });
    expect(calls).toHaveLength(5);

    const refused = serve(
      Response.json({ error: { code: "NOT_FOUND", message: "对话轮次不存在" } }, { status: 404 }),
    );
    await expect(follow()).rejects.toMatchObject({ status: 404 });
    expect(refused).toHaveLength(1);
  });

  test("主动离开后不再转发事件，也不重连或报错", async () => {
    const controller = new AbortController();
    const calls = serve(() => {
      controller.abort();
      return stream({ type: "text_delta", delta: "迟到", seq: 1 });
    });
    expect(await follow({ signal: controller.signal })).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});
