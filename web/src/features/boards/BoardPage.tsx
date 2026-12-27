import { type BoardView, nextTileLayout, TILE_ROWS } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { LayoutDashboardIcon, PlusIcon } from "lucide-react";
import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { usePageTitle } from "#/lib/page_title";
import { boardQueryOptions, useCreateBoardMutation, workspaceQueryOptions } from "#/queries";
import { useRegisterPageContext } from "#/shared/agent/copilot_context";
import { driftTargets } from "#/shared/drift";
import { mayPass } from "#/shared/LoadFailure";
import { PageFailure } from "#/shared/PageFailure";
import { useEscape } from "#/shared/use_escape";
import {
  Button,
  DocumentColumn,
  Magpie,
  toastManager,
  toastMutationFailure,
  useSetDetailCrumb,
  useSetTitlebarActions,
} from "#/ui/index";
import { AddArtifactDialog } from "./AddArtifactDialog";
import { ArchiveBoardDialog } from "./ArchiveBoardDialog";
import { EditingActions, ReadingActions } from "./BoardActions";
import { BoardFilters } from "./BoardFilters";
import { BoardSettingsDialog } from "./BoardFormDialogs";
import { BoardGrid } from "./BoardGrid";
import { BoardsPending } from "./BoardsPending";
import { BoardMasthead } from "./BoardMasthead";
import { BoardNotice, UpgradeBoardDialog } from "./BoardNotices";
import { BoardTile, type StudioTarget } from "./BoardTile";
import {
  type BoardViewport,
  driftedParts,
  driftedTiles,
  latestWatermarkOf,
  rewriteText,
  settleTiles,
  type TextTile,
  toTileInputs,
  type ViewTile,
  viewportSize,
} from "./board_model";
import { DriftCompareSheet } from "./DriftCompareSheet";
import { FreezeBoardDialog } from "./FreezeBoardDialog";
import { MarkdownTileDialog } from "./MarkdownTileDialog";
import { useBoardEdits } from "./use_board_edits";

type BoardNavigation = {
  viewport: BoardViewport;
  onViewportChange: (viewport: BoardViewport) => void;
  onOpenBoard: (id: string) => void;
  onNavigateList: () => void;
  onOpenInStudio: (target: StudioTarget) => void;
};

