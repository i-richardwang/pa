import { randomUUID } from "node:crypto";
import type { ClockSpec, CrystalBoxPayload } from "@pa/kernel/protocol";
import { pointToDate, pointToStartDate, shiftDate } from "@pa/kernel";
import { z } from "zod";
import { PlatformError } from "../platform/errors.ts";
import type { Principal } from "../platform/principal.ts";
import {
  type ArtifactDrift,
  type ArtifactView,
  type ClockPin,
  isArtifactFullyLocked,
  viewLogic,
} from "../protocol/artifacts.ts";
import {
  type BoardBatchUpgrade,
  type BoardLayout,
  type BoardPreset,
  type BoardSummary,
  type BoardTileView,
  type BoardView,
  type BoardVisibility,
  boardLayout,
  BoardLayoutSchema,
  BoardChartStyleSchema,
  DocumentSpanSchema,
  GRID_COLUMNS,
  insertRow,
  isModelText,
  type MarkdownTile,
  MAX_BOARD_TEXT,
  MAX_BOARD_TILES,
  nextDocumentLayout,
  nextTileLayout,
  TileSizeSchema,
  type TileDriftComparison,
  type TileLayout,
  type TileRun,
  type TileUpgrade,
} from "../protocol/boards.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import { requestedId } from "./audit_service.ts";
import { sameProse, sharesBlock } from "./board_text.ts";
import type { OpenCard } from "./card_access.ts";
import { kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope } from "./execution.ts";
import {
  type ArtifactRunResult,
  clockInput,
  orgScopeInput,
  saveArtifactInput,
  upgradeTarget,
} from "./inputs.ts";
import type { KernelArtifactRecord } from "./records.ts";
import type { KernelService } from "./service.ts";
import { hasDrift } from "./views.ts";
import { lockedDraft, type ViewDraft } from "./view_service.ts";
import {
  commitWrite,
  type Guard,
  planWrite,
  type Wording,
  type WriteRequest,
} from "./write_plan.ts";

const entityId = z.string().min(1).max(200);

export const tileLayout = z
  .strictObject({
    x: z
      .number()
      .int()
      .min(0)
      .max(GRID_COLUMNS - 1),
    y: z.number().int().min(0),
    span: DocumentSpanSchema.optional(),
    ...TileSizeSchema.shape,
  })
  .refine((l) => l.x + l.w <= GRID_COLUMNS, "瓦片宽度超出 12 列网格，请调整 x 与 w 使 x + w ≤ 12");

const artifactTile = { kind: z.literal("artifact"), artifact_id: entityId, layout: tileLayout };
/** Whitespace is Markdown syntax and is part of the exact match used to retain authorship. */
export const markdownText = z
  .string()
  .min(1)
  .max(MAX_BOARD_TEXT)
  .refine((text) => !!text.trim(), "正文不能为空");
const markdownTile = {
  kind: z.literal("markdown"),
  markdown_text: markdownText,
  layout: tileLayout,
};
const preset = z.enum(["dashboard", "report"]);
const visibility = z.enum(["private", "shared"]);
const title = z.string().trim().min(1).max(200);

export const boardCreateInput = z.strictObject({
  title,
  description: z.string().max(2000).optional(),
  preset: preset.default("dashboard"),
  layout_mode: BoardLayoutSchema.optional(),
  chart_style: BoardChartStyleSchema.optional(),
  visibility: visibility.default("private"),
  tiles: z
    .array(
      z.discriminatedUnion("kind", [
        z.strictObject(artifactTile),
        /** `copy_of` names the tile the text was copied from, word for word. */
        z.strictObject({ ...markdownTile, copy_of: entityId.optional() }),
      ]),
    )
    .max(MAX_BOARD_TILES)
    .default([]),
});

/**
 * `tiles` replaces the whole layout; a tile keeps its identity by passing its existing `id`. A tile
 * whose view the owner cannot see may only be left out when `clear_unavailable` covers it: `true`
 * for all of them, or the ids of the ones to drop.
 */
export const boardUpdateInput = z.strictObject({
  revision: z.int().positive().optional(),
  clear_unavailable: z.union([z.boolean(), z.array(entityId).max(MAX_BOARD_TILES)]).optional(),
  title: title.optional(),
  description: z.string().max(2000).nullable().optional(),
  preset: preset.optional(),
  chart_style: BoardChartStyleSchema.nullable().optional(),
  visibility: visibility.optional(),
  tiles: z
    .array(
      z.discriminatedUnion("kind", [
        z.strictObject({ id: entityId.optional(), ...artifactTile }),
        z.strictObject({ kind: z.literal("retain"), id: entityId, layout: tileLayout }),
        z.strictObject({
          id: entityId.optional(),
          split_from: entityId.optional(),
          ...markdownTile,
        }),
      ]),
    )
    .max(MAX_BOARD_TILES)
    .optional(),
});

export const updateBoardRequest = z.strictObject({ id: entityId, patch: boardUpdateInput });

/** Saves a run as a view and shows it on a board: an existing one at the revision seen, or a new one. */
export const pinRunInput = z.strictObject({
  artifact: saveArtifactInput,
  size: TileSizeSchema,
  board: z.discriminatedUnion("kind", [
    z
      .strictObject({
        kind: z.literal("existing"),
        after_tile_id: entityId.optional(),
        document: z
          .strictObject({
            tiles: boardUpdateInput.shape.tiles.unwrap(),
            index: z.int().nonnegative(),
          })
          .refine(({ index, tiles }) => index <= tiles.length, "插入位置超出了文档范围")
          .optional(),
        id: entityId,
        revision: z.int().positive(),
      })
      .refine((t) => !(t.after_tile_id && t.document), "请选择一个插入位置"),
    boardCreateInput.omit({ tiles: true }).extend({ kind: z.literal("new") }),
  ]),
});

export const boardListInput = z.strictObject({
  scope: z.enum(["all", "mine", "shared"]).default("all"),
  search: z.string().max(200).optional(),
});

const tileRef = { board_id: entityId, tile_id: entityId };

/**
 * A viewport run: each `org_scope` clause is one more condition on the tile's saved view and never
 * widens it, `clock` is a one-off trial clock, and pin overrides follow artifact
 * run semantics.
 */
export const tileRunInput = z.strictObject({
  ...tileRef,
  org_scope: orgScopeInput,
  pin_mode: z.enum(["pinned", "latest"]).default("pinned"),
  vintage_override: z.enum(["pinned", "latest"]).optional(),
  clock_override: z.enum(["fixed", "relative"]).optional(),
  clock: clockInput.optional(),
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
  compare_to: z.enum(["yoy", "mom"]).optional(),
});
export const tileDriftInput = z.strictObject(tileRef);
export const tileUpgradeInput = z.strictObject({
  ...tileRef,
  target: upgradeTarget,
});

