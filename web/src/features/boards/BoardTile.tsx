import { canExportResult } from "@pa/kernel/protocol";
import type { BoardTileView } from "@pa/server/console-protocol";
import { clockSummary, TileCaliber, TRUST } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { DownloadIcon, ExternalLinkIcon, EyeOffIcon, Maximize2Icon } from "lucide-react";
import { type ReactElement, type ReactNode, useMemo, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { tileRunQueryOptions } from "#/queries";
import { copyText } from "#/lib/clipboard";
import { ReadingLiveCard, useReadingExport } from "#/shared/ReadingLiveCard";
import { mayPass } from "#/shared/LoadFailure";
import { Badge, Button, Magpie, MenuItem, RowMenu } from "#/ui/index";
import { BoardText } from "./BoardText";
import { type BoardViewport, type TextTile, tileRunInput, type ViewTile } from "./board_model";
import { TILE_TOOLS_CLEARANCE, type TileEditing, TileFrame, TileTools } from "./TileFrame";

/** A box of fixed size around one view: on the grid it never asks for more rows than it was given. */
const VIEW_FRAME = "border border-hairline-strong bg-page @3xl/board:contain-size";

/**
 * On a narrow screen a view stands as tall as what it shows, up to a limit past which it scrolls.
 * Across changes of viewport it holds the last measured height even as the view inside remounts.
 */
const NARROW_VIEW =
  "@max-3xl/board:max-h-(--narrow-height) @max-3xl/board:not-has-[[data-stage]]:h-[var(--ready-height,var(--narrow-height))]";

/** The frame of a text being edited. It reaches further out on the left, around the handle there. */
const TEXT_FRAME =
  "before:pointer-events-none before:absolute before:-inset-y-2 before:-right-2 before:-left-2 before:rounded-xl before:border before:border-line before:border-dashed @3xl/board:before:-left-4.5";

export type StudioTarget = { artifactId: string; runId?: string };

type BoardTileProps = {
  presenting: boolean;
  boardId: string;
  tile: BoardTileView;
  /** The publication the charts of a live board read now; none on a report, whose charts are fixed. */
  publication: string | undefined;
  viewport: BoardViewport;
  /** Present while the board is being edited. */
  editing: TileEditing | null;
  /** Rewrites a text; absent for anyone who may not change the board. */
  onRewrite?: (tile: TextTile) => void;
  onCompare: (tile: ViewTile) => void;
  onOpenInStudio: (target: StudioTarget) => void;
};

export function BoardTile(props: BoardTileProps): ReactElement {
  const { tile, editing, onRewrite } = props;
  if (tile.kind === "markdown") {
    const rewrite = onRewrite && (() => onRewrite(tile));
    return (
      <TileFrame
        className={editing ? TEXT_FRAME : undefined}
        editing={editing}
        tile={tile}
        title="文本"
      >
        <div className="flow-root">
          {editing ? (
            <TileTools
              className="float-end relative z-10 -mt-1 ml-2 rounded-md bg-page"
              editing={editing}
              onRewrite={rewrite}
              tile={tile}
              title="文本"
            />
          ) : null}
          <BoardText
            onRewrite={editing ? undefined : rewrite}
            publication={props.publication}
            tile={tile}
          />
        </div>
      </TileFrame>
    );
  }
  if (!tile.available) {
    const title = "不可用的视图";
    return (
      <TileFrame
        className={cn(VIEW_FRAME, "border-dashed @max-3xl/board:h-28")}
        editing={editing}
        tile={tile}
        title={title}
      >
        {editing ? (
          <TileTools
            className="absolute top-2 right-2"
            editing={editing}
            tile={tile}
            title={title}
          />
        ) : null}
        <div className="flex h-full flex-col items-center justify-center gap-2 text-balance p-6 text-center text-secondary text-xs">
          <EyeOffIcon aria-hidden="true" className="size-4 text-tertiary" />
          {tile.message}
        </div>
      </TileFrame>
    );
  }
  const tileInput = tileRunInput(props.boardId, tile.id, props.viewport);
  return (
    <TileFrame
      className={cn(VIEW_FRAME, NARROW_VIEW)}
      editing={editing}
      tile={tile}
      title={tile.artifact.title}
    >
      <ViewTileContent
        key={JSON.stringify(tileInput)}
        {...props}
        tile={tile}
        tileInput={tileInput}
      />
    </TileFrame>
  );
}

function TileHeader({
  title,
  editing,
  mark,
  caption,
  pickerRef,
  children,
}: {
  title: string;
  /** The editing tools stand beside the title alone, so that a narrow view keeps its caption. */
  editing: boolean;
  /** What the view waits for. It stays clear of the actions that float over the title. */
  mark: ReactNode;
  caption: string | null;
  pickerRef: (node: HTMLElement | null) => void;
  children: ReactNode;
}): ReactElement {
  return (
    <header className="flex shrink-0 items-start gap-2 px-4 pt-3 pb-2">
      <div className="min-w-0 flex-1">
        <h3
          className={cn("font-medium text-heading text-primary", editing && TILE_TOOLS_CLEARANCE)}
        >
          <Magpie.Truncate lines={2}>{title}</Magpie.Truncate>
        </h3>
        <div className="flex min-h-5 flex-wrap items-center gap-x-1.5 has-[>:only-child:empty]:hidden">
          {caption ? (
            <p className="wrap-anywhere text-micro text-secondary leading-5 tabular-nums">
              {caption}
            </p>
          ) : null}
          {mark}
          {!editing && (
            <div ref={pickerRef} className="group/picker -my-1 min-w-0 max-w-full empty:hidden" />
          )}
        </div>
      </div>
      {children}
    </header>
  );
}

function ViewTileContent({
  tile,
  tileInput,
  editing,
  presenting,
  onCompare,
  onOpenInStudio,
}: BoardTileProps & { tile: ViewTile; tileInput: ReturnType<typeof tileRunInput> }): ReactElement {
  const run = useQuery(tileRunQueryOptions(tileInput));
  const { exporting, exportCsv } = useReadingExport();
  const [expanded, setExpanded] = useState(false);
  /** Where the card shows its own switches; it shows none while the board is being edited. */
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const [pickerSlot, setPickerSlot] = useState<HTMLElement | null>(null);
  const error = errorText(run.error);
  const payload = run.error ? undefined : run.data?.payload;
  const openInStudio = () =>
    onOpenInStudio({ artifactId: tile.artifact.id, runId: payload?.run_id });
  const exportable = useMemo(() => (payload ? canExportResult(payload) : false), [payload]);
  const { title } = tile.artifact;
  const caption = payload
    ? [
        clockSummary(payload.clock, payload.meta.clock_points),
        payload.trust_badge === "certified" ? null : TRUST[payload.trust_badge].label,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;

  return (
    <>
      <TileHeader
        caption={caption}
        pickerRef={setPickerSlot}
        editing={editing !== null}
        mark={
          !presenting && tile.has_drift ? (
            <Badge
              className="h-4 px-1.5 text-2xs md:h-4 md:px-1.5 md:text-2xs"
              render={
                <button
                  aria-label={`有更新，查看变化：${title}`}
                  className="pa-focus relative shrink-0 after:absolute after:-inset-2"
                  onClick={() => onCompare(tile)}
                  type="button"
                />
              }
              variant="warning"
            >
              有更新
            </Badge>
          ) : null
        }
        title={title}
      >
        {editing ? (
          <TileTools
            className="absolute top-2 right-2"
            editing={editing}
            tile={tile}
            title={title}
          />
        ) : (
          <div
            className="absolute top-2.5 right-2 flex h-6 shrink-0 items-center rounded-full bg-page pl-1 opacity-0 pointer-coarse:static pointer-coarse:h-auto pointer-coarse:-mt-1.5 pointer-coarse:-mr-2 group-hover/tile:opacity-100 has-data-popup-open:opacity-100 has-focus-visible:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100"
            data-slot="tile-actions"
          >
            <div className="flex items-center" ref={setTools} />
            {payload ? (
              <>
                <TileCaliber payload={payload} host={{ copyText }} />
                <Magpie.IconButton
                  label={`放大查看：${title}`}
                  className={presenting ? undefined : "pointer-coarse:hidden"}
                  icon={<Maximize2Icon />}
                  onClick={() => setExpanded(true)}
                />
              </>
            ) : null}
            {!presenting && (
              <RowMenu label={`卡片操作：${title}`} reveal="always">
                {payload ? (
                  <MenuItem onClick={() => setExpanded(true)} icon={<Maximize2Icon />}>
                    放大查看
                  </MenuItem>
                ) : null}
                {payload && exportable ? (
                  <MenuItem
                    disabled={exporting}
                    onClick={() => exportCsv(payload.run_id)}
                    icon={<DownloadIcon />}
                  >
                    导出 CSV
                  </MenuItem>
                ) : null}
                <MenuItem onClick={openInStudio} icon={<ExternalLinkIcon />}>
                  在探索中打开
                </MenuItem>
              </RowMenu>
            )}
          </div>
        )}
      </TileHeader>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto px-4 pb-3">
        {error ? (
          <div className="m-auto flex max-w-72 flex-col items-center gap-2 text-balance text-center text-secondary text-xs">
            <p role="alert">{error}</p>
            {mayPass(run.error) ? (
              <Button
                loading={run.isFetching}
                onClick={() => void run.refetch()}
                size="xs"
                variant="tertiary"
              >
                重试
              </Button>
            ) : null}
          </div>
        ) : !payload ? (
          <div className="m-auto">
            <Magpie.Spinner aria-label={`正在加载${title}`} size="lg" />
          </div>
        ) : (
          <ReadingLiveCard
            allowDrilldown={!presenting}
            expanded={expanded}
            onExpandedChange={setExpanded}
            onExplore={presenting ? undefined : openInStudio}
            exportCsv={presenting ? undefined : () => exportCsv(payload.run_id)}
            {...(editing ? { tools: null } : { tools, pickerSlot })}
            frame="standard"
            payload={payload}
          />
        )}
      </div>
    </>
  );
}
