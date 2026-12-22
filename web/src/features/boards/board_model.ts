import {
  type ArtifactDrift,
  type ArtifactPinModes,
  type ArtifactView,
  type BoardBatchUpgrade,
  type BoardSummary,
  type BoardTileView,
  isArtifactFullyLocked,
  type TileLayout,
  type WorkspaceSource,
} from "@pa/server/console-protocol";
import type { OrgScope, QueryComparison } from "@pa/kernel/protocol";

export const GRID_COLUMNS = 12;
const DEFAULT_TILE = { w: 6, h: 8 } as const;
export const TILE_HEIGHTS = [
  { h: 4, label: "紧凑" },
  { h: 8, label: "标准" },
  { h: 12, label: "宽大" },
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

export const PRESET_LABELS: Record<BoardSummary["preset"], string> = {
  dashboard: "经营看板",
  report: "定稿汇报",
};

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

/** CSS grid placement of a tile on the 12-column board. */
export function tileGridStyle(layout: TileLayout): { gridColumn: string; gridRow: string } {
  return {
    gridColumn: `${layout.x + 1} / span ${layout.w}`,
    gridRow: `${layout.y + 1} / span ${layout.h}`,
  };
}

/** A new tile goes beside the bottom-most row's last tile when it fits, else below everything. */
export function nextTileLayout(
  tiles: readonly Pick<BoardTileView, "layout">[],
  size: { w: number; h: number } = DEFAULT_TILE,
): TileLayout {
  if (tiles.length === 0) return { x: 0, y: 0, ...size };
  const bottom = Math.max(...tiles.map((t) => t.layout.y + t.layout.h));
  const lastRowY = Math.max(...tiles.map((t) => t.layout.y));
  const lastRow = tiles.filter((t) => t.layout.y === lastRowY);
  const right = Math.max(...lastRow.map((t) => t.layout.x + t.layout.w));
  const rowBottom = Math.max(...lastRow.map((t) => t.layout.y + t.layout.h));
  const blocked = tiles.some(
    ({ layout: t }) => t.y + t.h > lastRowY && t.x < right + size.w && t.x + t.w > right,
  );
  if (!blocked && right + size.w <= GRID_COLUMNS && rowBottom === bottom) {
    return { x: right, y: lastRowY, ...size };
  }
  return { x: 0, y: bottom, ...size };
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
 * Moves or resizes one tile and lets the others settle around it. Landing on rows another tile
 * holds, it takes them when it moved up or sideways and rests beneath them when it moved down.
 */
export function placeTile(
  tiles: readonly TileInput[],
  id: string,
  layout: TileLayout,
): TileInput[] {
  const tile = tiles.find((t) => t.id === id);
  if (!tile) return settleTiles(tiles);
  const target = fit(layout);
  const down = target.y > tile.layout.y;
  const others = readingOrder(tiles.filter((t) => t !== tile));
  const above = ({ layout: l }: TileInput) => (down ? l.y : l.y + l.h) <= target.y;
  return settle([
    ...others.filter(above),
    { ...tile, layout: target },
    ...others.filter((t) => !above(t)),
  ]);
}

/** Trades places with the previous or next tile in reading order. */
export function shiftTile(
  tiles: readonly TileInput[],
  id: string,
  direction: "prev" | "next",
): TileInput[] {
  const ordered = readingOrder(tiles);
  const from = ordered.findIndex((t) => t.id === id);
  const tile = ordered[from];
  const neighbor = ordered[from + (direction === "prev" ? -1 : 1)];
  if (!tile || !neighbor) return settleTiles(tiles);
  const at = (moved: TileInput, { layout: to }: TileInput) => ({
    ...moved,
    layout: { ...moved.layout, x: to.x, y: to.y },
  });
  return settleTiles(
    tiles.map((t) => (t === tile ? at(tile, neighbor) : t === neighbor ? at(neighbor, tile) : t)),
  );
}

export type TileInput =
  | { id: string; kind: "retain"; layout: TileLayout }
  | { id?: string; kind: "artifact"; artifact_id: string; layout: TileLayout }
  | { id?: string; kind: "markdown"; markdown_text: string; layout: TileLayout };

export function toTileInputs(tiles: readonly BoardTileView[]): TileInput[] {
  return tiles.flatMap((tile): TileInput[] => {
    if (tile.kind === "markdown") {
      return [
        { id: tile.id, kind: "markdown", markdown_text: tile.markdown_text, layout: tile.layout },
      ];
    }
    return tile.available
      ? [{ id: tile.id, kind: "artifact", artifact_id: tile.artifact_id, layout: tile.layout }]
      : [{ id: tile.id, kind: "retain", layout: tile.layout }];
  });
}

export function orgScopeFilterLabel(scope: OrgScope | null): string {
  if (!scope || scope.kind === "all") return "全部组织";
  const count = (scope.organizations?.length ?? 0) + (scope.department_ids?.length ?? 0);
  return count === 0 ? "全部组织" : `已选 ${count} 个组织/部门`;
}

type DriftLine = { label: string; detail: string; drifted: boolean };

/** Logic, closure and vintage drift as reader-facing lines; the clock never counts as drift. */
export function describeDrift(drift: ArtifactDrift): DriftLine[] {
  if ("status" in drift) return [{ label: "状态", detail: drift.message, drifted: false }];
  const lines: DriftLine[] = [
    {
      label: "逻辑",
      detail:
        drift.logic.status === "following"
          ? `跟随官方指标 · 当前 ${drift.logic.latest_version}`
          : drift.logic.status === "drifted"
            ? `锁定 ${drift.logic.resolved_version} · 官方已升级至 ${drift.logic.latest_version}`
            : `锁定 ${drift.logic.resolved_version} · 已是最新`,
      drifted: drift.logic.status === "drifted",
    },
    {
      label: "数据",
      detail:
        drift.vintage.status === "drifted"
          ? `锁定 ${drift.vintage.resolved_vintage} · 已有新发布 ${drift.vintage.current_vintage}`
          : `读取 ${drift.vintage.resolved_vintage}`,
      drifted: drift.vintage.status === "drifted",
    },
  ];
  if (drift.closure?.status === "drifted") {
    lines.push({ label: "依赖", detail: "引用的指标或数据源定义已变化", drifted: true });
  }
  return lines;
}

/** Which pins an upgrade of a drifted view would move; drifted dependencies count as logic. */
export function driftTargets(drift: ArtifactDrift): { logic: boolean; vintage: boolean } {
  if ("status" in drift) return { logic: false, vintage: false };
  return {
    logic: drift.logic.status === "drifted" || drift.closure?.status === "drifted",
    vintage: drift.vintage.status === "drifted",
  };
}

/** What every tile of an open board is run under; empty fields fall back to the tile's pins. */
export type BoardViewport = {
  org: OrgScope | null;
  month: string | null;
  compare?: "yoy" | "mom";
  latest: boolean;
};

export const EMPTY_VIEWPORT: BoardViewport = { org: null, month: null, latest: false };

export { isArtifactFullyLocked };

export function artifactBlockReason(
  artifact: ArtifactPinModes & Pick<ArtifactView, "visibility">,
  { sharedBoard, reportBoard }: { sharedBoard: boolean; reportBoard: boolean },
): string | null {
  if (sharedBoard && artifact.visibility === "private") {
    return "私有视图不能放入团队共享看板";
  }
  if (reportBoard && !isArtifactFullyLocked(artifact)) {
    return "定稿汇报仅允许添加「定格快照」视图（逻辑、数据版本与观察时点均锁定）";
  }
  return null;
}

/** Empty-state explanation for tile drift comparison; returns null when per-cell deltas exist. */
export function driftEmptyMessage(
  data: Pick<
    QueryComparison,
    "comparable" | "note" | "overall_delta" | "deltas" | "suppressed_delta_count"
  >,
): string | null {
  if (!data.comparable) {
    return (
      data.note ??
      "锁定版本与最新版本的输出列或维度结构已变化，无法逐格比对（请查看上方结构变化后按需升级）"
    );
  }
  if (data.overall_delta?.length) return null;
  if (data.deltas.length === 0 && data.suppressed_delta_count > 0) {
    return "可比单元格均受隐私保护阈值隐藏，暂不展示差值";
  }
  if (data.deltas.length === 0) {
    return "锁定版本与最新版本之间没有可对齐的共同维度行";
  }
  return null;
}

export function tileRunInput(boardId: string, tileId: string, viewport: BoardViewport) {
  return {
    board_id: boardId,
    tile_id: tileId,
    pin_mode: viewport.latest ? ("latest" as const) : ("pinned" as const),
    ...(viewport.org && { org_override: viewport.org }),
    ...(viewport.month && { month: viewport.month }),
    ...(viewport.compare && { compare_to: viewport.compare }),
  };
}

/** One toast for a batch upgrade: what moved, what was copied first, and what stayed and why. */
export function batchUpgradeToast({ summary, failures }: BoardBatchUpgrade): {
  type: "success" | "warning" | "error";
  title: string;
  description?: string;
} {
  const upgraded =
    summary.copied > 0
      ? `已升级 ${summary.upgraded} 张视图（其中 ${summary.copied} 张为他人共享视图的副本）`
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
