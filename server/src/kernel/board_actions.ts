import { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import type { BoardTileChange } from "../protocol/agent.ts";
import { pinnedStatus } from "../protocol/artifacts.ts";
import {
  boardLayout,
  MAX_BOARD_TILES,
  BoardLayoutSchema,
  type BoardSummary,
  type BoardView,
  TILE_ROWS,
} from "../protocol/boards.ts";
import { type KernelBoardService, type NewTile, markdownText, requireRoom } from "./boards.ts";
import type { OpenCard } from "./card_access.ts";
import { kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope } from "./execution.ts";
import { saveViewInput } from "./inputs.ts";
import type { KernelService } from "./service.ts";
import { followsOf, openingOf, type ViewDraft } from "./view_service.ts";
import {
  commitWrite,
  type Guard,
  planWrite,
  type Wording,
  type WriteRequest,
} from "./write_plan.ts";

const widths = { full: 12, "2/3": 8, "1/2": 6, "1/3": 4, "1/4": 3 };
const id = z.string().min(1).max(200);
const tile = z
  .strictObject({
    run_id: id.optional(),
    view_id: id.optional(),
    markdown: markdownText.optional(),
    presentation: saveViewInput.shape.presentation,
    width: z.enum(["full", "2/3", "1/2", "1/3", "1/4"]).optional(),
  })
  .refine(
    (t) => [t.run_id, t.view_id, t.markdown].filter(Boolean).length === 1,
    "瓦片请指定 run_id、view_id 或 markdown 其中一项",
  )
  .refine((t) => !t.presentation || t.run_id, {
    path: ["presentation"],
    message: "presentation 只能与 run_id 同传，已存视图沿用自己的展示方式",
  });
export const boardInput = z
  .strictObject({
    action: z.enum(["create", "add_tile", "freeze_report", "archive"]),
    board_id: id.optional(),
    title: id.trim().min(1).optional(),
    description: z.string().max(2000).optional(),
    preset: z.enum(["dashboard", "report"]).optional(),
    layout_mode: BoardLayoutSchema.optional(),
    visibility: z.enum(["private", "shared"]).optional(),
    tiles: z.array(tile).max(MAX_BOARD_TILES).optional(),
  })
  .refine((input) => input.action !== "add_tile" || !!input.tiles?.length, {
    path: ["tiles"],
    message: "add_tile 须指定至少一个瓦片",
  });

/** A tile the board stores as it is, or the view of a run to save with it. */
type TileBase =
  | NewTile
  | { kind: "saved"; wording: Wording; view: ViewDraft; size: NewTile["size"] };
/** A tile as planned: how it reads for approval, what it stores and what it was planned on. */
interface PlannedTile {
  shown: BoardTileChange;
  tile: TileBase;
  guards?: readonly Guard[];
  /** The card behind a view to save. */
  card?: OpenCard;
}

async function planTile(
  kernel: KernelService,
  p: Principal,
  boards: KernelBoardService,
  { run_id, view_id, markdown, width, presentation }: z.output<typeof tile>,
  { preset, visibility }: Pick<BoardSummary, "preset" | "visibility">,
  envelope: ExecutionEnvelope,
): Promise<PlannedTile> {
  const w = widths[width ?? (markdown ? "full" : "1/2")];
  if (markdown)
    return {
      shown: { kind: "markdown", content: markdown },
      tile: { kind: "markdown", markdown_text: markdown, size: { w, h: TILE_ROWS.compact } },
    };
  if (view_id) {
    const view = await kernel.views.getArtifact(p, view_id);
    boards.checkArtifact(view, visibility, preset);
    const follows = followsOf(view, pinnedStatus(view.logic_pin.metrics));
    return {
      shown: { kind: "view", title: view.title, view_id, ...follows },
      tile: { kind: "artifact", artifact_id: view_id, size: { w, h: TILE_ROWS.standard } },
      guards: [kernel.views.artifactGuard(p, view)],
    };
  }
  const { card, wording, draft, targetPayload, guards, size } = await kernel.views.prepareTile(
    p,
    { run_id: run_id!, visibility, presentation },
    preset,
    envelope,
  );
  return {
    shown: {
      kind: "view",
      title: wording.title,
      ...followsOf(draft, card.run.unit.status),
      ...openingOf(draft, card, targetPayload),
    },
    tile: { kind: "saved", wording, view: draft, size: { ...size, w } },
    guards,
    card,
  };
}

/** What a board request writes: a new board, more tiles on one, a frozen report or an archive. */
export function boardWrite(
  kernel: KernelService,
  p: Principal,
  boards: KernelBoardService,
  raw: unknown,
): WriteRequest<BoardView> {
  const { action, board_id, title, description, tiles = [], ...options } = boardInput.parse(raw);
  if (action !== "create" && !board_id) throw kernelErrors.validation("须指定 board_id");
  if (action === "create" && !title) throw kernelErrors.validation("须指定看板标题");
  if (action === "archive") return boards.archival(p, board_id!);
  if (action === "freeze_report") return boards.freezing(p, board_id!);
  const creates = action === "create";
  return {
    entry: { action: creates ? "board_create" : "board_update", target_id: board_id },
    plan: async (envelope) => {
      const budgeted = kernel.gate.budgeted(envelope);
      const board = creates ? undefined : await boards.get(p, board_id!);
      if (board && board.owner !== "self")
        throw kernelErrors.forbidden("只有看板所有者可以修改该看板");
      if (board?.archived) throw kernelErrors.conflict("看板已归档，无法修改");
      const target = board ?? {
        title: title!,
        ...(description && { description }),
        preset: options.preset ?? "dashboard",
        layout_mode: options.layout_mode,
        visibility: options.visibility ?? "private",
      };
      requireRoom((board?.tile_count ?? 0) + tiles.length);
      const planned: PlannedTile[] = [];
      for (const t of tiles) planned.push(await planTile(kernel, p, boards, t, target, budgeted));
      const { preset, visibility } = target;
      const layout_mode = boardLayout(target);
      // A view runs again for each viewer; text does not, so whoever approves it answers for it.
      const unscoped = visibility === "shared" && (creates || tiles.some((t) => t.markdown));
      return planWrite({
        kind: "board.write",
        effect: "mutate",
        base: {
          ...(board ? { board_id: board.id } : { preset, layout_mode, visibility }),
          tiles: planned.map((t) => t.tile),
        },
        guards: [
          ...(board ? [boards.revisionGuard(p, board)] : []),
          ...planned.flatMap((t) => t.guards ?? []),
        ],
        wording: { title: target.title, ...(creates && description && { description }) },
        editable: creates ? ["title", "description"] : [],
        describe: ({ title: board_title, description }) => ({
          mode: creates ? "create" : "add_tile",
          ...(board && { board_id: board.id }),
          board_title,
          preset,
          layout_mode,
          visibility,
          ...(description && { description }),
          tiles: planned.map((t) => t.shown),
          ...(unscoped && { unscoped_text: true }),
        }),
        store: (base, words) => {
          const id = boards.addTiles(
            p,
            board ?? { ...words, preset, layout_mode, visibility },
            base.tiles.map((t, i): NewTile => {
              if (t.kind !== "saved") return t;
              const saved = kernel.views.insertDraft(p, planned[i]!.card!, t.view, t.wording);
              return { kind: "artifact", artifact_id: saved.id, size: t.size };
            }),
          );
          return { value: () => boards.get(p, id), audit: { target_id: id } };
        },
      });
    },
  };
}

export async function manageBoard(
  kernel: KernelService,
  p: Principal,
  boards: KernelBoardService,
  raw: unknown,
  envelope: ExecutionEnvelope = {},
) {
  return commitWrite(kernel, p, envelope, boardWrite(kernel, p, boards, raw));
}
