import { describe, expect, test } from "bun:test";
import type { BoardSummary, BoardTileView, WorkspaceSource } from "@pa/server/console-protocol";
import { nextTileLayout, insertRow } from "@pa/server/console-protocol";
import {
  artifactBlockReason,
  batchUpgradeToast,
  boardRowTracks,
  driftedParts,
  driftedTiles,
  edgeSpeed,
  EMPTY_VIEWPORT,
  filterBoards,
  isArtifactFullyLocked,
  latestWatermarkOf,
  narrowViewHeight,
  onlyOrgName,
  orgScopeSize,
  placeTile,
  ROW_PITCH,
  readingOrder,
  rowAt,
  settleTiles,
  shiftTile,
  type TileInput,
  tileGridStyle,
  tileRunInput,
  toTileInputs,
  undoTiles,
  viewHeight,
  viewportSize,
} from "./board_model";

import { documentCover } from "./document_layout";

const layout = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

describe("board_model", () => {
  test("报告封面按正文顺序合并连续的文字，保留图表宽度和图表前后的段落", () => {
    const tiles: NonNullable<BoardSummary["composition"]> = [
      { id: "a", kind: "markdown", layout: layout(0, 12, 12, 4) },
      { id: "b", kind: "markdown", layout: layout(0, 8, 12, 4) },
      { id: "c", kind: "artifact", layout: { ...layout(0, 4, 12, 4), span: "half" } },
      { id: "d", kind: "markdown", layout: layout(0, 0, 12, 4) },
    ];
    expect(documentCover(tiles)).toEqual([tiles[0], tiles[2], tiles[3]]);
    expect(tiles).toHaveLength(4);
  });

  test("看板按整行插入，原始位置与不可用引用不变", () => {
    const tiles: TileInput[] = [
      { kind: "retain", id: "a", layout: layout(0, 0, 4, 4) },
      { kind: "markdown", id: "b", markdown_text: "内容", layout: layout(4, 0, 8, 8) },
      { kind: "retain", id: "c", layout: layout(0, 4, 4, 4) },
    ];
    const extra: TileInput = {
      kind: "markdown",
      markdown_text: "补充",
      layout: layout(0, 0, 12, 4),
    };
    const grid = insertRow(tiles, extra, "a");
    expect(grid.map((t) => [t.id, t.layout.y])).toEqual([
      ["a", 0],
      ["b", 0],
      [undefined, 8],
      ["c", 12],
    ]);
    expect(tiles[1]?.layout).toEqual(layout(4, 0, 8, 8));
  });
  test("tileGridStyle 输出 1 起始网格线", () => {
    expect(tileGridStyle(layout(6, 8, 6, 4))).toEqual({
      gridColumn: "7 / span 6",
      gridRow: "9 / span 4",
    });
  });

  test("latestWatermarkOf 提取可见数据源中最新的业务数据截止期", () => {
    expect(latestWatermarkOf(undefined)).toBeNull();
    expect(latestWatermarkOf([])).toBeNull();
    expect(
      latestWatermarkOf([
        { watermark: "2026-09" },
        { watermark: null },
        { watermark: "2026-11" },
        { watermark: "2026-10" },
      ] as WorkspaceSource[]),
    ).toBe("2026-11");
  });

  test("toTileInputs 保留瓦片 id 且仅以已有 ID 引用不可读瓦片", () => {
    const tiles = [
      {
        id: "t1",
        position: 0,
        layout: layout(0, 0, 6, 8),
        kind: "markdown",
        markdown_text: "# 说明",
      },
      {
        id: "t2",
        position: 1,
        layout: layout(6, 0, 6, 8),
        kind: "artifact",
        available: true,
        artifact_id: "a1",
        has_drift: false,
      },
      {
        id: "t3",
        position: 2,
        layout: layout(0, 8, 6, 8),
        kind: "artifact",
        available: false,
        message: "不可用",
      },
    ] as unknown as BoardTileView[];
    expect(toTileInputs(tiles)).toEqual([
      { id: "t1", kind: "markdown", markdown_text: "# 说明", layout: layout(0, 0, 6, 8) },
      { id: "t2", kind: "artifact", artifact_id: "a1", layout: layout(6, 0, 6, 8) },
      { id: "t3", kind: "retain", layout: layout(0, 8, 6, 8) },
    ]);
  });

  test("undoTiles 以保存后的瓦片为准：被移除的重建，已清理的不可用视图不再提交", () => {
    const before = [
      { id: "kept", kind: "markdown", markdown_text: "# 说明", layout: layout(0, 0, 6, 8) },
      {
        id: "gone",
        kind: "artifact",
        available: true,
        artifact_id: "a1",
        layout: layout(6, 0, 6, 8),
      },
      { id: "hidden", kind: "artifact", available: false, layout: layout(0, 8, 6, 8) },
      { id: "cleared", kind: "artifact", available: false, layout: layout(6, 8, 6, 8) },
    ] as unknown as BoardTileView[];
    expect(undoTiles(before, [{ id: "kept" }, { id: "hidden" }, { id: "added" }])).toEqual([
      { id: "kept", kind: "markdown", markdown_text: "# 说明", layout: layout(0, 0, 6, 8) },
      { kind: "artifact", artifact_id: "a1", layout: layout(6, 0, 6, 8) },
      { id: "hidden", kind: "retain", layout: layout(0, 8, 6, 8) },
    ]);
  });

  test("filterBoards 按类型和名称筛选，不区分大小写", () => {
    const boards = [
      { id: "b1", title: "Q12 追踪", preset: "dashboard" },
      { id: "b2", title: "月报", preset: "report" },
      { id: "b3", title: "追踪", preset: "dashboard", layout_mode: "document" },
      { id: "b4", title: "快照", preset: "report", layout_mode: "grid" },
    ] as BoardSummary[];
    expect(filterBoards(boards, "document", "").map((b) => b.id)).toEqual(["b2", "b3"]);
    expect(filterBoards(boards, "grid", "").map((b) => b.id)).toEqual(["b1", "b4"]);
    expect(filterBoards(boards, "all", " q12 ").map((b) => b.id)).toEqual(["b1"]);
  });

  test("tileRunInput 仅在设置时携带组织收窄与试算时点", () => {
    expect(tileRunInput("b1", "t1", EMPTY_VIEWPORT)).toEqual({
      board_id: "b1",
      tile_id: "t1",
      pin_mode: "pinned",
    });
    expect(
      tileRunInput("b1", "t1", {
        org: { kind: "scoped", organizations: ["Org A"] },
        month: "2026-10",
        latest: true,
      }),
    ).toEqual({
      board_id: "b1",
      tile_id: "t1",
      pin_mode: "pinned",
      vintage_override: "latest",
      org_scope: [{ kind: "scoped", organizations: ["Org A"] }],
      month: "2026-10",
    });
    // A viewport over every organization adds no clause to the tile's own scope.
    expect(tileRunInput("b1", "t1", { org: { kind: "all" }, month: null, latest: false })).toEqual({
      board_id: "b1",
      tile_id: "t1",
      pin_mode: "pinned",
    });
  });

  test("isArtifactFullyLocked 与 artifactBlockReason 按团队共享看板与定稿汇报拦截不合规视图", () => {
    const lockedShared = {
      visibility: "shared" as const,
      logic_pin: { mode: "pinned" as const },
      vintage_pin: { mode: "pinned" as const },
      clock_pin: { mode: "fixed" as const },
    };
    const unlockedShared = {
      ...lockedShared,
      clock_pin: { mode: "relative" as const },
    };
    const lockedPrivate = { ...lockedShared, visibility: "private" as const };

    expect(isArtifactFullyLocked(lockedShared)).toBe(true);
    expect(isArtifactFullyLocked(unlockedShared)).toBe(false);
    expect(artifactBlockReason(lockedShared, { sharedBoard: true, reportBoard: true })).toBeNull();
    expect(artifactBlockReason(lockedPrivate, { sharedBoard: true, reportBoard: false })).toContain(
      "私有视图",
    );
    expect(
      artifactBlockReason(unlockedShared, { sharedBoard: false, reportBoard: true }),
    ).toContain("固定不变");
    expect(
      artifactBlockReason(unlockedShared, { sharedBoard: true, reportBoard: false }),
    ).toBeNull();
  });
});

