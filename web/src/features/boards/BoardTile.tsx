import type { BoardTileView, CrystalBoxPayload } from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import {
  GitCompareArrowsIcon,
  PencilIcon,
  RulerIcon,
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

export type TileActions = {
  onResize: (tile: BoardTileView, w: number) => void;
  onRemove: (tile: BoardTileView) => void;
  onEditText: (tile: Extract<BoardTileView, { kind: "markdown" }>) => void;
  onCompare: (tile: Extract<BoardTileView, { kind: "artifact"; available: true }>) => void;
};

function TileFrame({
  tile,
  title,
  badges,
  editable,
  actions,
  children,
}: {
  tile: BoardTileView;
  title: string;
  badges?: ReactNode;
  editable: boolean;
  actions: TileActions;
  children: ReactNode;
}): ReactElement {
  const placement = tileGridStyle(tile.layout);
  return (
    <section
      aria-label={title}
      className="flex min-w-0 flex-col rounded-xl border border-trans-10 bg-surface-primary lg:[grid-column:var(--tile-col)]"
      style={{ "--tile-col": placement.gridColumn } as CSSProperties}
    >
      <header className="flex items-center gap-2 border-trans-10 border-b px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate font-book text-primary text-xs">{title}</span>
        {badges}
        {editable ? (
          <RowMenu label={`瓦片操作：${title}`}>
            {tile.kind === "markdown" ? (
              <MenuItem onClick={() => actions.onEditText(tile)}>
                <PencilIcon aria-hidden="true" />
                编辑文本
              </MenuItem>
            ) : null}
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
            <PopupSection>
              <MenuItem onClick={() => actions.onRemove(tile)}>
                <Trash2Icon aria-hidden="true" />
                移出画布
              </MenuItem>
            </PopupSection>
          </RowMenu>
        ) : null}
      </header>
      <div className="min-w-0 p-2">{children}</div>
    </section>
  );
}

export function BoardTile({
  boardId,
  tile,
  viewport,
  editable,
  actions,
}: {
  boardId: string;
  tile: BoardTileView;
  viewport: BoardViewport;
  editable: boolean;
  actions: TileActions;
}): ReactElement {
  if (tile.kind === "markdown") {
    return (
      <TileFrame actions={actions} editable={editable} tile={tile} title="文本">
        <TextMarkdown className="px-2 py-1 text-xs leading-6" md={tile.markdown_text} />
      </TileFrame>
    );
  }
  if (!tile.available) {
    return (
      <TileFrame actions={actions} editable={editable} tile={tile} title="不可用的卡片">
        <div className="flex h-full items-center justify-center gap-2 p-4 text-secondary text-xs">
          <TriangleAlertIcon aria-hidden="true" className="size-4" />
          {tile.message}
        </div>
      </TileFrame>
    );
  }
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
      editable={editable}
      tile={tile}
      title={tile.artifact.title}
    >
      <ArtifactTileBody boardId={boardId} tileId={tile.id} viewport={viewport} />
    </TileFrame>
  );
}

function ArtifactTileBody({
  boardId,
  tileId,
  viewport,
}: {
  boardId: string;
  tileId: string;
  viewport: BoardViewport;
}): ReactElement {
  const run = useQuery(tileRunQueryOptions(tileRunInput(boardId, tileId, viewport)));
  // A re-run from the card's own controls replaces this tile's card until the viewport changes.
  const [edited, setEdited] = useState<{ base: string; payload: CrystalBoxPayload } | null>(null);
  const error = errorText(run.error);
  if (error) {
    return (
      <Alert variant="error">
        <AlertTitle>{error}</AlertTitle>
      </Alert>
    );
  }
  if (!run.data) return <LoadingMark className="py-12" />;
  const base = run.data.payload.run_id;
  const payload = edited?.base === base ? edited.payload : run.data.payload;
  return (
    <LiveCard
      key={payload.run_id}
      onPayloadChange={(next) => setEdited({ base, payload: next })}
      payload={payload}
    />
  );
}
