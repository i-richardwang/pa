import type { CrystalBoxPayload, TrustBadge } from "@pa/kernel/protocol";
import type { BoardTileView } from "@pa/server/console-protocol";
import { clockSummary, LoadingMark, TileCaliber, TRUST } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  DownloadIcon,
  ExternalLinkIcon,
  GitCompareArrowsIcon,
  GripVerticalIcon,
  Maximize2Icon,
  PencilIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { type CSSProperties, type ReactElement, type ReactNode, useState } from "react";
import { errorText } from "#/lib/errors";
import { tileRunQueryOptions } from "#/queries";
import { LiveCard } from "#/shared/LiveCard";
import { useCardExportCsv } from "#/shared/use_card_export_csv";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  MenuItem,
  PopupSection,
  RowMenu,
  TextMarkdown,
  ToggleGroup,
  ToggleGroupItem,
  toastManager,
} from "#/ui/index";
import {
  type BoardViewport,
  TILE_HEIGHTS,
  TILE_WIDTHS,
  tileGridStyle,
  tileRunInput,
} from "./board_model";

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
  fill = false,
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
  /** The content sizes itself to the tile, which then needs a height where the grid sets none. */
  fill?: boolean;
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
        (simple ? "" : "border border-trans-10 bg-surface-primary") +
        (fill ? " max-lg:h-88" : "")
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
            className="pa-focus hidden shrink-0 cursor-grab touch-none rounded text-tertiary hover:text-primary active:cursor-grabbing lg:inline-flex"
            onPointerDown={(e) => actions.onDrag(tile, e, "start")}
            onPointerMove={(e) => actions.onDrag(tile, e, "move")}
            onPointerUp={(e) => actions.onDrag(tile, e, "end")}
            onPointerCancel={(e) => actions.onDrag(tile, e, "cancel")}
          >
            <GripVerticalIcon aria-hidden="true" className="size-3.5" />
          </button>
        )}
        {trustBadge ? (
          <span
            aria-label={TRUST[trustBadge].label}
            className={`size-2 shrink-0 rounded-full ${TRUST[trustBadge].dot}`}
            role="img"
            title={TRUST[trustBadge].label}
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
                  <ToggleGroup
                    aria-label="卡片高度"
                    grow
                    onValueChange={(h) => h && actions.onHeight(tile, Number(h))}
                    size="small"
                    value={String(tile.layout.h)}
                  >
                    {TILE_HEIGHTS.map((option) => (
                      <ToggleGroupItem key={option.h} value={String(option.h)}>
                        {option.label}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                  <span className="text-2xs text-tertiary">卡片宽度</span>
                  <ToggleGroup
                    aria-label="卡片宽度"
                    grow
                    onValueChange={(w) => w && actions.onResize(tile, Number(w))}
                    size="small"
                    value={String(tile.layout.w)}
                  >
                    {TILE_WIDTHS.map((option) => (
                      <ToggleGroupItem
                        aria-label={option.label}
                        key={option.w}
                        title={option.label}
                        value={String(option.w)}
                      >
                        {option.short}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </div>
              </PopupSection>
            ) : null}
            {editable ? (
              <PopupSection>
                <MenuItem onClick={() => actions.onRemove(tile)}>
                  <Trash2Icon aria-hidden="true" />
                  移出看板
                </MenuItem>
              </PopupSection>
            ) : null}
          </RowMenu>
        ) : null}
      </header>
      <div
        className={`min-h-0 min-w-0 flex-1 overflow-auto px-3 pb-2 ${fill ? "flex flex-col" : ""}`}
      >
        {children}
      </div>
    </section>
  );
}

/** A text tile. One the agent wrote opens no outside links and ages with the data it was based on. */
function MarkdownContent({
  tile,
  publication,
  onEdit,
}: {
  tile: Extract<BoardTileView, { kind: "markdown" }>;
  publication: string | undefined;
  onEdit: (() => void) | undefined;
}): ReactElement {
  const authored = tile.authored_publication_version;
  return (
    <>
      {authored && publication && authored !== publication ? (
        <div
          className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-yellow-base/20 bg-yellow-base/8 px-2.5 py-1 text-2xs text-yellow-strong"
          data-slot="stale-narrative"
          role="note"
        >
          <span className="min-w-0 flex-1">此段叙述撰写于旧数据版本，对应图表已更新</span>
          {onEdit ? (
            <Button onClick={onEdit} size="xs" variant="tertiary">
              编辑文本
            </Button>
          ) : null}
        </div>
      ) : null}
      <TextMarkdown
        allowExternalLinks={authored === undefined}
        className="px-1 py-0.5 text-xs leading-6"
        md={tile.markdown_text}
      />
    </>
  );
}

export function BoardTile({
  boardId,
  tile,
  publication,
  viewport,
  editable,
  canMovePrev,
  canMoveNext,
  actions,
}: {
  boardId: string;
  tile: BoardTileView;
  /** The publication the charts of a live board read now; none on a report, whose charts are fixed. */
  publication: string | undefined;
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
        <MarkdownContent
          onEdit={editable ? () => actions.onEditText(tile) : undefined}
          publication={publication}
          tile={tile}
        />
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
  const { exporting, exportCsv } = useCardExportCsv({
    onExported: (title) => toastManager.add({ type: "success", title }),
    onFailed: (title) => toastManager.add({ type: "error", title }),
  });
  // A re-run from the card's own controls replaces this tile's card until the viewport changes.
  const [edited, setEdited] = useState<{ base: string; payload: CrystalBoxPayload } | null>(null);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const error = errorText(run.error);
  const base = run.data?.payload.run_id ?? null;
  const payload = base ? (edited?.base === base ? edited.payload : run.data?.payload) : undefined;

  return (
    <TileFrame
      actions={actions}
      badges={
        tile.has_drift ? (
          <Badge
            render={
              <button
                className="pa-focus cursor-pointer"
                onClick={() => actions.onCompare(tile)}
                type="button"
              />
            }
            variant="warning"
          >
            <GitCompareArrowsIcon aria-hidden="true" />
            可升级
          </Badge>
        ) : null
      }
      canMoveNext={canMoveNext}
      canMovePrev={canMovePrev}
      editable={editable}
      fill
      menuExtras={
        <>
          {payload ? (
            <MenuItem onClick={() => setExpanded(true)}>
              <Maximize2Icon aria-hidden="true" />
              放大查看
            </MenuItem>
          ) : null}
          <MenuItem onClick={() => setControlsOpen((open) => !open)}>
            <SlidersHorizontalIcon aria-hidden="true" />
            {controlsOpen ? "收起筛选控件" : "调整时点与维度"}
          </MenuItem>
          {payload ? (
            <MenuItem disabled={exporting} onClick={() => exportCsv(payload.run_id)}>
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
              onClick={() => setExpanded(true)}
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
          controls={controlsOpen || undefined}
          expanded={expanded}
          onExpandedChange={setExpanded}
          onPayloadChange={(next) => setEdited({ base, payload: next })}
          payload={payload}
          variant="tile"
        />
      )}
    </TileFrame>
  );
}
