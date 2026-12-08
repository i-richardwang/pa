import { beginBoardDraft, canEditBoard, isBoardDraftDirty } from "./board_draft";
import { describe, expect, test } from "bun:test";
import type { BoardDto, PrincipalDto, ReportDto } from "@pa/semantic";
import {
  applyGridLayout,
  BOARD_GRID_COLS,
  type BoardDraftTile,
  buildResponsiveLayouts,
  clampTileRect,
  createReportTile,
  createTextTile,
  deriveRowHeight,
  GRID_BREAKPOINTS,
  GRID_COLS,
  hasDuplicateReport,
  MIN_ROW_HEIGHT,
  mobileTileHeight,
  moveTile,
  normalizeBoardTiles,
  newTileId,
  nextTileRect,
  rectsOverlap,
  TILE_SIZES,
  type TileShape,
  tilesInReadingOrder,
  toMutationTiles,
} from "./tile_sizing";

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const SHAPES: readonly TileShape[] = ["kpi", "line", "bar", "pie", "table", "text"];

describe("tile sizing invariants", () => {
  test("grid breakpoints and columns match responsive 12/1 spec", () => {
    expect(BOARD_GRID_COLS).toBe(12);
    expect(GRID_BREAKPOINTS).toEqual({ lg: 768, sm: 0 });
    expect(GRID_COLS).toEqual({ lg: 12, sm: 1 });
  });

  test("every tile shape defines strict minW/minH and can never collapse to 1x1", () => {
    for (const shape of SHAPES) {
      const size = TILE_SIZES[shape];
      expect(size.minW).toBeGreaterThanOrEqual(2);
      expect(size.minH).toBeGreaterThanOrEqual(2);
      expect(size.w).toBeGreaterThanOrEqual(size.minW);
      expect(size.h).toBeGreaterThanOrEqual(size.minH);
      expect(size.w).toBeLessThanOrEqual(BOARD_GRID_COLS);
    }
  });

  test("clampTileRect prevents 1x1 collapse and out-of-bounds coordinates", () => {
    expect(clampTileRect({ x: 11, y: -3, w: 1, h: 1 }, "line")).toEqual({
      x: 8,
      y: 0,
      w: TILE_SIZES.line.minW,
      h: TILE_SIZES.line.minH,
    });
    expect(clampTileRect({ x: 0, y: 0, w: 1, h: 1 }, "text")).toEqual({
      x: 0,
      y: 0,
      w: TILE_SIZES.text.minW,
      h: TILE_SIZES.text.minH,
    });
    expect(clampTileRect({ x: 5, y: 2, w: 20, h: 4 }, "table")).toEqual({
      x: 0,
      y: 2,
      w: 12,
      h: 4,
    });
  });

  test("normalizing a board clamps each tile to its size and grid bounds", () => {
    const tiles: BoardDraftTile[] = [
      {
        id: "t1",
        type: "report",
        report_id: "r1",
        presentation_type: "kpi",
        x: 10,
        y: 0,
        w: 1,
        h: 1,
      },
      {
        id: "t2",
        type: "text",
        text: "note",
        x: -2,
        y: -1,
        w: 1,
        h: 1,
      },
    ];
    const clamped = normalizeBoardTiles(tiles);
    expect(clamped[0]).toMatchObject({ x: 9, y: 0, w: 3, h: 2 });
    expect(clamped[1]).toMatchObject({ x: 0, y: 0, w: 2, h: 2 });
  });

  test("deriveRowHeight is SSR-safe and respects MIN_ROW_HEIGHT", () => {
    expect(deriveRowHeight(undefined)).toBe(MIN_ROW_HEIGHT);
    expect(deriveRowHeight(0)).toBe(MIN_ROW_HEIGHT);
    expect(deriveRowHeight(400, false)).toBe(MIN_ROW_HEIGHT);
    expect(deriveRowHeight(1440, false)).toBeGreaterThan(MIN_ROW_HEIGHT);
    expect(deriveRowHeight(1441, true)).toBeGreaterThanOrEqual(deriveRowHeight(1441, false));
  });

  test("mobileTileHeight returns clean single-column heights", () => {
    expect(mobileTileHeight("kpi", 3)).toBe(3);
    expect(mobileTileHeight("text", 1)).toBe(2);
    expect(mobileTileHeight("text", 4)).toBe(4);
    expect(mobileTileHeight("bar", 5)).toBe(5);
  });
});

