import type { BoardSummary } from "@pa/server/console-protocol";
import {
  AlignLeftIcon,
  ArchiveIcon,
  ChartNoAxesColumnIcon,
  FileCheckIcon,
  LayoutDashboardIcon,
} from "lucide-react";
import type { MouseEvent, ReactElement } from "react";
import { cn } from "#/lib/cn";
import { PRESET_LABELS } from "#/shared/labels";
import { Badge, Magpie, MenuItem, RowMenu, TimeText } from "#/ui/index";
import { tileGridStyle } from "./board_model";

function audienceOf(board: BoardSummary): string {
  if (board.owner === "shared") return "他人共享";
  return board.visibility === "shared" ? "团队共享" : "仅自己";
}

function contentsOf(board: BoardSummary): string {
  const tiles = board.composition;
  if (!board.tile_count) return "暂无内容";
  if (!tiles?.length) return `${board.tile_count} 项内容`;
  const views = tiles.filter((tile) => tile.kind === "artifact").length;
  const texts = tiles.length - views;
  return [views && `${views} 张视图`, texts && `${texts} 段文字`].filter(Boolean).join(" · ");
}

// The board list only knows the saved layout and the kind of each tile. Never run a view for its cover.
function BoardPreview({ board }: { board: BoardSummary }): ReactElement {
  const tiles = board.composition;
  const EmptyIcon = board.preset === "report" ? FileCheckIcon : LayoutDashboardIcon;
  return (
    <div
      aria-hidden="true"
      data-slot="board-preview"
      className={cn(
        "pointer-events-none relative grid aspect-[2/1] max-h-52 min-h-36 w-full shrink-0 place-items-center overflow-hidden rounded-xl bg-trough [background-image:radial-gradient(var(--color-line)_0.8px,transparent_0.8px)] [background-size:12px_12px]",
        board.preset === "report" ? "text-chart-4" : "text-chart-1",
      )}
    >
      {tiles?.length ? (
        <div
          className="absolute inset-x-[12%] inset-y-[11%] grid min-h-0 grid-cols-12 rounded-lg border border-line bg-page p-1.5 shadow-control"
          style={{
            gridTemplateRows: `repeat(${Math.max(...tiles.map(({ layout }) => layout.y + layout.h))}, minmax(0, 1fr))`,
          }}
        >
          {tiles.map(({ id, kind, layout }) => {
            const Mark = kind === "markdown" ? AlignLeftIcon : ChartNoAxesColumnIcon;
            return (
              <div
                key={id}
                style={tileGridStyle(layout)}
                className={cn(
                  "m-0.5 flex min-h-0 min-w-0 items-center justify-center overflow-hidden rounded-md",
                  kind === "markdown"
                    ? "bg-muted text-ink-2"
                    : "bg-current/10 ring-1 ring-inset ring-current/15",
                )}
              >
                <Mark className="size-5 max-h-[72%] max-w-[72%]" strokeWidth={1.5} />
              </div>
            );
          })}
        </div>
      ) : (
        <EmptyIcon className="size-9 text-tertiary" strokeWidth={1.25} />
      )}
    </div>
  );
}

export function BoardCover({
  board,
  onOpen,
  onArchive,
}: {
  board: BoardSummary;
  onOpen: () => void;
  onArchive: () => void;
}): ReactElement {
  function open(event: MouseEvent<HTMLAnchorElement>): void {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpen();
  }
  const Icon = board.preset === "report" ? FileCheckIcon : LayoutDashboardIcon;
  return (
    <Magpie.Card
      description={board.description?.trim()}
      title={
        <Magpie.CardLink href={`/boards/${encodeURIComponent(board.id)}`} onClick={open}>
          {board.title}
        </Magpie.CardLink>
      }
    >
      <BoardPreview board={board} />
      <div className="mt-auto flex items-center gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-1.5">
              <Icon aria-hidden="true" className="size-3.5 text-secondary" />
              {PRESET_LABELS[board.preset]}
            </span>

            <span className="text-secondary tabular-nums">{contentsOf(board)}</span>
            {board.has_drift ? <Badge variant="warning">有更新</Badge> : null}
          </div>
          <p className="text-micro text-secondary">
            <span>{audienceOf(board)}</span>
            <span aria-hidden="true"> · </span>
            <span className="whitespace-nowrap tabular-nums">
              <TimeText value={board.updated_at} /> 更新
            </span>
          </p>
        </div>
        {board.owner === "self" ? (
          <RowMenu className="relative -mr-1.5" reveal="always" label={`看板操作：${board.title}`}>
            <MenuItem onClick={onArchive} icon={<ArchiveIcon />}>
              归档
            </MenuItem>
          </RowMenu>
        ) : null}
      </div>
    </Magpie.Card>
  );
}