describe("看板行高", () => {
  const framed = `minmax(${ROW_PITCH}px, auto)`;

  test("只有文字的行随内容收缩，与视图同处的行保持固定高度", () => {
    expect(
      boardRowTracks([
        { kind: "markdown", layout: layout(0, 0, 12, 2) },
        { kind: "artifact", layout: layout(0, 2, 6, 2) },
        { kind: "markdown", layout: layout(6, 2, 6, 3) },
      ]),
    ).toBe(["auto", "auto", framed, framed, "auto"].join(" "));
    expect(boardRowTracks([])).toBe("");
  });

  test("拖动落点按实际行高换算，超出最后一行时按标准行高继续", () => {
    const tracks = [80, 0, 52, 52];
    expect([0, 79, 80, 131, 132, 183].map((y) => rowAt(y, tracks))).toEqual([0, 0, 2, 2, 3, 3]);
    expect([184, 184 + ROW_PITCH].map((y) => rowAt(y, tracks))).toEqual([4, 5]);
    expect(rowAt(-10, tracks)).toBe(0);
  });
});

test("视图高度只由自己的行数决定；手机上窄视图沿用，宽视图给足换行的空间", () => {
  // Four rows less the gutter that `boardRowTracks` counts into the last one.
  expect(viewHeight({ h: 4 })).toBe(4 * ROW_PITCH - 20);
  expect(narrowViewHeight({ w: 3, h: 4 })).toBe(viewHeight({ h: 4 }));
  expect(narrowViewHeight({ w: 12, h: 4 })).toBeGreaterThan(viewHeight({ h: 4 }));
  expect(narrowViewHeight({ w: 3, h: 12 })).toBe(narrowViewHeight({ w: 12, h: 12 }));
});

