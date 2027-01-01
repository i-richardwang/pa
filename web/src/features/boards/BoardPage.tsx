import { ChartStyleProvider } from "@pa/result-view";
import {
  boardLayout,
  isWorkingCopy,
  type BoardView,
  type BoardTileView,
  nextTileLayout,
  GRID_COLUMNS,
  insertRow,
  TILE_ROWS,
} from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import {
  CheckIcon,
  HistoryIcon,
  SlidersHorizontalIcon,
  FileTextIcon,
  LayoutDashboardIcon,
  MinimizeIcon,
  PlusIcon,
} from "lucide-react";
import {
  lazy,
  startTransition,
  Suspense,
  type ReactNode,
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useLayoutEffect,
  useId,
  useRef,
  useState,
} from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { usePageTitle } from "#/lib/page_title";
import {
  boardQueryOptions,
  useCreateBoardMutation,
  usePinRunMutation,
  workspaceQueryOptions,
} from "#/queries";
import { useRegisterPageContext } from "#/shared/agent/copilot_context";
import { driftTargets } from "#/shared/drift";
import { mayPass } from "#/shared/LoadFailure";
import { PageFailure } from "#/shared/PageFailure";
import { usePageDraft } from "#/shared/page_draft";
import { useEscape } from "#/shared/use_escape";
import {
  Button,
  DocumentColumn,
  toastManager,
  toastMutationFailure,
  useExclusivePage,
  useSetDetailCrumb,
  useSetTitlebarActions,
  Empty,
  Spinner,
} from "#/ui/index";
import { AddArtifactDialog } from "./AddArtifactDialog";
import { ArchiveBoardDialog } from "./ArchiveBoardDialog";
import { EditingActions, ReadingActions } from "./BoardActions";
import { BoardFilters } from "./BoardFilters";
import { BoardSettingsDialog } from "./BoardFormDialogs";
import { BoardOutline } from "./BoardOutline";
import { BoardGrid } from "./BoardGrid";
import { BoardsPending } from "./BoardsPending";
import { BoardMasthead } from "./BoardMasthead";
import { BoardNotice, UpgradeBoardDialog } from "./BoardNotices";
import { BoardTile, type ExploreTarget } from "./BoardTile";
import {
  type BoardEdit,
  type BoardViewport,
  driftedParts,
  driftedTiles,
  latestWatermarkOf,
  rewriteText,
  settleTiles,
  type TextTile,
  type TileInput,
  toTileInputs,
  type ViewTile,
  viewportSize,
} from "./board_model";
import { DriftCompareSheet } from "./DriftCompareSheet";
import { FreezeBoardDialog } from "./FreezeBoardDialog";

import { TileFrame, type InsertKind } from "./TileFrame";
import { useReportPosition } from "./use_report_position";
import { useBoardEdits } from "./use_board_edits";

const REPORT_SCROLL = "min-h-0 flex-1 overflow-y-auto";
const REPORT_COLUMN = "max-w-[66rem] @4xl/page:px-24";
const DocumentEditor = lazy(() => import("./DocumentEditor"));
const BlockEditor = lazy(async () => ({ default: (await import("./BlockEditor")).BlockEditor }));
function CanvasActions({ actions }: { actions: ReactNode }) {
  useSetTitlebarActions(actions);
  return null;
}

type BoardNavigation = {
  viewport: BoardViewport;
  onViewportChange: (viewport: BoardViewport) => void;
  onOpenBoard: (id: string) => void;
  onNavigateList: () => void;
  onOpenInExplore: (target: ExploreTarget) => void;
};

export function BoardPage({
  boardId,
  ...navigation
}: BoardNavigation & { boardId: string }): ReactElement {
  const { onNavigateList } = navigation;
  const [draft, setDraft] = useState<BoardEdit>();
  usePageDraft(!!draft, draft?.save);
  const { data, error, refetch } = useQuery(boardQueryOptions(boardId));
  const failed = errorText(error) !== null && (!data || !mayPass(error));
  const board = failed ? undefined : data;
  const title = board?.title;
  const [heading, setHeading] = useState<HTMLHeadingElement | null>(null);
  /** Where the page is, even when there is no board to name: the way back to the list hangs on it. */
  const crumb = title ?? (failed ? "无法打开" : undefined);

  usePageTitle(title);

  useRegisterPageContext(
    board && {
      label: `${boardLayout(board) === "document" ? "报告" : "看板"}「${board.title}」`,
      board_id: board.id,
      editRevision:
        board.owner === "self" && !board.archived && isWorkingCopy(board)
          ? board.revision
          : undefined,
      saveDraft: draft?.save,
    },
  );
  useSetDetailCrumb(
    useMemo(
      () =>
        crumb === undefined
          ? null
          : {
              parentHref: "/boards",
              parentLabel: "看板",
              current: crumb,
              heading: failed ? undefined : { current: heading },
              onParentNavigate: onNavigateList,
            },
      [crumb, onNavigateList, failed, heading],
    ),
  );

  if (failed) {
    return (
      <PageFailure
        error={error}
        leave={{ label: "返回看板列表", onClick: onNavigateList }}
        noun="这个看板"
        retry={() => void refetch()}
      />
    );
  }
  if (!board) return <BoardsPending />;
  return <BoardCanvas {...navigation} board={board} heading={setHeading} onDraft={setDraft} />;
}

