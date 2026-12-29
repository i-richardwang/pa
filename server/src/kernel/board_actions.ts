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
import { boardParagraphs, reviseParagraphs } from "./board_text.ts";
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
    run_id: id.optional().describe("将某次查询保存为视图瓦片（与 view_id/markdown 互斥）"),
    view_id: id.optional().describe("引用已有视图 ID（与 run_id/markdown 互斥）"),
    markdown: markdownText.optional().describe("Markdown 文本瓦片（与 run_id/view_id 互斥）"),
    presentation: saveViewInput.shape.presentation,
    width: z
      .enum(["full", "2/3", "1/2", "1/3", "1/4"])
      .optional()
      .describe("网格布局宽度，Markdown 默认 full，视图默认 1/2"),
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
    tile_id: id.describe("要替换的原视图瓦片 tile_id"),
    view_id: id.optional().describe("新视图 ID（与 run_id 互斥）"),
    run_id: id.optional().describe("用新查询保存并替换（与 view_id 互斥）"),
    presentation: saveViewInput.shape.presentation,
  })
  .refine(
    (t) => !!t.view_id !== !!t.run_id && (!t.presentation || !!t.run_id),
    "替换视图须指定 view_id 或 run_id 其中一项，只有 run_id 可指定展示方式",
  );
const BOARD_ACTIONS = ["create", "add_tile", "revise", "freeze_report", "archive"] as const;
type BoardAction = (typeof BOARD_ACTIONS)[number];

const boardFieldsShape = {
  revision: z
    .int()
    .positive()
    .optional()
    .describe("原件当前版本号（仅 revise 必填，由 catalog.inspect.boards 获取）"),
  replacements: z
    .array(replacement)
    .min(1)
    .max(MAX_BOARD_TILES)
    .optional()
    .describe("仅用于 revise：替换本页可用视图瓦片，不影响其他看板"),
  order: z
    .array(id)
    .min(2)
    .max(MAX_BOARD_TILES)
    .optional()
    .describe(
      "仅用于 revise：按最终阅读顺序列出全部原 tile_id 各一次（网格沿用原格位，不可用项保持原位）",
    ),
  edits: z
    .array(
      z.strictObject({
        tile_id: id.describe("文本瓦片 tile_id"),
        paragraph: z
          .int()
          .positive()
          .optional()
          .describe(
            "块内从 1 起的普通段落序号（对应 catalog.inspect.boards 返回的 paragraphs[].paragraph）；当 before 在该瓦片内唯一时可省略",
          ),
        before: markdownText.describe("完整原段 Markdown，用于校验未改动"),
        after: markdownText.describe("修改后的单段 Markdown"),
      }),
    )
    .min(1)
    .max(MAX_BOARD_TILES)
    .optional()
    .describe("仅用于 revise：润色或修订文字段落，须沿用原数据依据"),
  board_id: id.optional().describe("目标看板 ID（除 create 外均必填，create 不可传）"),
  title: id.trim().min(1).optional().describe("看板标题（仅 create 必填）"),
  description: z.string().max(2000).optional().describe("看板说明（仅 create 可选）"),
  preset: z
    .enum(["dashboard", "report"])
    .optional()
    .describe(
      '数据策略（仅 create 可选，默认 dashboard）："dashboard" 支持动态追踪，"report" 仅容纳锁定视图',
    ),
  layout_mode: BoardLayoutSchema.optional().describe(
    '排版方式（仅 create 可选）："grid" 网格按 width 排版，"document" 报告按顺序流式排版',
  ),
  visibility: z
    .enum(["private", "shared"])
    .optional()
    .describe(
      '可见范围（仅 create 可选，默认 "private"）："shared" 共享给其他成员——视图数据按查看者权限重新计算，但标题、说明与 Markdown 正文向所有查看者原样展示、不随权限裁剪，切勿写入超出共享范围的数据',
    ),
  tiles: z
    .array(tile)
    .max(MAX_BOARD_TILES)
    .optional()
    .describe(
      "瓦片列表（create 可选，add_tile 必填且非空），每项填 run_id、view_id 或 markdown 之一",
    ),
};
type BoardField = keyof typeof boardFieldsShape;
const BOARD_FIELDS = Object.keys(boardFieldsShape) as BoardField[];

