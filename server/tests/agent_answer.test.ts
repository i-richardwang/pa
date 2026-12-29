import { strict as assert } from "node:assert";
import { test } from "bun:test";
import { KernelError } from "@pa/kernel";
import {
  AgentRequestError,
  type KernelAgentService,
  type ProviderEvent,
  type ProviderMessage,
  type ProviderRequest,
} from "../src/agent/index.ts";
import { contextLimits, fold, HOST_CATALOG, weigh } from "../src/agent/context.ts";
import { kernelErrors } from "../src/kernel/errors.ts";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { KernelStore } from "../src/kernel/store.ts";
import { createKernelToolSurface } from "../src/kernel/tools.ts";
import type { Principal } from "../src/platform/principal.ts";
import type { AgentTurnView } from "../src/protocol/index.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import {
  agentFor,
  call,
  collect,
  conversationOf,
  lastToolResult,
  runIdFrom,
  ofType,
  REVOKE_RUN,
  say,
  scripted,
  type Step,
} from "./agent_fixture.ts";
import { HEADCOUNT_UNIT, PRINCIPALS, VINTAGE_2, withKernel } from "./kernel_fixture.ts";

const { analystA, viewerB } = PRINCIPALS;
const QUERY = { metrics: ["headcount_by_org"], clock: "2026-10" };
const ORG_B: Principal = { ...analystA, orgScope: { kind: "scoped", organizations: ["Org B"] } };
const DEFINITION = {
  title: "在职人数（自定义）",
  steps: [HEADCOUNT_UNIT.steps[0], HEADCOUNT_UNIT.steps[1]],
};

const QUESTION = {
  question: "按哪个口径统计离职率？",
  options: [
    { label: "主动离职", prompt: "按主动离职口径统计离职率" },
    { label: "全部离职", prompt: "按全部离职口径统计离职率" },
  ],
};

const refusal = (code: string, status: number) => (error: unknown) => {
  assert.ok(error instanceof AgentRequestError, String(error));
  assert.deepEqual([error.code, error.status], [code, status], error.message);
  return true;
};
/** Asks and waits for the answer, as its session then shows it. */
async function ask(
  agent: KernelAgentService,
  p: Principal,
  message: string,
  session_id?: string,
): Promise<AgentTurnView & { session_id: string }> {
  const receipt = await agent.start(p, { message, ...(session_id && { session_id }) });
  const [snapshot] = ofType(await collect(agent.follow(p, receipt.turn_id)), "snapshot");
  return { ...snapshot!.turn, session_id: receipt.session_id };
}
async function lastTurn(agent: KernelAgentService, p: Principal, session_id: string) {
  return (await agent.getSession(p, session_id))!.turns.at(-1)!;
}
/** What of an answer is on screen, in reading order. */
const shape = ({ cards, content, proposals, clarification }: AgentTurnView) => [
  ...cards!.map(() => "card"),
  ...(content ? ["prose"] : []),
  ...proposals!.map(() => "proposal"),
  ...(clarification ? ["clarification"] : []),
];
const runsOf = ({ cards }: AgentTurnView) => cards!.map((c) => c.run_id);
const json = (request: ProviderRequest) =>
  JSON.parse(lastToolResult(request)) as Record<string, unknown>;
const count = (db: SqliteDatabase, table: string) =>
  db.prepare(`SELECT * FROM ${table}`).all().length;
const at = (clock: string, more: object = {}) => call("query", { ...QUERY, clock, ...more });

// ---------------------------------------------------------------------------------------------
// Cards

test("同一次统计可在下一轮展示名单，实时事件和历史只携带单元格定位", () =>
  withKernel(async ({ service, db }) => {
    const p = PRINCIPALS.detailD11;
    const { provider, requests } = scripted([
      () => [at("2026-10")],
      () => [say("十月人数。")],
      () => [at("2026-10", { present: { records: true } })],
      () => [say("请查看名单。")],
    ]);
    const agent = agentFor(service, db, provider);
    const first = await ask(agent, p, "十月人数");
    const { session_id } = first;
    const receipt = await agent.start(p, { message: "看名单", session_id });
    const events = await collect(agent.follow(p, receipt.turn_id));
    const cell = { measure: "headcount", row: 0 };
    const [ref] = ofType(events, "card_ref");
    assert.deepEqual(ref?.records, [cell]);
    assert.equal(ref?.run_id, first.cards![0]!.run_id);
    assert.deepEqual(ofType(events, "snapshot")[0]!.turn.cards![0]!.records, [cell]);
    const session = await agent.getSession(p, session_id);
    assert.deepEqual(
      session!.turns.flatMap((t) => t.cards ?? []).map((c) => c.records),
      [undefined, [cell]],
    );
    assert.notEqual((json(requests.at(-1)!).presentation as { mode: string }).mode, "records");
    const locators = db
      .prepare(
        "SELECT record_cell_json FROM kernel_agent_turn_run WHERE record_cell_json IS NOT NULL",
      )
      .all() as { record_cell_json: string }[];
    assert.deepEqual(
      locators.map((r) => JSON.parse(r.record_cell_json)),
      [[cell]],
    );
    assert.doesNotMatch(
      JSON.stringify([
        requests,
        events,
        session,
        db.prepare("SELECT * FROM kernel_agent_turn").all(),
      ]),
      /Person [0-9]+/,
    );
    assert.deepEqual(
      db.prepare("SELECT id FROM kernel_audit_log WHERE action = 'inspect_records'").all(),
      [],
    );
  }));

