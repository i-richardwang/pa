import { type BoardTileView, GRID_COLUMNS } from "@pa/server/console-protocol";
import {
  ArrowDownIcon,
  ArrowDownUpIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  GripVerticalIcon,
  PencilIcon,
  XIcon,
} from "lucide-react";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { cn } from "#/lib/cn";
import {
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  PopupSection,
  ToggleGroup,
  ToggleGroupItem,
} from "#/ui/index";
import {
  TILE_HEIGHTS,
  TILE_WIDTHS,
  narrowViewHeight,
  tileGridStyle,
  viewHeight,
} from "./board_model";
import type { DragHandle } from "./use_tile_drag";

/** What a tile offers while its board is being edited. */
export type TileEditing = {
  handle: DragHandle;
  dragging: boolean;
  resizable: boolean;
  saving: boolean;
  canMovePrev: boolean;
  canMoveNext: boolean;
  onResize: (size: { w: number } | { h: number }) => void;
  onMove: (direction: "prev" | "next") => void;
  onRemove: () => void;
};

function SizeChoice({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: number;
  options: readonly { value: number; text: string; name: string }[];
  onChange: (value: number) => void;
  disabled: boolean;
}): ReactElement {
  return (
    <PopupSection label={label}>
      <div className="px-1 pb-1">
        <ToggleGroup
          aria-label={label}
          disabled={disabled}
          grow
          onValueChange={(next) => next && onChange(Number(next))}
          size="small"
          value={String(value)}
        >
          {options.map((option) => (
            <ToggleGroupItem
              aria-label={option.name}
              key={option.value}
              title={option.name}
              value={String(option.value)}
            >
              {option.text}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    </PopupSection>
  );
}

const WIDTHS = TILE_WIDTHS.map(({ w, short, label }) => ({ value: w, text: short, name: label }));
const HEIGHTS = TILE_HEIGHTS.map(({ h, label }) => ({ value: h, text: label, name: label }));

/** How far a view's title stays clear of its `TileTools`. */
export const TILE_TOOLS_CLEARANCE = "pr-12";

/** Size, order and removal of one tile. The keyboard reaches everything dragging does. */
export function TileTools({
  tile,
  title,
  editing: { resizable, saving, canMovePrev, canMoveNext, onResize, onMove, onRemove },
  onRewrite,
  className,
}: {
  tile: BoardTileView;
  title: string;
  editing: TileEditing;
  onRewrite?: () => void;
  className?: string;
}): ReactElement {
  const { w, h } = tile.layout;
  return (
    <div className={cn("flex shrink-0 items-center", className)} data-slot="tile-tools">
      {onRewrite ? (
        <Button
          aria-label="编辑文本"
          disabled={saving}
          onClick={onRewrite}
          size="icon"
          title="编辑文本"
          variant="tertiary-subtle"
        >
          <PencilIcon aria-hidden="true" />
        </Button>
      ) : null}
      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label={`调整布局：${title}`}
              disabled={saving}
              className="gap-0.5 px-1.5 tabular-nums pointer-coarse:min-h-10 pointer-coarse:min-w-10"
              size="xs"
              title={resizable ? "大小与顺序" : "顺序"}
              variant="tertiary-subtle"
            />
          }
        >
          {resizable ? (
            <span>
              {TILE_WIDTHS.find((option) => option.w === w)?.short ?? `${w}/${GRID_COLUMNS}`}
            </span>
          ) : (
            <ArrowDownUpIcon aria-hidden="true" />
          )}
          <ChevronDownIcon aria-hidden="true" className="size-3" />
        </MenuTrigger>
        <MenuPopup align="end" width={resizable ? "medium" : "x-small"}>
          {resizable ? (
            <>
              <SizeChoice
                disabled={saving}
                label="宽度"
                onChange={(next) => onResize({ w: next })}
                options={WIDTHS}
                value={w}
              />
              {/* 整行文本的高度由内容决定；与视图并排时，保存的高度决定下一排从哪里开始。 */}
              {tile.kind === "markdown" && w === GRID_COLUMNS ? null : (
                <SizeChoice
                  disabled={saving}
                  label="高度"
                  onChange={(next) => onResize({ h: next })}
                  options={HEIGHTS}
                  value={h}
                />
              )}
            </>
          ) : null}
          <PopupSection>
            <MenuItem
              disabled={saving || !canMovePrev}
              onClick={() => onMove("prev")}
              icon={<ArrowUpIcon />}
            >
              前移
            </MenuItem>
            <MenuItem
              disabled={saving || !canMoveNext}
              onClick={() => onMove("next")}
              icon={<ArrowDownIcon />}
            >
              后移
            </MenuItem>
          </PopupSection>
          <PopupSection>
            <MenuItem
              aria-label={`移出看板：${title}`}
              disabled={saving}
              onClick={onRemove}
              icon={<XIcon />}
            >
              移出看板
            </MenuItem>
          </PopupSection>
        </MenuPopup>
      </Menu>
    </div>
  );
}

// The narrow loading state borrows the last rendered height, never the previous viewport's numbers.
function rememberReadyHeight(frame: HTMLElement | null) {
  if (!frame) return;
  const observer = new ResizeObserver(([entry]) => {
    const height = entry?.borderBoxSize[0]?.blockSize;
    if (height && frame.querySelector("[data-stage]")) {
      frame.style.setProperty("--ready-height", `${height}px`);
    }
  });
  observer.observe(frame);
  return () => observer.disconnect();
}

/** A tile's place on the grid. The gutter beneath it belongs to its rows, see `boardRowTracks`. */
export function TileFrame({
  tile,
  title,
  editing,
  className,
  children,
}: {
  tile: BoardTileView;
  title: string;
  /** Present while the board is being edited. */
  editing: TileEditing | null;
  className?: string;
  children: ReactNode;
}): ReactElement {
  const { gridColumn, gridRow } = tileGridStyle(tile.layout);
  const text = tile.kind === "markdown";
  return (
    <section
      aria-label={title}
      ref={tile.kind === "artifact" && tile.available ? rememberReadyHeight : undefined}
      className={cn(
        "group/tile relative flex min-w-0 flex-col rounded-2xl @3xl/board:mb-5 @3xl/board:[grid-column:var(--tile-col)] @3xl/board:[grid-row:var(--tile-row)]",
        !text && "@3xl/board:h-(--tile-height)",
        editing?.dragging && "opacity-50",
        className,
      )}
      style={
        {
          "--tile-col": gridColumn,
          "--tile-row": gridRow,
          "--tile-height": `${viewHeight(tile.layout)}px`,
          "--narrow-height": `${narrowViewHeight(tile.layout)}px`,
        } as CSSProperties
      }
    >
      {editing ? (
        <button
          aria-label={`拖动 ${title}`}
          className={cn(
            "pa-focus absolute hidden h-6 w-3.5 cursor-grab touch-none items-center justify-center rounded text-tertiary hover:text-primary active:cursor-grabbing @3xl/board:inline-flex",
            text ? "-top-px -left-4" : "top-2.5 left-px",
          )}
          // Pointers only: `TileTools` moves the tile from the keyboard.
          tabIndex={-1}
          type="button"
          {...editing.handle}
        >
          <GripVerticalIcon aria-hidden="true" className="size-3.5" />
        </button>
      ) : null}
      {children}
    </section>
  );
}