test("拖到页面上下边缘才滚动，越靠边越快，出了边缘不再加速", () => {
  const speed = (y: number) => edgeSpeed(y, 100, 900);
  expect(speed(500)).toBe(0);
  expect(speed(870)).toBeGreaterThan(0);
  expect(speed(890)).toBeGreaterThan(speed(870));
  expect(speed(2000)).toBe(speed(900));
  expect(speed(110)).toBe(-speed(890));
});

test("只选一个组织或部门时给出名称，其余交给数量", () => {
  const departments: Parameters<typeof onlyOrgName>[1] = [
    {
      department_id: "d1",
      department_name: "数据分析",
      department_id_path: "/d1",
      organization: "产品与技术事业部",
      parent_id: null,
    },
  ];
  const scoped = (scope: { organizations?: string[]; department_ids?: string[] }) =>
    onlyOrgName({ kind: "scoped", ...scope }, departments);
  expect(scoped({ organizations: ["企业职能中心"] })).toBe("企业职能中心");
  expect(scoped({ department_ids: ["d1"] })).toBe("数据分析");
  expect(scoped({ department_ids: ["unknown"] })).toBeNull();
  expect(scoped({ organizations: ["甲", "乙"] })).toBeNull();
  expect(onlyOrgName(null)).toBeNull();
});

test("更新提示写明变的是口径还是数据", () => {
  const view = (logic: string, vintage: string) =>
    ({
      artifact: { drift: { logic: { status: logic }, vintage: { status: vintage } } },
    }) as Parameters<typeof driftedParts>[0][number];
  expect(driftedParts([view("drifted", "current")])).toBe("口径");
  expect(driftedParts([view("following", "drifted")])).toBe("数据");
  expect(driftedParts([view("drifted", "current"), view("current", "drifted")])).toBe("口径和数据");
});

test("筛选数量按条件计，未选任何组织不算一个条件", () => {
  const org = { kind: "scoped" as const, organizations: ["a"], department_ids: ["b", "c"] };
  expect(orgScopeSize(null)).toBe(0);
  expect(orgScopeSize({ kind: "scoped" })).toBe(0);
  expect(orgScopeSize(org)).toBe(3);
  expect(viewportSize(EMPTY_VIEWPORT)).toBe(0);
  expect(viewportSize({ ...EMPTY_VIEWPORT, org: { kind: "scoped" } })).toBe(0);
  expect(viewportSize({ org, month: "2026-10", compare: "yoy", latest: true })).toBe(4);
});

test("待升级的只有可用且已变化的视图", () => {
  const view = (id: string, available: boolean, has_drift: boolean) =>
    ({ id, kind: "artifact", available, has_drift, layout: layout(0, 0, 6, 2) }) as BoardTileView;
  const text = { id: "t", kind: "markdown", markdown_text: "", layout: layout(0, 2, 6, 2) };
  expect(
    driftedTiles([
      view("a", true, true),
      view("b", true, false),
      view("c", false, true),
      text as BoardTileView,
    ]).map(({ id }) => id),
  ).toEqual(["a"]);
});

