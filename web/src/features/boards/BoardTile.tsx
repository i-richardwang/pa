import {
  type BoardTileView,
  type CrystalBoxPayload,
  TRUST_BADGE_LABEL,
  type TrustBadge,
} from "@pa/kernel/protocol";
import { clockSummary, LoadingMark, TileCaliber } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  DownloadIcon,
  ExternalLinkIcon,
  GitCompareArrowsIcon,
  Maximize2Icon,
  PencilIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { type CSSProperties, type ReactElement, type ReactNode, useState } from "react";
import { LiveCard } from "#/features/studio";
import { downloadText } from "#/lib/download";
import { errorText } from "#/lib/errors";
import { tileRunQueryOptions, useExportCsvMutation } from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  MenuItem,
  PopupSection,
  RowMenu,
  TextMarkdown,
  toastManager,
} from "#/ui/index";
import { type BoardViewport, TILE_WIDTHS, tileGridStyle, tileRunInput } from "./board_model";

const TRUST_DOT: Record<TrustBadge, string> = {
  certified: "bg-positive",
  derived: "bg-blue-base",
  draft: "bg-yellow-base",
};

export type TileActions = {
  onDrag: (
    tile: BoardTileView,
    e: React.PointerEvent<HTMLButtonElement>,
    phase: "start" | "move" | "end" | "cancel",
  ) => void;
  onHeight: (tile: BoardTileView, h: number) => void;
  onResize: (tile: BoardTileView, w: number) => void;
  onMove: (tile: BoardTileView, direction: "prev" | "next") => void;
  onRemove: (tile: BoardTileView) => void;
  onEditText: (tile: Extract<BoardTileView, { kind: "markdown" }>) => void;
  onCompare: (tile: Extract<BoardTileView, { kind: "artifact"; available: true }>) => void;
  onOpenInStudio: (artifactId: string) => void;
};

