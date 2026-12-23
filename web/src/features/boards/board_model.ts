import {
  type ArtifactPinModes,
  type ArtifactView,
  type BoardBatchUpgrade,
  type BoardSummary,
  type BoardTileView,
  GRID_COLUMNS,
  isArtifactFullyLocked,
  type MarkdownTile,
  TILE_ROWS,
  type TileLayout,
  type WorkspaceSource,
} from "@pa/server/console-protocol";
import type { KernelOrgDepartment, OrgScope } from "@pa/kernel/protocol";
import { driftTargets } from "#/shared/drift";

export type TextTile = Extract<BoardTileView, { kind: "markdown" }>;
export type ViewTile = Extract<BoardTileView, { kind: "artifact"; available: true }>;

export const TILE_HEIGHTS = [
  { h: TILE_ROWS.compact, label: "紧凑" },
  { h: TILE_ROWS.standard, label: "标准" },
  { h: TILE_ROWS.spacious, label: "宽大" },
] as const;
export const TILE_WIDTHS = [
  { w: 3, label: "四分之一宽", short: "1/4" },
  { w: 4, label: "三分之一宽", short: "1/3" },
  { w: 6, label: "半宽", short: "1/2" },
  { w: 8, label: "三分之二宽", short: "2/3" },
  { w: 12, label: "整行", short: "整行" },
] as const;

/** Latest human-readable period watermark across visible sources (never exposes raw publication hashes). */
export function latestWatermarkOf(sources: readonly WorkspaceSource[] | undefined): string | null {
  if (!sources || sources.length === 0) return null;
  let latest: string | null = null;
  for (const source of sources) {
    const mark = source.watermark?.trim();
    if (!mark) continue;
    if (latest === null || mark > latest) latest = mark;
  }
  return latest;
}

export type BoardScope = "all" | "mine" | "shared";
export type BoardPresetFilter = "all" | BoardSummary["preset"];

export const SCOPE_OPTIONS: ReadonlyArray<{ value: BoardScope; label: string }> = [
  { value: "all", label: "全部" },
  { value: "mine", label: "我的" },
  { value: "shared", label: "团队共享" },
];

export function isBoardScope(value: unknown): value is BoardScope {
  return value === "all" || value === "mine" || value === "shared";
}

export function filterBoards(
  boards: readonly BoardSummary[],
  preset: BoardPresetFilter,
  driftOnly: boolean,
): BoardSummary[] {
  return boards.filter(
    (board) => (preset === "all" || board.preset === preset) && (!driftOnly || board.has_drift),
  );
}

/** Height of one grid row in pixels, the gutter beneath a tile included. */
export const ROW_PITCH = 52;

/**
 * The board's row tracks. Rows a view stands on keep the full pitch and give way only to text beside
 * it that needs more; rows holding nothing but text shrink to that text, whatever height was saved.
 */
export function boardRowTracks(tiles: readonly Pick<BoardTileView, "kind" | "layout">[]): string {
  const rows = Math.max(0, ...tiles.map(({ layout }) => layout.y + layout.h));
  const framed = new Array<boolean>(rows).fill(false);
  for (const { kind, layout } of tiles)
    if (kind !== "markdown") framed.fill(true, layout.y, layout.y + layout.h);
  return framed.map((full) => (full ? `minmax(${ROW_PITCH}px, auto)` : "auto")).join(" ");
}

/** The grid row at `offset` pixels from the top, given the heights the tracks were laid out with. */
export function rowAt(offset: number, tracks: readonly number[]): number {
  let bottom = 0;
  for (const [row, height] of tracks.entries()) {
    bottom += height;
    if (offset < bottom) return row;
  }
  return tracks.length + Math.floor((offset - bottom) / ROW_PITCH);
}

/** How close to an edge of the page a dragged tile makes it scroll, in pixels. */
const EDGE = 60;

/** Pixels a millisecond to scroll for a pointer at `y`: faster the further it is into an edge. */
export function edgeSpeed(y: number, top: number, bottom: number): number {
  const past = Math.max(0, y - (bottom - EDGE)) - Math.max(0, top + EDGE - y);
  return Math.min(Math.max(past / EDGE, -1), 1);
}

/** The gutter beneath a tile, which its last row includes. */
const GUTTER = 20;

/** The height a view keeps, however tall the text beside it makes their rows. */
export function viewHeight({ h }: Pick<TileLayout, "h">): number {
  return h * ROW_PITCH - GUTTER;
}

/** The tallest a view stands on a narrow screen. */
const NARROW_HEIGHT = 352;

/**
 * The height of a view on a narrow screen, where every view takes the whole width. One laid out no
 * wider than that keeps its own height; a wider one wraps its content and needs the room.
 */
export function narrowViewHeight({ w, h }: Pick<TileLayout, "w" | "h">): number {
  return w <= 4 ? Math.min(viewHeight({ h }), NARROW_HEIGHT) : NARROW_HEIGHT;
}

