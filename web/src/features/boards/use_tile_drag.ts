import { type BoardTileView, GRID_COLUMNS, type TileLayout } from "@pa/server/console-protocol";
import { type PointerEvent, useEffect, useEffectEvent, useRef, useState } from "react";
import { edgeSpeed, placeTile, rowAt, type TileInput } from "./board_model";

type Drop = { id: string; tiles: TileInput[]; layout: TileLayout };
type Cell = { x: number; y: number };
type Pointer = { clientX: number; clientY: number };
type HandleEvent = PointerEvent<HTMLButtonElement>;

export type DragHandle = {
  onPointerDown: (event: HandleEvent) => void;
  onPointerMove: (event: HandleEvent) => void;
  onPointerUp: (event: HandleEvent) => void;
  onPointerCancel: () => void;
};

/** The grid cell under the pointer, measured from the tracks the board is laid out with. */
function gridCell(handle: Element, { clientX, clientY }: Pointer): Cell | null {
  const grid = handle.closest("[data-board-grid]");
  if (!grid) return null;
  const rect = grid.getBoundingClientRect();
  const css = getComputedStyle(grid);
  const tracks = css.gridTemplateRows.split(" ").map(parseFloat).filter(Number.isFinite);
  return {
    x: Math.floor(
      ((clientX - rect.left) * GRID_COLUMNS) / (rect.width + parseFloat(css.columnGap)),
    ),
    y: rowAt(clientY - rect.top, tracks),
  };
}

/** The nearest ancestor the page scrolls in. */
function scrollerOf(element: Element): Element | null {
  let at = element.parentElement;
  while (at && !/auto|scroll/.test(getComputedStyle(at).overflowY)) at = at.parentElement;
  return at;
}

/** A tile picked up by its handle, and where on it: in cells from its corner. */
type Held = { tile: BoardTileView; grab: Cell; handle: Element; pointer: Pointer };

/**
 * Moves one tile by its handle, scrolling the page while it is held near an edge. The board stays as
 * it is until the tile is let go; Esc puts it back.
 */
export function useTileDrag({
  tiles,
  disabled,
  onDrop,
}: {
  tiles: readonly TileInput[];
  disabled: boolean;
  onDrop: (tiles: TileInput[]) => void;
}): { drop: Drop | undefined; handle: (tile: BoardTileView) => DragHandle } {
  const held = useRef<Held | null>(null);
  const [drop, setDrop] = useState<Drop>();
  const dragging = drop !== undefined;

  function cancel(): void {
    held.current = null;
    setDrop(undefined);
  }

  /** Works out where the held tile would land with the pointer where it is. */
  function aim(): void {
    if (!held.current) return;
    const { tile, grab, handle, pointer } = held.current;
    const cell = gridCell(handle, pointer);
    if (!cell) return;
    const layout = { ...tile.layout, x: cell.x - grab.x, y: cell.y - grab.y };
    if (layout.x === drop?.layout.x && layout.y === drop.layout.y) return;
    setDrop({ id: tile.id, layout, tiles: placeTile(tiles, tile.id, layout) });
  }

  const scrollAtEdge = useEffectEvent((elapsed: number) => {
    const page = held.current && scrollerOf(held.current.handle);
    if (!held.current || !page) return;
    const { top, bottom } = page.getBoundingClientRect();
    const speed = edgeSpeed(held.current.pointer.clientY, top, bottom);
    if (speed === 0) return;
    page.scrollTop += speed * elapsed;
    aim();
  });

  useEffect(() => {
    if (!dragging) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      held.current = null;
      setDrop(undefined);
    };
    document.addEventListener("keydown", onKeyDown, true);
    let last = performance.now();
    let frame = requestAnimationFrame(function follow(now) {
      scrollAtEdge(Math.max(0, now - last));
      last = now;
      frame = requestAnimationFrame(follow);
    });
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      cancelAnimationFrame(frame);
    };
  }, [dragging]);

  const handle = (tile: BoardTileView): DragHandle => ({
    onPointerDown: (event) => {
      const { currentTarget, clientX, clientY } = event;
      const cell = gridCell(currentTarget, event);
      if (event.button !== 0 || disabled || !cell) return;
      currentTarget.setPointerCapture(event.pointerId);
      held.current = {
        tile,
        grab: { x: cell.x - tile.layout.x, y: cell.y - tile.layout.y },
        handle: currentTarget,
        pointer: { clientX, clientY },
      };
    },
    onPointerMove: ({ clientX, clientY }) => {
      if (held.current?.tile.id !== tile.id) return;
      held.current.pointer = { clientX, clientY };
      aim();
    },
    onPointerUp: () => {
      const landed = drop?.tiles.find(({ id }) => id === tile.id)?.layout;
      cancel();
      if (disabled || drop?.id !== tile.id) return;
      if (landed && (landed.x !== tile.layout.x || landed.y !== tile.layout.y)) onDrop(drop.tiles);
    },
    onPointerCancel: cancel,
  });

  return { drop, handle };
}