test("同轮同一统计的多份名单按请求顺序去重，静默查询不影响实时事件与重开结果", () =>
  withKernel(async ({ service, db }) => {
    const p = PRINCIPALS.admin;
    const count = { op: "count_distinct", column: "employee_id" };
    const aggregate = {
      title: "人数",
      source: "staff",
      time: "at(clock)",
      measures: { everyone: count, high: { ...count, where: "perf_rating = 'A'" } },
    };
    const { provider } = scripted([
      () => [
        call(
          "query",
          { clock: "2026-10", metrics: [{ aggregate }], present: { records: ["everyone"] } },
          "first",
        ),
      ],
      (r) => [
        call(
          "query",
          { from: runIdFrom(r), present: { records: ["high", "everyone", "high"] } },
          "next",
        ),
      ],
      (r) => [call("query", { from: runIdFrom(r), present: false }, "hidden")],
      () => [say("两份名单。")],
    ]);
    const agent = agentFor(service, db, provider);
    const receipt = await agent.start(p, { message: "在职和高绩效名单" });
    const events = await collect(agent.follow(p, receipt.turn_id));
    const cells = ["everyone", "high"].map((measure) => ({ measure, row: 0 }));
    assert.deepEqual(
      ofType(events, "card_ref").map((c) => c.records),
      [cells.slice(0, 1), cells],
    );
    const cards = ofType(events, "snapshot")[0]!.turn.cards!;
    assert.deepEqual(
      cards.map((c) => c.records),
      [cells],
    );
    assert.deepEqual((await lastTurn(agent, p, receipt.session_id)).cards, cards);
    db.prepare(
      "UPDATE kernel_agent_turn_run SET record_cell_json=? WHERE turn_id=? AND presented",
    ).run(JSON.stringify(cells[0]), receipt.turn_id);
    assert.deepEqual(
      (await lastTurn(agent, p, receipt.session_id)).cards![0]!.records,
      cells.slice(0, 1),
    );
  }));

test("读取含追问操作字段的对话时，按已授权卡片生成当前建议", () =>
  withKernel(async ({ service, db }) => {
    const agent = agentFor(
      service,
      db,
      scripted([() => [at("2026-09")], () => [say("九月。")]]).provider,
    );
    const turn = await ask(agent, analystA, "九月");
    const followups = [
      {
        kind: "compare_to",
        run_id: "run_old",
        compare_to: "yoy",
        label: "旧追问",
        prompt: "旧问题",
      },
    ];
    db.prepare("UPDATE kernel_agent_turn SET messages_json = ? WHERE id = ?").run(
      JSON.stringify([{ role: "assistant", content: turn.content, followups }]),
      turn.id,
    );
    const reopened = await lastTurn(agent, analystA, turn.session_id);
    assert.equal(reopened.content, turn.content);
    assert.ok(reopened.followups?.length);
    assert.deepEqual(reopened.followups, turn.followups);
  }));

test("an answer shows the cards its calls presented and no other", () =>
  withKernel(async ({ service, db }) => {
    const { provider, requests } = scripted([
      () => [at("2026-09"), at("2026-08", { present: false })],
      () => [say("九月。")],
      () => [at("2026-10", { present: false }), at("2026-11", { present: false })],
      () => [say("人数平稳。")],
      () => [at("2026-09")],
      () => [call("ask_user", QUESTION)],
      () => [at("2026-10", { present: false })],
      () => [call("ask_user", QUESTION)],
      () => [say("好")],
    ]);
    const agent = agentFor(service, db, provider);
    const first = await ask(agent, analystA, "九月");
    const { session_id } = first;
    const produced = () =>
      requests.at(-1)!.messages.flatMap((m) => {
        const { run_id } = m.role === "tool" ? JSON.parse(m.content) : {};
        return run_id ? [run_id as string] : [];
      });
    assert.deepEqual(runsOf(first), produced().slice(0, 1));
    assert.deepEqual(first.cards![0], {
      run_id: first.cards![0]!.run_id,
      title: "在职人数（按组织）",
      trust_badge: "certified",
      row_count: 1,
    });
    assert.ok(first.followups!.every((f) => f.run_id === runsOf(first)[0]));
    const second = await ask(agent, analystA, "趋势", session_id);
    assert.deepEqual([shape(second), second.followups], [["prose"], undefined]);
    const silent = produced().slice(-2);
    assert.deepEqual(
      db
        .prepare(
          "SELECT run_id, presented FROM kernel_agent_turn_run WHERE turn_id = ? ORDER BY rowid",
        )
        .all(second.id)
        .map((row) => Object.values(row as object)),
      silent.map((run_id) => [run_id, 0]),
      "what it only checked is kept with it",
    );
    const third = await ask(agent, analystA, "离职率", session_id);
    assert.deepEqual(shape(third), ["card", "clarification"]);
    const fourth = await ask(agent, analystA, "再说", session_id);
    assert.deepEqual(shape(fourth), ["clarification"]);
    assert.deepEqual(shape(await ask(agent, analystA, "好", session_id)), ["prose"]);
    db.prepare(REVOKE_RUN).run(silent[1]!);
    assert.equal((await agent.getSession(analystA, session_id))?.locked, true);
  }));

