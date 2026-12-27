import { type BoardTileView, GRID_COLUMNS } from "@pa/server/console-protocol";
import {
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  boardRowTracks,
  placeTile,
  settleTiles,
  shiftTile,
  type TileInput,
  tileGridStyle,
} from "./board_model";
import type { TileEditing, InsertKind } from "./TileFrame";
import { DOCUMENT_GRID } from "./document_layout";
import { useTileDrag } from "./use_tile_drag";

/**
 * Lays tiles out on the 12-column grid; a narrow screen stacks them in reading order. While
 * `editing`, every tile can be moved, resized and removed, each change saved as it is made.
 */
export function BoardGrid({
  ordered,
  flow,
  onInsert,
  tiles,
  editing,
  saving,
  onChange,
  onRemoveUnavailable,
  children,
}: {
  /** The tiles as shown, in reading order. */
  ordered: readonly BoardTileView[];
  flow: boolean;
  onInsert: (tile: BoardTileView, kind: InsertKind) => void;
  /** The same tiles as they would be saved. */
  tiles: readonly TileInput[];
  editing: boolean;
  saving: boolean;
  onChange: (tiles: TileInput[]) => void;
  onRemoveUnavailable: (id: string) => void;
  children: (tile: BoardTileView, editing: TileEditing | null) => ReactNode;
}): ReactElement {
  const grid = useRef<HTMLDivElement>(null);
  const [resizable, setResizable] = useState(false);
  // The size menu is portalled outside the board and cannot see its container query.
  useLayoutEffect(() => {
    const element = grid.current;
    if (!editing || !element || flow) return;
    const measure = () =>
      setResizable(
        getComputedStyle(element).gridTemplateColumns.split(" ").length === GRID_COLUMNS,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [editing, flow]);

  const { drop, handle } = useTileDrag({ tiles, disabled: saving, onDrop: onChange });
  const landing = drop?.layout && drop.tiles.find(({ id }) => id === drop.id)?.layout;

  function tools(tile: BoardTileView, index: number): TileEditing {
    return {
      handle: handle(tile),
      insert: (kind) => onInsert(tile, kind),
      dragging: drop?.id === tile.id,
      resizable: !flow && resizable,
      saving,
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
      className={
        flow
          ? DOCUMENT_GRID
          : "grid shrink-0 grid-cols-1 content-start gap-5 data-dragging:[overflow-anchor:none] @3xl/board:auto-rows-[52px] @3xl/board:grid-cols-12 @3xl/board:gap-y-0 @3xl/board:[grid-template-rows:var(--board-rows)]"
      }
      aria-busy={saving}
      data-board-grid
      ref={grid}
      // The landing area pushes tiles around; anchored to one of them, the page would scroll itself.
      data-dragging={drop ? "" : undefined}
      style={flow ? undefined : ({ "--board-rows": boardRowTracks(ordered) } as CSSProperties)}
    >
      {landing ? (
        <div
          className="pointer-events-none z-10 mb-5 rounded-xl border-2 border-ink-2 border-dashed bg-muted"
          style={tileGridStyle(landing)}
        />
      ) : null}
      {ordered.map((tile, index) => children(tile, editing && !flow ? tools(tile, index) : null))}
    </div>
  );
}
