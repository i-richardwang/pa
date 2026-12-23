import {
  type AttributionPayload,
  type CrystalBoxPayload,
  isAttribution,
} from "@pa/kernel/protocol";
import type { AgentTurnView, CrystallizeBriefInput } from "@pa/server/console-protocol";

type BriefItem = CrystallizeBriefInput["items"][number];

/** A block of a conversation's briefs as a board could hold it. */
export type BriefPiece = { key: string } & (
  | { kind: "prose"; item: BriefItem; markdown: string }
  | { kind: "card"; item: BriefItem; payload: CrystalBoxPayload }
  /** Saved views replay one side only, so a comparison can be told on a board but not kept live. */
  | { kind: "comparison"; item: BriefItem; payload: CrystalBoxPayload }
  /** An attribution is no view either, so it too can only be told. */
  | { kind: "attribution"; item: BriefItem; payload: AttributionPayload }
  | { kind: "unavailable"; reason: string }
);

interface BriefSection {
  turnId: number;
  question: string;
  pieces: BriefPiece[];
}

/** What the completed briefs of a conversation hold, by question; a repeated card counts once. */
export function briefSections(turns: readonly AgentTurnView[]): BriefSection[] {
  const seen = new Set<string>();
  let question = "";
  const sections: BriefSection[] = [];
  for (const turn of turns) {
    if (turn.redacted) continue;
    if (turn.role === "user") {
      question = turn.content;
      continue;
    }
    if (turn.status !== "completed") continue;
    const { id, evidence = [], cards, brief = [] } = turn;
    const cardOf = (evidenceId: string) => {
      const run = evidence.find((e) => e.evidence_id === evidenceId)?.run_id;
      return cards.find((c) => c.run_id === run);
    };
    const pieces = brief.flatMap((block, position): BriefPiece[] => {
      const key = `${id}:${position}`;
      if (block.kind === "prose") {
        const { markdown } = block;
        const item = { kind: "prose", turn_id: id, block_index: position } as const;
        return markdown.trim() ? [{ key, kind: "prose", item, markdown }] : [];
      }
      if (block.kind !== "exhibit" || seen.has(block.evidence_id)) return [];
      const { evidence_id } = block;
      seen.add(evidence_id);
      const card = cardOf(evidence_id);
      if (!card || card.unavailable)
        return [{ key, kind: "unavailable", reason: card?.reason ?? "卡片当前不可查看" }];
      const item = { kind: "exhibit", turn_id: id, evidence_id } as const;
      const { payload } = card;
      if (isAttribution(payload)) return [{ key, kind: "attribution", item, payload }];
      return [{ key, kind: payload.comparison ? "comparison" : "card", item, payload }];
    });
    if (pieces.length > 0) sections.push({ turnId: id, question, pieces });
  }
  return sections;
}