// ---------------------------------------------------------------------------------------------
// The conversation the model reads back

test("each turn repeats the conversation before it, byte for byte, calls and results included", () =>
  withKernel(async ({ service, db }) => {
    const { provider, requests } = scripted([
      () => [say("先查。"), at("2026-09"), call("query", "{not json", "c2")],
      () => [say("九月。")],
      () => [call("ask_user", QUESTION)],
      () => [say("好")],
    ]);
    const agent = agentFor(service, db, provider);
    const { session_id } = await ask(agent, analystA, "九月");
    await ask(agent, analystA, "离职率", session_id);
    await ask(agent, analystA, QUESTION.options[0]!.prompt, session_id);
    for (const [i, next] of requests.slice(1).entries()) {
      const { messages } = requests[i]!;
      assert.equal(
        JSON.stringify(next.messages.slice(0, messages.length)),
        JSON.stringify(messages),
      );
    }
    assert.deepEqual(
      conversationOf(requests.at(-1)!).map((m) =>
        "tool_calls" in m ? m.tool_calls!.map((c) => c.name).join() : m.role,
      ),
      ["user", "query,query", "tool", "tool", "assistant", "user", "ask_user", "tool", "user"],
    );
  }));

test("a turn stopped between its calls is read back whole and as unfinished", () =>
  withKernel(async ({ service, db }) => {
    const surface = createKernelToolSurface({ kernel: service });
    let stop = () => {};
    const { provider, requests } = scripted([
      () => [at("2026-09", {}), at("2026-10"), call("catalog", {})],
      () => [say("好")],
      () => [say("好")],
    ]);
    const agent = agentFor(service, db, provider, {
      surface: {
        ...surface,
        modelToolsFor: (p) =>
          surface.modelToolsFor(p).map((tool) => ({
            ...tool,
            async execute(...args) {
              const outcome = await tool.execute(...args);
              if (tool.name === "query") stop();
              return outcome;
            },
          })),
      },
    });
    const { turn_id, session_id } = await agent.start(analystA, { message: "九月" });
    stop = () => void agent.cancel(analystA, turn_id);
    await collect(agent.follow(analystA, turn_id));
    stop = () => {};
    await ask(agent, analystA, "继续", session_id);
    await ask(agent, analystA, "再继续", session_id);
    const [, , first, second, third, unfinished] = conversationOf(requests.at(-1)!);
    assert.match(first!.content, /run_id/);
    assert.deepEqual([second?.content, third?.content], ["（未执行）", "（未执行）"]);
    assert.deepEqual(unfinished, { role: "assistant", content: "（该回复未完成。）" });
  }));

test("a turn that ended before its messages were kept reads back as plain text", () =>
  withKernel(async ({ service, db }) => {
    const { provider, requests } = scripted([() => [say("第一答")], () => [say("好")]]);
    const agent = agentFor(service, db, provider);
    const { session_id } = await ask(agent, analystA, "第一问");
    db.exec(
      "UPDATE kernel_agent_turn SET messages_json = NULL, context_tokens = NULL, publication_version = NULL",
    );
    await ask(agent, analystA, "第二问", session_id);
    const [question, answer, next] = requests.at(-1)!.messages.slice(1);
    assert.deepEqual(
      [question, answer],
      [
        { role: "user", content: "第一问" },
        { role: "assistant", content: "第一答" },
      ],
    );
    assert.equal(next!.content, "第二问", "what data it was answered on is not known");
  }));

/** Whole and folded results of a request, oldest first. */
const resultsOf = (request: ProviderRequest) =>
  conversationOf(request).flatMap((m) =>
    m.role !== "tool"
      ? []
      : m.content.startsWith("（较早查询结果已折叠，run_id=")
        ? ["折叠"]
        : ["完整"],
  );

test("a long conversation folds its oldest results, inside a turn and across turns, and holds still in between", () =>
  withKernel(async ({ service, db }) => {
    const used =
      (inputTokens: number, ...events: ProviderEvent[]): Step =>
      () => [...events, { type: "usage", inputTokens }];
    const { provider, requests } = scripted([
      used(1_000, at("2026-08")),
      used(2_000, at("2026-09")),
      // The endpoint finds the conversation far longer than the host's own estimate.
      used(90_000, at("2026-10")),
      used(3_000, say("三个月。")),
      used(3_100, say("好")),
      used(90_000, say("好")),
      used(3_000, say("好")),
      used(3_000, say("好")),
    ]);
    const agent = agentFor(service, db, provider, {
      limits: { high: 50_000, low: 10_000, max: 100_000 },
    });
    const { session_id } = await ask(agent, analystA, "三个月");
    assert.deepEqual(resultsOf(requests[2]!), ["完整", "完整"]);
    assert.deepEqual(resultsOf(requests[3]!), ["折叠", "折叠", "完整"], "the last is not read yet");
    for (const message of ["一", "二", "三", "四"]) await ask(agent, analystA, message, session_id);
    assert.deepEqual(requests.slice(4).map(resultsOf), [
      ["折叠", "折叠", "完整"],
      ["折叠", "折叠", "完整"],
      ["折叠", "折叠", "折叠"],
      ["折叠", "折叠", "折叠"],
    ]);
    const prefix = requests[6]!.messages;
    assert.equal(
      JSON.stringify(requests[7]!.messages.slice(0, prefix.length)),
      JSON.stringify(prefix),
    );
    for (const { messages } of requests) {
      const calls = messages.flatMap((m) =>
        "tool_calls" in m ? m.tool_calls!.map((c) => c.id) : [],
      );
      const answered = messages.flatMap((m) => (m.role === "tool" ? [m.tool_call_id] : []));
      assert.deepEqual(answered, calls);
    }
  }));

