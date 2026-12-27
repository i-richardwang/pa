import type { AgentTurnView, CrystallizeBriefInput, TurnCard } from "@pa/server/console-protocol";

type BriefItem = CrystallizeBriefInput["items"][number];

/** A part of an answer as a board could hold it. */
export type BriefPiece = { key: string; item: BriefItem | null } & (
  | { kind: "prose"; markdown: string }
  | { kind: "card"; card: TurnCard }
);

interface BriefSection {
  turnId: number;
  question: string;
  pieces: BriefPiece[];
}

/** What the completed answers of a conversation hold, by question; a repeated card counts once. */
export function briefSections(turns: readonly AgentTurnView[]): BriefSection[] {
  const seen = new Set<string>();
  let question = "";
  const sections: BriefSection[] = [];
  for (const { id, role, status, content, cards = [] } of turns) {
    if (role === "user") {
      question = content;
      continue;
    }
    if (status !== "completed") continue;
    const pieces = cards.flatMap((card): BriefPiece[] => {
      const { run_id } = card;
      if (seen.has(run_id)) return [];
      seen.add(run_id);
      return [
        {
          key: run_id,
          kind: "card",
          item: card.view_unsupported ? null : { kind: "card", turn_id: id, run_id },
          card,
        },
      ];
    });
    if (content.trim())
      pieces.push({
        key: `${id}`,
        kind: "prose",
        item: { kind: "prose", turn_id: id },
        markdown: content,
      });
    if (pieces.length > 0) sections.push({ turnId: id, question, pieces });
  }
  return sections;
}
