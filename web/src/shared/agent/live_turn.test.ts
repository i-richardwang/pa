import { describe, expect, test } from "bun:test";
import type { AgentProposal, AgentStreamEvent } from "@pa/server/console-protocol";
import { answered, asked, attributionOf, cardOf, shownCard } from "../../../tests/agent_harness";
import { applyTurnEvent, beginLiveTurn, conversationCards, threadTurns } from "./live_turn";

const begun = () => beginLiveTurn({ session_id: "s1", turn_id: 2 }, "上海有多少人");
const after = (...events: AgentStreamEvent[]) => events.reduce(applyTurnEvent, begun());
const tool = (call_id: string, status: "running" | "succeeded" | "failed") =>
  ({ type: "tool_status", call_id, tool: "query", title: "运行查询", status }) as const;
const proposal = { id: "p1", turn_id: 2, title: "存为视图", status: "pending" } as AgentProposal;

describe("跟随中的一轮", () => {
  test("写出的文字就是回答，只有随后又调用工具时才归入分析过程", () => {
    const typing = after(
      { type: "text_delta", delta: "我先看看" },
      { type: "text_delta", delta: "指标。", seq: 4 },
    );
    expect(typing.tentative).toBe("我先看看指标。");
    expect(typing.turn.trace).toEqual([]);
    expect(typing.seq).toBe(4);

    const narrated = applyTurnEvent(typing, { type: "narration" });
    expect(narrated.tentative).toBe("");
    expect(narrated.turn.trace?.at(-1)).toEqual({ kind: "narration", text: "我先看看指标。" });
    const silent = applyTurnEvent(narrated, { type: "narration" });
    expect(silent.turn.trace).toHaveLength(1);

    const answer = answered(2, [], { content: "共 12 人" });
    const concluded = [
      { type: "text_delta", delta: "共 12 人" } as const,
      { type: "snapshot", turn: answer } as const,
    ].reduce(applyTurnEvent, narrated);
    expect(concluded.tentative).toBe("");
    expect(concluded.turn).toBe(answer);
  });

  test("工具步骤原地更新状态，提案记在产生它的那一步", () => {
    const { turn } = after(
      tool("c1", "running"),
      { ...tool("c1", "succeeded"), duration_ms: 340 },
      tool("c2", "running"),
      tool("c2", "failed"),
      tool("c3", "running"),
      tool("c3", "succeeded"),
      { type: "proposal", proposal },
    );
    expect(turn.trace).toMatchObject([
      { call_id: "c1", status: "succeeded", duration_ms: 340 },
      { call_id: "c2", status: "failed" },
      { call_id: "c3", status: "succeeded", proposal_id: "p1" },
    ]);
    expect(turn.trace?.[1]).not.toHaveProperty("proposal_id");
    expect(turn.trace?.[1]).not.toHaveProperty("duration_ms");
    expect(turn.proposals).toEqual([proposal]);
  });

  test("展示的卡片与反问直接到位，快照随后整体取代流式内容", () => {
    const card = shownCard(cardOf("run_a"));
    const attribution = shownCard(attributionOf("attr_a", "run_a"));
    const question = { question: "看哪个范围？", options: [{ label: "上海", prompt: "只看上海" }] };
    const shown = after(
      { type: "card_ref", ...card, seq: 1 },
      { type: "card_ref", ...attribution, seq: 2 },
      { type: "card_ref", ...card, seq: 3 },
      { type: "clarification", ...question, seq: 4 },
    );
    expect(shown.turn.cards).toEqual([card, attribution]);
    expect(shown.turn.clarification).toEqual(question);
    const final = answered(2, []);
    expect(applyTurnEvent(shown, { type: "snapshot", turn: final }).turn).toBe(final);
  });

  test("读者失去查看权限时只收到结束，这一轮随之不再算作进行中", () => {
    expect(after({ type: "done", session_id: "s1" }).turn.status).toBe("failed");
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

  test("对话用到的卡片每张只列一次，时间取首次展示的那一轮", () => {
    const [first, second] = [cardOf("run_a"), cardOf("run_b")];
    const cards = conversationCards([
      asked(1, "人数"),
      answered(2, [first]),
      { ...answered(6, [first, second]), created_at: "2026-12-02T00:00:00Z" },
    ]);
    expect(cards.map((c) => [c.run_id, c.at])).toEqual([
      ["run_a", "2026-12-01T00:00:01Z"],
      ["run_b", "2026-12-02T00:00:00Z"],
    ]);
  });
});