test("folding stops once the conversation is short enough", () => {
  const result = (id: string, n: number): ProviderMessage[] => [
    { role: "assistant", content: "", tool_calls: [{ id, name: "query", arguments: "{}" }] },
    {
      role: "tool",
      tool_call_id: id,
      content: JSON.stringify({ run_id: id, text: "数".repeat(n) }),
    },
  ];
  const turns = [
    { turnId: 1, messages: [...result("a", 1000), ...result("b", 1000)] },
    { turnId: 2, messages: [...result("c", 1000), ...result("d", 1000)] },
  ];
  const at = weigh(turns.flatMap((t) => t.messages));
  assert.deepEqual(fold(turns, at, { high: at, low: 0 }), { tokens: at, changed: new Set() });
  const { tokens, changed } = fold(turns, at, { high: at - 1, low: at - 1500 });
  assert.deepEqual([...changed], [turns[0]], "the oldest go first");
  assert.equal(tokens, weigh(turns.flatMap((t) => t.messages)));
  assert.match(turns[0]!.messages[1]!.content, /^（较早查询结果已折叠，run_id=a；/);
  fold(turns, tokens, { high: 0, low: 0 });
  assert.match(turns[1]!.messages[3]!.content, /数数/, "what the model has not read stays");
});

test("the limits leave room for the reply in a window of any size", () => {
  assert.deepEqual(contextLimits(128_000), { max: 112_000, high: 80_640, low: 40_320 });
  assert.deepEqual(contextLimits(32_000), { max: 27_200, high: 19_584, low: 9_792 });
  assert.equal(contextLimits(200_000).max, 184_000);
});

test("any long result that was read folds, the directory that heads the session never does", () => {
  const long = "数".repeat(1000);
  const run = (tool: string, content: string, id = `c_${tool}`): ProviderMessage[] => [
    { role: "assistant", content: "", tool_calls: [{ id, name: tool, arguments: "{}" }] },
    { role: "tool", tool_call_id: id, content },
  ];
  const madeUp = "x".repeat(2000);
  const messages = [
    ...run("catalog", long, HOST_CATALOG),
    ...run("catalog", long),
    ...run("lookup", long),
    ...run("query", JSON.stringify({ code: "KERNEL_DIAGNOSTICS", message: long })),
    ...run("query", JSON.stringify({ run_id: "run_1", title: "在职人数（按组织）", text: long })),
    ...run(
      "query",
      JSON.stringify({ run_id: "run_2", title: `${"甲".repeat(42)}`, text: long }),
      "c_query_2",
    ),
    ...run("query", JSON.stringify({ run_id: "run_3", title: "   ", text: long }), "c_query_3"),
    ...run("explain", JSON.stringify({ run_id: "attr_1", text: long })),
    ...run("board", '{"ok":true}'),
    ...run(madeUp, long),
    { role: "tool" as const, tool_call_id: "stray", content: long },
    { role: "assistant" as const, content: "好" },
  ];
  const turns = [
    { turnId: 1, messages },
    { turnId: 2, messages: [] },
  ];
  const { tokens } = fold(turns, weigh(messages), { high: 0, low: 0 });
  assert.equal(tokens, weigh(messages));
  const again = (tool: string) => `（较早 ${tool} 结果已折叠；如需内容请重新调用）`;
  assert.deepEqual(
    messages.flatMap((m) => (m.role === "tool" ? [m.content] : [])),
    [
      long,
      again("catalog"),
      again("lookup"),
      again("query"),
      "（较早查询结果已折叠，run_id=run_1，标题「在职人数（按组织）」；如需明细数值请重新查询或引用该 run_id）",
      `（较早查询结果已折叠，run_id=run_2，标题「${"甲".repeat(40)}…」；如需明细数值请重新查询或引用该 run_id）`,
      "（较早查询结果已折叠，run_id=run_3；如需明细数值请重新查询或引用该 run_id）",
      "（较早查询结果已折叠，run_id=attr_1；如需明细数值请重新查询或引用该 run_id）",
      '{"ok":true}',
      long,
      again("工具"),
    ],
  );
  assert.equal(fold(turns, tokens, { high: 0, low: 0 }).changed.size, 0, "once is enough");
});

