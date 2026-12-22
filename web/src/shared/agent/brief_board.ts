import {
  type AttributionPayload,
  type CrystalBoxPayload,
  isAttribution,
} from "@pa/kernel/protocol";
import {
  type AgentTurnView,
  type BoardPreset,
  nextTileLayout,
  TILE_ROWS,
  type TileLayout,
} from "@pa/server/console-protocol";
import { boardPin, suggestTileSize } from "#/shared/saved_view";
import { attributionSummary, comparisonSummary } from "./evidence_link";

/** A block of a conversation's briefs as a board could hold it. */
export type BriefPiece = { key: string } & (
  | { kind: "prose"; markdown: string; publication: string | undefined }
  | { kind: "card"; evidence_id: string; payload: CrystalBoxPayload }
  /** Saved views replay one side only, so a comparison can be told on a board but not kept live. */
  | { kind: "comparison"; evidence_id: string; payload: CrystalBoxPayload }
  /** An attribution is no view either, so it too can only be told. */
  | { kind: "attribution"; evidence_id: string; payload: AttributionPayload }
  | { kind: "unavailable"; evidence_id: string; reason: string }
);

interface BriefSection {
  turnId: number;
  question: string;
  pieces: BriefPiece[];
}

const tidied = (markdown: string) =>
  markdown
    .replace(/[^\S\n]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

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
    const published = (evidenceIds: readonly string[]) =>
      evidenceIds
        .map(cardOf)
        .concat(cards)
        .flatMap((card) =>
          card && !card.unavailable ? [card.payload.publication_version] : [],
        )[0];
    const pieces = brief.flatMap((block, position): BriefPiece[] => {
      const key = `${id}:${position}`;
      if (block.kind === "prose") {
        const markdown = tidied(block.markdown);
        const publication = published(block.citations.map((c) => c.evidence_id));
        return markdown ? [{ key, kind: "prose", markdown, publication }] : [];
      }
      if (block.kind !== "exhibit" || seen.has(block.evidence_id)) return [];
      const { evidence_id } = block;
      seen.add(evidence_id);
      const card = cardOf(evidence_id);
      if (!card || card.unavailable)
        return [
          { key, kind: "unavailable", evidence_id, reason: card?.reason ?? "卡片当前不可查看" },
        ];
      const { payload } = card;
      if (isAttribution(payload)) return [{ key, kind: "attribution", evidence_id, payload }];
      return [{ key, kind: payload.comparison ? "comparison" : "card", evidence_id, payload }];
    });
    if (pieces.length > 0) sections.push({ turnId: id, question, pieces });
  }
  return sections;
}

/** How a saved view follows its data on a board of this kind. */
const pieceIntent = (preset: BoardPreset) => (preset === "report" ? "snapshot" : "live");

/** The view a card is saved as; an unnamed recipe is registered under its title along with it. */
export const pieceView = (
  payload: CrystalBoxPayload,
  { preset, visibility }: { preset: BoardPreset; visibility: "private" | "shared" },
) => boardPin(payload, { title: payload.title, visibility, intent: pieceIntent(preset) }).artifact;

/** Characters of a full-width text tile per grid row. */
const CHARS_PER_ROW = 70;

/** Rows a full-width text needs, so that it is read without scrolling in all but long cases. */
function textRows(markdown: string): number {
  const rows = markdown
    .split("\n")
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / CHARS_PER_ROW)), 0);
  return Math.min(Math.max(Math.ceil(rows * 0.6) + 1, 2), TILE_ROWS.spacious);
}

export type NewTile = { layout: TileLayout } & (
  | { kind: "markdown"; markdown_text: string; authored_publication_version?: string }
  | { kind: "artifact"; artifact_id: string }
);

/**
 * The chosen pieces as tiles in reading order. All text counts as written by the agent, so what no
 * card dates is dated `publication`, the version current when the board is made.
 */
export function briefTiles(
  pieces: readonly BriefPiece[],
  viewOf: (key: string) => string,
  publication: string | undefined,
): NewTile[] {
  const tiles: NewTile[] = [];
  const text = (markdown_text: string, authored: string | undefined) =>
    tiles.push({
      kind: "markdown",
      markdown_text,
      ...(authored && { authored_publication_version: authored }),
      layout: nextTileLayout(tiles, { w: 12, h: textRows(markdown_text) }),
    });
  for (const piece of pieces) {
    if (piece.kind === "prose") text(piece.markdown, piece.publication ?? publication);
    else if (piece.kind === "comparison")
      text(comparisonSummary(piece.payload), piece.payload.publication_version);
    else if (piece.kind === "attribution")
      text(attributionSummary(piece.payload), piece.payload.publication_version);
    else if (piece.kind === "card")
      tiles.push({
        kind: "artifact",
        artifact_id: viewOf(piece.key),
        layout: nextTileLayout(tiles, suggestTileSize(piece.payload)),
      });
  }
  return tiles;
}