function TileFrame({
  tile,
  title,
  trustBadge,
  meta,
  badges,
  quickActions,
  menuExtras,
  editable,
  canMovePrev,
  canMoveNext,
  actions,
  children,
}: {
  tile: BoardTileView;
  title: string;
  trustBadge?: TrustBadge;
  meta?: ReactNode;
  badges?: ReactNode;
  quickActions?: ReactNode;
  menuExtras?: ReactNode;
  editable: boolean;
  canMovePrev: boolean;
  canMoveNext: boolean;
  actions: TileActions;
  children: ReactNode;
}): ReactElement {
  const placement = tileGridStyle(tile.layout);
  const simple = tile.kind === "markdown" && /^(?:#{1,3}|>) /.test(tile.markdown_text);
  const showMenu = editable || Boolean(menuExtras);
  return (
    <section
      aria-label={title}
      className={
        "group/tile relative flex min-h-0 min-w-0 flex-col rounded-xl lg:[grid-column:var(--tile-col)] lg:[grid-row:var(--tile-row)] " +
        (simple ? "" : "border border-trans-10 bg-surface-primary")
      }
      style={
        { "--tile-col": placement.gridColumn, "--tile-row": placement.gridRow } as CSSProperties
      }
    >
      <header
        className={
          simple
            ? editable
              ? "absolute right-1 top-0 flex opacity-0 focus-within:opacity-100 group-hover/tile:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100"
              : "hidden"
            : "flex items-center gap-2 px-3.5 py-2"
        }
      >
        {editable && (
          <button
            type="button"
            aria-label={`拖动 ${title}`}
            className="hidden touch-none cursor-grab text-tertiary lg:inline"
            onPointerDown={(e) => actions.onDrag(tile, e, "start")}
            onPointerMove={(e) => actions.onDrag(tile, e, "move")}
            onPointerUp={(e) => actions.onDrag(tile, e, "end")}
            onPointerCancel={(e) => actions.onDrag(tile, e, "cancel")}
          >
            ⠿
          </button>
        )}
        {trustBadge ? (
          <span
            aria-label={TRUST_BADGE_LABEL[trustBadge]}
            className={`size-2 shrink-0 rounded-full ${TRUST_DOT[trustBadge]}`}
            role="img"
            title={TRUST_BADGE_LABEL[trustBadge]}
          />
        ) : null}
        <h3 hidden={simple} className="min-w-0 flex-1 truncate font-medium text-primary text-xs">
          {title}
        </h3>
        {meta}
        {badges}
        {quickActions}
        {showMenu ? (
          <RowMenu label={`卡片操作：${title}`} reveal="tile">
            {menuExtras}
            {editable && tile.kind === "markdown" ? (
              <MenuItem onClick={() => actions.onEditText(tile)}>
                <PencilIcon aria-hidden="true" />
                编辑文本
              </MenuItem>
            ) : null}
            {editable ? (
              <PopupSection>
                <MenuItem disabled={!canMovePrev} onClick={() => actions.onMove(tile, "prev")}>
                  <ArrowUpIcon aria-hidden="true" />
                  前移
                </MenuItem>
                <MenuItem disabled={!canMoveNext} onClick={() => actions.onMove(tile, "next")}>
                  <ArrowDownIcon aria-hidden="true" />
                  后移
                </MenuItem>
              </PopupSection>
            ) : null}
            {editable ? (
              <PopupSection>
                <div className="flex flex-col gap-1 px-2 py-1">
                  <span className="text-2xs text-tertiary">卡片高度</span>
                  <div className="flex gap-1">
                    {[5, 8, 12].map((h, i) => (
                      <button
                        key={h}
                        aria-pressed={tile.layout.h === h}
                        className="rounded px-2 py-1 text-xs hover:bg-trans-5 aria-pressed:bg-trans-10"
                        type="button"
                        onClick={() => actions.onHeight(tile, h)}
                      >
                        {["紧凑", "标准", "宽大"][i]}
                      </button>
                    ))}
                  </div>
                  <span className="text-2xs text-tertiary">卡片宽度</span>
                  <div className="grid grid-cols-5 gap-1">
                    {TILE_WIDTHS.map((option) => {
                      const active = tile.layout.w === option.w;
                      return (
                        <button
                          aria-label={option.label}
                          aria-pressed={active}
                          className={`cursor-pointer rounded-md border px-1.5 py-1 text-center text-2xs transition-colors pa-focus ${
                            active
                              ? "border-interactive-base bg-surface-secondary font-book text-primary"
                              : "border-trans-10 text-secondary hover:bg-trans-5 hover:text-primary"
                          }`}
                          key={option.w}
                          onClick={() => actions.onResize(tile, option.w)}
                          title={option.label}
                          type="button"
                        >
                          {option.short}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </PopupSection>
            ) : null}
            {editable ? (
              <PopupSection>
                <MenuItem
                  disabled={tile.kind === "artifact" && !tile.available}
                  onClick={() => actions.onRemove(tile)}
                >
                  <Trash2Icon aria-hidden="true" />
                  移出看板
                </MenuItem>
              </PopupSection>
            ) : null}
          </RowMenu>
        ) : null}
      </header>
      <div className="min-h-0 min-w-0 flex-1 overflow-auto px-3 pb-2">{children}</div>
    </section>
  );
}

export function BoardTile({
  boardId,
  tile,
  viewport,
  editable,
  canMovePrev,
  canMoveNext,
  actions,
}: {
  boardId: string;
  tile: BoardTileView;
  viewport: BoardViewport;
  editable: boolean;
  canMovePrev: boolean;
  canMoveNext: boolean;
  actions: TileActions;
}): ReactElement {
  if (tile.kind === "markdown") {
    return (
      <TileFrame
        actions={actions}
        canMoveNext={canMoveNext}
        canMovePrev={canMovePrev}
        editable={editable}
        tile={tile}
        title="文本"
      >
        <TextMarkdown className="px-1 py-0.5 text-xs leading-6" md={tile.markdown_text} />
      </TileFrame>
    );
  }
  if (!tile.available) {
    return (
      <TileFrame
        actions={actions}
        canMoveNext={canMoveNext}
        canMovePrev={canMovePrev}
        editable={editable}
        tile={tile}
        title="不可用的视图"
      >
        <div className="flex h-full items-center justify-center gap-2 p-4 text-secondary text-xs">
          <TriangleAlertIcon aria-hidden="true" className="size-4" />
          {tile.message}
        </div>
      </TileFrame>
    );
  }
  return (
    <ArtifactTile
      actions={actions}
      boardId={boardId}
      canMoveNext={canMoveNext}
      canMovePrev={canMovePrev}
      editable={editable}
      tile={tile}
      viewport={viewport}
    />
  );
}

function ArtifactTile({
  boardId,
  tile,
  viewport,
  editable,
  canMovePrev,
  canMoveNext,
  actions,
}: {
  boardId: string;
  tile: Extract<BoardTileView, { kind: "artifact"; available: true }>;
  viewport: BoardViewport;
  editable: boolean;
  canMovePrev: boolean;
  canMoveNext: boolean;
  actions: TileActions;
}): ReactElement {
  const run = useQuery(tileRunQueryOptions(tileRunInput(boardId, tile.id, viewport)));
  const exportCsv = useExportCsvMutation();
  // A re-run from the card's own controls replaces this tile's card until the viewport changes.
  const [edited, setEdited] = useState<{ base: string; payload: CrystalBoxPayload } | null>(null);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [expandedOpen, setExpandedOpen] = useState(false);
  const error = errorText(run.error);
  const base = run.data?.payload.run_id ?? null;
  const payload = base ? (edited?.base === base ? edited.payload : run.data?.payload) : undefined;

  function handleExportCsv(): void {
    if (!payload || exportCsv.isPending) return;
    exportCsv.mutate(payload.run_id, {
      onSuccess: (csv) => {
        downloadText(csv.filename, csv.content, csv.mime_type);
        toastManager.add({ type: "success", title: `已导出 ${csv.filename}` });
      },
      onError: (reason) =>
        toastManager.add({ type: "error", title: errorText(reason) ?? "导出 CSV 失败" }),
    });
  }

  return (
    <>
      <TileFrame
        actions={actions}
        badges={
          tile.has_drift ? (
            <Button onClick={() => actions.onCompare(tile)} size="xs" variant="tertiary">
              <GitCompareArrowsIcon aria-hidden="true" />
              <Badge variant="warning">可升级</Badge>
            </Button>
          ) : null
        }
        canMoveNext={canMoveNext}
        canMovePrev={canMovePrev}
        editable={editable}
        menuExtras={
          <>
            {payload ? (
              <MenuItem onClick={() => setExpandedOpen(true)}>
                <Maximize2Icon aria-hidden="true" />
                放大查看
              </MenuItem>
            ) : null}
            <MenuItem onClick={() => setControlsOpen((open) => !open)}>
              <SlidersHorizontalIcon aria-hidden="true" />
              {controlsOpen ? "收起筛选控件" : "调整时点与维度"}
            </MenuItem>
            {payload ? (
              <MenuItem disabled={exportCsv.isPending} onClick={handleExportCsv}>
                <DownloadIcon aria-hidden="true" />
                导出 CSV
              </MenuItem>
            ) : null}
            <MenuItem onClick={() => actions.onOpenInStudio(tile.artifact.id)}>
              <ExternalLinkIcon aria-hidden="true" />
              在探索中打开
            </MenuItem>
          </>
        }
        meta={
          payload ? (
            <span className="hidden max-w-1/3 truncate text-2xs text-secondary tabular-nums sm:inline">
              {clockSummary(payload.clock, payload.meta.clock_points)}
            </span>
          ) : null
        }
        quickActions={
          payload ? (
            <>
              <TileCaliber payload={payload} />
              <Button
                aria-label={`放大查看：${tile.artifact.title}`}
                className="opacity-0 transition-opacity focus-visible:opacity-100 group-hover/tile:opacity-100"
                onClick={() => setExpandedOpen(true)}
                size="icon-xs"
                title="放大查看"
                variant="tertiary"
              >
                <Maximize2Icon aria-hidden="true" className="size-3.5" />
              </Button>
            </>
          ) : null
        }
        tile={tile}
        title={tile.artifact.title}
        trustBadge={payload?.trust_badge}
      >
        {error ? (
          <Alert variant="error">
            <AlertTitle>{error}</AlertTitle>
          </Alert>
        ) : !payload || !base ? (
          <LoadingMark className="py-10" />
        ) : (
          <LiveCard
            key={payload.run_id}
            compareTo={viewport.compare}
            orgOverride={viewport.org ?? undefined}
            onPayloadChange={(next) => setEdited({ base, payload: next })}
            payload={payload}
            showControls={controlsOpen}
            variant="tile"
          />
        )}
      </TileFrame>

      {payload && base ? (
        <Dialog onOpenChange={setExpandedOpen} open={expandedOpen}>
          <DialogPopup className="sm:max-w-5xl">
            <DialogHeader className="sr-only">
              <DialogTitle>{tile.artifact.title}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <LiveCard
                key={`expanded-${payload.run_id}`}
                compareTo={viewport.compare}
                orgOverride={viewport.org ?? undefined}
                onPayloadChange={(next) => setEdited({ base, payload: next })}
                payload={payload}
                variant="default"
              />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}
