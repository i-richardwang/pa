import type {
  BoardDto,
  BoardPatchInputDto,
  BoardTileDto,
  PresentationType,
  PrincipalDto,
  ReportDto,
} from "@pa/semantic";
import type { Layout, LayoutItem, ResponsiveLayouts } from "react-grid-layout";
import { randomUuid } from "#/lib/uuid";

export const BOARD_GRID_COLS = 12;

export type GridBreakpoint = "lg" | "sm";

export const GRID_BREAKPOINTS: Record<GridBreakpoint, number> = {
  lg: 768,
  sm: 0,
};

export const GRID_COLS: Record<GridBreakpoint, number> = {
  lg: BOARD_GRID_COLS,
  sm: 1,
};

const GRID_MARGIN: readonly [number, number] = [16, 16];
const MOBILE_GRID_MARGIN: readonly [number, number] = [16, 16];
export const GRID_MARGINS: Record<GridBreakpoint, readonly [number, number]> = {
  lg: GRID_MARGIN,
  sm: MOBILE_GRID_MARGIN,
};
export const GRID_CONTAINER_PADDING: readonly [number, number] = [0, 0];

export const MIN_ROW_HEIGHT = 52;
// 12 列栅格格子宽高比；改动几何常量会改变已保存看板瓦片的纵向视觉比例。
const CELL_ASPECT = 1.5;

export type TileShape = PresentationType | "text";

export type TileSize = {
  w: number;
  h: number;
  minW: number;
  minH: number;
};

export type TileRect = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type BoardDraftTile = BoardTileDto & { id: string };

export type BoardDraftState = {
  name: string;
  visibility: BoardDto["visibility"];
  is_official: boolean;
  default_filters: BoardDto["default_filters"];
  tiles: BoardDraftTile[];
};

// 所有瓦片形态最小尺寸均 >= 2×2，禁止缩成 1×1 导致图表或文本不可读。
export const TILE_SIZES: Record<TileShape, TileSize> = {
  kpi: { w: 4, h: 3, minW: 3, minH: 2 },
  line: { w: 6, h: 5, minW: 4, minH: 3 },
  bar: { w: 6, h: 5, minW: 4, minH: 3 },
  pie: { w: 6, h: 5, minW: 4, minH: 3 },
  table: { w: 12, h: 6, minW: 4, minH: 3 },
  text: { w: 12, h: 3, minW: 2, minH: 2 },
};

export function newTileId(): string {
  return randomUuid();
}

function tileShape(
  tile: Pick<BoardTileDto, "type"> & { presentation_type?: PresentationType },
): TileShape {
  if (tile.type === "text") return "text";
  return tile.presentation_type ?? "table";
}

export function mobileTileHeight(shape: TileShape, desktopH: number): number {
  if (shape === "kpi") return 3;
  if (shape === "text") return Math.max(2, desktopH);
  return 5;
}

export function deriveRowHeight(canvasWidth: number | undefined, hasScroll?: boolean): number {
  if (!canvasWidth || canvasWidth <= 0) return MIN_ROW_HEIGHT;
  const raw = Math.max(canvasWidth / BOARD_GRID_COLS / CELL_ASPECT, MIN_ROW_HEIGHT);
  const scrolled =
    hasScroll ??
    (typeof document !== "undefined" &&
      typeof window !== "undefined" &&
      document.documentElement.scrollHeight > window.innerHeight);
  return scrolled ? Math.ceil(raw) : Math.floor(raw);
}

