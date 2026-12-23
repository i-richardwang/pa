import type { BoardTileView } from "@pa/server/console-protocol";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import {
  boardRowTracks,
  placeTile,
  settleTiles,
  shiftTile,
  type TileInput,
  tileGridStyle,
} from "./board_model";
import type { TileEditing } from "./TileFrame";
import { useTileDrag } from "./use_tile_drag";

/**
 * Lays tiles out on the 12-column grid; a narrow screen stacks them in reading order. While
 * `editing`, every tile can be moved, resized and removed, each change saved as it is made.
 */
export function BoardGrid({
  ordered,
  tiles,
  editing,
  saving,
  onChange,
  onRemoveUnavailable,
  children,
}: {
  /** The tiles as shown, in reading order. */
  ordered: readonly BoardTileView[];
  /** The same tiles as they would be saved. */
  tiles: readonly TileInput[];
  editing: boolean;
  saving: boolean;
  onChange: (tiles: TileInput[]) => void;
  onRemoveUnavailable: (id: string) => void;
  children: (tile: BoardTileView, editing: TileEditing | null) => ReactNode;
}): ReactElement {
  const { drop, handle } = useTileDrag({ tiles, disabled: saving, onDrop: onChange });
  const landing = drop?.tiles.find(({ id }) => id === drop.id)?.layout;

  function tools(tile: BoardTileView, index: number): TileEditing {
    return {
      handle: handle(tile),
      dragging: drop?.id === tile.id,
      canMovePrev: index > 0,
      canMoveNext: index < ordered.length - 1,
      onResize: (size) => onChange(placeTile(tiles, tile.id, { ...tile.layout, ...size })),
      onMove: (direction) => onChange(shiftTile(tiles, tile.id, direction)),
      onRemove: () =>
        tile.kind === "artifact" && !tile.available
          ? onRemoveUnavailable(tile.id)
          : onChange(settleTiles(tiles.filter(({ id }) => id !== tile.id))),
    };
  }

  return (
    <div
      className="grid shrink-0 grid-cols-1 content-start gap-5 data-dragging:[overflow-anchor:none] lg:auto-rows-[52px] lg:grid-cols-12 lg:gap-y-0 lg:[grid-template-rows:var(--board-rows)]"
      data-board-grid
      // The landing area pushes tiles around; anchored to one of them, the page would scroll itself.
      data-dragging={drop ? "" : undefined}
      style={{ "--board-rows": boardRowTracks(ordered) } as CSSProperties}
    >
      {landing ? (
        <div
          className="pointer-events-none z-10 mb-5 rounded-xl border-2 border-interactive-base border-dashed bg-blue-weaker opacity-70"
          style={tileGridStyle(landing)}
        />
      ) : null}
      {ordered.map((tile, index) => children(tile, editing ? tools(tile, index) : null))}
    </div>
  );
}