/** CSS grid placement of a tile on the 12-column board. */
export function tileGridStyle(layout: TileLayout): { gridColumn: string; gridRow: string } {
  return {
    gridColumn: `${layout.x + 1} / span ${layout.w}`,
    gridRow: `${layout.y + 1} / span ${layout.h}`,
  };
}

type Placed = { layout: TileLayout };

/** Top to bottom, then left to right: how tiles are read, tabbed through and stacked on narrow screens. */
export function readingOrder<T extends Placed>(tiles: readonly T[]): T[] {
  return [...tiles].sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x);
}

function fit({ x, y, w, h }: TileLayout): TileLayout {
  const width = Math.min(Math.max(w, 1), GRID_COLUMNS);
  return {
    x: Math.min(Math.max(x, 0), GRID_COLUMNS - width),
    y: Math.max(y, 0),
    w: width,
    h: Math.max(h, 1),
  };
}

/**
 * The one layout rule of a board: taken in order, every tile drops onto the skyline of the columns
 * it spans. Tiles therefore never overlap, and none floats above a row it could rest on.
 */
function settle(ordered: readonly TileInput[]): TileInput[] {
  const skyline = new Array<number>(GRID_COLUMNS).fill(0);
  return readingOrder(
    ordered.map((tile) => {
      const { x, w, h } = fit(tile.layout);
      const y = Math.max(...skyline.slice(x, x + w));
      skyline.fill(y + h, x, x + w);
      return { ...tile, layout: { x, y, w, h } };
    }),
  );
}

export function settleTiles(tiles: readonly TileInput[]): TileInput[] {
  return settle(readingOrder(tiles));
}

/**
 * Moves or resizes one tile and lets the others settle around it. Moved up, it takes the rows it
 * lands on; moved down, it rests beneath the tiles that start there. Resized or moved along its own
 * row, it pushes only what starts on that row or below: tiles of upper rows keep their places.
 */
export function placeTile(
  tiles: readonly TileInput[],
  id: string,
  layout: TileLayout,
): TileInput[] {
  const tile = tiles.find((t) => t.id === id);
  if (!tile) return settleTiles(tiles);
  const target = fit(layout);
  const above = ({ layout: l }: TileInput) =>
    target.y > tile.layout.y
      ? l.y <= target.y
      : target.y === tile.layout.y
        ? l.y < target.y
        : l.y + l.h <= target.y;
  const others = readingOrder(tiles.filter((t) => t !== tile));
  return settle([
    ...others.filter(above),
    { ...tile, layout: target },
    ...others.filter((t) => !above(t)),
  ]);
}

/**
 * Trades places with the previous or next tile in reading order. Two tiles of one row swap within
 * the columns the pair spans, whatever their widths, so shifting back restores the row.
 */
export function shiftTile(
  tiles: readonly TileInput[],
  id: string,
  direction: "prev" | "next",
): TileInput[] {
  const ordered = readingOrder(tiles);
  const from = ordered.findIndex((t) => t.id === id);
  const pair = direction === "prev" ? [from - 1, from] : [from, from + 1];
  const [first, second] = pair.map((i) => ordered[i]);
  if (from < 0 || !first || !second) return settleTiles(tiles);
  const [a, b] = [first.layout, second.layout];
  const firstTo = { x: a.y === b.y ? b.x + b.w - a.w : b.x, y: b.y };
  const secondTo = { x: a.x, y: a.y };
  return settleTiles(
    tiles.map((t) =>
      t === first
        ? { ...t, layout: { ...a, ...firstTo } }
        : t === second
          ? { ...t, layout: { ...b, ...secondTo } }
          : t,
    ),
  );
}

export type TileInput =
  | { id: string; kind: "retain"; layout: TileLayout }
  | { id?: string; kind: "artifact"; artifact_id: string; layout: TileLayout }
  | ({ id?: string; kind: "markdown"; layout: TileLayout } & MarkdownTile);

export function toTileInputs(tiles: readonly BoardTileView[]): TileInput[] {
  return tiles.flatMap((tile): TileInput[] => {
    if (tile.kind === "markdown") {
      const { id, kind, layout, markdown_text, authored_publication_version } = tile;
      return [
        {
          id,
          kind,
          layout,
          markdown_text,
          ...(authored_publication_version && { authored_publication_version }),
        },
      ];
    }
    return tile.available
      ? [{ id: tile.id, kind: "artifact", artifact_id: tile.artifact_id, layout: tile.layout }]
      : [{ id: tile.id, kind: "retain", layout: tile.layout }];
  });
}

/** The tiles once a person has rewritten one text, which then no longer stems from a publication. */
export function rewriteText(tiles: readonly TileInput[], id: string, text: string): TileInput[] {
  return tiles.map((tile) =>
    tile.id === id && tile.kind === "markdown" && tile.markdown_text !== text
      ? { id, kind: "markdown", layout: tile.layout, markdown_text: text }
      : tile,
  );
}