export function rectsOverlap(a: TileRect, b: TileRect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function clampTileRect(
  rect: TileRect,
  shape: TileShape,
  cols: number = BOARD_GRID_COLS,
): TileRect {
  const { minW, minH } = TILE_SIZES[shape];
  const safeCols = Math.max(1, Math.trunc(cols));
  const clampedMinW = Math.min(minW, safeCols);
  const w = Math.max(clampedMinW, Math.min(safeCols, Math.round(rect.w)));
  const h = Math.max(minH, Math.round(rect.h));
  const x = Math.max(0, Math.min(safeCols - w, Math.round(rect.x)));
  const y = Math.max(0, Math.round(rect.y));
  return { x, y, w, h };
}

export function nextTileRect(
  existingTiles: readonly TileRect[],
  shape: TileShape,
  cols: number = BOARD_GRID_COLS,
): TileRect {
  const size = TILE_SIZES[shape];
  const safeCols = Math.max(1, Math.trunc(cols));
  const w = Math.min(size.w, safeCols);
  const h = size.h;
  const maxY = existingTiles.reduce((bottom, tile) => Math.max(bottom, tile.y + tile.h), 0);

  for (let y = 0; y <= maxY; y += 1) {
    for (let x = 0; x <= safeCols - w; x += 1) {
      const candidate: TileRect = { x, y, w, h };
      if (!existingTiles.some((tile) => rectsOverlap(candidate, tile))) {
        return candidate;
      }
    }
  }
  return { x: 0, y: maxY, w, h };
}

export function clampTileLayout<
  T extends TileRect & Pick<BoardTileDto, "type"> & { presentation_type?: PresentationType },
>(tiles: readonly T[], cols: number = BOARD_GRID_COLS): T[] {
  let changed = false;
  const next = tiles.map((tile) => {
    const clamped = clampTileRect(tile, tileShape(tile), cols);
    if (
      clamped.x === tile.x &&
      clamped.y === tile.y &&
      clamped.w === tile.w &&
      clamped.h === tile.h
    ) {
      return tile;
    }
    changed = true;
    return { ...tile, ...clamped };
  });
  return changed ? next : [...tiles];
}

export function normalizeBoardTiles(tiles: readonly BoardTileDto[]): BoardDraftTile[] {
  return tiles.map((tile) => {
    const clamped = clampTileRect(tile, tileShape(tile));
    return {
      ...tile,
      ...clamped,
      id: tile.id ?? newTileId(),
    };
  });
}

export function tilesInReadingOrder<T extends TileRect & { id: string }>(tiles: readonly T[]): T[] {
  return [...tiles].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
}

function repackInOrder(ordered: readonly BoardDraftTile[]): BoardDraftTile[] {
  const placed: BoardDraftTile[] = [];
  for (const tile of ordered) {
    const shape = tileShape(tile);
    const clamped = clampTileRect(tile, shape);
    const maxY = placed.reduce((bottom, item) => Math.max(bottom, item.y + item.h), 0);
    let chosen: TileRect = { x: 0, y: maxY, w: clamped.w, h: clamped.h };
    outer: for (let y = 0; y <= maxY; y += 1) {
      for (let x = 0; x <= BOARD_GRID_COLS - clamped.w; x += 1) {
        const candidate: TileRect = { x, y, w: clamped.w, h: clamped.h };
        if (!placed.some((item) => rectsOverlap(candidate, item))) {
          chosen = candidate;
          break outer;
        }
      }
    }
    placed.push({ ...tile, ...chosen });
  }
  return placed;
}

export function moveTile(
  tiles: readonly BoardDraftTile[],
  tileId: string,
  direction: "up" | "down",
): BoardDraftTile[] {
  const ordered = tilesInReadingOrder(tiles);
  const idx = ordered.findIndex((tile) => tile.id === tileId);
  if (idx < 0) return [...tiles];
  const swapIdx = direction === "up" ? idx - 1 : idx + 1;
  if (swapIdx < 0 || swapIdx >= ordered.length) return [...tiles];

  const a = ordered[idx];
  const b = ordered[swapIdx];
  const minA = TILE_SIZES[tileShape(a)];
  const minB = TILE_SIZES[tileShape(b)];

  // 两者最小尺寸都能容纳对方矩形时，直接交换位置保持其余瓦片不动；否则按新顺序无重叠重排。
  const canDirectSwap =
    b.w >= minA.minW && b.h >= minA.minH && a.w >= minB.minW && a.h >= minB.minH;

  if (canDirectSwap) {
    const rectA: TileRect = { x: a.x, y: a.y, w: a.w, h: a.h };
    const rectB: TileRect = { x: b.x, y: b.y, w: b.w, h: b.h };
    return tiles.map((tile) => {
      if (tile.id === a.id) return { ...tile, ...rectB };
      if (tile.id === b.id) return { ...tile, ...rectA };
      return tile;
    });
  }

  const reordered = [...ordered];
  reordered[idx] = b;
  reordered[swapIdx] = a;
  const repacked = repackInOrder(reordered);
  const byId = new Map(repacked.map((tile) => [tile.id, tile]));
  return tiles.map((tile) => byId.get(tile.id) ?? tile);
}

export function moveTileUp(tiles: readonly BoardDraftTile[], tileId: string): BoardDraftTile[] {
  return moveTile(tiles, tileId, "up");
}

export function moveTileDown(tiles: readonly BoardDraftTile[], tileId: string): BoardDraftTile[] {
  return moveTile(tiles, tileId, "down");
}

export function hasDuplicateReport(tiles: readonly BoardTileDto[], reportId: string): boolean {
  return tiles.some((tile) => tile.type === "report" && tile.report_id === reportId);
}

export function createReportTile(
  report: Pick<ReportDto, "id" | "name" | "presentation">,
  existingTiles: readonly TileRect[],
): BoardDraftTile {
  const shape: TileShape = report.presentation.type;
  const rect = nextTileRect(existingTiles, shape);
  return {
    id: newTileId(),
    type: "report",
    report_id: report.id,
    available: true,
    name: report.name,
    presentation_type: report.presentation.type,
    ...rect,
  };
}

export function createTextTile(existingTiles: readonly TileRect[], text = ""): BoardDraftTile {
  const rect = nextTileRect(existingTiles, "text");
  return {
    id: newTileId(),
    type: "text",
    text,
    ...rect,
  };
}

export function buildResponsiveLayouts(
  tiles: readonly BoardDraftTile[],
): Required<ResponsiveLayouts<GridBreakpoint>> {
  const lg: LayoutItem[] = tiles.map((tile) => {
    const shape = tileShape(tile);
    const { minW, minH } = TILE_SIZES[shape];
    const rect = clampTileRect(tile, shape, BOARD_GRID_COLS);
    return {
      i: tile.id,
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      minW,
      minH,
    };
  });

  const stacked = tilesInReadingOrder(tiles);
  let cursor = 0;
  const sm: LayoutItem[] = stacked.map((tile) => {
    const h = mobileTileHeight(tileShape(tile), tile.h);
    const item: LayoutItem = {
      i: tile.id,
      x: 0,
      y: cursor,
      w: 1,
      h,
      minW: 1,
      minH: 2,
    };
    cursor += h;
    return item;
  });

  return { lg, sm };
}

export function applyGridLayout(
  tiles: readonly BoardDraftTile[],
  layout: Layout,
): BoardDraftTile[] {
  const byId = new Map(layout.map((item) => [item.i, item]));
  let changed = false;
  const next = tiles.map((tile) => {
    const item = byId.get(tile.id);
    if (!item) return tile;
    const clamped = clampTileRect(
      { x: item.x, y: item.y, w: item.w, h: item.h },
      tileShape(tile),
      BOARD_GRID_COLS,
    );
    if (
      clamped.x === tile.x &&
      clamped.y === tile.y &&
      clamped.w === tile.w &&
      clamped.h === tile.h
    ) {
      return tile;
    }
    changed = true;
    return { ...tile, ...clamped };
  });
  return changed ? next : (tiles as BoardDraftTile[]);
}

export function toMutationTiles(
  tiles: readonly BoardDraftTile[],
): NonNullable<BoardPatchInputDto["tiles"]> {
  return tiles.map((tile) => {
    const clamped = clampTileRect(tile, tileShape(tile), BOARD_GRID_COLS);
    if (tile.type === "text") {
      return {
        id: tile.id,
        type: "text" as const,
        text: tile.text,
        ...clamped,
      };
    }
    return {
      id: tile.id,
      type: "report" as const,
      report_id: tile.report_id,
      ...clamped,
    };
  });
}

export function beginBoardDraft(board: BoardDto): BoardDraftState {
  return {
    name: board.name,
    visibility: board.visibility,
    is_official: board.is_official,
    default_filters: {
      ...(board.default_filters.time !== undefined ? { time: board.default_filters.time } : {}),
      ...(board.default_filters.organizations?.length
        ? { organizations: [...board.default_filters.organizations] }
        : {}),
      ...(board.default_filters.department_ids?.length
        ? { department_ids: [...board.default_filters.department_ids] }
        : {}),
      ...(board.default_filters.org_filter_enabled !== undefined
        ? { org_filter_enabled: board.default_filters.org_filter_enabled }
        : {}),
    },
    tiles: normalizeBoardTiles(board.tiles),
  };
}

function stableFiltersSnapshot(filters: BoardDto["default_filters"]): string {
  return JSON.stringify({
    time: filters.time ?? null,
    organizations: [...(filters.organizations ?? [])].sort(),
    department_ids: [...(filters.department_ids ?? [])].sort(),
    org_filter_enabled: Boolean(filters.org_filter_enabled),
  });
}

function tileSnapshot(tile: BoardDraftTile): string {
  const body = tile.type === "report" ? `r:${tile.report_id}` : `t:${tile.text}`;
  return `${tile.id}|${body}|${tile.x},${tile.y},${tile.w},${tile.h}`;
}

export function isBoardDraftDirty(draft: BoardDraftState, baseline: BoardDraftState): boolean {
  if (
    draft.name !== baseline.name ||
    draft.visibility !== baseline.visibility ||
    draft.is_official !== baseline.is_official
  ) {
    return true;
  }
  if (
    stableFiltersSnapshot(draft.default_filters) !== stableFiltersSnapshot(baseline.default_filters)
  ) {
    return true;
  }
  if (draft.tiles.length !== baseline.tiles.length) return true;
  return draft.tiles.some(
    (tile, index) => tileSnapshot(tile) !== tileSnapshot(baseline.tiles[index]),
  );
}

export function canEditBoard(
  board: Pick<BoardDto, "owner_id" | "visibility">,
  principal: PrincipalDto | null | undefined,
): boolean {
  if (!principal || principal.role === "viewer") return false;
  return (
    board.owner_id === principal.userId ||
    (principal.role === "admin" && board.visibility === "shared")
  );
}