test("a conversation folding cannot shorten enough ends before the model is asked", () =>
  withKernel(async ({ service, db }) => {
    const { provider, requests } = scripted([
      () => [at("2026-10"), { type: "usage", inputTokens: 90_000 }],
      () => [say("好")],
    ]);
    const agent = agentFor(service, db, provider, {
      limits: { high: 50_000, low: 10_000, max: 80_000 },
    });
    const cut = await ask(agent, analystA, "十月");
    const overflow = { code: "CONTEXT_OVERFLOW", message: "当前对话过长，请开启新对话" };
    assert.deepEqual([cut.status, cut.error, shape(cut)], ["failed", overflow, ["card"]]);
    const next = await ask(agent, analystA, "继续", cut.session_id);
    assert.deepEqual([next.status, next.error], ["failed", overflow]);
    assert.equal(requests.length, 1);
    assert.equal((await ask(agent, analystA, "换个对话")).status, "completed");
  }));

test("data published while a turn runs is told to the next one", () =>
  withKernel(async ({ service, db, publish }) => {
    const { provider, requests } = scripted([
      async function* () {
        await publish(VINTAGE_2);
        yield say("好");
      },
      () => [say("好")],
    ]);
    const agent = agentFor(service, db, provider);
    const { session_id } = await ask(agent, analystA, "一");
    await ask(agent, analystA, "二", session_id);
    assert.match(
      requests.at(-1)!.messages.at(-1)!.content,
      /^二\n\n数据已更新到 .*重新调用 catalog/,
    );
  }));

test("a publication after the directory was read is told once, whatever the user writes", () =>
  withKernel(async ({ service, db, publish }) => {
    const { provider, requests } = scripted(Array.from({ length: 4 }, () => () => [say("好")]));
    const agent = agentFor(service, db, provider);
    const { session_id } = await ask(agent, analystA, "一");
    await ask(agent, analystA, `${VINTAGE_2} 什么时候发布？`, session_id);
    await publish(VINTAGE_2);
    await ask(agent, analystA, "三", session_id);
    await ask(agent, analystA, "四", session_id);
    assert.deepEqual(
      conversationOf(requests.at(-1)!)
        .filter((m) => m.role === "user")
        .map((m) => m.content.includes(`数据已更新到 ${VINTAGE_2}`)),
      [false, false, true, false],
    );
  }));

// ---------------------------------------------------------------------------------------------
// The session gate

test("one card out of reach locks the whole session, for its reader and for the model", () =>
  withKernel(async ({ service, db }) => {
    const { provider, requests } = scripted([
      () => [say("核对中"), at("2026-10", { present: false })],
      () => [at("2026-11")],
      () => [call("define_metric", DEFINITION)],
      () => [say("机密结论")],
      () => [say("好")],
    ]);
    const agent = agentFor(service, db, provider);
    const first = await ask(agent, analystA, "分析并保存");
    const { session_id } = first;
    const [proposal] = first.proposals!;
    assert.equal(proposal?.status, "pending");
    await ask(agent, analystA, "继续", session_id);

    const hidden = db.prepare("SELECT run_id FROM kernel_agent_turn_run WHERE presented = 0").get();
    const { run_id } = hidden as { run_id: string };
    assert.notEqual(run_id, runsOf(first)[0]);
    db.prepare(REVOKE_RUN).run(run_id);
    const { turns, locked, locked_reason } = (await agent.getSession(analystA, session_id))!;
    assert.deepEqual([turns, locked], [[], true]);
    assert.equal(locked_reason, "权限或治理策略已变更，该历史对话已锁定，请开启新对话");
    assert.deepEqual(
      (await collect(agent.follow(analystA, first.id))).map((e) => e.type),
      ["done"],
    );
    const forbidden = refusal("FORBIDDEN", 403);
    await assert.rejects(ask(agent, analystA, "还有什么", session_id), forbidden);
    await assert.rejects(agent.executeProposal(analystA, proposal!.id), forbidden);
    await assert.rejects(agent.dismissProposal(analystA, proposal!.id), forbidden);
    assert.equal(requests.length, 5);
    assert.equal(await agent.deleteSession(analystA, session_id), true);
  }));

test("only a refused card locks a session; a fault in opening one is reported as such", () =>
  withKernel(async ({ service, db }) => {
    let failure: unknown;
    const agent = agentFor(
      service,
      db,
      scripted([() => [at("2026-10")], () => [say("好")]]).provider,
      {
        agentContext: async (p) => {
          const live = await service.cards.agentContext(p);
          return {
            ...live,
            resolveCard: (id) => (failure ? Promise.reject(failure) : live.resolveCard(id)),
          };
        },
      },
    );
    const { session_id } = await ask(agent, analystA, "十月");
    for (failure of [
      kernelErrors.forbidden("权限已变更"),
      kernelErrors.notFound("已过期"),
      kernelErrors.conflict("已清理"),
      new KernelError([]),
    ])
      assert.equal((await agent.getSession(analystA, session_id))?.locked, true, String(failure));
    for (failure of [new Error("database disk image is malformed"), kernelErrors.busy()]) {
      const same = (error: unknown) => error === failure;
      await assert.rejects(agent.getSession(analystA, session_id), same);
      await assert.rejects(agent.start(analystA, { message: "继续", session_id }), same);
    }
    failure = undefined;
    assert.equal((await agent.getSession(analystA, session_id))?.locked, undefined);
  }));

