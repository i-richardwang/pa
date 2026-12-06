import "react-grid-layout/css/styles.css";
import { LoadingMark, useElementSize } from "@pa/result-view";
import type { TimeSpec } from "@pa/semantic";
import type { BoardOrgOverride } from "#/lib/board_org_override";
import { LayoutDashboardIcon, PlusIcon } from "lucide-react";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import {
  type Layout,
  Responsive,
  type ResponsiveLayouts,
  verticalCompactor,
} from "react-grid-layout";
import { Button, EmptyPanel } from "#/ui/index";
import { AddTileBar } from "./AddTileDialog";
import type { BoardRecordRequest } from "./BoardRecordSheet";
import { ReportTile } from "./ReportTile";
import { TextTile } from "./TextTile";
import {
  type BoardDraftTile,
  buildResponsiveLayouts,
  deriveRowHeight,
  GRID_BREAKPOINTS,
  GRID_COLS,
  GRID_CONTAINER_PADDING,
  GRID_MARGINS,
  type GridBreakpoint,
  tilesInReadingOrder,
} from "./tile_sizing";

const DRAG_CANCEL = "[data-dontdrag], button, a, input, textarea, select";

type BoardCanvasProps = {
  boardId: string;
  boardRevision: number;
  isArchived: boolean;
  editing: boolean;
  editable: boolean;
  tiles: readonly BoardDraftTile[];
  persistedReportIds: ReadonlySet<string>;
  activeOrgOverride: BoardOrgOverride;
  timeOverride: TimeSpec | null;
  onLayoutChange: (lgLayout: Layout) => void;
  onMoveTile: (tileId: string, direction: "up" | "down") => void;
  onChangeText: (tileId: string, nextText: string) => void;
  onRemoveTile: (tileId: string) => void;
  onDrilldown: (request: BoardRecordRequest) => void;
  onOpenAddTile: () => void;
  onEnterEdit: () => void;
};

export function BoardCanvas({
  boardId,
  boardRevision,
  isArchived,
  editing,
  editable,
  tiles,
  persistedReportIds,
  activeOrgOverride,
  timeOverride,
  onLayoutChange,
  onMoveTile,
  onChangeText,
  onRemoveTile,
  onDrilldown,
  onOpenAddTile,
  onEnterEdit,
}: BoardCanvasProps): ReactElement {
  const [mounted, setMounted] = useState(false);
  const activeBreakpointRef = useRef<GridBreakpoint>("lg");
  const { ref: canvasRef, size: canvasSize } = useElementSize<HTMLDivElement>();

  useEffect(() => {
    setMounted(true);
  }, []);

  const readingOrder = useMemo(() => tilesInReadingOrder(tiles), [tiles]);
  const orderIndexById = useMemo(
    () => new Map(readingOrder.map((tile, index) => [tile.id, index])),
    [readingOrder],
  );
  const layouts = useMemo(() => buildResponsiveLayouts(tiles), [tiles]);
  const rowHeight = deriveRowHeight(canvasSize?.width);

  function handleResponsiveLayoutChange(
    _current: Layout,
    allLayouts: ResponsiveLayouts<string>,
  ): void {
    if (!editing || activeBreakpointRef.current !== "lg") return;
    const lg = allLayouts.lg;
    if (!lg) return;
    onLayoutChange(lg);
  }

  return (
    <div ref={canvasRef}>
      {tiles.length === 0 ? (
        <EmptyPanel
          action={
            editing ? (
              <Button onClick={onOpenAddTile} variant="filled">
                <PlusIcon aria-hidden="true" />
                添加瓦片
              </Button>
            ) : editable && !isArchived ? (
              <Button onClick={onEnterEdit} variant="filled">
                编辑看板
              </Button>
            ) : undefined
          }
          description={
            editing
              ? "从报告库或查询历史加入可视化卡片，或添加 Markdown 文本说明。"
              : editable && !isArchived
                ? "点击右上角「编辑看板」加入报告与文本说明。"
                : "维护人尚未向此看板添加内容。"
          }
          icon={<LayoutDashboardIcon aria-hidden="true" />}
          text="这个看板还没有瓦片"
        />
      ) : mounted && canvasSize !== null && canvasSize.width > 0 ? (
        <Responsive
          breakpoints={GRID_BREAKPOINTS}
          cols={GRID_COLS}
          compactor={verticalCompactor}
          containerPadding={GRID_CONTAINER_PADDING}
          dragConfig={{ enabled: editing, cancel: DRAG_CANCEL }}
          layouts={layouts}
          margin={GRID_MARGINS}
          onBreakpointChange={(nextBp) => {
            activeBreakpointRef.current = nextBp === "sm" ? "sm" : "lg";
          }}
          onLayoutChange={editing ? handleResponsiveLayoutChange : undefined}
          resizeConfig={{ enabled: editing }}
          rowHeight={rowHeight}
          width={canvasSize.width}
        >
          {tiles.map((tile) => {
            const orderIdx = orderIndexById.get(tile.id) ?? -1;
            const canMoveUp = orderIdx > 0;
            const canMoveDown = orderIdx >= 0 && orderIdx < readingOrder.length - 1;
            return (
              // 禁止加 overflow-hidden，以免裁切超出卡片的弹出菜单（内容裁切由 TileShell 负责）。
              <div className="min-h-0 min-w-0" key={tile.id}>
                {tile.type === "text" ? (
                  <TextTile
                    canMoveDown={canMoveDown}
                    canMoveUp={canMoveUp}
                    editing={editing}
                    onChangeText={(nextText) => onChangeText(tile.id, nextText)}
                    onMoveDown={() => onMoveTile(tile.id, "down")}
                    onMoveUp={() => onMoveTile(tile.id, "up")}
                    onRemove={editing ? () => onRemoveTile(tile.id) : undefined}
                    text={tile.text}
                  />
                ) : (
                  <ReportTile
                    boardArchived={isArchived}
                    boardId={boardId}
                    boardRevision={boardRevision}
                    canMoveDown={canMoveDown}
                    canMoveUp={canMoveUp}
                    editing={editing}
                    onDrilldown={onDrilldown}
                    onMoveDown={() => onMoveTile(tile.id, "down")}
                    onMoveUp={() => onMoveTile(tile.id, "up")}
                    onRemove={editing ? () => onRemoveTile(tile.id) : undefined}
                    orgOverride={activeOrgOverride}
                    persisted={persistedReportIds.has(tile.report_id)}
                    tile={tile}
                    timeOverride={timeOverride}
                  />
                )}
              </div>
            );
          })}
        </Responsive>
      ) : (
        <LoadingMark className="py-16" label="正在布局看板…" size="small" />
      )}

      {editing ? (
        <div className="mt-8">
          <AddTileBar onClick={onOpenAddTile} />
        </div>
      ) : null}
    </div>
  );
}