/**
 * The layout change that undoes a save: `before` as it was, against the tiles the save left. A tile
 * the save removed comes back as a new one; an unavailable tile it cleared is gone for good.
 */
export function undoTiles(
  before: readonly BoardTileView[],
  after: readonly Pick<BoardTileView, "id">[],
): TileInput[] {
  const live = new Set(after.map((tile) => tile.id));
  return toTileInputs(before).flatMap((tile): TileInput[] => {
    if (tile.id && live.has(tile.id)) return [tile];
    if (tile.kind === "retain") return [];
    const { id: _, ...recreated } = tile;
    return [recreated];
  });
}

/** How many organizations and departments a board is narrowed to. */
export function orgScopeSize(scope: OrgScope | null): number {
  if (scope?.kind !== "scoped") return 0;
  return (scope.organizations?.length ?? 0) + (scope.department_ids?.length ?? 0);
}

/** The name of the only organization or department in a scope; none for a wider or unknown one. */
export function onlyOrgName(
  scope: OrgScope | null,
  departments: readonly KernelOrgDepartment[] = [],
): string | null {
  if (scope?.kind !== "scoped" || orgScopeSize(scope) !== 1) return null;
  const { organizations = [], department_ids = [] } = scope;
  const department = departments.find(({ department_id }) => department_id === department_ids[0]);
  return organizations[0] ?? department?.department_name ?? null;
}

/** What every tile of an open board is run under; empty fields fall back to the tile's pins. */
export type BoardViewport = {
  org: OrgScope | null;
  month: string | null;
  compare?: "yoy" | "mom";
  latest: boolean;
};

export const EMPTY_VIEWPORT: BoardViewport = { org: null, month: null, latest: false };

/** How many conditions a viewport lays over the views as saved. */
export function viewportSize({ org, month, compare, latest }: BoardViewport): number {
  return [orgScopeSize(org) > 0, month, compare, latest].filter(Boolean).length;
}

export { isArtifactFullyLocked };

export function artifactBlockReason(
  artifact: ArtifactPinModes & Pick<ArtifactView, "visibility">,
  { sharedBoard, reportBoard }: { sharedBoard: boolean; reportBoard: boolean },
): string | null {
  if (sharedBoard && artifact.visibility === "private") {
    return "私有视图不能放入团队共享看板";
  }
  if (reportBoard && !isArtifactFullyLocked(artifact)) {
    return "定稿汇报只能放入固定不变的视图";
  }
  return null;
}

export function tileRunInput(boardId: string, tileId: string, viewport: BoardViewport) {
  return {
    board_id: boardId,
    tile_id: tileId,
    pin_mode: viewport.latest ? ("latest" as const) : ("pinned" as const),
    ...(viewport.org?.kind === "scoped" && { org_scope: [viewport.org] }),
    ...(viewport.month && { month: viewport.month }),
    ...(viewport.compare && { compare_to: viewport.compare }),
  };
}

/** The views whose metric or data has moved on since they were pinned. */
export function driftedTiles(tiles: readonly BoardTileView[]): ViewTile[] {
  return tiles.filter(
    (tile): tile is ViewTile => tile.kind === "artifact" && tile.available && tile.has_drift,
  );
}

/** What has moved on under some views: their metrics, their data, or both. */
export function driftedParts(views: readonly Pick<ViewTile, "artifact">[]): string {
  const targets = views.map(({ artifact }) => driftTargets(artifact.drift));
  return [
    targets.some(({ logic }) => logic) && "口径",
    targets.some(({ vintage }) => vintage) && "数据",
  ]
    .filter(Boolean)
    .join("和");
}

/** An upgrade overwrites the pins it moves, and there is no way back to them. */
export const UPGRADE_CONSEQUENCE =
  "升级后显示最新的结果，不能退回。他人共享或别处也在用的视图会先复制一份，原视图不变。";

/** One toast for a batch upgrade: what moved, what was copied first, and what stayed and why. */
export function batchUpgradeToast({ summary, failures }: BoardBatchUpgrade): {
  type: "success" | "warning" | "error";
  title: string;
  description?: string;
} {
  const upgraded =
    summary.copied > 0
      ? `已升级 ${summary.upgraded} 张视图（其中 ${summary.copied} 张先复制再升级，原视图不变）`
      : `已升级 ${summary.upgraded} 张视图`;
  if (summary.skipped === 0) return { type: "success", title: upgraded };
  return {
    type: summary.upgraded > 0 ? "warning" : "error",
    title:
      summary.upgraded > 0
        ? `${upgraded}，${summary.skipped} 张未能升级`
        : `${summary.skipped} 张视图未能升级`,
    description: failures.map((f) => `${f.title}：${f.message}`).join("；"),
  };
}