test("explicit card references fail closed on refusal and propagate operational faults", () =>
  withKernel(async ({ service, db }) => {
    let failure: unknown;
    const { provider, requests } = scripted(Array.from({ length: 4 }, () => () => [say("好")]));
    const agent = agentFor(service, db, provider, {
      agentContext: async (p) => ({
        ...(await service.cards.agentContext(p)),
        resolveCard: () => Promise.reject(failure),
      }),
    });
    const viewing = { message: "这张卡片说明什么", context: { run_id: "run_viewed" } };
    const handed = { message: "继续分析", handoff: { run_id: "run_handed" } };
    for (failure of [
      kernelErrors.forbidden("权限已变更"),
      kernelErrors.notFound("已过期"),
      kernelErrors.conflict("已清理"),
      new KernelError([]),
    ]) {
      await assert.rejects(agent.start(analystA, viewing), refusal("HANDOFF_UNAVAILABLE", 409));
      await assert.rejects(agent.start(analystA, handed), refusal("HANDOFF_UNAVAILABLE", 409));
    }
    assert.equal(requests.length, 0);
    for (failure of [
      new Error("database disk image is malformed"),
      Object.assign(new Error("EIO: i/o error"), { code: "EIO" }),
      kernelErrors.busy(),
    ])
      for (const question of [viewing, handed])
        await assert.rejects(agent.start(analystA, question), (error) => error === failure);
    assert.equal(requests.length, 0);
  }));

test("a reply without text or cut short fails instead of passing for an answer", () =>
  withKernel(async ({ service, db }) => {
    const agent = agentFor(
      service,
      db,
      scripted([
        () => [at("2026-10")],
        () => [say("  ")],
        () => [say("半截"), { type: "truncated" }],
        ({ messages }) => {
          assert.match(JSON.stringify(messages), /半截\\n\\n（该回复未完成。）/);
          return [say("完整")];
        },
      ]).provider,
    );
    const empty = await ask(agent, analystA, "在职人数");
    assert.deepEqual(
      [empty.status, empty.error?.code, shape(empty)],
      ["failed", "EMPTY_REPLY", ["card"]],
    );
    const cut = await ask(agent, analystA, "展开", empty.session_id);
    assert.deepEqual(
      [cut.status, cut.error?.code, cut.content],
      ["failed", "REPLY_TRUNCATED", "半截"],
    );
    const whole = await ask(agent, analystA, "继续", empty.session_id);
    assert.deepEqual([whole.status, whole.followups], ["completed", undefined]);
  }));

// ---------------------------------------------------------------------------------------------
// Proposals

test("a write becomes a proposal its user carries out once, on their own record", () =>
  withKernel(async ({ service, db }) => {
    const { provider, requests } = scripted([
      () => [call("define_metric", DEFINITION)],
      (request) => {
        const { proposal_id, message, ...reply } = json(request);
        assert.deepEqual(reply, {
          ok: true,
          proposal_created: true,
          status: "pending_user_confirmation",
        });
        assert.match(String(message), /尚未执行/);
        assert.ok(proposal_id);
        return [say("已提交，等待确认。")];
      },
      () => [say("好")],
    ]);
    const agent = agentFor(service, db, provider);
    const before = count(db, "kernel_unit");
    const turn = await ask(agent, analystA, "存成我的指标");
    assert.deepEqual([turn.status, shape(turn)], ["completed", ["prose", "proposal"]]);
    assert.equal(count(db, "kernel_unit"), before, "nothing is written before it is confirmed");
    const [proposal] = turn.proposals!;
    assert.deepEqual(
      [proposal!.tool, proposal!.effect, proposal!.status, "input" in proposal!],
      ["define_metric", "mutate", "pending", false],
    );
    assert.match(proposal!.title, /在职人数（自定义）/);
    assert.ok(proposal!.change?.kind === "metric.define");
    assert.equal(proposal!.change.digest, proposal!.digest);

    const { id } = proposal!;
    await assert.rejects(agent.executeProposal(viewerB, id), refusal("NOT_FOUND", 404));
    const outcomes = await Promise.allSettled([
      agent.executeProposal(analystA, id),
      agent.executeProposal(analystA, id),
    ]);
    const done = outcomes.flatMap((o) => (o.status === "fulfilled" ? [o.value] : []));
    const refused = outcomes.flatMap((o) => (o.status === "rejected" ? [o.reason] : []));
    assert.deepEqual([done.length, refused.length], [1, 1]);
    refusal("CONFLICT", 409)(refused[0]);
    assert.equal(done[0]!.status, "executed");
    assert.deepEqual(Object.keys(done[0]!.result!).sort(), ["metric_id", "version"]);
    assert.equal(count(db, "kernel_unit"), before + 1);
    await assert.rejects(agent.dismissProposal(analystA, id), refusal("CONFLICT", 409));

    const written = db
      .prepare("SELECT user_id, channel, outcome FROM kernel_audit_log WHERE proposal_id = ?")
      .all(id)
      .map((row) => Object.values(row as Record<string, unknown>));
    assert.deepEqual(written, [[analystA.userId, "web", "ok"]]);

    await ask(agent, analystA, "保存好了吗", turn.session_id);
    const told = requests.at(-1)!.messages.at(-1)!.content;
    assert.match(told, new RegExp(`已执行：.*metric_id=${done[0]!.result!.metric_id}`));
  }));

