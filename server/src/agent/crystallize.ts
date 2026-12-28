import type { BriefPiece } from "../kernel/brief_board.ts";
import type { CrystallizeBriefInput } from "../protocol/agent.ts";
import { AgentRequestError } from "./errors.ts";
import { type AdmittedSession, presentedCards } from "./transcript.ts";

type Item = CrystallizeBriefInput["items"][number];

const missing = () =>
  new AgentRequestError(404, "NOT_FOUND", "所选内容已不在这次对话中，请重新打开后再试");

/**
 * The pieces of a session's finished answers that `items` name, read from what the session stored.
 * Text is dated by the first card its turn shows, else by the data its turn began on. A turn that
 * recorded neither takes `publication`, the data current now.
 */
export function chosenPieces(
  session: AdmittedSession,
  items: readonly Item[],
  publication: string,
): BriefPiece[] {
  const chosen = new Set(items.map((i) => (i.kind === "card" ? i.run_id : i.turn_id)));
  if (chosen.size !== items.length)
    throw new AgentRequestError(400, "VALIDATION_ERROR", "同一内容只能选择一次");
  return items.map((item): BriefPiece => {
    const turn = session.turns.find((t) => t.id === item.turn_id);
    if (turn?.role !== "assistant" || turn.status !== "completed") throw missing();
    const cards = presentedCards(turn, session).map(({ payload }) => payload);
    if (item.kind === "prose") {
      if (!turn.content) throw missing();
      return {
        kind: "prose",
        markdown: turn.content,
        publication_version:
          cards[0]?.publication_version ?? turn.publication_version ?? publication,
      };
    }
    const { run_id, save_title, description, intent } = item;
    const payload = cards.find((card) => card.run_id === run_id);
    if (!payload) throw missing();
    return {
      kind: "card",
      payload,
      ...(save_title && { title: save_title }),
      ...(description && { description }),
      ...(intent && { intent }),
    };
  });
}
