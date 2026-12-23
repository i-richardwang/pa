import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  AgentRequestError,
  type KernelAgentService,
  type ProviderRequest,
} from "../src/agent/index.ts";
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
  lastToolResult,
  ofType,
  REVOKE_RUN,
  say,
  scripted,
  type Step,
} from "./agent_fixture.ts";
import { HEADCOUNT_UNIT, PRINCIPALS, withKernel } from "./kernel_fixture.ts";

const { admin, analystA, viewerB } = PRINCIPALS;
const QUERY = { metrics: ["headcount_by_org"], clock: "2026-10" };
const ORG_B: Principal = { ...analystA, orgScope: { kind: "scoped", organizations: ["Org B"] } };
const DEFINITION = {
  title: "在职人数（自定义）",
  steps: [HEADCOUNT_UNIT.steps[0], HEADCOUNT_UNIT.steps[1]],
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
const shape = ({ brief }: AgentTurnView) =>
  brief!.map((b) => (b.kind === "exhibit" ? b.evidence_id : b.kind));
const evidenceIds = ({ evidence }: AgentTurnView) =>
  evidence!.map((e) => [e.evidence_id, e.presented]);
/** The cards the host reads back to the model, all of them beside the newest question. */
function recalled({ messages }: ProviderRequest) {
  const blocks = (content: string) => [
    ...content.matchAll(/<evidence id="(E\d+)">(.*)<\/evidence>/g),
  ];
  for (const { content } of messages.slice(1, -1)) assert.deepEqual(blocks(content), []);
  return blocks(messages.at(-1)!.content).map(([, id, body]) => ({
    id: id!,
    ...(JSON.parse(body!) as { rows: Record<string, unknown>[]; total_rows: number }),
  }));
}
const json = (request: ProviderRequest) =>
  JSON.parse(lastToolResult(request)) as Record<string, unknown>;
const count = (db: SqliteDatabase, table: string) =>
  db.prepare(`SELECT * FROM ${table}`).all().length;
const at = (clock: string, more: object = {}) => call("query", { ...QUERY, clock, ...more });

// ---------------------------------------------------------------------------------------------
// Evidence

test("evidence ids number the cards of a session once, across all its turns", () =>
  withKernel(async ({ service, db }) => {
    const steps: Step[] = [
      () => [at("2026-10")],
      (request) => {
        assert.equal(json(request).evidence_id, "E1");
        return [at("2026-11", { present: false })];
      },
      (request) => {
        assert.equal(json(request).evidence_id, "E2");
        return [say("十月 6 人[E1]，十一月见 [E2]，另见 [E7]。")];
      },
      () => [at("2026-10")],
      (request) => {
        assert.equal(json(request).evidence_id, "E1", "the same card keeps its id");
        return [at("2026-09")];
      },
      (request) => {
        assert.equal(json(request).evidence_id, "E3");
        return [say("九月如下。\n[E3]\n[E2]")];
      },
      () => [say("回看十一月。\n[E2]")],
    ];
    const agent = agentFor(service, db, scripted(steps).provider);
    const first = await ask(agent, analystA, "十月与十一月");
    assert.equal(first.content, "十月 6 人，十一月见，另见。");
    assert.deepEqual(shape(first), ["prose"]);
    assert.deepEqual(evidenceIds(first), [
      ["E1", true],
      ["E2", false],
    ]);
    const { session_id } = first;
    const second = await ask(agent, analystA, "九月呢", session_id);
    assert.deepEqual(shape(second), ["prose", "E3", "E2"]);
    assert.deepEqual(evidenceIds(second), [
      ["E1", true],
      ["E3", true],
      ["E2", true],
    ]);
    const third = await ask(agent, analystA, "再看十一月", session_id);
    assert.deepEqual(shape(third), ["prose", "E2"]);
    assert.deepEqual(evidenceIds(third), [["E2", true]], "an earlier card becomes a dependency");
    assert.deepEqual(
      third.cards.map((c) => c.run_id),
      [third.evidence![0]!.run_id],
    );
  }));

test("a brief that cites nothing shows the last card the model presented", () =>
  withKernel(async ({ service, db }) => {
    const agent = agentFor(
      service,
      db,
      scripted([
        () => [at("2026-10")],
        () => [at("2026-11")],
        () => [at("2026-09", { present: false })],
        () => [say("人数平稳。")],
        () => [at("2026-09", { present: false })],
        () => [say("人数平稳。")],
      ]).provider,
    );
    assert.deepEqual(shape(await ask(agent, analystA, "趋势")), ["prose", "E2"]);
    assert.deepEqual(shape(await ask(agent, analystA, "只核对")), ["prose"]);
  }));

test("the model reads back the exhibits of the last two answers, while its user may see them", () =>
  withKernel(async ({ service, db }) => {
    const { provider, requests } = scripted([
      () => [at("2026-09")],
      () => [say("九月。")],
      () => [at("2026-10")],
      () => [say("十月。")],
      () => [at("2026-11")],
      () => [say("十一月。")],
      () => [say("好")],
      () => [say("好")],
    ]);
    const agent = agentFor(service, db, provider);
    const { session_id } = await ask(agent, analystA, "九月");
    await ask(agent, analystA, "十月", session_id);
    const november = await ask(agent, analystA, "十一月", session_id);
    await ask(agent, analystA, "对比", session_id);
    assert.deepEqual(
      recalled(requests.at(-1)!).map(({ id, rows }) => [id, rows]),
      [
        ["E2", [{ org_name: "Org A", headcount: 6 }]],
        ["E3", [{ org_name: "Org A", headcount: 6 }]],
      ],
    );
    const oldest = requests.at(-1)!.messages.find((m) => m.role === "assistant")!;
    assert.ok(oldest.content.includes("E1="), "older answers keep their identifiers");

    db.prepare(REVOKE_RUN).run(november.evidence![0]!.run_id);
    await ask(agent, analystA, "再对比", session_id);
    assert.doesNotMatch(JSON.stringify(requests.at(-1)!.messages), /十一月|E3/);
    assert.deepEqual(
      recalled(requests.at(-1)!).map((e) => e.id),
      ["E1", "E2"],
      "the last two answers still readable",
    );
  }));

test("a card two answers show is read back once", () =>
  withKernel(async ({ service, db }) => {
    const { provider, requests } = scripted([
      () => [at("2026-10")],
      () => [say("十月。")],
      () => [say("再看十月。\n[E1]")],
      () => [say("好")],
    ]);
    const agent = agentFor(service, db, provider);
    const { session_id } = await ask(agent, analystA, "十月");
    await ask(agent, analystA, "再看", session_id);
    await ask(agent, analystA, "继续", session_id);
    assert.deepEqual(
      recalled(requests.at(-1)!).map((e) => e.id),
      ["E1"],
    );
  }));

test("each turn repeats the prompt of the one before it, byte for byte, up to its question", () =>
  withKernel(async ({ service, db }) => {
    const { provider, requests } = scripted([
      () => [at("2026-09")],
      () => [say("九月。\n[E1]")],
      () => [at("2026-10")],
      () => [say("十月。\n[E2]")],
      () => [at("2026-11")],
      () => [say("十一月。\n[E3]")],
      () => [say("好")],
      () => [say("好")],
    ]);
    const agent = agentFor(service, db, provider);
    const { session_id } = await ask(agent, analystA, "九月");
    for (const question of ["十月", "十一月", "对比", "再对比"])
      await ask(agent, analystA, question, session_id);
    const openings = requests.filter((r) => r.messages.at(-1)!.role === "user").slice(1);
    assert.deepEqual(
      openings.map((r) => r.messages.length),
      [4, 6, 8, 10],
    );
    for (const [i, next] of openings.slice(1).entries()) {
      const settled = openings[i]!.messages.slice(0, -1);
      assert.equal(JSON.stringify(next.messages.slice(0, settled.length)), JSON.stringify(settled));
    }
    assert.deepEqual(
      openings.map((r) => recalled(r).map((e) => e.id)),
      [["E1"], ["E1", "E2"], ["E2", "E3"], ["E3"]],
    );
  }));

test("a projected card carries fifteen rows at most and keeps suppressed cells marked", () =>
  withKernel(async ({ service, db }) => {
    const { provider, requests } = scripted([
      () => [
        call("query", {
          recipe: {
            title: "部门在职人数",
            steps: [HEADCOUNT_UNIT.steps[0], { ...HEADCOUNT_UNIT.steps[1], by: ["department_id"] }],
          },
          clock: "2026-11",
        }),
      ],
      () => [say("见表。")],
      () => [say("好")],
      () => [say("好")],
    ]);
    const agent = agentFor(service, db, provider);
    const { session_id, evidence } = await ask(agent, admin, "部门人数");
    await ask(agent, admin, "继续", session_id);
    const projection = () => recalled(requests.at(-1)!)[0]!;
    assert.deepEqual(
      projection().rows.find((r) => r.department_id === "D21"),
      { department_id: "D21", headcount: "<suppressed>" },
    );
    const cells = Array.from({ length: 40 }, (_, i) => ({
      department_id: { value: `D${i}` },
      headcount: { value: i },
    }));
    db.prepare(
      "UPDATE kernel_run SET payload_json = json_set(payload_json, '$.rows', json(?)) WHERE id = ?",
    ).run(JSON.stringify(cells), evidence![0]!.run_id);
    await ask(agent, admin, "再继续", session_id);
    assert.deepEqual([projection().rows.length, projection().total_rows], [15, 40]);
  }));

test("one card out of reach hides the whole answer and every answer built on it", () =>
  withKernel(async ({ service, db }) => {
    const surface = createKernelToolSurface({ kernel: service });
    const { provider, requests } = scripted([
      () => [say("核对中"), at("2026-10", { present: false })],
      () => [call("define_metric", DEFINITION)],
      () => [say("机密结论")],
      () => [say("机密推论")],
      () => [say("好")],
    ]);
    const agent = agentFor(service, db, provider, { surface });
    const first = await ask(agent, analystA, "分析并保存");
    const { session_id } = first;
    const [proposal] = first.proposals!;
    assert.equal(proposal?.status, "pending");
    await ask(agent, analystA, "继续推断", session_id);

    db.prepare(REVOKE_RUN).run(first.evidence![0]!.run_id);
    const { turns } = (await agent.getSession(analystA, session_id))!;
    for (const turn of [turns[1]!, turns[3]!]) {
      assert.equal(turn.redacted, true);
      assert.deepEqual(
        [turn.brief, turn.trace, turn.evidence, turn.proposals, turn.cards, turn.followups],
        [[], [], [], [], [], undefined],
      );
    }
    assert.doesNotMatch(JSON.stringify(turns), /机密|核对中|自定义/);
    await assert.rejects(
      agent.executeProposal(analystA, proposal!.id),
      refusal("FORBIDDEN", 403),
      "what cannot be read cannot be confirmed",
    );
    await ask(agent, analystA, "还有什么", session_id);
    assert.doesNotMatch(JSON.stringify(requests.at(-1)!.messages), /机密|核对中|自定义|继续推断/);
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
      ["failed", "EMPTY_REPLY", ["E1"]],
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
      [proposal!.tool, proposal!.effect, proposal!.status, proposal!.input],
      ["define_metric", "mutate", "pending", DEFINITION],
    );
    assert.match(proposal!.title, /在职人数（自定义）/);
    assert.ok(proposal!.preview.length > 0);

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
    assert.throws(() => agent.dismissProposal(analystA, id), refusal("CONFLICT", 409));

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
      { ...DEFINITION, steps: [{ id: "base", op: "scan", source: "missing", time: "at(clock)" }] },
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
      { title: "" },
      { unknown_field: 1 },
    ])
      await assert.rejects(agent.executeProposal(analystA, create!.id, overrides), invalid);
    const executed = await agent.executeProposal(analystA, create!.id, { title: "经营周报" });
    assert.equal(executed.status, "executed");
    assert.match(executed.title, /经营周报/, "the record shows what was carried out");
    assert.equal(executed.input.title, "经营周报");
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
    assert.throws(() => agent.dismissProposal(viewerB, id), refusal("NOT_FOUND", 404));
    assert.equal(agent.dismissProposal(analystA, id).status, "dismissed");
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
              execute: (...args) =>
                failing && tool.name === "define_metric"
                  ? Promise.resolve({
                      ok: false,
                      error: {
                        code: "CONFLICT",
                        disposition: "retry_with_fix",
                        message: "目录已更新",
                        next_action: "重试",
                      },
                    } as const)
                  : tool.execute(...args),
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

const QUESTION = {
  question: "按哪个口径统计离职率？",
  options: [
    { label: "主动离职", prompt: "按主动离职口径统计离职率" },
    { label: "全部离职", prompt: "按全部离职口径统计离职率" },
  ],
};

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
    assert.deepEqual(turn.brief, [{ kind: "clarification", ...QUESTION }]);
    assert.equal(requests.length, 1);
    await ask(agent, analystA, QUESTION.options[0]!.prompt, session_id);
    assert.match(JSON.stringify(requests[1]!.messages), /已向用户追问：按哪个口径统计离职率/);
  }));

test("a question beside other calls is put off until their results are read", () =>
  withKernel(async ({ service, db }) => {
    const { provider } = scripted([
      () => [call("ask_user", QUESTION), at("2026-10")],
      ({ messages }) => {
        const [asked, read] = messages
          .filter((m) => m.role === "tool")
          .map((m) => JSON.parse(m.content) as Record<string, unknown>);
        assert.deepEqual(asked, {
          ok: false,
          message: "`ask_user` 须单独调用，请先读取工具结果后再决定是否追问",
        });
        assert.equal(read!.evidence_id, "E1");
        return [call("ask_user", { question: "选哪个？", options: [QUESTION.options[0]] })];
      },
      (request) => {
        assert.match(String(json(request).message), /ask_user 参数无效/);
        return [say("共 6 人。")];
      },
    ]);
    const turn = await ask(agentFor(service, db, provider), analystA, "离职率");
    assert.deepEqual([turn.status, shape(turn)], ["completed", ["prose", "E1"]]);
  }));
