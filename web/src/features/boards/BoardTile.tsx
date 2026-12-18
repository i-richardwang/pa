import {
  type BoardTileView,
  type CrystalBoxPayload,
  TRUST_BADGE_LABEL,
  type TrustBadge,
} from "@pa/kernel/protocol";
import { clockSummary, LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ExternalLinkIcon,
  GitCompareArrowsIcon,
  PencilIcon,
  RulerIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { type CSSProperties, type ReactElement, type ReactNode, useState } from "react";
import { LiveCard } from "#/features/studio";
import { errorText } from "#/lib/errors";
import { tileRunQueryOptions } from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  MenuItem,
  PopupSection,
  RowMenu,
  TextMarkdown,
} from "#/ui/index";
import { type BoardViewport, TILE_WIDTHS, tileGridStyle, tileRunInput } from "./board_model";

const TRUST_DOT: Record<TrustBadge, string> = {
  certified: "bg-positive",
  derived: "bg-blue-base",
  draft: "bg-yellow-base",
};

export type TileActions = {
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
  menuExtras?: ReactNode;
  editable: boolean;
  canMovePrev: boolean;
  canMoveNext: boolean;
  actions: TileActions;
  children: ReactNode;
}): ReactElement {
  const placement = tileGridStyle(tile.layout);
  const showMenu = editable || Boolean(menuExtras);
  return (
    <section
      aria-label={title}
      className="flex min-w-0 flex-col rounded-xl border border-trans-10 bg-surface-primary lg:[grid-column:var(--tile-col)]"
      style={{ "--tile-col": placement.gridColumn } as CSSProperties}
    >
      <header className="flex items-center gap-2 border-trans-10 border-b px-3.5 py-2">
        {trustBadge ? (
          <span
            aria-label={TRUST_BADGE_LABEL[trustBadge]}
            className={`size-2 shrink-0 rounded-full ${TRUST_DOT[trustBadge]}`}
            role="img"
            title={TRUST_BADGE_LABEL[trustBadge]}
          />
        ) : null}
        <h3 className="min-w-0 flex-1 truncate font-medium text-primary text-xs">{title}</h3>
        {meta}
        {badges}
        {showMenu ? (
          <RowMenu label={`卡片操作：${title}`}>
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
                {TILE_WIDTHS.map((option) => (
                  <MenuItem
                    disabled={tile.layout.w === option.w}
                    key={option.w}
                    onClick={() => actions.onResize(tile, option.w)}
                  >
                    <RulerIcon aria-hidden="true" />
                    {option.label}
                  </MenuItem>
                ))}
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
      <div className="min-w-0 px-3.5 pt-2.5 pb-3">{children}</div>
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
  // A re-run from the card's own controls replaces this tile's card until the viewport changes.
  const [edited, setEdited] = useState<{ base: string; payload: CrystalBoxPayload } | null>(null);
  const [controlsOpen, setControlsOpen] = useState(false);
  const error = errorText(run.error);
  const base = run.data?.payload.run_id ?? null;
  const payload = base ? (edited?.base === base ? edited.payload : run.data?.payload) : undefined;

  return (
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
          <MenuItem onClick={() => setControlsOpen((open) => !open)}>
            <SlidersHorizontalIcon aria-hidden="true" />
            {controlsOpen ? "收起筛选控件" : "调整时点与维度"}
          </MenuItem>
          <MenuItem onClick={() => actions.onOpenInStudio(tile.artifact.id)}>
            <ExternalLinkIcon aria-hidden="true" />
            在探索中打开
          </MenuItem>
        </>
      }
      meta={
        payload ? (
          <span className="hidden shrink-0 text-2xs text-secondary tabular-nums sm:inline">
            {clockSummary(payload.clock, payload.meta.clock_points)}
          </span>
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
          onPayloadChange={(next) => setEdited({ base, payload: next })}
          payload={payload}
          showControls={controlsOpen}
          variant="tile"
        />
      )}
    </TileFrame>
  );
}
