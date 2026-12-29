import { canExportResult, type CrystalBoxPayload } from "@pa/kernel/protocol";
import type { BoardTileView } from "@pa/server/console-protocol";
import { clockSummary, TileCaliber, TRUST } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import {
  DownloadIcon,
  ExternalLinkIcon,
  EyeOffIcon,
  Maximize2Icon,
  SparklesIcon,
} from "lucide-react";
import { type ReactElement, type ReactNode, useMemo, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { tileRunQueryOptions } from "#/queries";
import { definitionHost } from "#/shared/definition_host";
import { useCardQuestion } from "#/shared/agent/copilot_context";
import { ReadingLiveCard, useReadingExport } from "#/shared/ReadingLiveCard";
import { mayPass } from "#/shared/LoadFailure";
import {
  Button,
  MenuItem,
  RowMenu,
  TouchMenuItem,
  UpdateAction,
  IconButton,
  Skeleton,
  Tag,
  Truncate,
} from "#/ui/index";
import { BoardText } from "./BoardText";
import {
  type BoardViewport,
  type TextTile,
  tileRunInput,
  type ViewTile,
  viewportSize,
} from "./board_model";
import { type TileEditing, TileFrame } from "./TileFrame";

/** A box of fixed size around one view: on the grid it never asks for more rows than it was given. */
const VIEW_FRAME = "border border-line bg-page";

/**
 * On a narrow screen a view stands as tall as what it shows, up to a limit past which it scrolls.
 * Across changes of viewport it holds the last measured height even as the view inside remounts.
 */
const NARROW_VIEW =
  "@max-3xl/board:max-h-(--narrow-height) @max-3xl/board:not-has-[[data-stage]]:h-[var(--ready-height,var(--narrow-height))]";

const REPORT_VIEW = "max-h-[min(48rem,80svh)] not-has-[[data-stage]]:h-[var(--ready-height,16rem)]";

export type ExploreTarget = { artifactId: string; runId?: string };

type BoardTileProps = {
  presenting: boolean;
  boardId: string;
  flow: boolean;
  tile: BoardTileView;
  /** Current publication for dynamic pages. Finalized pages keep their pinned versions. */
  publication: string | undefined;
  viewport: BoardViewport;
  /** Present while the board is being edited. */
  editing: TileEditing | null;
  /** Rewrites a text; absent for anyone who may not change the board. */
  onRewrite?: (tile: TextTile) => void;
} & (
  | { preview: true; presenting: false; onCompare?: never; onOpenInExplore?: never }
  | {
      preview?: false;
      onCompare: (tile: ViewTile) => void;
      onOpenInExplore: (target: ExploreTarget) => void;
    }
);

export function BoardTile(props: BoardTileProps): ReactElement {
  const { tile, editing, onRewrite, flow } = props;
  if (tile.kind === "markdown") {
    const rewrite = onRewrite && (() => onRewrite(tile));
    return (
      <TileFrame
        tile={tile}
        flow={flow}
        embedded={props.preview}
        editing={editing}
        title="文本"
        className={
          editing ? cn("pointer-coarse:pt-10", flow && "@4xl/page:pointer-coarse:pt-0") : undefined
        }
      >
        <BoardText
          onRewrite={editing ? undefined : rewrite}
          publication={props.publication}
          tile={tile}
        />
        {editing && rewrite ? (
          <button
            type="button"
            aria-label="编辑文本"
            title="编辑文本"
            disabled={editing.saving}
            className="absolute inset-0 cursor-text rounded-lg"
            onClick={rewrite}
          />
        ) : null}
      </TileFrame>
    );
  }
  if (!tile.available) {
    const title = "不可用的视图";
    return (
      <TileFrame
        flow={flow}
        embedded={props.preview}
        className={cn(VIEW_FRAME, "border-dashed min-h-28")}
        editing={editing}
        tile={tile}
        title={title}
      >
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
      flow={flow}
      embedded={props.preview}
      className={cn(VIEW_FRAME, flow ? REPORT_VIEW : ["@3xl/board:contain-size", NARROW_VIEW])}
      editing={editing}
      tile={tile}
      title={tile.artifact.title}
    >
      <ViewTileContent
        key={JSON.stringify([tile.artifact_id, tileInput])}
        {...props}
        tile={tile}
        tileInput={tileInput}
      />
    </TileFrame>
  );
}

function TileHeader({
  title,
  flow,
  editing,
  mark,
  caption,
  pickerRef,
  preview,
  children,
}: {
  title: string;
  flow: boolean;
  /** The editing tools stand beside the title alone, so that a narrow view keeps its caption. */
  editing: boolean;
  /** What the view waits for. It stays clear of the actions that float over the title. */
  mark: ReactNode;
  caption: string | null;
  pickerRef: (node: HTMLElement | null) => void;
  preview?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <header
      className={cn(
        "flex shrink-0 flex-wrap items-start gap-x-2 px-4 pt-3 pb-2",
        flow && "@container/figure",
      )}
    >
      <div
        className={cn(
          "contents",
          flow &&
            "@xl/figure:flex @xl/figure:min-w-0 @xl/figure:flex-1 @xl/figure:flex-wrap @xl/figure:items-center @xl/figure:gap-x-3 @xl/figure:pr-32",
        )}
      >
        <h3
          className={cn(
            "min-w-0 flex-1 font-medium text-heading text-primary",
            editing && "pointer-coarse:pr-24",
            preview && "pr-9 @xl/figure:pr-0",
            flow && "@xl/figure:flex-initial",
          )}
        >
          <Truncate lines={2}>{title}</Truncate>
        </h3>
        <div
          className={cn(
            "order-1 flex min-h-5 w-full min-w-0 flex-wrap items-center gap-x-1.5 has-[>:only-child:empty]:hidden",
            flow && "@xl/figure:w-auto",
          )}
        >
          {caption ? (
            <p className="wrap-anywhere text-balance text-micro text-secondary leading-5 tabular-nums">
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

function AskAboutView({ payload }: { payload: CrystalBoxPayload }) {
  const ask = useCardQuestion();
  return ask ? (
    <MenuItem icon={<SparklesIcon />} onClick={() => ask(payload)}>
      引用到对话
    </MenuItem>
  ) : null;
}

function ViewTileContent({
  tile,
  tileInput,
  viewport,
  editing,
  presenting,
  preview,
  flow,
  onCompare,
  onOpenInExplore,
}: BoardTileProps & { tile: ViewTile; tileInput: ReturnType<typeof tileRunInput> }): ReactElement {
  const run = useQuery(tileRunQueryOptions(tileInput, tile.artifact_id));
  const { exporting, exportCsv } = useReadingExport();
  const [expanded, setExpanded] = useState(false);
  /** Where the card shows its own switches; it shows none while the board is being edited. */
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const [pickerSlot, setPickerSlot] = useState<HTMLElement | null>(null);
  const error = errorText(run.error);
  const payload = run.error ? undefined : run.data?.payload;
  const loading = !payload && !error;
  const filtered = viewportSize(viewport) > 0;
  const openInExplore = payload
    ? () => onOpenInExplore?.({ artifactId: tile.artifact.id, runId: payload.run_id })
    : undefined;
  const openOriginalView = () => onOpenInExplore?.({ artifactId: tile.artifact.id });
  const interactive = !presenting && !preview && !editing;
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
        flow={flow}
        pickerRef={setPickerSlot}
        preview={preview}
        editing={editing !== null}
        mark={
          !presenting && tile.has_drift ? (
            preview ? (
              <Tag tone="warning">有更新</Tag>
            ) : (
              <UpdateAction label={`有更新，查看变化：${title}`} onClick={() => onCompare(tile)} />
            )
          ) : null
        }
        title={title}
      >
        {editing || preview ? null : (
          <div
            className="absolute top-2.5 right-2 flex h-6 shrink-0 items-center rounded-full bg-page pl-1 opacity-0 pointer-coarse:static pointer-coarse:h-auto pointer-coarse:-mt-1.5 pointer-coarse:-mr-2 group-hover/tile:opacity-100 has-data-popup-open:opacity-100 has-focus-visible:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100"
            data-slot="tile-actions"
          >
            <div className="flex items-center" ref={setTools} />
            {payload ? (
              <>
                <TileCaliber payload={payload} host={definitionHost(payload.run_id)} />
                <IconButton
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
                  <TouchMenuItem onClick={() => setExpanded(true)} icon={<Maximize2Icon />}>
                    放大查看
                  </TouchMenuItem>
                ) : null}
                {payload ? <AskAboutView payload={payload} /> : null}
                {payload && exportable ? (
                  <MenuItem
                    disabled={exporting}
                    onClick={() => exportCsv(payload.run_id)}
                    icon={<DownloadIcon />}
                  >
                    导出 CSV
                  </MenuItem>
                ) : null}
                {payload ? (
                  <MenuItem onClick={openInExplore} icon={<ExternalLinkIcon />}>
                    在探索中打开
                  </MenuItem>
                ) : loading ? (
                  <MenuItem disabled icon={<ExternalLinkIcon />}>
                    <span className="flex min-w-0 flex-col">
                      <span>在探索中打开</span>
                      <span className="text-2xs text-secondary">正在加载当前结果</span>
                    </span>
                  </MenuItem>
                ) : (
                  <MenuItem onClick={openOriginalView} icon={<ExternalLinkIcon />}>
                    <span className="flex min-w-0 flex-col">
                      <span>打开原视图</span>
                      {filtered ? (
                        <span className="text-2xs text-secondary">不含当前筛选</span>
                      ) : null}
                    </span>
                  </MenuItem>
                )}
              </RowMenu>
            )}
          </div>
        )}
      </TileHeader>
      <div
        inert={preview}
        aria-busy={loading}
        className="flex min-h-0 min-w-0 flex-auto flex-col overflow-auto px-4 pb-3"
      >
        {error ? (
          <div className="m-auto flex max-w-72 flex-col items-center gap-2 text-balance text-center text-secondary text-xs">
            <p role="alert">{error}</p>
            {!preview && mayPass(run.error) ? (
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
          <div className="pa-progress m-auto w-1/3 max-w-28">
            <span className="sr-only">正在加载{title}</span>
            <Skeleton className="h-3" />
          </div>
        ) : (
          <ReadingLiveCard
            allowDrilldown={interactive}
            expanded={expanded}
            onExpandedChange={setExpanded}
            onExplore={interactive ? openInExplore : undefined}
            exportCsv={interactive && exportable ? () => exportCsv(payload.run_id) : undefined}
            {...(editing || preview ? { tools: null } : { tools, pickerSlot })}
            frame="standard"
            payload={payload}
          />
        )}
      </div>
    </>
  );
}