test("a write that would be refused is corrected by the model, not proposed", () =>
  withKernel(async ({ service, db }) => {
    const invalid = [
      { title: "缺少步骤" },
      {
        ...DEFINITION,
        steps: [
          { id: "base", op: "scan", source: "staff", time: "at(clock)" },
          {
            id: "agg",
            op: "aggregate",
            from: "base",
            by: ["missing_col"],
            measures: { n: { op: "count" } },
          },
        ],
      },
      "{not json",
    ];
    const { provider } = scripted([
      () => [call("define_metric", invalid[0], "c0")],
      ...[1, 2].map(
        (i): Step =>
          (request) => {
            assert.equal(json(request).disposition, "retry_with_fix", String(i));
            return [call("define_metric", invalid[i], `c${i}`)];
          },
      ),
      (request) => {
        assert.equal(json(request).disposition, "retry_with_fix");
        return [say("参数有误。")];
      },
    ]);
    const turn = await ask(agentFor(service, db, provider), analystA, "存成指标");
    assert.deepEqual(turn.proposals, []);
    assert.deepEqual(
      turn.trace!.map((s) => s.kind === "tool" && s.status),
      ["failed", "failed", "failed"],
    );
    assert.equal(count(db, "kernel_agent_proposal"), 0);
    assert.deepEqual(
      db
        .prepare("SELECT channel, outcome FROM kernel_audit_log WHERE action LIKE '%define_metric'")
        .all()
        .map((row) => Object.values(row as Record<string, unknown>)),
      Array(3).fill(["agent", "error"]),
    );
  }));

test("a user may revise a proposal, not what kind of change it makes", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const board = await boards.create(analystA, { title: "旧看板", tiles: [] });
    const surface = createKernelToolSurface({ kernel: service, boards });
    const { provider } = scripted([
      () => [
        call("board", { action: "create", title: "周报" }, "c1"),
        call("board", { action: "archive", board_id: board.id }, "c2"),
      ],
      () => [say("等待确认。")],
    ]);
    const agent = agentFor(service, db, provider, { surface });
    const { proposals } = await ask(agent, analystA, "建一个周报并归档旧看板");
    const [create, archive] = proposals!;
    assert.deepEqual([create!.effect, archive!.effect], ["mutate", "destructive"]);
    assert.match(JSON.stringify(archive), /旧看板/);

    const invalid = refusal("VALIDATION_ERROR", 400);
    for (const overrides of [
      { action: "archive", board_id: board.id },
      { visibility: "shared" },
      { title: "" },
      { unknown_field: 1 },
    ])
      await assert.rejects(agent.executeProposal(analystA, create!.id, { overrides }), invalid);
    // An archive names a board that already has its title: nothing about it is the user's to edit.
    assert.deepEqual(archive!.change?.editable, []);
    await assert.rejects(
      agent.executeProposal(analystA, archive!.id, { overrides: { title: "别的看板" } }),
      invalid,
    );
    const executed = await agent.executeProposal(analystA, create!.id, {
      overrides: { title: "经营周报" },
    });
    assert.equal(executed.status, "executed");
    assert.match(executed.title, /经营周报/, "the record shows what was carried out");
    const created = await boards.get(analystA, executed.result!.board_id!);
    assert.equal(created.title, "经营周报");
    await agent.executeProposal(analystA, archive!.id);
    assert.deepEqual(
      (await boards.list(analystA)).map((b) => b.title),
      ["经营周报"],
    );
  }));

test("a dismissed proposal stays dismissed, and the model is told so", () =>
  withKernel(async ({ service, db }) => {
    const { provider, requests } = scripted([
      () => [call("define_metric", DEFINITION)],
      () => [say("等待确认。")],
      () => [say("好")],
    ]);
    const agent = agentFor(service, db, provider);
    const { proposals, session_id } = await ask(agent, analystA, "存成指标");
    const { id } = proposals![0]!;
    await assert.rejects(agent.dismissProposal(viewerB, id), refusal("NOT_FOUND", 404));
    assert.equal((await agent.dismissProposal(analystA, id)).status, "dismissed");
    await assert.rejects(agent.executeProposal(analystA, id), refusal("CONFLICT", 409));
    await ask(agent, analystA, "换个分析", session_id);
    const told = requests.at(-1)!.messages.at(-1)!.content;
    assert.match(told, /待确认或已驳回的不要重复提交/);
    assert.match(told, /用户已驳回：.*在职人数（自定义）/);
  }));

