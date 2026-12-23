import { describe, expect, test } from "bun:test";
import type { AgentProposal, AgentStreamEvent } from "@pa/server/console-protocol";
import { answered, asked, attributionOf, cardOf } from "../../../tests/agent_harness";
import { applyTurnEvent, beginLiveTurn, evidenceLedger, threadTurns } from "./live_turn";

const begun = () => beginLiveTurn({ session_id: "s1", turn_id: 2 }, "上海有多少人");
const after = (...events: AgentStreamEvent[]) => events.reduce(applyTurnEvent, begun());
const tool = (call_id: string, status: "running" | "succeeded" | "failed") =>
  ({ type: "tool_status", call_id, tool: "query", title: "运行查询", status }) as const;
const proposal = { id: "p1", turn_id: 2, title: "存为视图", status: "pending" } as AgentProposal;

describe("跟随中的一轮", () => {
  test("步骤文字先留在暂定区，归类后才进入分析过程或成为简报", () => {
    const typing = after(
      { type: "reasoning_delta", delta: "先查" },
      { type: "reasoning_delta", delta: "目录" },
      { type: "text_delta", delta: "我先看看" },
      { type: "text_delta", delta: "指标。", seq: 4 },
    );
    expect(typing.tentative).toBe("我先看看指标。");
    expect(typing.turn.trace).toEqual([{ kind: "reasoning", text: "先查目录" }]);
    expect(typing.turn.brief).toEqual([]);
    expect(typing.seq).toBe(4);

    const narrated = applyTurnEvent(typing, { type: "step_classified", kind: "trace" });
    expect(narrated.tentative).toBe("");
    expect(narrated.turn.trace?.at(-1)).toEqual({ kind: "narration", text: "我先看看指标。" });
    const silent = applyTurnEvent(narrated, { type: "step_classified", kind: "trace" });
    expect(silent.turn.trace).toHaveLength(2);

    const blocks = [{ kind: "prose" as const, markdown: "共 12 人", citations: [], numbers: [] }];
    const concluded = applyTurnEvent(
      applyTurnEvent(narrated, { type: "text_delta", delta: "共 12 人" }),
      { type: "step_classified", kind: "brief", blocks },
    );
    expect(concluded.tentative).toBe("");
    expect(concluded.turn.brief).toEqual(blocks);
    expect(concluded.turn.trace).toHaveLength(2);
  });

  test("工具步骤原地更新状态，证据与提案记在产生它们的那一步", () => {
    const { turn } = after(
      tool("c1", "running"),
      { ...tool("c1", "succeeded"), duration_ms: 340 },
      { type: "evidence", evidence_id: "E1", run_id: "run_a" },
      tool("c2", "running"),
      tool("c2", "failed"),
      tool("c3", "running"),
      tool("c3", "succeeded"),
      { type: "proposal", proposal },
    );
    expect(turn.trace).toMatchObject([
      { call_id: "c1", status: "succeeded", duration_ms: 340, evidence_id: "E1" },
      { call_id: "c2", status: "failed" },
      { call_id: "c3", status: "succeeded", proposal_id: "p1" },
    ]);
    expect(turn.trace?.[1]).not.toHaveProperty("evidence_id");
    expect(turn.trace?.[1]).not.toHaveProperty("duration_ms");
    expect(turn.proposals).toEqual([proposal]);
  });

  test("展示的卡片连同证据条目一起到位，快照随后整体取代流式内容", () => {
    const payload = cardOf("run_a");
    const shown = after({
      type: "exhibit",
      evidence_id: "E1",
      card: { run_id: "run_a", unavailable: false, payload },
    });
    expect(shown.turn.cards).toHaveLength(1);
    expect(shown.turn.evidence).toMatchObject([{ evidence_id: "E1", run_id: "run_a" }]);
    const attributed = applyTurnEvent(shown, {
      type: "exhibit",
      evidence_id: "E2",
      card: {
        run_id: "attr_a",
        unavailable: false,
        payload: attributionOf("attr_a", "run_a"),
      },
    });
    expect(attributed.turn.evidence?.[1]).toMatchObject({
      evidence_id: "E2",
      run_id: "attr_a",
      base_run_id: "run_a",
      row_count: 2,
    });
    const final = answered(2, [payload]);
    expect(applyTurnEvent(shown, { type: "snapshot", turn: final }).turn).toBe(final);
  });
});

describe("对话与账本", () => {
  test("跟随中的一轮接在已存对话之后；存下的那一轮结束后以存下的为准", () => {
    const live = begun();
    expect(threadTurns([], live).map((t) => [t.role, t.content])).toEqual([
      ["user", "上海有多少人"],
      ["assistant", ""],
    ]);
    const question = asked(1, "上海有多少人");
    const running = { ...answered(2, []), status: "running" as const };
    expect(threadTurns([question, running], live)).toEqual([question, live.turn]);
    const ended = answered(2, [cardOf("run_a")]);
    expect(threadTurns([question, ended], live)).toEqual([question, ended]);
    expect(threadTurns([question, ended], undefined)).toEqual([question, ended]);
  });

  test("证据账本每件只列一次，不含已隐藏轮次的任何证据", () => {
    const [first, second] = [cardOf("run_a"), cardOf("run_b")];
    const hidden = answered(4, [cardOf("run_secret")], { redacted: true });
    hidden.evidence![0]!.evidence_id = "E9";
    const ledger = evidenceLedger([
      answered(2, [first]),
      hidden,
      { ...answered(6, [first, second]), created_at: "2026-12-02T00:00:00Z" },
    ]);
    expect(ledger.map((e) => [e.evidence_id, e.run_id, e.at])).toEqual([
      ["E1", "run_a", "2026-12-01T00:00:01Z"],
      ["E2", "run_b", "2026-12-02T00:00:00Z"],
    ]);
  });
});
