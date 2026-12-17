import { describe, expect, test } from "bun:test";
import type { ArtifactDrift, BoardSummary, BoardTileView } from "@pa/kernel/protocol";
import {
  artifactBlockReason,
  describeDrift,
  driftEmptyMessage,
  EMPTY_VIEWPORT,
  filterBoards,
  isArtifactFullyLocked,
  nextTileLayout,
  resizeTile,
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
  });

  test("toTileInputs 保留瓦片 id 并丢弃无权读取的卡片瓦片", () => {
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
      clock: { kind: "point", at: "2026-10" },
    });
  });

  test("isArtifactFullyLocked 与 artifactBlockReason 按共享画布与定稿汇报拦截不合规卡片", () => {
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
      "私有卡片",
    );
    expect(
      artifactBlockReason(unlockedShared, { sharedBoard: false, reportBoard: true }),
    ).toContain("全部锁定");
    expect(
      artifactBlockReason(unlockedShared, { sharedBoard: true, reportBoard: false }),
    ).toBeNull();
  });

  test("driftEmptyMessage 区分不可比、匿名隐藏、无共同维度行与可比表格", () => {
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
            baseline_value: 10,
            derived_value: 10,
            diff: 0,
            pct_change: 0,
          },
        ],
        suppressed_delta_count: 0,
      }),
    ).toBeNull();
  });
});