describe("看板压实网格", () => {
  const tile = (id: string, x: number, y: number, w: number, h: number): TileInput => ({
    id,
    kind: "artifact",
    artifact_id: id,
    layout: layout(x, y, w, h),
  });
  const placed = (tiles: readonly TileInput[]) =>
    Object.fromEntries(tiles.map((t) => [t.id, t.layout]));
  /** Zero overlap, and every tile rests on the top edge or directly beneath another tile. */
  const compact = (tiles: readonly TileInput[]) =>
    tiles.every(({ layout: a }, i) => {
      const columns = (b: typeof a) => a.x < b.x + b.w && b.x < a.x + a.w;
      const others = tiles.filter((_, j) => j !== i).map((t) => t.layout);
      const overlaps = others.some((b) => columns(b) && a.y < b.y + b.h && b.y < a.y + a.h);
      const rests = a.y === 0 || others.some((b) => columns(b) && b.y + b.h === a.y);
      return !overlaps && rests && a.x >= 0 && a.x + a.w <= 12;
    });
  const grid = [tile("a", 0, 0, 6, 8), tile("b", 6, 0, 6, 8), tile("c", 0, 8, 6, 8)];

  test("settleTiles 消除重叠与悬空，越界夹紧，结果按阅读顺序且幂等", () => {
    const messy = [
      tile("low", 0, 30, 6, 4),
      tile("wide", -3, 2, 20, 2),
      tile("clash", 2, 2, 6, 0),
      tile("far", 9, 50, 9, 3),
    ];
    const settled = settleTiles(messy);
    expect(placed(settled)).toEqual({
      wide: layout(0, 0, 12, 2),
      clash: layout(2, 2, 6, 1),
      low: layout(0, 3, 6, 4),
      far: layout(3, 7, 9, 3),
    });
    expect(compact(settled)).toBe(true);
    expect(settled).toEqual(readingOrder(settled));
    expect(settleTiles(settled)).toEqual(settled);
    expect(messy[0]?.layout.y).toBe(30);
  });

  test("placeTile 上移或横移占位并下推，下移落到所压瓦片之下，未变更的落点保持原布局", () => {
    expect(placed(placeTile(grid, "c", layout(0, 7, 6, 8)))).toEqual({
      c: layout(0, 0, 6, 8),
      a: layout(0, 8, 6, 8),
      b: layout(6, 0, 6, 8),
    });
    expect(placed(placeTile(grid, "a", layout(0, 7, 6, 8)))).toEqual(placed(grid));
    expect(placed(placeTile(grid, "a", layout(0, 8, 6, 8)))).toEqual({
      c: layout(0, 0, 6, 8),
      a: layout(0, 8, 6, 8),
      b: layout(6, 0, 6, 8),
    });
    expect(placed(placeTile(grid, "b", layout(3, 0, 6, 8)))).toEqual({
      b: layout(3, 0, 6, 8),
      a: layout(0, 8, 6, 8),
      c: layout(0, 16, 6, 8),
    });
    expect(placed(placeTile(grid, "c", layout(17, -2, 6, 8)))).toEqual({
      a: layout(0, 0, 6, 8),
      c: layout(6, 0, 6, 8),
      b: layout(6, 8, 6, 8),
    });
    expect(placed(placeTile(grid, "unknown", layout(0, 0, 1, 1)))).toEqual(placed(grid));
  });

  test("placeTile 调整宽高后其余瓦片让位并向上压实", () => {
    expect(placed(placeTile(grid, "b", layout(6, 0, 12, 8)))).toEqual({
      b: layout(0, 0, 12, 8),
      a: layout(0, 8, 6, 8),
      c: layout(0, 16, 6, 8),
    });
    expect(placed(placeTile(grid, "a", layout(0, 0, 6, 4)))).toEqual({
      a: layout(0, 0, 6, 4),
      b: layout(6, 0, 6, 8),
      c: layout(0, 4, 6, 8),
    });
    expect(placed(placeTile(grid, "a", layout(0, 0, 6, 12))).c).toEqual(layout(0, 12, 6, 8));
  });

  test("shiftTile 与阅读顺序上的邻居互换位置，首尾越界不改布局", () => {
    expect(placed(shiftTile(grid, "b", "prev"))).toEqual({
      b: layout(0, 0, 6, 8),
      a: layout(6, 0, 6, 8),
      c: layout(0, 8, 6, 8),
    });
    const uneven = [tile("a", 0, 0, 8, 4), tile("b", 8, 0, 4, 4), tile("c", 0, 4, 12, 2)];
    expect(placed(shiftTile(uneven, "a", "next"))).toEqual({
      b: layout(0, 0, 4, 4),
      a: layout(4, 0, 8, 4),
      c: layout(0, 4, 12, 2),
    });
    expect(shiftTile(uneven, "c", "prev").map((t) => t.id)).toEqual(["a", "c", "b"]);
    expect(placed(shiftTile(grid, "a", "prev"))).toEqual(placed(grid));
    expect(placed(shiftTile(grid, "c", "next"))).toEqual(placed(grid));
  });

  test("placeTile 放大下方瓦片时，起始于更高行的瓦片原地不动", () => {
    const stacked = [tile("a", 0, 0, 6, 8), tile("b", 6, 0, 6, 4), tile("c", 6, 4, 6, 4)];
    expect(placed(placeTile(stacked, "c", layout(6, 4, 12, 4)))).toEqual({
      a: layout(0, 0, 6, 8),
      b: layout(6, 0, 6, 4),
      c: layout(0, 8, 12, 4),
    });
    expect(placed(placeTile(stacked, "c", layout(3, 4, 6, 4)))).toEqual({
      a: layout(0, 0, 6, 8),
      b: layout(6, 0, 6, 4),
      c: layout(3, 8, 6, 4),
    });
    expect(placed(placeTile(stacked, "c", layout(6, 4, 6, 12)))).toEqual({
      ...placed(stacked),
      c: layout(6, 4, 6, 12),
    });
  });

  test("shiftTile 同行互换不等宽瓦片仍留在本行，反向移动还原布局", () => {
    const pair = [tile("a", 0, 0, 4, 4), tile("b", 4, 0, 8, 4)];
    const swapped = shiftTile(pair, "a", "next");
    expect(placed(swapped)).toEqual({ b: layout(0, 0, 8, 4), a: layout(8, 0, 4, 4) });
    expect(shiftTile(swapped, "a", "prev")).toEqual(pair);
    expect(shiftTile(pair, "b", "prev")).toEqual(swapped);

    const spaced = [tile("a", 0, 0, 3, 4), tile("b", 6, 0, 6, 4)];
    const traded = shiftTile(spaced, "a", "next");
    expect(placed(traded)).toEqual({ b: layout(0, 0, 6, 4), a: layout(9, 0, 3, 4) });
    expect(shiftTile(traded, "a", "prev")).toEqual(spaced);

    const uneven = [tile("a", 0, 0, 4, 4), tile("b", 4, 0, 8, 8), tile("c", 0, 4, 4, 4)];
    const lifted = shiftTile(uneven, "a", "next");
    expect(placed(lifted)).toEqual({
      b: layout(0, 0, 8, 8),
      a: layout(8, 0, 4, 4),
      c: layout(0, 8, 4, 4),
    });
    expect(placed(shiftTile(lifted, "a", "prev"))).toEqual(placed(uneven));
  });

  describe("随机看板", () => {
    const random = (seed: number) => () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const WIDTHS = [3, 4, 6, 8, 12];
    const HEIGHTS = [4, 8, 12];
    const pick = <T>(next: () => number, from: readonly T[]) =>
      from[Math.floor(next() * from.length)]!;
    const board = (next: () => number) =>
      settleTiles(
        Array.from({ length: 2 + Math.floor(next() * 8) }, (_, i) =>
          tile(
            `t${i}`,
            Math.floor(next() * 12),
            Math.floor(next() * 40),
            pick(next, WIDTHS),
            pick(next, HEIGHTS),
          ),
        ),
      );
    const at = (tiles: readonly TileInput[], id: string) => tiles.find((t) => t.id === id)!.layout;
    const id = (t: TileInput) => t.id!;

    test("任意连续操作后布局始终零重叠、零悬空", () => {
      const next = random(7);
      let tiles = board(next);
      const size = tiles.length;
      for (let step = 0; step < 400; step++) {
        const moved = pick(next, tiles);
        const current = moved.layout;
        const op = Math.floor(next() * 4);
        tiles =
          op === 0
            ? placeTile(tiles, id(moved), {
                ...current,
                x: Math.floor(next() * 14) - 1,
                y: Math.floor(next() * 60) - 2,
              })
            : op === 1
              ? placeTile(tiles, id(moved), { ...current, w: pick(next, WIDTHS) })
              : op === 2
                ? placeTile(tiles, id(moved), { ...current, h: pick(next, HEIGHTS) })
                : shiftTile(tiles, id(moved), next() < 0.5 ? "prev" : "next");
        expect(compact(tiles)).toBe(true);
        expect(tiles).toHaveLength(size);
        expect(settleTiles(tiles)).toEqual(tiles);
      }
    });

    test("原地放置不改布局；调整大小或沿本行移动时，更高行的瓦片保持原位", () => {
      const next = random(11);
      for (let round = 0; round < 300; round++) {
        const tiles = board(next);
        const moved = pick(next, tiles);
        const { x, y, w, h } = moved.layout;
        expect(placeTile(tiles, id(moved), moved.layout)).toEqual(tiles);
        for (const target of [
          { x, y, w: pick(next, WIDTHS), h },
          { x, y, w, h: pick(next, HEIGHTS) },
          { x: Math.floor(next() * 12), y, w, h },
        ]) {
          const placedTiles = placeTile(tiles, id(moved), target);
          expect(compact(placedTiles)).toBe(true);
          for (const upper of tiles.filter((t) => t.layout.y < y))
            expect(at(placedTiles, id(upper))).toEqual(upper.layout);
        }
      }
    });

    test("同行相邻且相接的两个瓦片互换后仍在本行时，反向移动逐格还原", () => {
      const next = random(23);
      let reversed = 0;
      for (let round = 0; round < 2000; round++) {
        const tiles = board(next);
        for (const [i, a] of tiles.entries()) {
          const b = tiles[i + 1];
          if (!b || a.layout.y !== b.layout.y || a.layout.x + a.layout.w !== b.layout.x) continue;
          const swapped = shiftTile(tiles, id(a), "next");
          // Either one falls when what it now stands on is lower than what held it before.
          const { y } = a.layout;
          if (at(swapped, id(a)).y !== y || at(swapped, id(b)).y !== y) continue;
          expect(at(swapped, id(b)).x).toBe(a.layout.x);
          expect(at(swapped, id(a)).x).toBe(a.layout.x + b.layout.w);
          expect(shiftTile(swapped, id(a), "prev")).toEqual(tiles);
          expect(shiftTile(tiles, id(b), "prev")).toEqual(swapped);
          reversed++;
        }
      }
      expect(reversed).toBeGreaterThan(100);
    });

    test("新瓦片落在既有瓦片之上，不推动任何一个", () => {
      const next = random(31);
      for (let round = 0; round < 300; round++) {
        const tiles = board(next);
        const size = { w: pick(next, WIDTHS), h: pick(next, HEIGHTS) };
        const added = { ...tile("new", 0, 0, 1, 1), layout: nextTileLayout(tiles, size) };
        expect(compact([...tiles, added])).toBe(true);
        expect(settleTiles([...tiles, added])).toEqual(readingOrder([...tiles, added]));
      }
    });
  });
});

test("批量升级提示区分全部成功、部分失败与全部失败，并说明副本与失败原因", () => {
  const failures = [{ tile_id: "t3", title: "离职率", message: "升级后的卡片无法运行" }];
  expect(
    batchUpgradeToast({
      tiles: [],
      failures: [],
      summary: { drifted: 2, upgraded: 2, copied: 0, skipped: 0 },
    }),
  ).toEqual({ type: "success", title: "已升级 2 张视图" });
  expect(
    batchUpgradeToast({
      tiles: [],
      failures,
      summary: { drifted: 3, upgraded: 2, copied: 1, skipped: 1 },
    }),
  ).toEqual({
    type: "warning",
    title: "已升级 2 张视图（其中 1 张先复制再升级，原视图不变），1 张未能升级",
    description: "离职率：升级后的卡片无法运行",
  });
  expect(
    batchUpgradeToast({
      tiles: [],
      failures,
      summary: { drifted: 1, upgraded: 0, copied: 0, skipped: 1 },
    }),
  ).toEqual({
    type: "error",
    title: "1 张视图未能升级",
    description: "离职率：升级后的卡片无法运行",
  });
});