describe("non-overlapping placement", () => {
  test("nextTileRect packs side-by-side KPIs and wraps without overlap", () => {
    const placed: Array<{ x: number; y: number; w: number; h: number }> = [];
    for (let i = 0; i < 5; i += 1) {
      const rect = nextTileRect(placed, "kpi");
      for (const existing of placed) {
        expect(rectsOverlap(rect, existing)).toBe(false);
      }
      expect(rect.x + rect.w).toBeLessThanOrEqual(BOARD_GRID_COLS);
      placed.push(rect);
    }
    expect(placed).toEqual([
      { x: 0, y: 0, w: 4, h: 3 },
      { x: 4, y: 0, w: 4, h: 3 },
      { x: 8, y: 0, w: 4, h: 3 },
      { x: 0, y: 3, w: 4, h: 3 },
      { x: 4, y: 3, w: 4, h: 3 },
    ]);
  });

  test("nextTileRect places mixed charts and full-width tables with zero overlap", () => {
    const placed: Array<{ x: number; y: number; w: number; h: number }> = [];
    for (const shape of ["bar", "table", "line", "text", "pie"] as const) {
      const rect = nextTileRect(placed, shape);
      for (const existing of placed) {
        expect(rectsOverlap(rect, existing)).toBe(false);
      }
      expect(rect.x + rect.w).toBeLessThanOrEqual(BOARD_GRID_COLS);
      placed.push(rect);
    }
  });
});

describe("keyboard reordering", () => {
  const tileA: BoardDraftTile = {
    id: "tile-a",
    type: "report",
    report_id: "r1",
    presentation_type: "bar",
    x: 0,
    y: 0,
    w: 6,
    h: 5,
  };
  const tileB: BoardDraftTile = {
    id: "tile-b",
    type: "report",
    report_id: "r2",
    presentation_type: "line",
    x: 6,
    y: 0,
    w: 6,
    h: 5,
  };
  const tileC: BoardDraftTile = {
    id: "tile-c",
    type: "text",
    text: "summary",
    x: 0,
    y: 5,
    w: 12,
    h: 3,
  };

  test("moving a tile swaps reading order and respects boundaries", () => {
    const initial = [tileA, tileB, tileC];
    expect(tilesInReadingOrder(moveTile(initial, "tile-a", "up")).map((t) => t.id)).toEqual([
      "tile-a",
      "tile-b",
      "tile-c",
    ]);
    expect(tilesInReadingOrder(moveTile(initial, "tile-c", "down")).map((t) => t.id)).toEqual([
      "tile-a",
      "tile-b",
      "tile-c",
    ]);

    const afterDown = moveTile(initial, "tile-a", "down");
    expect(tilesInReadingOrder(afterDown).map((t) => t.id)).toEqual(["tile-b", "tile-a", "tile-c"]);

    const afterUp = moveTile(afterDown, "tile-a", "up");
    expect(tilesInReadingOrder(afterUp).map((t) => t.id)).toEqual(["tile-a", "tile-b", "tile-c"]);
  });

  test("reordering a narrow 2x2 text tile with a 6x5 chart preserves minW/minH and zero overlap", () => {
    const narrowText: BoardDraftTile = {
      id: "narrow-text",
      type: "text",
      text: "short",
      x: 0,
      y: 0,
      w: 2,
      h: 2,
    };
    const chart: BoardDraftTile = {
      id: "wide-chart",
      type: "report",
      report_id: "r-chart",
      presentation_type: "line",
      x: 2,
      y: 0,
      w: 6,
      h: 5,
    };

    const swapped = moveTile([narrowText, chart], "narrow-text", "down");
    const ordered = tilesInReadingOrder(swapped);
    expect(ordered.map((t) => t.id)).toEqual(["wide-chart", "narrow-text"]);

    const movedChart = swapped.find((t) => t.id === "wide-chart");
    const movedText = swapped.find((t) => t.id === "narrow-text");
    expect(movedChart).toBeDefined();
    expect(movedText).toBeDefined();
    if (!movedChart || !movedText) return;
    expect(movedChart.w).toBeGreaterThanOrEqual(TILE_SIZES.line.minW);
    expect(movedChart.h).toBeGreaterThanOrEqual(TILE_SIZES.line.minH);
    expect(movedText.w).toBeGreaterThanOrEqual(TILE_SIZES.text.minW);
    expect(movedText.h).toBeGreaterThanOrEqual(TILE_SIZES.text.minH);
    expect(rectsOverlap(movedChart, movedText)).toBe(false);
  });
});

