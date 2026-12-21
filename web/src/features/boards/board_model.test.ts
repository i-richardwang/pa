import { describe, expect, test } from "bun:test";
import type {
  ArtifactDrift,
  BoardSummary,
  BoardTileView,
  WorkspaceSource,
} from "@pa/kernel/protocol";
import {
  artifactBlockReason,
  batchUpgradeToast,
  describeDrift,
  driftEmptyMessage,
  EMPTY_VIEWPORT,
  filterBoards,
  isArtifactFullyLocked,
  latestWatermarkOf,
  moveTile,
  positionTile,
  nextTileLayout,
  reflowTiles,
  resizeTile,
  TILE_WIDTHS,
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

  test("resizeTile 收紧 x 以保持在 12 列内，tileGridStyle 输出 1 起始网格线", () => {
    expect(resizeTile(layout(8, 2, 4, 6), 12)).toEqual(layout(0, 2, 12, 6));
    expect(tileGridStyle(layout(6, 8, 6, 4))).toEqual({
      gridColumn: "7 / span 6",
      gridRow: "9 / span 4",
    });
    expect(TILE_WIDTHS.some((opt) => opt.w === 3)).toBe(true);
  });

  test("reflowTiles 与 moveTile 保持 12 列无重叠排布并支持前移与后移", () => {
    const tiles: TileInput[] = [
      { id: "t1", kind: "artifact", artifact_id: "a1", layout: layout(0, 0, 3, 4) },
      { id: "t2", kind: "artifact", artifact_id: "a2", layout: layout(3, 0, 6, 8) },
      { id: "t3", kind: "artifact", artifact_id: "a3", layout: layout(0, 8, 6, 8) },
    ];
    expect(reflowTiles(tiles).map((t) => [t.id, t.layout])).toEqual([
      ["t1", layout(0, 0, 3, 4)],
      ["t2", layout(3, 0, 6, 8)],
      ["t3", layout(0, 8, 6, 8)],
    ]);
    const moved = moveTile(tiles, "t3", "prev");
    expect(moved.map((t) => [t.id, t.layout])).toEqual([
      ["t1", layout(0, 0, 3, 4)],
      ["t3", layout(3, 0, 6, 8)],
      ["t2", layout(0, 8, 6, 8)],
    ]);
    expect(moveTile(tiles, "t1", "prev").map((t) => t.id)).toEqual(["t1", "t2", "t3"]);
    expect(moveTile(tiles, "t3", "next").map((t) => t.id)).toEqual(["t1", "t2", "t3"]);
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
    ).toContain("k-匿名");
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

test("拖动边界夹紧，碰撞时下推保留占位，未知瓦片不改布局", () => {
  const tiles: TileInput[] = [
    { kind: "retain", id: "hidden", layout: layout(6, 0, 6, 6) },
    { kind: "markdown", id: "move", markdown_text: "text", layout: layout(0, 0, 6, 4) },
  ];
  expect(positionTile(tiles, "unknown", 0, 0)).toBe(tiles);
  expect(positionTile(tiles, "move", 17, -2).map((t) => t.layout)).toEqual([
    layout(6, 0, 6, 4),
    layout(6, 4, 6, 6),
  ]);
  expect(tiles[0]?.layout.y).toBe(0);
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