interface BoardRecord {
  revision: number;
  id: string;
  owner_id: string;
  title: string;
  description: string | null;
  preset: BoardPreset;
  layout_mode: BoardLayout;
  chart_style: string | null;
  visibility: BoardVisibility;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

type TileRecord = {
  id: string;
  layout: TileLayout;
  position: number;
  created_at: string;
} & TileContent;

type TileContent =
  | { kind: "artifact"; artifact_id: string }
  | ({ kind: "markdown" } & MarkdownTile);
type TileInput = TileContent & { id?: string; layout: TileLayout };
/** A tile to add: what it shows and how large; the board decides where it lands. */
export type NewTile = TileContent & { size: Pick<TileLayout, "w" | "h"> };

export type BoardCreateTile = z.output<typeof boardCreateInput>["tiles"][number];
type BoardDraft = Omit<z.output<typeof boardCreateInput>, "tiles">;
export type PatchTile =
  | (TileInput & { split_from?: string })
  | { kind: "retain"; id: string; layout: TileLayout };
type BoardPatch = Omit<z.output<typeof boardUpdateInput>, "tiles"> & {
  tiles?: readonly PatchTile[];
};
type BoardTarget = { id: string; revision: number; after_tile_id?: string } | BoardDraft;

/** Only the owner’s persisted source at the submitted revision can vouch for a split. */
function documentOrigins(
  existing: TileRecord[],
  next: readonly PatchTile[],
  mode: BoardLayout,
  revision?: number,
) {
  const origins = new Map<PatchTile, MarkdownTile>();
  const ids = new Set(next.map((t) => t.id));
  type Text = Extract<PatchTile, { kind: "markdown" }>;
  const texts = next.filter((t): t is Text => t.kind === "markdown");
  for (const id of new Set(texts.flatMap((t) => (t.split_from ? [t.split_from] : [])))) {
    const source = existing.find((t) => t.id === id);
    const parts = texts.filter((t) => t.id === id || t.split_from === id);
    if (
      mode !== "document" ||
      !revision ||
      source?.kind !== "markdown" ||
      !isModelText(source) ||
      parts[0]?.id !== id ||
      parts.some((t) => t.split_from && t.id) ||
      !sameProse(
        source.markdown_text,
        parts.map((t) => t.markdown_text),
      )
    )
      throw kernelErrors.validation("拆分的文字与本页原文不符，请重新读取后再试");
    for (const t of parts) origins.set(t, source);
  }
  if (mode !== "document" || !revision) return origins;
  // Undoing an insertion rejoins the same surviving row with its removed neighbours.
  for (const tile of texts) {
    if (!tile.id || origins.has(tile)) continue;
    const i = existing.findIndex((t) => t.id === tile.id);
    const source = existing[i];
    if (
      source?.kind !== "markdown" ||
      !isModelText(source) ||
      source.markdown_text === tile.markdown_text
    )
      continue;
    const fragments = [source.markdown_text];
    for (const row of existing.slice(i + 1)) {
      if (ids.has(row.id)) break;
      if (row.kind !== "markdown") continue;
      if (
        !isModelText(row) ||
        source.authored_publication_version !== row.authored_publication_version
      )
        break;
      fragments.push(row.markdown_text);
    }
    if (sameProse(tile.markdown_text, fragments)) origins.set(tile, source);
  }
  return origins;
}

export interface KernelBoardServiceOptions {
  db: SqliteDatabase;
  kernel: KernelService;
  now?: () => Date;
}

/** A board to freeze as it was read, with each live view it shows once. */
type Freezable = ReturnType<KernelBoardService["freezable"]>;
/** The locked copy of one of its views, and the card that proves it runs. */
interface LockedView {
  artifact_id: string;
  wording: Wording;
  view: ViewDraft;
  card: OpenCard;
}

/** One artifact's upgrade on one board, run and authorized before any pin moves. */
type PreparedUpgrade = Awaited<ReturnType<KernelService["queries"]["runUpgraded"]>> & {
  /** The tiles of the board that move to the upgraded artifact. */
  tileIds: readonly string[];
  /** The artifact those tiles show once the upgrade is applied. */
  upgradedId?: string;
};

/** Refuses a board of more tiles than one may hold. */
export function requireRoom(tiles: number): void {
  if (tiles > MAX_BOARD_TILES)
    throw kernelErrors.validation(`看板最多容纳 ${MAX_BOARD_TILES} 个瓦片`);
}

export const BOARD_MOVED = "看板刚在别处改过，请用最新内容再试一次";
const UNAVAILABLE_TILE = "这个视图已归档，或你没有查看权限";

function sameArtifactPins(a: KernelArtifactRecord, b: KernelArtifactRecord): boolean {
  return (
    a.updated_at === b.updated_at &&
    JSON.stringify(a.view_spec) === JSON.stringify(b.view_spec) &&
    JSON.stringify(a.logic_pin) === JSON.stringify(b.logic_pin) &&
    JSON.stringify(a.vintage_pin) === JSON.stringify(b.vintage_pin) &&
    JSON.stringify(a.clock_pin) === JSON.stringify(b.clock_pin)
  );
}

function toBoard(row: Record<string, unknown>): BoardRecord {
  return {
    id: String(row.id),
    revision: Number(row.revision),
    owner_id: String(row.owner_id),
    title: String(row.title),
    description: typeof row.description === "string" ? row.description : null,
    preset: row.preset === "report" ? "report" : "dashboard",
    layout_mode: BoardLayoutSchema.parse(row.layout_mode),
    chart_style: typeof row.chart_style === "string" ? row.chart_style : null,
    visibility: row.visibility === "shared" ? "shared" : "private",
    archived_at: typeof row.archived_at === "string" ? row.archived_at : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function textOrigin(row?: Record<string, unknown>) {
  return {
    ...(row?.model_authored === 1 && { model_authored: true as const }),
    ...(typeof row?.authored_publication_version === "string" && {
      authored_publication_version: row.authored_publication_version,
    }),
  };
}

function toTile(row: Record<string, unknown>): TileRecord {
  const base = {
    id: String(row.id),
    layout: JSON.parse(String(row.layout_json)) as TileLayout,
    position: Number(row.position),
    created_at: String(row.created_at),
  };
  return row.kind === "artifact"
    ? { ...base, kind: "artifact", artifact_id: String(row.artifact_id) }
    : {
        ...base,
        kind: "markdown",
        markdown_text: String(row.markdown_text),
        ...textOrigin(row),
      };
}

/** The card a replay produced; a rejected replay becomes one request error carrying diagnostics. */
function ranCard(result: ArtifactRunResult, failure: string): CrystalBoxPayload {
  if (!result.ok) throw kernelErrors.diagnostics(failure, result.diagnostics);
  return result.payload;
}

/**
 * Boards over three-pin artifacts: CRUD with shared-board containment, dashboard/report presets,
 * viewport reruns that only narrow the caller's grant, and pinned-versus-latest drift checks with
 * owner-only pin upgrades. Every run goes through `KernelService` under the caller's live scope.
 */
export class KernelBoardService {
  private readonly db: SqliteDatabase;
  private readonly kernel: KernelService;
  private readonly now: () => Date;

  constructor(options: KernelBoardServiceOptions) {
    this.db = options.db;
    this.kernel = options.kernel;
    this.now = options.now ?? (() => new Date());
  }

  async list(principal: Principal, rawFilter: unknown = {}): Promise<BoardSummary[]> {
    const { scope, search } = boardListInput.parse(rawFilter ?? {});
    const boards = (
      this.db
        .prepare(
          `SELECT * FROM kernel_board WHERE archived_at IS NULL AND (owner_id = ? OR visibility = 'shared')
             AND (? <> 'mine' OR owner_id = ?) AND (? <> 'shared' OR visibility = 'shared')
             AND instr(lower(title), lower(?)) > 0
           ORDER BY updated_at DESC, id`,
        )
        .all(principal.userId, scope, principal.userId, scope, search ?? "") as Record<
        string,
        unknown
      >[]
    ).map(toBoard);
    const tiles = this.tilesOf(boards.map((b) => b.id));
    const artifacts = await this.kernel.views.describeArtifacts(
      principal,
      artifactIds([...tiles.values()].flat()),
    );
    return boards.map((board) =>
      this.summary(principal, board, tiles.get(board.id) ?? [], artifacts),
    );
  }

  async get(principal: Principal, boardId: string): Promise<BoardView> {
    const board = this.readable(principal, boardId);
    const tiles = this.tilesOf([board.id]).get(board.id) ?? [];
    const { artifacts, org_sources, latest_org_sources } =
      await this.kernel.views.describeBoardArtifacts(principal, artifactIds(tiles));
    return {
      ...this.summary(principal, board, tiles, artifacts),
      ...(board.chart_style && {
        chart_style: BoardChartStyleSchema.parse(JSON.parse(board.chart_style)),
      }),
      org_sources,
      latest_org_sources,
      tiles: tiles.map((tile): BoardTileView => {
        if (tile.kind === "markdown") {
          const { created_at: _, ...markdown } = tile;
          return markdown;
        }
        const base = { id: tile.id, layout: tile.layout, position: tile.position };
        const artifact = artifacts.get(tile.artifact_id);
        return artifact
          ? {
              ...base,
              kind: "artifact",
              available: true,
              artifact_id: tile.artifact_id,
              artifact,
              has_drift: hasDrift(artifact.drift),
            }
          : { ...base, kind: "artifact", available: false, message: UNAVAILABLE_TILE };
      }),
    };
  }

  async create(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<BoardView> {
    return this.kernel.audit.audited(principal, envelope, { action: "board_create" }, async () => {
      const { tiles, ...board } = boardCreateInput.parse(rawInput);
      const id = this.createRecord(
        principal,
        board,
        tiles.map((tile) => (tile.kind === "markdown" ? this.textTile(principal, tile) : tile)),
      );
      return { value: await this.get(principal, id), audit: { target_id: id } };
    });
  }
  /** Text as asked for; a true copy of a tile the caller may read keeps the publication of that one. */
  private textTile(
    principal: Principal,
    { copy_of, ...tile }: Extract<BoardCreateTile, { kind: "markdown" }>,
  ): TileInput {
    const row = copy_of
      ? (this.db
          .prepare(
            `SELECT t.authored_publication_version, t.model_authored FROM kernel_board_tile t
             JOIN kernel_board b ON b.id = t.board_id
             WHERE t.id = ? AND t.markdown_text = ?
               AND (b.owner_id = ? OR (b.visibility = 'shared' AND b.archived_at IS NULL))`,
          )
          .get(copy_of, tile.markdown_text, principal.userId) as
          | Record<string, unknown>
          | undefined)
      : undefined;
    return { ...tile, ...textOrigin(row) };
  }

  private createRecord(principal: Principal, input: BoardDraft, tiles: readonly TileInput[]) {
    this.checkTiles(principal, tiles, input.visibility, input.preset);
    const id = randomUUID();
    const at = this.now().toISOString();
    this.kernel.work.atomic(() => {
      this.db
        .prepare(
          "INSERT INTO kernel_board(id, owner_id, title, description, preset, layout_mode, chart_style, visibility, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          id,
          principal.userId,
          input.title,
          input.description ?? null,
          input.preset,
          boardLayout(input),
          input.chart_style ? JSON.stringify(input.chart_style) : null,
          input.visibility,
          at,
          at,
        );
      this.writeTiles(id, tiles, new Map(), at);
    });
    return id;
  }

  async update(
    principal: Principal,
    boardId: string,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<BoardView> {
    const entry = { action: "board_update", target_id: boardId };
    return this.kernel.audit.audited(principal, envelope, entry, async () => {
      const input = boardUpdateInput.parse(rawInput);
      await this.refuseHiddenLoss(principal, boardId, input);
      return { value: await this.get(principal, this.updateRecord(principal, boardId, input)) };
    });
  }

  /** The owner never loses a tile the board shows as unavailable without having asked to. */
  private async refuseHiddenLoss(
    principal: Principal,
    boardId: string,
    { tiles, clear_unavailable: clear }: z.output<typeof boardUpdateInput>,
  ) {
    const board = this.owned(principal, boardId);
    if (!tiles || clear === true) return;
    const cleared = new Set(clear || []);
    const dropped = (this.tilesOf([board.id]).get(board.id) ?? []).filter(
      (old) =>
        old.kind === "artifact" &&
        !cleared.has(old.id) &&
        !tiles.some(
          (t) =>
            t.id === old.id &&
            (t.kind === "retain" || (t.kind === "artifact" && t.artifact_id === old.artifact_id)),
        ),
    );
    if (dropped.length === 0) return;
    const ids = artifactIds(dropped);
    const visible = await this.kernel.views.describeArtifacts(principal, ids);
    if (ids.some((id) => !visible.has(id)))
      throw kernelErrors.conflict("有视图已不可用，请先移出再保存");
  }

  /** Apply an approved revision under the same write lock as any views it creates. */
  applyRevision(principal: Principal, board: BoardView, tiles: readonly PatchTile[]) {
    return this.updateRecord(principal, board.id, { revision: board.revision, tiles });
  }

  private updateRecord(principal: Principal, boardId: string, input: BoardPatch) {
    const board = this.owned(principal, boardId);
    const existing = this.tilesOf([board.id]).get(board.id) ?? [];
    if (input.revision !== undefined && board.revision !== input.revision)
      throw kernelErrors.conflict(BOARD_MOVED);
    const nextVisibility = input.visibility ?? board.visibility;
    const nextPreset = input.preset ?? board.preset;
    if (board.preset === "report" && nextPreset !== board.preset)
      throw kernelErrors.conflict("已定稿，不能改回动态追踪");
    const known = new Map(existing.map((t) => [t.id, t.created_at]));
    if (input.tiles) {
      const ids = input.tiles.flatMap((t) => (t.id ? [t.id] : []));
      if (ids.some((id) => !known.has(id)))
        throw kernelErrors.validation("瓦片 id 只能引用本看板已有的瓦片，新瓦片请省略 id");
      if (new Set(ids).size !== ids.length) throw kernelErrors.validation("瓦片 id 不能重复");
    }
    const origins = input.tiles
      ? documentOrigins(existing, input.tiles, board.layout_mode, input.revision)
      : undefined;
    const tiles = input.tiles?.map((t): TileInput => {
      const old = existing.find((o) => o.id === t.id);
      if (t.kind === "markdown") {
        const origin = origins?.get(t);
        if (origin)
          return {
            kind: "markdown",
            id: t.id,
            layout: t.layout,
            markdown_text: t.markdown_text,
            model_authored: true,
            ...(origin.authored_publication_version && {
              authored_publication_version: origin.authored_publication_version,
            }),
          };
        if (
          old?.kind === "markdown" &&
          isModelText(old) &&
          (t.markdown_text === old.markdown_text || sharesBlock(old.markdown_text, t.markdown_text))
        )
          return { ...old, layout: t.layout, markdown_text: t.markdown_text };
      }
      if (t.kind !== "retain") return t;
      if (old?.kind !== "artifact") throw kernelErrors.validation("保留的视图必须属于当前看板");
      return { id: old.id, kind: "artifact", artifact_id: old.artifact_id, layout: t.layout };
    });
    if (tiles || nextVisibility !== board.visibility || nextPreset !== board.preset)
      this.checkTiles(
        principal,
        (tiles ?? existing).filter(
          (t) =>
            nextVisibility !== board.visibility ||
            nextPreset !== board.preset ||
            t.kind !== "artifact" ||
            !existing.some(
              (old) =>
                old.kind === "artifact" && old.id === t.id && old.artifact_id === t.artifact_id,
            ),
        ),
        nextVisibility,
        nextPreset,
      );
    const at = this.now().toISOString();
    this.kernel.work.atomic(() => {
      const updated = this.db
        .prepare(
          "UPDATE kernel_board SET revision=revision+1,title = ?, description = ?, preset = ?, visibility = ?, chart_style = ?, updated_at = ? WHERE id = ? AND owner_id = ? AND revision=? RETURNING id",
        )
        .get(
          input.title ?? board.title,
          input.description === undefined ? board.description : input.description,
          nextPreset,
          nextVisibility,
          input.chart_style === undefined
            ? board.chart_style
            : input.chart_style === null
              ? null
              : JSON.stringify(input.chart_style),
          at,
          board.id,
          principal.userId,
          input.revision ?? board.revision,
        );
      if (!updated) throw kernelErrors.conflict(BOARD_MOVED);
      if (tiles) {
        this.db.prepare("DELETE FROM kernel_board_tile WHERE board_id = ?").run(board.id);
        this.writeTiles(board.id, tiles, known, at);
      }
    });
    return board.id;
  }

  /**
   * Adds tiles after those a board already shows, or creates the board with them; returns its id.
   * Run it in the transaction that saves the views it adds.
   */
  addTiles(principal: Principal, target: BoardTarget, additions: readonly NewTile[]): string {
    const layoutMode =
      "id" in target ? this.owned(principal, target.id).layout_mode : boardLayout(target);
    let tiles: TileInput[] =
      "id" in target
        ? (this.tilesOf([target.id]).get(target.id) ?? []).map(
            ({ position: _, created_at: __, ...tile }) => tile,
          )
        : [];
    requireRoom(tiles.length + additions.length);
    if (additions.some((t) => t.kind === "markdown" && t.markdown_text.length > MAX_BOARD_TEXT))
      throw kernelErrors.validation(`一段文字最多 ${MAX_BOARD_TEXT} 字，请拆开后再放入看板`);
    const after = "id" in target ? target.after_tile_id : undefined;
    const index = after === undefined ? tiles.length : tiles.findIndex((t) => t.id === after) + 1;
    if (after && !index) throw kernelErrors.conflict(BOARD_MOVED);

    if (layoutMode === "document") {
      for (const [offset, { size, ...tile }] of additions.entries())
        tiles.splice(index + offset, 0, { ...tile, layout: nextDocumentLayout(tiles, size.h) });
    } else if (after) {
      for (const { size, ...tile } of additions.toReversed())
        tiles = insertRow(tiles, { ...tile, layout: { x: 0, y: 0, ...size } }, after);
    } else {
      for (const { size, ...tile } of additions)
        tiles.push({ ...tile, layout: nextTileLayout(tiles, size) });
    }
    return "id" in target
      ? this.updateRecord(principal, target.id, { revision: target.revision, tiles })
      : this.createRecord(principal, target, tiles);
  }

  /** Saves one of the caller's runs as a view and shows it on a board: both happen, or neither. */
  async pinRun(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<BoardView> {
    const raw = Object(rawInput) as { artifact?: unknown; board?: unknown };
    const entry = {
      action: "board_pin",
      target_id: requestedId(raw.board, "id"),
      run_id: requestedId(raw.artifact, "run_id"),
    };
    return this.kernel.audit.audited(principal, envelope, entry, async () => {
      const { artifact, size, board } = pinRunInput.parse(rawInput);
      const { save } = await this.kernel.views.prepareSave(principal, artifact, envelope);
      if (board.kind === "existing" && board.document) {
        const current = this.owned(principal, board.id);
        if (current.layout_mode !== "document")
          throw kernelErrors.validation("只有文档排版支持在正文中插入视图");
        if (current.revision !== board.revision) throw kernelErrors.conflict(BOARD_MOVED);
        requireRoom(board.document.tiles.length + 1);
        await this.refuseHiddenLoss(principal, board.id, board.document);
      }
      const { boardId, audit } = this.kernel.work.atomic(() => {
        envelope.signal?.throwIfAborted();
        const saved = save();
        const tile = { kind: "artifact" as const, artifact_id: saved.value.id };
        if (board.kind === "existing" && board.document) {
          const { tiles, index } = board.document;
          const inserted = { ...tile, layout: nextDocumentLayout(tiles, size.h) };
          const boardId = this.updateRecord(principal, board.id, {
            revision: board.revision,
            tiles: tiles.toSpliced(index, 0, inserted),
          });
          return { boardId, audit: saved.audit };
        }
        return {
          boardId: this.addTiles(principal, board, [{ ...tile, size }]),
          audit: saved.audit,
        };
      });
      return {
        value: await this.get(principal, boardId),
        audit: { ...audit, target_id: boardId },
      };
    });
  }

  /** The caller's own board leaving every list, for its readers too. */
  archival(principal: Principal, boardId: string): WriteRequest<BoardView> {
    return {
      entry: { action: "board_archive", target_id: boardId },
      plan: async () => {
        const { id, revision, title } = this.owned(principal, boardId);
        const base = { target_kind: "board", target_id: id } as const;
        return planWrite({
          kind: "archive",
          effect: "destructive",
          base,
          guards: [this.revisionGuard(principal, { id, revision })],
          wording: { title },
          editable: [],
          describe: () => ({
            ...base,
            target_title: title,
            consequences: [
              "从列表中消失，共享成员也打不开，且无法在控制台恢复。",
              "其中的视图不受影响。",
            ],
          }),
          store: ({ target_id }) => {
            const at = this.now().toISOString();
            this.db
              .prepare(
                "UPDATE kernel_board SET revision=revision+1,archived_at = ?, updated_at = ? WHERE id = ? AND owner_id = ?",
              )
              .run(at, at, target_id, principal.userId);
            return { value: () => this.get(principal, target_id) };
          },
        });
      },
    };
  }

  archive(
    principal: Principal,
    boardId: string,
    envelope: ExecutionEnvelope = {},
  ): Promise<BoardView> {
    return commitWrite(this.kernel, principal, envelope, this.archival(principal, boardId));
  }

  /**
   * One-click report: every unlocked artifact tile is copy-on-write frozen into a new fully locked
   * artifact owned by the board owner and repointed only on this board, so shared or cross-board
   * live artifacts stay untouched.
   */
  freezing(principal: Principal, boardId: string): WriteRequest<BoardView> {
    return {
      entry: { action: "board_freeze", target_id: boardId },
      plan: async (envelope) => {
        const source = this.freezable(principal, boardId);
        const { id, revision, title } = source.board;
        const live = source.artifacts.filter((a) => !isArtifactFullyLocked(a));
        const locked = await this.lock(principal, source, live, envelope);
        return planWrite({
          kind: "freeze",
          effect: "mutate",
          base: { board_id: id, views: locked.map(({ card: _, ...view }) => view) },
          guards: [
            this.revisionGuard(principal, { id, revision }),
            ...source.artifacts.map((a) => this.kernel.views.artifactGuard(principal, a)),
          ],
          wording: { title },
          editable: [],
          describe: () => ({
            board_id: id,
            board_title: title,
            consequences: ["固定视图口径、数据和时点，保留页面排版。定稿后无法改回动态追踪。"],
          }),
          store: ({ views }) => {
            const frozen = views.map((view, i) => ({ ...view, card: locked[i]!.card }));
            const report = this.freeze(principal, source, frozen);
            return { value: () => this.get(principal, report) };
          },
        });
      },
    };
  }

  freezeAsReport(principal: Principal, boardId: string, envelope: ExecutionEnvelope = {}) {
    return commitWrite(this.kernel, principal, envelope, this.freezing(principal, boardId));
  }
  cloneFreeze(
    principal: Principal,
    boardId: string,
    input: { title?: string } = {},
    envelope: ExecutionEnvelope = {},
  ) {
    const entry = { action: "board_clone_freeze", target_id: boardId };
    return this.kernel.audit.audited(principal, envelope, entry, async () => {
      const clone = z.strictObject({ title: title.optional() }).parse(input);
      const source = this.freezable(principal, boardId);
      if (source.board.preset !== "dashboard")
        throw kernelErrors.validation("只能从未定稿的页面另存定稿");
      const locked = await this.lock(principal, source, source.artifacts, envelope);
      const report = this.freeze(principal, source, locked, clone);
      return { value: await this.get(principal, report), audit: { target_id: report } };
    });
  }
  /** The caller's board with the live views it shows, each once; one it lost blocks a freeze. */
  private freezable(principal: Principal, boardId: string) {
    const board = this.owned(principal, boardId);
    const tiles = this.tilesOf([board.id]).get(board.id) ?? [];
    const artifacts = [...new Set(artifactIds(tiles))].map((id) => {
      const artifact = this.kernel.views.findArtifact(principal, id);
      if (!artifact || artifact.archived_at)
        throw kernelErrors.conflict("看板包含已归档或无权访问的视图，请移除后再定稿");
      return artifact;
    });
    return { board, tiles, artifacts };
  }

  /**
   * Resolves the locked copy of each of `artifacts`: its logic, its data and its points in time as
   * the view shows them now. One that cannot run now leaves nothing to lock and refuses the whole.
   */
  private async lock(
    principal: Principal,
    { board }: Freezable,
    artifacts: readonly KernelArtifactRecord[],
    envelope: ExecutionEnvelope,
  ): Promise<LockedView[]> {
    const budgeted = this.kernel.gate.budgeted(envelope);
    const locked: LockedView[] = [];
    for (const { id: artifact_id, title, description } of artifacts) {
      const { value: replayed } = await this.kernel.queries.replayArtifact(
        principal,
        { artifact_id },
        {},
        budgeted,
      );
      const { run_id } = ranCard(
        replayed,
        `卡片「${title}」无法在当前权限与治理策略下运行，无法定稿`,
      );
      const card = await this.kernel.cards.open(principal, run_id, { envelope: budgeted });
      const wording = { title, ...(description && { description }) };
      locked.push({ artifact_id, wording, view: lockedDraft(card, board.visibility), card });
    }
    return locked;
  }

  /**
   * Stores the locked copies in place of what `source` shows, unless any of it changed since;
   * returns the id of the report.
   */
  private freeze(
    principal: Principal,
    { board, tiles, artifacts }: Freezable,
    locked: readonly LockedView[],
    clone?: { title?: string },
  ): string {
    const target = clone ? randomUUID() : board.id;
    const at = this.now().toISOString();
    this.kernel.work.atomic(() => {
      const liveBoard = this.owned(principal, board.id);
      if (liveBoard.revision !== board.revision) throw kernelErrors.conflict(BOARD_MOVED);
      for (const artifact of artifacts) {
        const current = this.kernel.views.findArtifact(principal, artifact.id);
        if (!current || current.archived_at || !sameArtifactPins(current, artifact))
          throw kernelErrors.conflict("看板里的视图刚在别处改过，请用最新内容再试一次");
      }

      if (clone) {
        this.db
          .prepare(
            "INSERT INTO kernel_board(id,owner_id,title,description,preset,layout_mode,chart_style,visibility,created_at,updated_at) VALUES(?,?,?,?,'report',?,?,?,?,?)",
          )
          .run(
            target,
            principal.userId,
            clone.title ?? `${board.title.slice(0, 194)} · 定稿`,
            board.description,
            board.layout_mode,
            board.chart_style,
            board.visibility,
            at,
            at,
          );
        this.writeTiles(
          target,
          tiles.map(({ id: _, ...tile }) => tile),
          new Map(),
          at,
        );
      }
      for (const { artifact_id, wording, view, card } of locked) {
        const frozen = this.kernel.views.insertDraft(principal, card, view, wording);
        this.db
          .prepare(
            "UPDATE kernel_board_tile SET artifact_id = ? WHERE board_id = ? AND kind = 'artifact' AND artifact_id = ?",
          )
          .run(frozen.id, target, artifact_id);
      }
      const finalTiles = this.tilesOf([target]).get(target) ?? [];
      for (const tile of finalTiles) {
        if (tile.kind !== "artifact") continue;
        const finalArtifact = this.kernel.views.findArtifact(principal, tile.artifact_id);
        if (!finalArtifact || finalArtifact.archived_at || !isArtifactFullyLocked(finalArtifact))
          throw kernelErrors.conflict("仍存在未锁定或已失效的视图，无法定稿，请刷新后重试");
      }
      if (!clone)
        this.db
          .prepare(
            "UPDATE kernel_board SET revision=revision+1,preset = 'report', updated_at = ? WHERE id = ? AND owner_id = ?",
          )
          .run(at, board.id, principal.userId);
    });
    return target;
  }

  /**
   * Runs an artifact tile for the viewport; the board and the artifact's pins stay unchanged.
   * `compare_to` adds the reference period, or the reason it cannot run.
   */
  async runTile(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<TileRun> {
    const entry = { action: "board_tile_run", target_id: requestedId(rawInput, "board_id") };
    return this.kernel.audit.audited(principal, envelope, entry, async () => {
      const input = tileRunInput.parse(rawInput);
      const { tile, artifact } = this.artifactTile(principal, input.board_id, input.tile_id);
      const { value: result, audit } = await this.kernel.queries.replayArtifact(
        principal,
        {
          artifact_id: artifact.id,
          pin_mode: input.pin_mode,
          vintage_override: input.vintage_override,
          ...(input.clock_override && { clock_override: input.clock_override }),
          clock: input.month ? boardMonthClock(artifact.clock_pin, input.month) : input.clock,
        },
        { org_scope: input.org_scope, compare_to: input.compare_to },
        envelope,
      );
      const payload = ranCard(result, "卡片无法在当前权限与治理策略下运行");
      const drift = await this.driftOf(principal, artifact.id);
      const { resolved_pins } = result;
      return {
        value: { tile_id: tile.id, artifact_id: artifact.id, payload, drift, resolved_pins },
        audit,
      };
    });
  }

  /**
   * Compares the tile under its saved pin modes against latest logic and vintage at the same
   * resolved clock, isolating logic and vintage drift cleanly.
   */
  async compareTileDrift(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<TileDriftComparison> {
    const entry = { action: "board_tile_drift", target_id: requestedId(rawInput, "board_id") };
    return this.kernel.audit.audited(principal, envelope, entry, async () => {
      const input = tileDriftInput.parse(rawInput);
      const { tile, artifact } = this.artifactTile(principal, input.board_id, input.tile_id);
      const { value: compared, audit } = await this.kernel.queries.driftArtifact(
        principal,
        artifact.id,
        envelope,
      );
      return { value: { tile_id: tile.id, artifact_id: artifact.id, ...compared }, audit };
    });
  }

  /**
   * Moves the tile artifact's logic and/or vintage pin to latest after a run proves the target is
   * admissible under current governance. Every other live tile keeps the pins it shows: an artifact
   * one of them shares, on this board or another, is copied for this tile first.
   */
  async upgradeTilePin(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<TileUpgrade> {
    const entry = { action: "board_tile_upgrade", target_id: requestedId(rawInput, "board_id") };
    return this.kernel.audit.audited(principal, envelope, entry, async () => {
      const { board_id, tile_id, target } = tileUpgradeInput.parse(rawInput);
      const board = this.owned(principal, board_id);
      const { artifact } = this.artifactTile(principal, board_id, tile_id);
      const upgrade = await this.kernel.queries.runUpgraded(principal, artifact, target, envelope);
      const change: PreparedUpgrade = { ...upgrade, tileIds: [tile_id] };
      this.applyUpgrades(principal, board, [change]);
      const { payload } = change;
      const [tile] = await this.describeUpgrade(principal, change);
      return {
        value: tile!,
        audit: {
          run_id: payload.run_id,
          ...viewLogic(payload.view_spec),
          publication_version: payload.publication_version,
        },
      };
    });
  }

  /**
   * Upgrades every drifted tile of the caller's board in one board revision. Tiles showing one
   * artifact upgrade together, so only another owner or another board makes it a copy. An artifact
   * whose upgraded card cannot run stays on its pins without holding back the others.
   */
  async batchUpgradeDrift(
    principal: Principal,
    boardId: string,
    envelope: ExecutionEnvelope = {},
  ): Promise<BoardBatchUpgrade> {
    const entry = { action: "board_upgrade_drift", target_id: boardId };
    return this.kernel.audit.audited(principal, envelope, entry, async () => ({
      value: await this.upgradeDrifted(principal, boardId, envelope),
    }));
  }

  private async upgradeDrifted(
    principal: Principal,
    boardId: string,
    envelope: ExecutionEnvelope,
  ): Promise<BoardBatchUpgrade> {
    const board = this.owned(principal, boardId);
    const drifted = (await this.get(principal, boardId)).tiles.flatMap((tile) =>
      tile.kind === "artifact" && tile.available && tile.has_drift ? [tile] : [],
    );
    const budgeted = this.kernel.gate.budgeted(envelope);
    const changes: PreparedUpgrade[] = [];
    const failures: BoardBatchUpgrade["failures"] = [];
    for (const [artifactId, tiles] of Map.groupBy(drifted, (tile) => tile.artifact_id)) {
      try {
        const [{ id }] = tiles as [(typeof tiles)[number]];
        const { artifact } = this.artifactTile(principal, boardId, id);
        if (artifact.id !== artifactId)
          throw kernelErrors.conflict("看板里的视图刚在别处改过，请用最新内容再试一次");
        const tileIds = tiles.map((tile) => tile.id);
        const upgrade = await this.kernel.queries.runUpgraded(
          principal,
          artifact,
          "both",
          budgeted,
        );
        changes.push({ ...upgrade, tileIds });
      } catch (error) {
        if (!(error instanceof PlatformError)) throw error;
        for (const tile of tiles)
          failures.push({ tile_id: tile.id, title: tile.artifact.title, message: error.message });
      }
    }
    if (changes.length) this.applyUpgrades(principal, board, changes);
    const upgraded = await Promise.all(changes.map((c) => this.describeUpgrade(principal, c)));
    const position = new Map(drifted.map((tile, i) => [tile.id, i]));
    const tiles = upgraded
      .flat()
      .toSorted((a, b) => position.get(a.tile_id)! - position.get(b.tile_id)!);
    return {
      tiles,
      failures,
      summary: {
        drifted: drifted.length,
        upgraded: tiles.length,
        copied: tiles.filter((tile) => tile.copied).length,
        skipped: failures.length,
      },
    };
  }

  private applyUpgrades(
    principal: Principal,
    board: BoardRecord,
    changes: readonly PreparedUpgrade[],
  ) {
    this.kernel.work.atomic(() => {
      const row = this.db
        .prepare(
          "UPDATE kernel_board SET revision=revision+1,updated_at=? WHERE id=? AND owner_id=? AND revision=? RETURNING id",
        )
        .get(this.now().toISOString(), board.id, principal.userId, board.revision);
      if (!row) throw kernelErrors.conflict(BOARD_MOVED);
      for (const change of changes) this.applyUpgrade(principal, board.id, change);
    });
  }

  private applyUpgrade(principal: Principal, boardId: string, change: PreparedUpgrade): void {
    const { artifact, tileIds, card, logic, vintage } = change;
    const board = this.owned(principal, boardId);
    const tiles = new Map((this.tilesOf([boardId]).get(boardId) ?? []).map((t) => [t.id, t]));
    for (const id of tileIds) {
      const tile = tiles.get(id);
      if (tile?.kind !== "artifact" || tile.artifact_id !== artifact.id)
        throw kernelErrors.conflict("看板里的视图刚在别处改过，请用最新内容再试一次");
    }
    const live = this.kernel.views.findArtifact(principal, artifact.id);
    if (!live || live.archived_at || !sameArtifactPins(live, artifact))
      throw kernelErrors.conflict("看板里的视图刚在别处改过，请用最新内容再试一次");
    const upgrading = JSON.stringify(tileIds);
    const shownElsewhere =
      this.db
        .prepare(
          "SELECT 1 FROM kernel_board_tile t JOIN kernel_board b ON b.id = t.board_id WHERE t.artifact_id = ? AND t.id NOT IN (SELECT value FROM json_each(?)) AND b.archived_at IS NULL LIMIT 1",
        )
        .get(artifact.id, upgrading) != null;
    const copyOnWrite = artifact.owner_id !== principal.userId || shownElsewhere;
    change.upgradedId = this.kernel.views.upgrade(principal, artifact, card, board, {
      copyOnWrite,
      logic,
      vintage,
    });
    if (copyOnWrite)
      this.db
        .prepare(
          "UPDATE kernel_board_tile SET artifact_id=? WHERE board_id=? AND id IN (SELECT value FROM json_each(?))",
        )
        .run(change.upgradedId, boardId, upgrading);
  }

  private async describeUpgrade(
    principal: Principal,
    { artifact: from, tileIds, upgradedId, payload, resolved_pins }: PreparedUpgrade,
  ): Promise<TileUpgrade[]> {
    const views = await this.kernel.views.describeArtifacts(principal, [upgradedId!]);
    const artifact = views.get(upgradedId!)!;
    const copied = upgradedId !== from.id;
    return tileIds.map((tile_id) => ({ tile_id, artifact, copied, payload, resolved_pins }));
  }

  private summary(
    principal: Principal,
    board: BoardRecord,
    tiles: readonly TileRecord[],
    artifacts: ReadonlyMap<string, ArtifactView>,
  ): BoardSummary {
    return {
      id: board.id,
      revision: board.revision,
      title: board.title,
      ...(board.description && { description: board.description }),
      preset: board.preset,
      layout_mode: board.layout_mode,
      visibility: board.visibility,
      owner: board.owner_id === principal.userId ? "self" : "shared",
      archived: board.archived_at !== null,
      tile_count: tiles.length,
      composition: tiles.map((t) => ({ id: t.id, kind: t.kind, layout: t.layout })),
      has_drift: tiles.some((t) => {
        const view = t.kind === "artifact" ? artifacts.get(t.artifact_id) : undefined;
        return !!view && hasDrift(view.drift);
      }),
      created_at: board.created_at,
      updated_at: board.updated_at,
    };
  }

  /** Owner's boards, archived included, and shared live boards; anything else reads as missing. */
  private readable(principal: Principal, boardId: string): BoardRecord {
    const row = this.db
      .prepare(
        "SELECT * FROM kernel_board WHERE id = ? AND (owner_id = ? OR (visibility = 'shared' AND archived_at IS NULL))",
      )
      .get(boardId, principal.userId) as Record<string, unknown> | undefined | null;
    if (!row) throw kernelErrors.notFound("看板不存在或无权访问");
    return toBoard(row);
  }

  /** The caller's own board as it was last changed; refuses one that is archived by then. */
  revisionGuard(
    principal: Principal,
    { id, revision }: Pick<BoardRecord, "id" | "revision">,
  ): Guard<number> {
    return { planned: revision, now: () => this.owned(principal, id).revision };
  }

  private owned(principal: Principal, boardId: string): BoardRecord {
    const board = this.readable(principal, boardId);
    if (board.owner_id !== principal.userId)
      throw kernelErrors.forbidden("只有看板所有者可以修改该看板");
    if (board.archived_at) throw kernelErrors.conflict("看板已归档，无法修改");
    return board;
  }

  private artifactTile(
    principal: Principal,
    boardId: string,
    tileId: string,
  ): { tile: Extract<TileRecord, { kind: "artifact" }>; artifact: KernelArtifactRecord } {
    const board = this.readable(principal, boardId);
    const tile = this.tilesOf([board.id])
      .get(board.id)
      ?.find((t) => t.id === tileId);
    if (!tile) throw kernelErrors.notFound("看板视图不存在");
    if (tile.kind !== "artifact") throw kernelErrors.validation("只有视图瓦片可以运行");
    const artifact = this.kernel.views.findArtifact(principal, tile.artifact_id);
    if (!artifact || artifact.archived_at) throw kernelErrors.notFound(UNAVAILABLE_TILE);
    return { tile, artifact };
  }

  private async driftOf(principal: Principal, artifactId: string): Promise<ArtifactDrift> {
    const view = (await this.kernel.views.describeArtifacts(principal, [artifactId])).get(
      artifactId,
    );
    if (!view) throw kernelErrors.notFound(UNAVAILABLE_TILE);
    return view.drift;
  }

  /**
   * Every artifact tile must be readable and live for the owner, a shared board may only hold
   * shared artifacts, and a report board may only hold fully locked artifacts.
   */
  private checkTiles(
    principal: Principal,
    tiles: readonly (TileInput | TileRecord)[],
    boardVisibility: BoardVisibility,
    boardPreset: BoardPreset,
  ): void {
    for (const tile of tiles) {
      if (tile.kind !== "artifact") continue;
      const artifact = this.kernel.views.findArtifact(principal, tile.artifact_id);
      if (!artifact) throw kernelErrors.notFound(`分析视图「${tile.artifact_id}」不存在或无权访问`);
      this.checkArtifact(artifact, boardVisibility, boardPreset);
    }
  }

  checkArtifact(
    artifact: ArtifactView | KernelArtifactRecord,
    boardVisibility: BoardVisibility,
    boardPreset: BoardPreset,
  ) {
    if ("archived" in artifact ? artifact.archived : artifact.archived_at)
      throw kernelErrors.conflict(`视图「${artifact.title}」已归档，不能放入看板`);
    if (boardVisibility === "shared" && artifact.visibility === "private")
      throw kernelErrors.conflict(
        `共享看板不能包含私有视图「${artifact.title}」；请先将该视图另存为团队共享，或将看板设为仅自己可见`,
      );
    if (boardPreset === "report" && !isArtifactFullyLocked(artifact))
      throw kernelErrors.conflict("已定稿的页面只能放固定不变的视图，请先将视图保存为快照");
  }

  private writeTiles(
    boardId: string,
    tiles: readonly TileInput[],
    createdAt: ReadonlyMap<string, string>,
    at: string,
  ): void {
    const insert = this.db.prepare(
      "INSERT INTO kernel_board_tile(id, board_id, kind, artifact_id, markdown_text, authored_publication_version, model_authored, layout_json, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    tiles.forEach((tile, position) => {
      const id = tile.id ?? randomUUID();
      insert.run(
        id,
        boardId,
        tile.kind,
        tile.kind === "artifact" ? tile.artifact_id : null,
        tile.kind === "markdown" ? tile.markdown_text : null,
        (tile.kind === "markdown" && tile.authored_publication_version) || null,
        tile.kind === "markdown" && isModelText(tile) ? 1 : 0,
        JSON.stringify(tile.layout),
        position,
        createdAt.get(id) ?? at,
      );
    });
  }

  private tilesOf(boardIds: readonly string[]): Map<string, TileRecord[]> {
    const rows = this.db
      .prepare(
        "SELECT * FROM kernel_board_tile WHERE board_id IN (SELECT value FROM json_each(?)) ORDER BY board_id, position, id",
      )
      .all(JSON.stringify(boardIds)) as Record<string, unknown>[];
    const byBoard = new Map<string, TileRecord[]>();
    for (const row of rows) {
      const boardId = String(row.board_id);
      byBoard.set(boardId, [...(byBoard.get(boardId) ?? []), toTile(row)]);
    }
    return byBoard;
  }
}

function artifactIds(tiles: readonly TileRecord[]): string[] {
  return tiles.flatMap((t) => (t.kind === "artifact" ? [t.artifact_id] : []));
}

const PERIOD_MONTHS = { week: 1, month: 1, quarter: 3, year: 12 };
const periodMonths = (point: string) =>
  /^\d{4}$/.test(point) ? 12 : /^\d{4}-Q[1-4]$/.test(point) ? 3 : 1;
const monthOrdinal = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));

/** Moves a point literal by whole months of its own granularity: a year stays a year. */
function shiftPoint(point: string, months: number): string {
  const moved = shiftDate(pointToStartDate(point), months, "month");
  const period = periodMonths(point);
  if (period === 12) return moved.slice(0, 4);
  if (period === 3) return `${moved.slice(0, 4)}-Q${Math.ceil(Number(moved.slice(5, 7)) / 3)}`;
  return moved.slice(0, point.length);
}

/**
 * The clock a tile shows when its board is set to `month`. A trailing window ends at that month.
 * Any other clock moves as a whole, by full periods of its own granularity, so that its last
 * period is the latest one ending within that month.
 */
export function boardMonthClock(pin: ClockPin, month: string): ClockSpec {
  const spec = pin.clock_spec;
  const trailing =
    pin.mode === "relative" && pin.relative?.kind === "trailing" ? pin.relative : undefined;
  if (trailing) {
    const back = (months: number) => shiftDate(`${month}-01`, -months, "month").slice(0, 7);
    if (trailing.unit === "month")
      return { kind: "range", grain: "month", from: back(trailing.count - 1), to: month };
    return {
      kind: "series",
      points: Array.from({ length: trailing.count }, (_, i) => back((trailing.count - 1 - i) * 12)),
    };
  }
  if (spec.kind === "latest") return { kind: "point", at: month };
  if (spec.kind === "range" && spec.grain === "week") {
    const end = pointToDate(month);
    return {
      ...spec,
      from: shiftDate(end, -7 * Math.max(0, pin.resolved_points.length - 1), "day"),
      to: end,
    };
  }
  const points =
    spec.kind === "point" ? [spec.at] : spec.kind === "series" ? spec.points : [spec.from, spec.to];
  const period = Math.max(
    ...points.map(periodMonths),
    spec.kind === "range" ? PERIOD_MONTHS[spec.grain] : 1,
  );
  const last = Math.max(...points.map((point) => monthOrdinal(pointToDate(point))));
  const months = Math.floor((monthOrdinal(month) - last) / period) * period;
  const move = (point: string) => shiftPoint(point, months);
  if (spec.kind === "point") return { kind: "point", at: move(spec.at) };
  if (spec.kind === "series") return { kind: "series", points: spec.points.map(move) };
  return { ...spec, from: move(spec.from), to: move(spec.to) };
}
