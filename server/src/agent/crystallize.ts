import type { BriefPiece } from "../kernel/brief_board.ts";
import type { CrystallizeBriefInput } from "../protocol/agent.ts";
import { AgentRequestError } from "./errors.ts";
import { type AgentContext, briefOf, evidenceOf, type JudgedTurn } from "./transcript.ts";

type Item = CrystallizeBriefInput["items"][number];

const missing = () =>
  new AgentRequestError(404, "NOT_FOUND", "所选内容已不在这次对话中，请重新打开后再试");

const keyOf = (item: Item) =>
  item.kind === "prose" ? `${item.turn_id}:${item.block_index}` : item.evidence_id;

/**
 * The pieces of a session's finished answers that `items` name, read from what the session stored
 * and only as far as the caller may still read it. Text is dated by the card it rests on: the first
 * it cites, else the first its answer names, else the data current now.
 */
export function chosenPieces(
  turns: readonly JudgedTurn[],
  items: readonly Item[],
  live: AgentContext,
): BriefPiece[] {
  if (new Set(items.map(keyOf)).size !== items.length)
    throw new AgentRequestError(400, "VALIDATION_ERROR", "同一内容只能选择一次");
  return items.map((item): BriefPiece => {
    const judged = turns.find((t) => t.turn.id === item.turn_id);
    if (judged?.turn.role !== "assistant" || judged.turn.status !== "completed") throw missing();
    if (!judged.clean)
      throw new AgentRequestError(
        403,
        "FORBIDDEN",
        "你的权限或数据规则有变化，所选回答已隐藏，无法存为看板",
      );
    const { content, blocks } = briefOf(judged.turn);
    const cards = new Map(evidenceOf(judged).map((e) => [e.evidence_id, e.payload]));
    if (item.kind === "exhibit") {
      const { evidence_id, save_title, description, intent } = item;
      const payload = cards.get(evidence_id);
      if (!payload || !blocks.some((b) => b.kind === "exhibit" && b.evidence_id === evidence_id))
        throw missing();
      return {
        kind: "card",
        payload,
        ...(save_title && { title: save_title }),
        ...(description && { description }),
        ...(intent && { intent }),
      };
    }
    const block = blocks[item.block_index];
    if (block?.kind !== "prose") throw missing();
    const named = [
      block.citations,
      ...blocks.map((b) => (b.kind === "prose" ? b.citations : b.kind === "exhibit" ? [b] : [])),
    ].flat();
    const source = named.map((c) => cards.get(c.evidence_id)).find((card) => card !== undefined);
    return {
      kind: "prose",
      markdown: content.slice(block.start, block.end),
      publication_version: source?.publication_version ?? live.publication_version,
    };
  });
}