/** What is laid over the board. One at a time. */
type Overlay =
  | { kind: "add"; after?: string }
  | { kind: "settings" | "freeze" | "archive" | "upgrade" }
  | { kind: "text"; tile?: TextTile; after?: string; heading?: boolean; revision: number }
  | { kind: "compare"; tile: ViewTile };

function BoardCanvas({
  board,
  heading,
  onDraft,
  viewport,
  onViewportChange,
  onOpenBoard,
  onNavigateList,
  onOpenInExplore,
}: BoardNavigation & {
  onDraft: (draft?: BoardEdit) => void;
  board: BoardView;
  heading: React.Ref<HTMLHeadingElement>;
}): ReactElement {
  /** May change the board, whether or not it is being edited right now. */
  const canEdit = board.owner === "self" && !board.archived;
  // An empty board has nothing to read yet.
  const [mode, setMode] = useState<"read" | "edit" | "present">(() =>
    canEdit && board.tiles.length === 0 ? "edit" : "read",
  );
  const editing = canEdit && mode === "edit";
  const presenting = mode === "present";
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const close = useCallback(
    () => setOverlay((current) => (current === overlay ? null : current)),
    [overlay],
  );
  const closeUnless = (open: boolean) => {
    if (!open) close();
  };

  const workspace = useQuery(workspaceQueryOptions);
  const watermark = useMemo(
    () => latestWatermarkOf(workspace.data?.sources),
    [workspace.data?.sources],
  );
  const asOf = watermark?.slice(0, 7) ?? null;

  const root = useRef<HTMLDivElement>(null);
  useExclusivePage(root, presenting);
  // Mutation success can precede the render that mounts the saved block.
  const returnTo = useRef<{ id: string; revision: number } | undefined>(undefined);
  useLayoutEffect(() => {
    if (overlay || !returnTo.current || board.revision < returnTo.current.revision) return;
    const target = document.getElementById(`block-${returnTo.current.id}`);
    returnTo.current = undefined;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "nearest" });
  }, [overlay, board.revision]);
  const flow = boardLayout(board) === "document";
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Permission to start an edit is independent of owning an already-open draft.
  const writingDocument = flow && mode === "edit";
  const { remember, restore } = useReportPosition(root, mode);
  const [focusTile, setFocusTile] = useState<string>();
  const edits = useBoardEdits(board);
  const pin = usePinRunMutation();
  const draftId = useId();
  const draft = overlay?.kind === "text" ? overlay : null;
  const after = overlay?.kind === "add" ? overlay.after : draft?.after;
  const layout = { x: 0, y: 0, w: GRID_COLUMNS, h: TILE_ROWS.compact };
  const placeholder: TextTile = {
    kind: "markdown",
    id: draftId,
    position: -1,
    layout,
    markdown_text: "",
  };
  const { ordered, tiles: inputs } = edits;
  const current = draft?.tile && ordered.find((t) => t.id === draft.tile?.id);
  const displayed =
    draft && !current ? insertRow<BoardTileView>(ordered, placeholder, after) : ordered;

  const conflict = draft && (!canEdit || draft.revision !== board.revision) && !edits.pending;
  const { resetError, withdrawUndo } = edits;
  const resetPin = pin.reset;
  const startEdit = useCallback(
    (next: Overlay) => {
      resetError();
      resetPin();
      setOverlay(next);
    },
    [resetError, resetPin],
  );
  const [insertFirst, setInsertFirst] = useState(false);
  const addView = useCallback(
    (after?: string) => {
      if (flow) {
        setInsertFirst(true);
        startTransition(() => setMode("edit"));
        return;
      }
      setMode("edit");
      startEdit({ kind: "add", after });
    },
    [startEdit, flow],
  );
  const write = useCallback(
    (tile?: TextTile, after?: string, heading = false) => {
      if (flow) {
        setFocusTile(tile?.id);
        startTransition(() => setMode("edit"));
        return;
      }
      withdrawUndo();
      startEdit({ kind: "text", tile, after, heading, revision: board.revision });
    },
    [board.revision, startEdit, withdrawUndo, flow],
  );
  function insert(tile: BoardTileView, kind: InsertKind) {
    if (kind === "view") return addView(tile.id);
    if (kind !== "duplicate") return write(undefined, tile.id, kind === "heading");
    if (tile.kind === "artifact" && !tile.available) return;
    const copy: TileInput =
      tile.kind === "markdown"
        ? { kind: "markdown", markdown_text: tile.markdown_text, layout }
        : { kind: "artifact", artifact_id: tile.artifact_id, layout: tile.layout };
    edits.save(insertRow(inputs, copy, tile.id));
  }

  // The title bar renders in a separate subtree. Hand focus to the replacement key as it mounts.
  const moveFocus = useRef(false);
  const modeButton = useCallback((button: HTMLButtonElement | null) => {
    if (moveFocus.current && button) {
      moveFocus.current = false;
      button.focus({ preventScroll: true });
    }
  }, []);
  const read = useCallback(() => {
    if (flow) remember();
    if (presenting) root.current?.focus({ preventScroll: true });
    moveFocus.current = editing;
    setInsertFirst(false);
    setFocusTile(undefined);
    setMode("read");
  }, [editing, flow, presenting, remember]);
  useEscape(mode !== "read" && !writingDocument && !draft && !edits.pending, read);
  // The offer to undo belongs to the editing it came from.
  useEffect(() => (editing ? withdrawUndo : undefined), [editing, withdrawUndo]);

  const { mutate: create, isPending: copying } = useCreateBoardMutation();
  const copy = useCallback(() => {
    if (copying) return;
    create(
      {
        title: `${board.title.slice(0, 190)} · 副本`,
        description: board.description,
        preset: board.preset,
        layout_mode: boardLayout(board),
        chart_style: board.chart_style,
        visibility: "private",
        tiles: toTileInputs(board.tiles).flatMap((tile) => {
          if (tile.kind === "retain") return [];
          const { id, ...content } = tile;
          return [content.kind === "markdown" ? { ...content, copy_of: id } : content];
        }),
      },
      {
        onSuccess: ({ id }) => {
          toastManager.add({ type: "success", title: "已复制为一份仅自己可见的副本" });
          onOpenBoard(id);
        },
        onError: (reason) => toastMutationFailure("复制看板失败", reason),
      },
    );
  }, [board, copying, create, onOpenBoard]);

  const drifted = driftedTiles(board.tiles);
  const missing = edits.unavailable.length;
  const blocked = missing === 0 ? null : canEdit ? "先移出不可用的视图" : "含有你看不到的视图";
  const freezable = board.preset === "dashboard";
  const showsViews = board.tiles.some((tile) => tile.kind === "artifact");
  const actions = useMemo(
    () =>
      draft && !editing ? null : editing ? (
        <EditingActions
          empty={displayed.length === 0}
          doneButton={modeButton}
          saving={edits.pending}
          writing={!!draft}
          onAddText={() => write()}
          onAddView={() => addView()}
          onDone={read}
        />
      ) : (
        <>
          {flow && board.tiles.length > 0 ? (
            <BoardOutline key={board.revision} root={root} />
          ) : null}
          <ReadingActions
            blocked={blocked}
            onCopy={copy}
            onPresent={() => {
              setOverlay(null);
              if (flow) remember();
              setMode("present");
            }}
            owner={
              canEdit
                ? {
                    editButton: modeButton,
                    onEdit: () => {
                      if (flow) remember();
                      moveFocus.current = !flow;
                      startTransition(() => setMode("edit"));
                    },
                    onSettings: () => setOverlay({ kind: "settings" }),
                    onArchive: () => setOverlay({ kind: "archive" }),
                    onFreeze: freezable ? () => setOverlay({ kind: "freeze" }) : undefined,
                  }
                : null
            }
          />
        </>
      ),
    [
      editing,
      flow,
      displayed.length,
      board.tiles.length,
      remember,
      draft,
      write,
      canEdit,
      freezable,
      blocked,
      copy,
      addView,
      read,
      edits.pending,
      modeButton,
      board.revision,
    ],
  );

  function finishInsertion(updated: BoardView) {
    const id =
      draft?.tile?.id ?? updated.tiles.find((t) => !board.tiles.some((old) => old.id === t.id))?.id;
    if (id) returnTo.current = { id, revision: updated.revision };
    close();
  }

  async function submitText(text: string) {
    if (!draft || conflict) return false;
    return edits.save(
      draft.tile
        ? rewriteText(edits.tiles, draft.tile.id, text)
        : insertRow(inputs, { kind: "markdown", markdown_text: text, layout }, after),
      finishInsertion,
    );
  }
  const offersLatest =
    board.preset === "report" ||
    viewport.latest ||
    drifted.some(({ artifact }) => driftTargets(artifact.drift).vintage);
  const preview = offersLatest ? (
    <Button
      unavailable={editing}
      aria-pressed={viewport.latest}
      icon={viewport.latest ? <CheckIcon /> : <HistoryIcon />}
      onClick={() => onViewportChange({ ...viewport, latest: !viewport.latest })}
      variant="tertiary"
      size="xs"
    >
      预览最新数据
    </Button>
  ) : null;
  const filters = !showsViews ? null : (
    <BoardFilters
      board={board}
      asOf={asOf}
      preview={flow ? null : preview}
      onChange={onViewportChange}
      editing={editing}
      summaryOnly={presenting || (flow ? editing || !filtersOpen : !!draft && !editing)}
      viewport={viewport}
    />
  );
  if (writingDocument) {
    return (
      <div className={cn("min-w-0", REPORT_SCROLL)} ref={root} data-mode="edit" data-slot="board">
        <DocumentColumn className={cn("@container/board pb-16", REPORT_COLUMN)}>
          <Suspense
            fallback={
              <BoardMasthead
                heading={heading}
                board={board}
                latest={viewport.latest}
                watermark={watermark}
              >
                {filters}
              </BoardMasthead>
            }
          >
            <DocumentEditor
              board={board}
              heading={heading}
              viewport={viewport}
              watermark={watermark}
              focusTile={focusTile}
              insertFirst={insertFirst}
              restorePosition={restore}
              onDraft={onDraft}
              onDone={read}
            >
              {filters}
            </DocumentEditor>
          </Suspense>
        </DocumentColumn>
      </div>
    );
  }
  return (
    <div
      className={cn(
        "min-w-0",
        flow && REPORT_SCROLL,
        presenting && "fixed inset-0 z-40 @container/page overflow-y-auto scroll-pt-14 bg-page",
      )}
      ref={root}
      data-mode={mode}
      tabIndex={-1}
      data-slot="board"
    >
      <CanvasActions actions={presenting ? null : actions} />
      {presenting ? (
        // A strip of its own: the board scrolls beneath it, never behind the button.
        <div className="sticky top-0 z-20 flex items-center justify-end gap-2 bg-page px-4 py-2">
          {flow && board.tiles.length > 0 && <BoardOutline root={root} />}
          <Button autoFocus icon={<MinimizeIcon />} onClick={read}>
            退出演示<span className="pointer-coarse:hidden"> · Esc</span>
          </Button>
        </div>
      ) : null}
      <DocumentColumn className={cn("@container/board pb-16", flow && REPORT_COLUMN)}>
        <BoardMasthead
          heading={heading}
          board={board}
          latest={viewport.latest}
          watermark={watermark}
          filterAction={
            flow &&
            filters &&
            !presenting && (
              <div className="ml-auto -mr-2 -my-1 flex shrink-0 items-center gap-1">
                {preview}
                <Button
                  size="xs"
                  variant="tertiary-subtle"
                  aria-label="筛选与对比"
                  title="筛选与对比"
                  aria-expanded={filtersOpen}
                  onClick={() => setFiltersOpen(!filtersOpen)}
                >
                  <SlidersHorizontalIcon aria-hidden="true" className="size-3.5" />
                  <span className="@max-sm/board:hidden">筛选与对比</span>
                </Button>
              </div>
            )
          }
        >
          {filters}
        </BoardMasthead>

        {canEdit && !presenting && !draft ? (
          <div className="mb-5 flex flex-col gap-2 empty:hidden">
            {missing > 0 ? (
              <BoardNotice
                action={
                  <Button
                    loading={edits.pending}
                    onClick={() => edits.clearUnavailable(edits.unavailable)}
                    size="xs"
                    variant="tertiary"
                  >
                    全部移出
                  </Button>
                }
              >
                {missing} 张视图已不可用，移出后无法恢复
              </BoardNotice>
            ) : null}
            {drifted.length > 0 ? (
              <BoardNotice
                action={
                  <Button
                    onClick={() => setOverlay({ kind: "upgrade" })}
                    size="xs"
                    variant="tertiary"
                  >
                    升级
                  </Button>
                }
              >
                {drifted.length} 张视图的{driftedParts(drifted)}有更新
              </BoardNotice>
            ) : null}
          </div>
        ) : null}

        {displayed.length === 0 ? (
          <Empty
            className="min-h-[40svh]"
            description={
              canEdit && !presenting ? "写下要讨论的问题，或插入一张数据视图。" : undefined
            }
            icon={flow ? <FileTextIcon /> : <LayoutDashboardIcon />}
            title={flow ? "报告还是空的" : "看板还是空的"}
          >
            {canEdit && !presenting ? (
              <div className="flex gap-2">
                <Button variant="tertiary" onClick={() => write()}>
                  添加文本
                </Button>
                <Button onClick={() => addView()}>
                  <PlusIcon aria-hidden="true" />
                  添加视图
                </Button>
              </div>
            ) : null}
          </Empty>
        ) : (
          <ChartStyleProvider style={board.chart_style}>
            <BoardGrid
              editing={editing && !draft}
              flow={flow}
              onInsert={insert}
              onChange={edits.save}
              onRemoveUnavailable={(id) => edits.clearUnavailable([id])}
              ordered={displayed}
              saving={edits.pending}
              tiles={inputs}
            >
              {(tile, tools) =>
                draft && tile.id === (current?.id ?? draftId) ? (
                  <TileFrame key={draftId} tile={tile} flow={flow} editing={null} title="文本">
                    <Suspense fallback={<Spinner />}>
                      <BlockEditor
                        initial={draft.tile?.markdown_text ?? ""}
                        heading={!!draft.heading}
                        shared={board.visibility === "shared"}
                        onCancel={() => {
                          const id = draft.tile?.id ?? draft.after ?? ordered.at(-1)?.id;
                          if (id) returnTo.current = { id, revision: board.revision };
                          close();
                        }}
                        onSubmit={submitText}
                        pending={edits.pending}
                        conflict={!!conflict}
                        error={
                          conflict
                            ? "看板已更新，请复制草稿后取消，重新打开最新内容。"
                            : edits.error
                        }
                        onDraft={onDraft}
                        onView={draft.tile ? undefined : () => addView(after)}
                      />
                    </Suspense>
                  </TileFrame>
                ) : (
                  <BoardTile
                    flow={flow}
                    boardId={board.id}
                    editing={tools}
                    key={tile.id}
                    onCompare={(view) => !draft && setOverlay({ kind: "compare", tile: view })}
                    presenting={presenting}
                    onOpenInExplore={onOpenInExplore}
                    onRewrite={canEdit && !presenting && !draft ? write : undefined}
                    publication={
                      board.preset === "dashboard" ? workspace.data?.publication_version : undefined
                    }
                    tile={tile}
                    viewport={viewport}
                  />
                )
              }
            </BoardGrid>
          </ChartStyleProvider>
        )}
      </DocumentColumn>

      <AddArtifactDialog
        board={board}
        error={edits.error ?? errorText(pin.error)}
        onPick={(choice) => {
          if (!("artifact_id" in choice)) {
            pin.mutate(
              {
                ...choice,
                board: {
                  kind: "existing",
                  id: board.id,
                  revision: board.revision,
                  after_tile_id: after,
                },
              },
              {
                onSuccess: (updated) => {
                  finishInsertion(updated);
                  edits.offerUndo(updated);
                },
              },
            );
            return;
          }
          const addition: TileInput = {
            kind: "artifact",
            artifact_id: choice.artifact_id,
            layout: nextTileLayout(inputs, { w: 6, h: TILE_ROWS.standard }),
          };
          edits.save(
            after ? insertRow(inputs, addition, after) : settleTiles([...inputs, addition]),
            finishInsertion,
          );
        }}
        onOpenChange={closeUnless}
        open={overlay?.kind === "add"}
        pending={edits.pending || pin.isPending}
      />
      <BoardSettingsDialog
        board={board}
        onOpenChange={closeUnless}
        open={overlay?.kind === "settings"}
      />
      <FreezeBoardDialog
        asOf={asOf}
        board={board}
        filtered={viewportSize(viewport) > 0}
        onOpenBoard={onOpenBoard}
        onOpenChange={closeUnless}
        open={overlay?.kind === "freeze"}
      />
      <ArchiveBoardDialog
        board={overlay?.kind === "archive" ? board : null}
        onArchived={onNavigateList}
        onClose={close}
      />
      {!presenting && (
        <>
          <UpgradeBoardDialog
            board={board}
            onOpenChange={closeUnless}
            open={overlay?.kind === "upgrade"}
          />
          <DriftCompareSheet
            boardId={board.id}
            canUpgrade={canEdit}
            onClose={close}
            tile={overlay?.kind === "compare" ? overlay.tile : null}
          />
        </>
      )}
    </div>
  );
}