describe("LAN-HTTP-safe UUIDs, duplicate report guard, and draft helpers", () => {
  test("newTileId generates valid RFC 4122 v4 UUID even without crypto.randomUUID", () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");
    try {
      Object.defineProperty(globalThis.crypto, "randomUUID", {
        configurable: true,
        writable: true,
        value: undefined,
      });
      const id1 = newTileId();
      const id2 = newTileId();
      expect(id1).toMatch(UUID_V4_RE);
      expect(id2).toMatch(UUID_V4_RE);
      expect(id1).not.toBe(id2);
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis.crypto, "randomUUID", originalDescriptor);
      }
    }
  });

  test("hasDuplicateReport detects already-added reports and ignores text tiles", () => {
    const report: Pick<ReportDto, "id" | "name" | "presentation"> = {
      id: "rep-1",
      name: "在职人数",
      presentation: { type: "kpi" },
    };
    const t1 = createReportTile(report, []);
    const t2 = createTextTile([t1], "说明");
    const tiles = [t1, t2];

    expect(hasDuplicateReport(tiles, "rep-1")).toBe(true);
    expect(hasDuplicateReport(tiles, "rep-2")).toBe(false);
  });

  test("buildResponsiveLayouts and applyGridLayout enforce minW/minH and avoid spurious dirtying", () => {
    const tiles: BoardDraftTile[] = [
      {
        id: "t-line",
        type: "report",
        report_id: "r1",
        presentation_type: "line",
        x: 0,
        y: 0,
        w: 6,
        h: 5,
      },
    ];
    const layouts = buildResponsiveLayouts(tiles);
    expect(layouts.lg[0]).toMatchObject({
      i: "t-line",
      x: 0,
      y: 0,
      w: 6,
      h: 5,
      minW: 4,
      minH: 3,
    });
    expect(layouts.sm[0]).toMatchObject({
      i: "t-line",
      x: 0,
      y: 0,
      w: 1,
      minW: 1,
      minH: 2,
    });

    // Unchanged layout keeps exact reference.
    expect(applyGridLayout(tiles, layouts.lg)).toBe(tiles);

    // Attempt to shrink below minW/minH gets clamped back up.
    const shrunk = applyGridLayout(tiles, [{ i: "t-line", x: 0, y: 0, w: 1, h: 1 }]);
    expect(shrunk[0]).toMatchObject({ w: 4, h: 3 });
  });

  test("beginBoardDraft, isBoardDraftDirty, toMutationTiles, and canEditBoard", () => {
    const board: BoardDto = {
      id: "b1",
      owner_id: "u1",
      name: "经营看板",
      visibility: "shared",
      is_official: false,
      revision: 3,
      archived_at: null,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-02T00:00:00Z",
      default_filters: { time: null, org_filter_enabled: true },
      tiles: [
        {
          type: "report",
          report_id: "r1",
          available: true,
          name: "人数",
          presentation_type: "bar",
          x: 0,
          y: 0,
          w: 6,
          h: 5,
        },
      ],
    };

    const baseline = beginBoardDraft(board);
    expect(baseline.tiles[0].id).toMatch(UUID_V4_RE);
    expect(isBoardDraftDirty(baseline, baseline)).toBe(false);
    expect(isBoardDraftDirty({ ...baseline, name: "新看板" }, baseline)).toBe(true);

    const mutationTiles = toMutationTiles(baseline.tiles);
    expect(mutationTiles).toEqual([
      {
        id: baseline.tiles[0].id,
        type: "report",
        report_id: "r1",
        x: 0,
        y: 0,
        w: 6,
        h: 5,
      },
    ]);

    const owner: PrincipalDto = {
      userId: "u1",
      email: "a@x",
      name: "Owner",
      role: "analyst",
      orgScope: { kind: "all" },
      sensitiveScopes: [],
    };
    const admin: PrincipalDto = { ...owner, userId: "u2", role: "admin" };
    const viewer: PrincipalDto = { ...owner, userId: "u1", role: "viewer" };
    const otherAnalyst: PrincipalDto = { ...owner, userId: "u3", role: "analyst" };

    expect(canEditBoard(board, owner)).toBe(true);
    expect(canEditBoard(board, admin)).toBe(true);
    expect(canEditBoard({ ...board, visibility: "private" }, admin)).toBe(false);
    expect(canEditBoard(board, viewer)).toBe(false);
    expect(canEditBoard(board, otherAnalyst)).toBe(false);
  });
});