test("a write that fails leaves its proposal pending with the reason; an old one expires", () =>
  withKernel(async ({ service, db }) => {
    let now = Date.now();
    const surface = createKernelToolSurface({ kernel: service });
    let failing = true;
    const agent = agentFor(
      service,
      db,
      scripted([() => [call("define_metric", DEFINITION)], () => [say("等待确认。")]]).provider,
      {
        now: () => new Date(now),
        surface: {
          ...surface,
          modelToolsFor: (p) =>
            surface.modelToolsFor(p).map((tool) => ({
              ...tool,
              ...(tool.propose && {
                async propose(...args) {
                  const planned = await tool.propose!(...args);
                  if (!planned.ok || !failing) return planned;
                  return {
                    ...planned,
                    commit: () =>
                      Promise.resolve({
                        ok: false,
                        error: {
                          code: "CONFLICT",
                          disposition: "retry_with_fix",
                          message: "目录已更新",
                          next_action: "重试",
                        },
                      } as const),
                  };
                },
              }),
            })),
        },
      },
    );
    const { proposals, session_id } = await ask(agent, analystA, "存成指标");
    const { id } = proposals![0]!;
    const failed = await agent.executeProposal(analystA, id);
    assert.deepEqual([failed.status, failed.error_message], ["pending", "目录已更新"]);
    failing = false;
    now += 8 * 24 * 60 * 60 * 1000;
    const [expired] = (await lastTurn(agent, analystA, session_id)).proposals!;
    assert.equal(expired?.status, "expired");
    await assert.rejects(agent.executeProposal(analystA, id), refusal("CONFLICT", 409));
  }));

test("a proposal runs under its user's permissions at that moment", () =>
  withKernel(async ({ service, db }) => {
    const agent = agentFor(
      service,
      db,
      scripted([() => [call("define_metric", DEFINITION)], () => [say("等待确认。")]]).provider,
    );
    const { proposals } = await ask(agent, analystA, "存成指标");
    const before = count(db, "kernel_unit");
    await assert.rejects(
      agent.executeProposal(ORG_B, proposals![0]!.id),
      refusal("FORBIDDEN", 403),
    );
    assert.equal(count(db, "kernel_unit"), before);
    assert.equal((await agent.executeProposal(analystA, proposals![0]!.id)).status, "executed");
  }));

test("the card a pending proposal saves outlives run cleanup", () =>
  withKernel(async ({ service, db }) => {
    let runId = "";
    const agent = agentFor(
      service,
      db,
      scripted([
        () => [at("2026-10")],
        (request) => {
          runId = String(json(request).run_id);
          return [call("save_view", { run_id: runId, intent: "live" })];
        },
        () => [say("等待确认。")],
      ]).provider,
    );
    const { proposals } = await ask(agent, analystA, "存成视图");
    db.prepare("UPDATE kernel_run SET expires_at = '2000-01-01T00:00:00.000Z'").run();
    new KernelStore(db).purgeExpiredRuns();
    const { result } = await agent.executeProposal(analystA, proposals![0]!.id);
    assert.ok(result?.view_id);
  }));

// ---------------------------------------------------------------------------------------------
// Questions to the user

test("a question of its own ends the turn and waits for the user", () =>
  withKernel(async ({ service, db }) => {
    const { provider, requests } = scripted([
      () => [say("口径不明。"), call("ask_user", QUESTION)],
      () => [say("好")],
    ]);
    const agent = agentFor(service, db, provider);
    const { turn_id, session_id } = await agent.start(analystA, { message: "离职率" });
    const events = await collect(agent.follow(analystA, turn_id));
    const [clarification] = ofType(events, "clarification");
    assert.deepEqual(
      [clarification?.question, clarification?.options],
      [QUESTION.question, QUESTION.options],
    );
    const { turn } = ofType(events, "snapshot")[0]!;
    assert.equal(turn.status, "completed");
    assert.deepEqual([shape(turn), turn.clarification], [["clarification"], QUESTION]);
    assert.equal(requests.length, 1);
    await ask(agent, analystA, QUESTION.options[0]!.prompt, session_id);
    assert.match(JSON.stringify(requests[1]!.messages), /按哪个口径统计离职率/);
  }));

test("a question beside other calls is put off until their results are read", () =>
  withKernel(async ({ service, db }) => {
    const { provider } = scripted([
      () => [call("ask_user", QUESTION), at("2026-10")],
      ({ messages }) => {
        const [, asked, read] = messages
          .filter((m) => m.role === "tool")
          .map((m) => JSON.parse(m.content) as Record<string, unknown>);
        assert.deepEqual(asked, {
          ok: false,
          message:
            "`ask_user` 不能与其他工具同时调用；请先完成当前工具查询并读取结果，再决定是否单独调用 `ask_user`。",
        });
        assert.ok(read!.run_id);
        return [call("ask_user", { question: "选哪个？", options: [QUESTION.options[0]] })];
      },
      (request) => {
        assert.match(String(json(request).message), /ask_user 参数无效/);
        return [say("共 6 人。")];
      },
    ]);
    const turn = await ask(agentFor(service, db, provider), analystA, "离职率");
    assert.deepEqual([turn.status, shape(turn)], ["completed", ["card", "prose"]]);
  }));

test("a question the host refused is not shown, even when the turn ends on it", () =>
  withKernel(async ({ service, db }) => {
    for (const refused of [
      [call("ask_user", "{not json")],
      [call("ask_user", { question: "选哪个？" })],
      [call("ask_user", QUESTION), at("2026-10", { present: false })],
    ]) {
      const agent = agentFor(
        service,
        db,
        scripted([() => [call("define_metric", DEFINITION)], () => refused, () => []]).provider,
      );
      const { session_id } = await ask(agent, analystA, "存成指标");
      const turn = await lastTurn(agent, analystA, session_id);
      assert.deepEqual([turn.status, shape(turn)], ["completed", ["proposal"]]);
      assert.equal(turn.clarification, undefined);
    }
  }));
