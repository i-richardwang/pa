import { type BoardTileView, GRID_COLUMNS } from "@pa/server/console-protocol";
import {
  ArrowDownIcon,
  EllipsisIcon,
  PlusIcon,
  TypeIcon,
  ChartColumnIcon,
  CopyIcon,
  Heading2Icon,
  ArrowUpIcon,
  GripVerticalIcon,
  XIcon,
} from "lucide-react";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { documentSpan } from "./document_layout";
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

export type InsertKind = "text" | "heading" | "view" | "duplicate";
export type TileEditing = {
  handle: DragHandle;
  insert: (kind: InsertKind) => void;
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

function TileTools({
  tile,
  title,
  editing,
}: {
  tile: BoardTileView;
  title: string;
  editing: TileEditing;
}): ReactElement {
  const { resizable, saving, canMovePrev, canMoveNext, onResize, onMove, onRemove, insert } =
    editing;
  const { w, h } = tile.layout;
  const location = "本行下方";
  return (
    <div
      data-slot="tile-tools"
      className={cn(
        "absolute z-10 flex items-center gap-0.5 rounded-lg bg-page p-0.5 shadow-control transition-opacity motion-reduce:transition-none pointer-fine:opacity-0 pointer-fine:delay-150 pointer-coarse:gap-0 group-hover/tile:opacity-100 group-hover/tile:delay-0 focus-within:opacity-100 focus-within:delay-0 has-data-popup-open:opacity-100",
        tile.kind === "markdown" ? "-top-7 right-0 pointer-coarse:top-0" : "top-1.5 right-2",
      )}
    >
      <button
        aria-label={`拖动 ${title}`}
        className={cn(
          "pa-focus hidden h-7 w-6 touch-none cursor-grab items-center justify-center rounded-md text-secondary hover:bg-trans-5 active:cursor-grabbing",
          "@3xl/board:inline-flex",
        )}
        tabIndex={-1}
        type="button"
        disabled={saving}
        {...editing.handle}
      >
        <GripVerticalIcon aria-hidden="true" className="size-4" />
      </button>
      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label={`在${location}插入：${title}`}
              disabled={saving}
              size="icon-sm"
              title={`在${location}插入`}
              variant="tertiary-subtle"
            />
          }
        >
          <PlusIcon aria-hidden="true" />
        </MenuTrigger>
        <MenuPopup align="start">
          <PopupSection label={`在${location}插入`}>
            <MenuItem icon={<TypeIcon />} onClick={() => insert("text")}>
              正文
            </MenuItem>
            <MenuItem icon={<Heading2Icon />} onClick={() => insert("heading")}>
              小标题
            </MenuItem>
            <MenuItem icon={<ChartColumnIcon />} onClick={() => insert("view")}>
              数据视图
            </MenuItem>
          </PopupSection>
        </MenuPopup>
      </Menu>
      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label={`调整布局：${title}`}
              disabled={saving}
              size="icon-sm"
              title="更多操作"
              variant="tertiary-subtle"
            />
          }
        >
          <EllipsisIcon aria-hidden="true" />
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
          {(tile.kind === "artifact" ? tile.available : !tile.authored_publication_version) ? (
            <MenuItem icon={<CopyIcon />} onClick={() => insert("duplicate")}>
              复制到{location}
            </MenuItem>
          ) : null}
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
  flow,
  embedded,
  title,
  editing,
  className,
  children,
}: {
  tile: BoardTileView;
  flow: boolean;
  /** A node view places its own outer wrapper in the document grid. */
  embedded?: boolean;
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
      data-content-kind={tile.kind}
      id={`block-${tile.id}`}
      tabIndex={-1}
      ref={tile.kind === "artifact" && tile.available ? rememberReadyHeight : undefined}
      className={cn(
        "group/tile relative flex min-w-0 scroll-mt-6 flex-col rounded-xl outline-none focus-visible:ring-1 focus-visible:ring-chart-1",
        flow && !embedded && (text ? "col-span-full" : documentSpan(tile.layout.span)),
        !flow &&
          "@3xl/board:mb-5 @3xl/board:[grid-column:var(--tile-col)] @3xl/board:[grid-row:var(--tile-row)]",
        !flow && !text && "@3xl/board:h-(--tile-height)",
        editing?.dragging && "opacity-50",
        editing &&
          !text &&
          "hover:ring-1 hover:ring-line focus-within:ring-1 focus-within:ring-chart-1 has-data-popup-open:ring-1 has-data-popup-open:ring-chart-1",
        editing && text && "hover:bg-trans-5 focus-within:bg-trans-5",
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
      {editing ? <TileTools tile={tile} title={title} editing={editing} /> : null}
      {children}
    </section>
  );
}
