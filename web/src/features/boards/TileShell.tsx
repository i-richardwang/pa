import { GripVerticalIcon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { cn } from "#/lib/cn";

// BoardCanvas 以 TILE_DRAG_HANDLE 作为栅格拖拽手柄选择器。卡片静止时透明，只在拖拽或缩放中补实底
// 以免与下方瓦片重叠透出；高亮与实底都依赖栅格项上的类名。
export const TILE_DRAG_HANDLE = "[data-slot=tile-drag-handle]";

const TILE_ACTIONS_REVEAL =
  "opacity-0 transition-opacity duration-150 focus-within:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100 md:group-hover/block:opacity-100 in-[.react-draggable-dragging]:invisible in-[.resizing]:invisible";

export function TileShell({
  title,
  subtitle,
  actions,
  editing,
  bare = false,
  children,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  editing: boolean;
  bare?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      className={cn(
        "group/block relative h-full min-h-0 w-full rounded-2xl md:rounded-xl",
        bare
          ? editing && "outline-1 outline-trans-15 outline-dashed outline-offset-4"
          : "ring-1 ring-trans-10",
        "in-[.react-draggable-dragging]:bg-surface-primary in-[.react-draggable-dragging]:ring-2 in-[.react-draggable-dragging]:ring-highlight in-[.resizing]:bg-surface-primary in-[.resizing]:ring-2 in-[.resizing]:ring-highlight",
      )}
      data-slot="board-tile"
    >
      {editing ? (
        <div
          className={cn(
            "absolute top-0 left-0 h-full -translate-x-full px-1 opacity-0 transition-opacity group-hover/block:opacity-100 pointer-coarse:opacity-100",
            bare ? "pt-0.5" : "pt-2",
          )}
        >
          <div
            aria-hidden="true"
            className="flex h-7 w-5 cursor-grab items-center justify-center rounded-sm active:cursor-grabbing md:hover:bg-trans-5"
            data-slot="tile-drag-handle"
          >
            <GripVerticalIcon className="size-4 text-tertiary" />
          </div>
        </div>
      ) : null}
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden rounded-2xl md:rounded-xl">
        {title ? (
          <div className="px-4 pt-2.5">
            <div className="flex gap-0.5">
              <div className="relative min-h-[28px] min-w-0 grow">
                <div className="mt-1">
                  <h2
                    className="truncate font-book text-base leading-[20px]"
                    data-slot="board-tile-title"
                  >
                    {title}
                  </h2>
                </div>
              </div>
            </div>
          </div>
        ) : null}
        {subtitle ? (
          <div className="-mt-0.5 space-x-1.5 truncate px-4" data-slot="board-tile-subtitle">
            {subtitle}
          </div>
        ) : null}
        <div
          className={cn(
            "flex min-h-0 grow flex-col",
            bare ? null : "justify-between gap-3 p-4 md:gap-2 md:pt-3",
          )}
        >
          {children}
        </div>
      </div>
      {actions ? (
        <div className={cn("absolute top-0 right-0", bare ? null : "pt-2.5 pr-4")}>
          <div
            className={cn("flex items-center rounded-lg bg-surface-primary", TILE_ACTIONS_REVEAL)}
            data-slot="board-tile-actions"
          >
            {actions}
          </div>
        </div>
      ) : null}
    </div>
  );
}
