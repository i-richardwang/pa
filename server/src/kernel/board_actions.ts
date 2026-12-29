import { openingView } from "@pa/kernel";
import { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import type { BoardTileChange, BoardViewChange, ViewReplacement } from "../protocol/agent.ts";
import { type ArtifactView, pinnedStatus } from "../protocol/artifacts.ts";
import {
  boardLayout,
  boardReadingOrder,
  MAX_BOARD_TILES,
  BoardLayoutSchema,
  type BoardSummary,
  type BoardView,
  TILE_ROWS,
} from "../protocol/boards.ts";
import { paragraphLines, reviseParagraphs } from "./board_text.ts";
import {
  BOARD_MOVED,
  type KernelBoardService,
  type NewTile,
  type PatchTile,
  markdownText,
  requireRoom,
} from "./boards.ts";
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
const replacement = z
  .strictObject({
    tile_id: id,
    view_id: id.optional(),
    run_id: id.optional(),
    presentation: saveViewInput.shape.presentation,
  })
  .refine(
    (t) => !!t.view_id !== !!t.run_id && (!t.presentation || !!t.run_id),
    "替换视图须指定 view_id 或 run_id 其中一项，只有 run_id 可指定展示方式",
  );
export const boardInput = z
  .strictObject({
    action: z.enum(["create", "add_tile", "edit_text", "revise", "freeze_report", "archive"]),
    revision: z.int().positive().optional(),
    replacements: z.array(replacement).min(1).max(MAX_BOARD_TILES).optional(),
    order: z.array(id).min(2).max(MAX_BOARD_TILES).optional(),
    edits: z
      .array(
        z.strictObject({
          tile_id: id,
          paragraph: z.int().positive(),
          before: markdownText,
          after: markdownText,
        }),
      )
      .min(1)
      .max(MAX_BOARD_TILES)
      .optional(),
    board_id: id.optional(),
    title: id.trim().min(1).optional(),
    description: z.string().max(2000).optional(),
    preset: z.enum(["dashboard", "report"]).optional(),
    layout_mode: BoardLayoutSchema.optional(),
    visibility: z.enum(["private", "shared"]).optional(),
    tiles: z.array(tile).max(MAX_BOARD_TILES).optional(),
  })
  .refine(
    ({
      action,
      revision,
      edits,
      replacements,
      order,
      tiles,
      title,
      description,
      preset,
      layout_mode,
      visibility,
      board_id,
    }) => {
      if (action !== "edit_text" && action !== "revise")
        return !revision && !edits && !replacements && !order;
      if (action === "edit_text" && (replacements || order)) return false;
      return (
        !!board_id &&
        !!revision &&
        !!(edits || replacements || order) &&
        [tiles, title, description, preset, layout_mode, visibility].every((v) => v === undefined)
      );
    },
    "修订须指定 board_id、revision 和修改内容，不能混入其他操作。替换视图或调整顺序请用 revise",
  )
  .refine((input) => input.action !== "add_tile" || !!input.tiles?.length, {
    path: ["tiles"],
    message: "add_tile 须指定至少一个瓦片",
  });

/** A tile the board stores as it is, or the view of a run to save with it. */
type DraftTile = { kind: "saved"; wording: Wording; view: ViewDraft; size: NewTile["size"] };
type PlannedView = {
  shown: BoardViewChange;
  tile: Extract<NewTile, { kind: "artifact" }> | DraftTile;
  guards: readonly Guard[];
  card?: OpenCard;
};
type PlannedTile =
  | PlannedView
  | {
      shown: Extract<BoardTileChange, { kind: "markdown" }>;
      tile: Extract<NewTile, { kind: "markdown" }>;
      guards?: never;
      card?: never;
    };

function saveDraft(kernel: KernelService, principal: Principal, tile: DraftTile, card: OpenCard) {
  return kernel.views.insertDraft(principal, card, tile.view, tile.wording).id;
}

function savedView(view: ArtifactView): BoardViewChange {
  const opening = openingView(view.view_spec.presentation);
  return {
    kind: "view",
    title: view.title,
    view_id: view.id,
    ...(opening && { opens: { view: opening } }),
    ...followsOf(view, pinnedStatus(view.logic_pin.metrics)),
  };
}

async function planTile(
  kernel: KernelService,
  p: Principal,
  boards: KernelBoardService,
  input: z.output<typeof tile>,
  { preset, visibility }: Pick<BoardSummary, "preset" | "visibility">,
  envelope: ExecutionEnvelope,
): Promise<PlannedTile> {
  const { markdown, width } = input;
  const w = widths[width ?? (markdown ? "full" : "1/2")];
  if (markdown)
    return {
      shown: { kind: "markdown", content: markdown },
      tile: {
        kind: "markdown",
        markdown_text: markdown,
        model_authored: true,
        size: { w, h: TILE_ROWS.compact },
      },
    };
  return planView(kernel, p, boards, input, { preset, visibility }, envelope, w);
}

async function planView(
  kernel: KernelService,
  p: Principal,
  boards: KernelBoardService,
  {
    run_id,
    view_id,
    presentation,
  }: Pick<z.output<typeof tile>, "run_id" | "view_id" | "presentation">,
  { preset, visibility }: Pick<BoardSummary, "preset" | "visibility">,
  envelope: ExecutionEnvelope,
  w: number,
): Promise<PlannedView> {
  if (view_id) {
    const view = await kernel.views.getArtifact(p, view_id);
    boards.checkArtifact(view, visibility, preset);
    return {
      shown: savedView(view),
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

type Revision = Pick<z.output<typeof boardInput>, "edits" | "replacements" | "order">;

/** All addresses resolve against the version read, before any text splits or positions change. */
async function planRevision(
  kernel: KernelService,
  principal: Principal,
  boards: KernelBoardService,
  board: BoardView,
  { edits = [], replacements = [], order }: Revision,
  envelope: ExecutionEnvelope,
) {
  const document = boardLayout(board) === "document";
  const source = boardReadingOrder(board);
  const byId = new Map(source.map((tile, i) => [tile.id, i]));
  if (order) {
    if (
      order.length !== source.length ||
      new Set(order).size !== order.length ||
      order.some((id) => !byId.has(id))
    )
      throw kernelErrors.validation("调整顺序须恰好包含原页每一项，不能遗漏或重复");
    if (order.every((id, i) => id === source[i]!.id))
      throw kernelErrors.validation("内容顺序没有变化");
  }
  const target = order ? order.map((id) => source[byId.get(id)!]!) : board.tiles;
  const guards: Guard[] = [boards.revisionGuard(principal, board)];
  const changed = new Map<string, PlannedView>();
  const views: ViewReplacement[] = [];
  for (const { tile_id, ...input } of replacements) {
    const at = byId.get(tile_id);
    const old = at === undefined ? undefined : source[at];
    if (old?.kind !== "artifact" || !old.available)
      throw kernelErrors.validation("只能替换本页可用的视图");
    if (changed.has(tile_id)) throw kernelErrors.validation("同一视图位置不能重复替换");
    if (old.artifact_id === input.view_id) throw kernelErrors.validation("替换前后是同一视图");
    const next = await planView(kernel, principal, boards, input, board, envelope, old.layout.w);
    changed.set(tile_id, next);
    guards.push(...next.guards);
    views.push({
      tile_id,
      position: at! + 1,
      before: savedView(old.artifact),
      after: { ...next.shown, ...(input.run_id && { run_id: input.run_id }) },
    });
  }
  views.sort((a, b) => a.position - b.position);
  let offset = 0;
  const paragraphs = source.flatMap((tile, i) => {
    if (tile.kind !== "markdown" || !edits.length) return [];
    const local = edits
      .filter((edit) => edit.tile_id === tile.id)
      .sort((a, b) => a.paragraph - b.paragraph);
    const shown = local.map((edit) => ({
      ...edit,
      kind: "paragraph" as const,
      position: document ? offset + edit.paragraph : i + 1,
    }));
    if (document) offset += paragraphLines(tile.markdown_text).length;
    return shown;
  });
  if (paragraphs.length !== edits.length)
    throw kernelErrors.validation("请选择当前页面中的文字内容");
  const tiles: (PatchTile | (DraftTile & { id: string; layout: PatchTile["layout"] }))[] = [];
  const sequence = target.map((tile, i) => {
    const { id } = tile;
    const from = byId.get(id)!;
    // Grid slots keep their dimensions. A document's span belongs to its content.
    const layout = document || !order ? tile.layout : source[i]!.layout;
    let title: string;
    if (tile.kind === "artifact") {
      if (order && !tile.available && from !== i)
        throw kernelErrors.validation("不可用的视图须保留原位");
      const next = changed.get(id);
      if (tile.available && (order || next))
        guards.push(kernel.views.artifactGuard(principal, tile.artifact));
      title = next?.shown.title ?? (tile.available ? tile.artifact.title : "不可用视图");
      if (next) tiles.push({ ...next.tile, id, layout });
      else tiles.push({ id, kind: "retain", layout });
    } else {
      const local = paragraphs.filter((edit) => edit.tile_id === id);
      const parts = local.length
        ? reviseParagraphs(tile, local, document)
        : [{ markdown_text: tile.markdown_text }];
      const text = parts[0]!.markdown_text.trim().replace(/\s+/g, " ");
      title = text.length > 44 ? `${text.slice(0, 44)}…` : text;
      for (const [index, part] of parts.entries())
        tiles.push({ kind: "markdown", ...part, layout, ...(index === 0 && { id }) });
    }
    return { tile_id: id, from: from + 1, to: i + 1, title };
  });
  requireRoom(tiles.length);
  const { id: board_id, revision, preset, layout_mode, visibility } = board;
  const detail = {
    mode: views.length || order ? ("revise" as const) : ("edit_text" as const),
    board_id,
    revision,
    preset,
    layout_mode,
    visibility,
    tiles: paragraphs,
    ...(views.length && { replacements: views }),
    ...(order && { order: sequence }),
    ...(visibility === "shared" && edits.length && { unscoped_text: true as const }),
  };
  return planWrite({
    kind: "board.write",
    effect: "mutate",
    base: { detail, tiles },
    guards,
    wording: { title: board.title },
    editable: [],
    describe: ({ title }) => ({ ...detail, board_title: title }),
    store: (base) => {
      const result = boards.applyRevision(
        principal,
        board,
        base.tiles.map((t) => {
          if (t.kind !== "saved") return t;
          const artifact_id = saveDraft(kernel, principal, t, changed.get(t.id)!.card!);
          return { id: t.id, kind: "artifact", artifact_id, layout: t.layout };
        }),
      );
      return { value: () => boards.get(principal, result), audit: { target_id: result } };
    },
  });
}

/** What a board request writes: one change to one board, under its owner’s permissions. */
export function boardWrite(
  kernel: KernelService,
  p: Principal,
  boards: KernelBoardService,
  raw: unknown,
): WriteRequest<BoardView> {
  const {
    action,
    board_id,
    title,
    description,
    tiles = [],
    revision,
    edits,
    replacements,
    order,
    ...options
  } = boardInput.parse(raw);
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
      if (board && revision) {
        if (board.revision !== revision) throw kernelErrors.conflict(BOARD_MOVED);
        return planRevision(kernel, p, boards, board, { edits, replacements, order }, budgeted);
      }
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
              const artifact_id = saveDraft(kernel, p, t, planned[i]!.card!);
              return { kind: "artifact", artifact_id, size: t.size };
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