const BOARD_ACTION_ALLOWED: Record<BoardAction, ReadonlySet<BoardField>> = {
  create: new Set(["title", "description", "preset", "layout_mode", "visibility", "tiles"]),
  add_tile: new Set(["board_id", "tiles"]),
  revise: new Set(["board_id", "revision", "edits", "replacements", "order"]),
  freeze_report: new Set(["board_id"]),
  archive: new Set(["board_id"]),
};

export const boardInput = z
  .strictObject({
    action: z
      .enum(BOARD_ACTIONS)
      .describe(
        "操作类型：create 创建、add_tile 追加瓦片、revise 修订原件（改文字/换视图/调序）、freeze_report 定稿报告、archive 归档",
      ),
    ...boardFieldsShape,
  })
  .superRefine((input, ctx) => {
    const allowed = BOARD_ACTION_ALLOWED[input.action];
    for (const field of BOARD_FIELDS) {
      if (input[field] !== undefined && !allowed.has(field)) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message:
            field === "visibility"
              ? "visibility 仅用于 create 创建看板；修改已有看板时沿用原可见范围，不能通过此参数更改"
              : `action="${input.action}" 不接受 ${field} 参数`,
        });
      }
    }
    if (input.action === "create") {
      if (!input.title) {
        ctx.addIssue({ code: "custom", path: ["title"], message: "create 必须提供看板标题 title" });
      }
      return;
    }
    if (!input.board_id) {
      ctx.addIssue({
        code: "custom",
        path: ["board_id"],
        message: `${input.action} 必须指定 board_id`,
      });
    }
    if (input.action === "add_tile" && !input.tiles?.length) {
      ctx.addIssue({ code: "custom", path: ["tiles"], message: "add_tile 须指定至少一个瓦片" });
    }
    if (input.action === "revise") {
      if (!input.revision) {
        ctx.addIssue({
          code: "custom",
          path: ["revision"],
          message: "revise 必须提供原件当前版本号 revision",
        });
      }
      if (!input.edits && !input.replacements && !input.order) {
        ctx.addIssue({
          code: "custom",
          message: "revise 至少指定 edits、replacements 或 order 之一",
        });
      }
    }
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
  const textIds = new Set(source.filter((tile) => tile.kind === "markdown").map((tile) => tile.id));
  if (edits.some((edit) => !textIds.has(edit.tile_id)))
    throw kernelErrors.validation("请选择当前页面中的文字内容");
  let offset = 0;
  const revisedText = new Map<string, ReturnType<typeof reviseParagraphs>["pieces"]>();
  const paragraphs = source.flatMap((tile, i) => {
    if (tile.kind !== "markdown" || !edits.length) return [];
    const raw = edits.filter((edit) => edit.tile_id === tile.id);
    if (!raw.length) {
      if (document) offset += boardParagraphs(tile.markdown_text).length;
      return [];
    }
    const revised = reviseParagraphs(tile, raw, document);
    revisedText.set(tile.id, revised.pieces);
    const shown = revised.edits.map((edit) => ({
      ...edit,
      kind: "paragraph" as const,
      position: document ? offset + edit.paragraph : i + 1,
    }));
    if (document) offset += revised.paragraphCount;
    return shown;
  });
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
      const parts = revisedText.get(id) ?? [{ markdown_text: tile.markdown_text }];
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
    mode: "revise" as const,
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
        if (board.revision !== revision)
          throw kernelErrors.conflict(
            BOARD_MOVED,
            "看板已更新，请重新调用 catalog({ inspect: { boards: [board_id] } }) 读取最新 revision 和正文后再提交修订。",
          );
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
