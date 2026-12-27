import type { CardPayload } from "@pa/kernel/protocol";
import type { Principal } from "../platform/principal.ts";
import { canReplayBriefCard } from "../protocol/agent.ts";
import type { SaveIntent } from "../protocol/artifacts.ts";
import {
  type BoardLayout,
  type BoardPreset,
  type BoardView,
  type BoardVisibility,
  GRID_COLUMNS,
  TILE_ROWS,
} from "../protocol/boards.ts";
import type { KernelBoardService, NewTile } from "./boards.ts";
import { kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope } from "./execution.ts";
import type { KernelService } from "./service.ts";

/** A part of an answer as the server itself has read it back: its text, or a card it shows. */
export type BriefPiece =
  | { kind: "prose"; markdown: string; publication_version: string }
  | {
      kind: "card";
      payload: CardPayload;
      title?: string;
      description?: string;
      intent?: Exclude<SaveIntent, "custom">;
    };

interface BriefBoard {
  title: string;
  description?: string;
  preset: BoardPreset;
  layout_mode?: BoardLayout;
  visibility: BoardVisibility;
  /** In reading order. */
  pieces: readonly BriefPiece[];
}

export type BriefBoardWriter = (
  principal: Principal,
  board: BriefBoard,
  envelope?: ExecutionEnvelope,
) => Promise<BoardView>;

/** Characters of a full-width text tile per grid row. */
const CHARS_PER_ROW = 70;

/** Rows a full-width text needs, so that it is read without scrolling in all but long cases. */
function textRows(markdown: string): number {
  const rows = markdown
    .split("\n")
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / CHARS_PER_ROW)), 0);
  return Math.min(Math.max(Math.ceil(rows * 0.6) + 1, 2), TILE_ROWS.spacious);
}

const textTile = (markdown_text: string, authored_publication_version: string): NewTile => ({
  kind: "markdown",
  markdown_text,
  authored_publication_version,
  size: { w: GRID_COLUMNS, h: textRows(markdown_text) },
});

/**
 * Creates a board from verified pieces of an answer: text as text, each card as a view saved along
 * with it. The views and the board are written in one transaction, so a refusal leaves neither.
 */
export function writeBriefBoard(
  kernel: KernelService,
  boards: KernelBoardService,
  principal: Principal,
  { pieces, ...board }: BriefBoard,
  envelope: ExecutionEnvelope = {},
): Promise<BoardView> {
  const { preset, visibility } = board;
  return kernel.audit.audited(principal, envelope, { action: "board_create" }, async () => {
    const budgeted = kernel.gate.budgeted(envelope);
    const writes: (() => NewTile)[] = [];
    for (const piece of pieces) {
      if (piece.kind === "prose") {
        const tile = textTile(piece.markdown, piece.publication_version);
        writes.push(() => tile);
        continue;
      }
      const { kind: _, payload, ...named } = piece;
      if (!canReplayBriefCard(payload))
        throw kernelErrors.validation(
          "归因卡和诊断对比卡不支持存为视图，请移除这些卡片后再保存看板",
        );
      const { run_id } = payload;
      const { size, save } = await kernel.views.prepareTile(
        principal,
        { run_id, visibility, ...named },
        preset,
        budgeted,
      );
      writes.push(() => ({ kind: "artifact", artifact_id: save().value.id, size }));
    }
    const id = kernel.work.atomic(() => {
      envelope.signal?.throwIfAborted();
      return boards.addTiles(
        principal,
        board,
        writes.map((write) => write()),
      );
    });
    return { value: await boards.get(principal, id), audit: { target_id: id } };
  });
}