export function BoardPage({
  boardId,
  ...navigation
}: BoardNavigation & { boardId: string }): ReactElement {
  const { onNavigateList } = navigation;
  const { data, error, refetch } = useQuery(boardQueryOptions(boardId));
  const failed = errorText(error) !== null && (!data || !mayPass(error));
  const board = failed ? undefined : data;
  const title = board?.title;
  const heading = useRef<HTMLHeadingElement>(null);
  /** Where the page is, even when there is no board to name: the way back to the list hangs on it. */
  const crumb = title ?? (failed ? "无法打开" : undefined);

  usePageTitle(title);

  useRegisterPageContext(board && { label: `看板「${board.title}」`, board_id: board.id });
  useSetDetailCrumb(
    useMemo(
      () =>
        crumb === undefined
          ? null
          : {
              parentHref: "/boards",
              parentLabel: "看板",
              current: crumb,
              heading: failed ? undefined : heading,
              onParentNavigate: onNavigateList,
            },
      [crumb, onNavigateList, failed],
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
  return <BoardCanvas {...navigation} board={board} heading={heading} />;
}

/** What is laid over the board. One at a time. */
type Overlay =
  | { kind: "add" | "settings" | "freeze" | "archive" | "upgrade" }
  | { kind: "text"; tile: TextTile | null }
  | { kind: "compare"; tile: ViewTile };

function BoardCanvas({
  board,
  heading,
  viewport,
  onViewportChange,
  onOpenBoard,
  onNavigateList,
  onOpenInStudio,
}: BoardNavigation & { board: BoardView; heading: React.Ref<HTMLHeadingElement> }): ReactElement {
  /** May change the board, whether or not it is being edited right now. */
  const canEdit = board.owner === "self" && !board.archived;
  // An empty board has nothing to read yet.
  const [mode, setMode] = useState<"read" | "edit" | "present">(() =>
    canEdit && board.tiles.length === 0 ? "edit" : "read",
  );
  const editing = canEdit && mode === "edit";
  const presenting = mode === "present";
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const close = useCallback(() => setOverlay(null), []);
  const closeUnless = (open: boolean) => {
    if (!open) close();
  };

  const workspace = useQuery(workspaceQueryOptions);
  const watermark = useMemo(
    () => latestWatermarkOf(workspace.data?.sources),
    [workspace.data?.sources],
  );
  const asOf = watermark?.slice(0, 7) ?? null;

  const edits = useBoardEdits(board);
  const { resetError, withdrawUndo } = edits;
  /** Opens a dialog that saves tiles, without the error an earlier save left behind. */
  const openTileDialog = useCallback(
    (next: Overlay) => {
      resetError();
      setOverlay(next);
    },
    [resetError],
  );
  const addView = useCallback(() => {
    setMode("edit");
    openTileDialog({ kind: "add" });
  }, [openTileDialog]);
  const rewrite = (tile: TextTile) => openTileDialog({ kind: "text", tile });

  // The title bar renders in a separate subtree. Hand focus to the replacement key as it mounts.
  const moveFocus = useRef(false);
  const modeButton = useCallback((button: HTMLButtonElement | null) => {
    if (moveFocus.current && button) {
      moveFocus.current = false;
      button.focus({ preventScroll: true });
    }
  }, []);
  const read = useCallback(() => {
    moveFocus.current = editing;
    setMode("read");
  }, [editing]);
  useEscape(mode !== "read", read);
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
  useSetTitlebarActions(
    useMemo(
      () =>
        presenting ? null : editing ? (
          <EditingActions
            doneButton={modeButton}
            saving={edits.pending}
            onAddText={() => openTileDialog({ kind: "text", tile: null })}
            onAddView={addView}
            onDone={read}
          />
        ) : (
          <ReadingActions
            blocked={blocked}
            onCopy={copy}
            onPresent={() => {
              setOverlay(null);
              setMode("present");
            }}
            owner={
              canEdit
                ? {
                    editButton: modeButton,
                    onEdit: () => {
                      moveFocus.current = true;
                      setMode("edit");
                    },
                    onSettings: () => setOverlay({ kind: "settings" }),
                    onArchive: () => setOverlay({ kind: "archive" }),
                    onFreeze: freezable ? () => setOverlay({ kind: "freeze" }) : undefined,
                  }
                : null
            }
          />
        ),
      [
        presenting,
        editing,
        canEdit,
        freezable,
        blocked,
        copy,
        addView,
        read,
        openTileDialog,
        edits.pending,
        modeButton,
      ],
    ),
  );

  function submitText(text: string): void {
    const rewritten = overlay?.kind === "text" ? overlay.tile : null;
    edits.save(
      rewritten
        ? rewriteText(edits.tiles, rewritten.id, text)
        : settleTiles([
            ...edits.tiles,
            {
              kind: "markdown",
              markdown_text: text,
              layout: nextTileLayout(board.tiles, { w: 12, h: TILE_ROWS.compact }),
            },
          ]),
      close,
    );
  }

  return (
    <div
      className={cn("min-w-0", presenting && "fixed inset-0 z-40 overflow-y-auto bg-page")}
      data-mode={mode}
      data-slot="board"
    >
      {presenting ? (
        // A strip of its own: the board scrolls beneath it, never behind the button.
        <div className="sticky top-0 z-10 flex justify-end bg-surface-primary px-4 py-2">
          <Button autoFocus onClick={read}>
            退出演示<span className="pointer-coarse:hidden"> · Esc</span>
          </Button>
        </div>
      ) : null}
      <DocumentColumn className="@container/board pb-16">
        <BoardMasthead
          heading={heading}
          board={board}
          latest={viewport.latest}
          watermark={watermark}
        >
          {!showsViews ? null : (
            <BoardFilters
              asOf={asOf}
              offersLatest={
                board.preset === "report" ||
                viewport.latest ||
                drifted.some(({ artifact }) => driftTargets(artifact.drift).vintage)
              }
              onChange={onViewportChange}
              summaryOnly={presenting || editing}
              viewport={viewport}
            />
          )}
        </BoardMasthead>

        {canEdit && !presenting ? (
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

        {board.tiles.length === 0 ? (
          <Magpie.Empty
            className="min-h-[40svh]"
            description={
              canEdit && !presenting ? "从官方指标、官方视图或已存视图开始。" : undefined
            }
            icon={<LayoutDashboardIcon />}
            title="看板还是空的"
          >
            {canEdit && !presenting ? (
              <Button onClick={addView}>
                <PlusIcon aria-hidden="true" />
                添加视图
              </Button>
            ) : null}
          </Magpie.Empty>
        ) : (
          <BoardGrid
            editing={editing}
            onChange={edits.save}
            onRemoveUnavailable={(id) => edits.clearUnavailable([id])}
            ordered={edits.ordered}
            saving={edits.pending}
            tiles={edits.tiles}
          >
            {(tile, tools) => (
              <BoardTile
                boardId={board.id}
                editing={tools}
                presenting={presenting}
                key={tile.id}
                onCompare={(view) => setOverlay({ kind: "compare", tile: view })}
                onOpenInStudio={onOpenInStudio}
                onRewrite={canEdit && !presenting ? rewrite : undefined}
                publication={
                  board.preset === "dashboard" ? workspace.data?.publication_version : undefined
                }
                tile={tile}
                viewport={viewport}
              />
            )}
          </BoardGrid>
        )}
      </DocumentColumn>

      <AddArtifactDialog
        board={board}
        error={edits.error}
        onAdd={(artifactId) =>
          edits.save(
            settleTiles([
              ...edits.tiles,
              {
                kind: "artifact",
                artifact_id: artifactId,
                layout: nextTileLayout(board.tiles, { w: 6, h: TILE_ROWS.standard }),
              },
            ]),
            close,
          )
        }
        onOpenChange={closeUnless}
        onPinned={(updated) => {
          close();
          edits.offerUndo(updated);
        }}
        open={overlay?.kind === "add"}
        pending={edits.pending}
      />
      <MarkdownTileDialog
        error={edits.error}
        initialText={(overlay?.kind === "text" && overlay.tile?.markdown_text) || ""}
        onOpenChange={closeUnless}
        onSubmit={submitText}
        open={overlay?.kind === "text"}
        pending={edits.pending}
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
