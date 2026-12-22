import { describe, expect, test } from "bun:test";
import type {
  ArtifactDrift,
  BoardSummary,
  BoardTileView,
  WorkspaceSource,
} from "@pa/server/console-protocol";
import {
  artifactBlockReason,
  batchUpgradeToast,
  describeDrift,
  driftEmptyMessage,
  EMPTY_VIEWPORT,
  filterBoards,
  isArtifactFullyLocked,
  latestWatermarkOf,
  nextTileLayout,
  placeTile,
  readingOrder,
  settleTiles,
  shiftTile,
  type TileInput,
  tileGridStyle,
  tileRunInput,
  toTileInputs,
} from "./board_model";

const layout = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

describe("board_model", () => {
  test("nextTileLayout 优先填充最后一行剩余列，放不下时换到最底部", () => {
    expect(nextTileLayout([])).toEqual(layout(0, 0, 6, 8));
    expect(nextTileLayout([{ layout: layout(0, 0, 6, 8) }])).toEqual(layout(6, 0, 6, 8));
    expect(
      nextTileLayout([{ layout: layout(0, 0, 6, 8) }, { layout: layout(6, 0, 6, 8) }]),
    ).toEqual(layout(0, 8, 6, 8));
    expect(
      nextTileLayout([{ layout: layout(6, 0, 6, 12) }, { layout: layout(0, 4, 6, 8) }]),
    ).toEqual(layout(0, 12, 6, 8));
    const tall = [{ layout: layout(0, 0, 4, 12) }, { layout: layout(4, 0, 4, 6) }];
    expect(nextTileLayout(tall, { w: 4, h: 8 })).toEqual(layout(8, 0, 4, 8));
    expect(nextTileLayout(tall)).toEqual(layout(0, 12, 6, 8));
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

  test("filterBoards 按类型与漂移筛选", () => {
    const boards = [
      { id: "b1", preset: "dashboard", has_drift: true },
      { id: "b2", preset: "report", has_drift: false },
    ] as BoardSummary[];
    expect(filterBoards(boards, "report", false).map((b) => b.id)).toEqual(["b2"]);
    expect(filterBoards(boards, "all", true).map((b) => b.id)).toEqual(["b1"]);
  });

  test("describeDrift 标出逻辑、数据与依赖漂移", () => {
    const drift = {
      artifact_id: "a1",
      logic: {
        status: "drifted",
        unit_id: "u",
        resolved_version: "1.0.0",
        latest_version: "1.1.0",
      },
      vintage: { status: "current", resolved_vintage: "v1", current_vintage: "v1" },
      closure: { status: "drifted", recorded_digest: "x", current_digest: "y" },
      clock: { mode: "fixed", resolved: { kind: "latest" } },
    } as unknown as ArtifactDrift;
    expect(describeDrift(drift).map((line) => [line.label, line.drifted])).toEqual([
      ["逻辑", true],
      ["数据", false],
      ["依赖", true],
    ]);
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
      pin_mode: "latest",
      org_override: { kind: "scoped", organizations: ["Org A"] },
      month: "2026-10",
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
    ).toContain("定格快照");
    expect(
      artifactBlockReason(unlockedShared, { sharedBoard: true, reportBoard: false }),
    ).toBeNull();
  });

  test("driftEmptyMessage 区分不可比、匿名隐藏、无共同维度行与可比表格", () => {
    expect(
      driftEmptyMessage({
        comparable: false,
        note: "两侧指标量纲不同",
        deltas: [],
        suppressed_delta_count: 0,
      }),
    ).toBe("两侧指标量纲不同");
    expect(
      driftEmptyMessage({ comparable: false, deltas: [], suppressed_delta_count: 0 }),
    ).toContain("输出列或维度结构已变化");
    expect(
      driftEmptyMessage({ comparable: true, deltas: [], suppressed_delta_count: 2 }),
    ).toContain("受隐私保护阈值隐藏");
    expect(
      driftEmptyMessage({ comparable: true, deltas: [], suppressed_delta_count: 0 }),
    ).toContain("没有可对齐的共同维度行");
    expect(
      driftEmptyMessage({
        comparable: true,
        deltas: [
          {
            key_values: { org_name: "Org A" },
            measure_key: "hc",
            measure_title: "人数",
            reference_value: 10,
            current_value: 10,
            diff: 0,
            pct_change: 0,
          },
        ],
        suppressed_delta_count: 0,
      }),
    ).toBeNull();
  });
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

  test("任意连续操作后布局始终零重叠、零悬空", () => {
    let seed = 7;
    const next = (bound: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % bound;
    };
    let tiles = settleTiles(
      Array.from({ length: 9 }, (_, i) =>
        tile(`t${i}`, next(12), next(40), 1 + next(12), 1 + next(12)),
      ),
    );
    for (let step = 0; step < 300; step++) {
      const id = `t${next(9)}`;
      const current = tiles.find((t) => t.id === id)!.layout;
      const op = next(4);
      tiles =
        op === 0
          ? placeTile(tiles, id, { ...current, x: next(14) - 1, y: next(60) - 2 })
          : op === 1
            ? placeTile(tiles, id, { ...current, w: [3, 4, 6, 8, 12][next(5)]! })
            : op === 2
              ? placeTile(tiles, id, { ...current, h: [4, 8, 12][next(3)]! })
              : shiftTile(tiles, id, next(2) ? "prev" : "next");
      expect(compact(tiles)).toBe(true);
      expect(tiles).toHaveLength(9);
      expect(settleTiles(tiles)).toEqual(tiles);
    }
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
    title: "已升级 2 张视图（其中 1 张为他人共享视图的副本），1 张未能升级",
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
