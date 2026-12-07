import { canEditBoard } from "./board_draft";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { type ReactElement, useCallback, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import { boardQueryOptions, catalogQueryOptions, sessionQueryOptions } from "#/queries";
import {
  Alert,
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertTitle,
  Button,
} from "#/ui/index";
import { AddTileDialog } from "./AddTileDialog";
import { BoardCanvas } from "./BoardCanvas";
import { BoardFiltersBar } from "./BoardFiltersBar";
import { BoardHeaderBar } from "./BoardHeaderBar";
import { type BoardRecordRequest, BoardRecordSheet } from "./BoardRecordSheet";
import {
  type BoardFilterState,
  type BoardSearchParams,
  boardFiltersToSearch,
  buildBoardHref,
  defaultBoardFilters,
  isFiltersMatchingDefault,
  parseListParam,
  resolveBoardFilters,
  boardOrgOverride,
} from "./board_filters";
import { type BoardDraftTile, normalizeBoardTiles } from "./tile_sizing";
import { useBoardDraft } from "./use_board_draft";

type BoardPageProps = {
  boardId: string;
  search: BoardSearchParams;
  onSearchChange: (next: BoardSearchParams) => void;
};

export function BoardPage(props: BoardPageProps): ReactElement {
  return <BoardSession key={props.boardId} {...props} />;
}

function BoardSession({ boardId, search, onSearchChange }: BoardPageProps): ReactElement {
  const boardQuery = useQuery(boardQueryOptions(boardId));
  const catalogQuery = useQuery(catalogQueryOptions);
  const sessionQuery = useQuery(sessionQueryOptions);

  const board = boardQuery.data ?? null;
  const catalog = catalogQuery.data;
  const principal = sessionQuery.data?.principal ?? null;

  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [discardDialogOpen, setDiscardDialogOpen] = useState(false);
  const [recordRequest, setRecordRequest] = useState<BoardRecordRequest | null>(null);

  const editable = Boolean(board && canEditBoard(board, principal));
  const isAdmin = principal?.role === "admin";
  const isArchived = Boolean(board?.archived_at);

  const clearRecordRequest = useCallback(() => {
    setRecordRequest(null);
  }, []);

  const closeEditDialogs = useCallback(() => {
    setAddDialogOpen(false);
    setDiscardDialogOpen(false);
  }, []);

  const boardDraft = useBoardDraft({
    boardId,
    board,
    isAdmin,
    editable,
    onEnterEdit: clearRecordRequest,
    onExitEdit: closeEditDialogs,
  });

  const {
    draft,
    editing,
    dirty,
    dirtyRef,
    exitEditImmediately,
    handleSaveBoard,
    handleArchiveBoard,
    handleRestoreBoard,
    handleReloadLatest,
    handleSaveCurrentFiltersAsDefault,
    updateDraftFilters,
  } = boardDraft;

  const blocker = useBlocker({
    shouldBlockFn: () => dirtyRef.current,
    withResolver: true,
    enableBeforeUnload: () => dirtyRef.current,
    disabled: !dirty,
  });

  const openAddDialog = useCallback(() => {
    setAddDialogOpen(true);
  }, []);

  const requestDiscardEdit = useCallback(() => {
    if (dirtyRef.current) {
      setDiscardDialogOpen(true);
      return;
    }
    exitEditImmediately();
  }, [dirtyRef, exitEditImmediately]);

  const onSaveClick = useCallback(() => {
    void handleSaveBoard();
  }, [handleSaveBoard]);

  const onArchiveClick = useCallback(() => {
    void handleArchiveBoard();
  }, [handleArchiveBoard]);

  const onRestoreClick = useCallback(() => {
    void handleRestoreBoard();
  }, [handleRestoreBoard]);

  const onReloadClick = useCallback(() => {
    void handleReloadLatest();
  }, [handleReloadLatest]);

  const viewTiles = useMemo<BoardDraftTile[]>(
    () => (board ? normalizeBoardTiles(board.tiles) : []),
    [board],
  );
  const tiles = editing && draft ? draft.tiles : viewTiles;

  const persistedReportIds = useMemo(
    () =>
      new Set(
        (board?.tiles ?? []).flatMap((tile) => (tile.type === "report" ? [tile.report_id] : [])),
      ),
    [board?.tiles],
  );

  const addedReportIds = useMemo(
    () => new Set(tiles.flatMap((tile) => (tile.type === "report" ? [tile.report_id] : []))),
    [tiles],
  );

  const viewFilters = useMemo<BoardFilterState>(() => {
    if (!board) return { time: null, organizations: [], department_ids: [] };
    return resolveBoardFilters(board.default_filters, search);
  }, [board, search]);

  const editFilters = useMemo<BoardFilterState>(() => {
    if (!draft) return { time: null, organizations: [], department_ids: [] };
    return defaultBoardFilters(draft.default_filters);
  }, [draft]);

  const activeFilters = editing ? editFilters : viewFilters;
  const activeOrgOverride = boardOrgOverride(activeFilters, board?.default_filters, {
    editing,
    explicitlyCleared:
      !editing &&
      (parseListParam(search.org)?.length === 0 || parseListParam(search.dept)?.length === 0),
  });
  const matchesDefault = board
    ? isFiltersMatchingDefault(viewFilters, board.default_filters)
    : true;

  const orgDirectoryAvailable = Boolean(
    catalog?.org_directory.organizations.length || catalog?.org_directory.departments.length,
  );
  const showOrgFilter =
    editing && draft
      ? draft.default_filters.org_filter_enabled !== false
      : Boolean(
          board &&
            (board.default_filters.org_filter_enabled !== false ||
              viewFilters.organizations.length > 0 ||
              viewFilters.department_ids.length > 0) &&
            (orgDirectoryAvailable || catalogQuery.isPending),
        );

  function handleFiltersChange(nextFilters: BoardFilterState): void {
    if (!board) return;
    if (editing) {
      updateDraftFilters(nextFilters);
      return;
    }
    onSearchChange(boardFiltersToSearch(nextFilters, board.default_filters));
  }

  const relativeBoardHref = buildBoardHref(boardId, search);
  const loadError = errorText(boardQuery.error);
  const leaveDialogOpen = blocker.status === "blocked" || discardDialogOpen;

  function handleCancelLeave(): void {
    if (blocker.status === "blocked") {
      blocker.reset();
    }
    setDiscardDialogOpen(false);
  }

  function handleConfirmLeave(): void {
    if (blocker.status === "blocked") {
      exitEditImmediately();
      blocker.proceed();
      return;
    }
    exitEditImmediately();
  }

  return (
    <>
      <div className="min-h-full flex-1 px-4 py-6 md:px-10 md:py-10">
        <div
          className={
            editing
              ? "pa-board-editing rounded-2xl bg-surface-primary p-6 md:p-10"
              : "rounded-2xl bg-surface-primary p-6 md:p-10"
          }
          data-slot="board-section"
        >
          {loadError ? (
            <Alert className="mb-6" variant="error">
              <AlertTitle>{loadError}</AlertTitle>
            </Alert>
          ) : null}

          <BoardHeaderBar
            archiving={boardDraft.archiving}
            board={board}
            conflictDetected={boardDraft.conflictDetected}
            draft={draft}
            editable={editable}
            editing={editing}
            isAdmin={isAdmin}
            isArchived={isArchived}
            onArchive={onArchiveClick}
            onEnterEdit={boardDraft.enterEdit}
            onNameChange={boardDraft.updateDraftName}
            onOfficialChange={boardDraft.updateDraftOfficial}
            onOpenAddTile={openAddDialog}
            onOrgFilterEnabledChange={boardDraft.updateDraftOrgFilterEnabled}
            onReloadLatest={onReloadClick}
            onRequestDiscard={requestDiscardEdit}
            onRestore={onRestoreClick}
            onSave={onSaveClick}
            onVisibilityChange={boardDraft.updateDraftVisibility}
            relativeBoardHref={relativeBoardHref}
            restoring={boardDraft.restoring}
            saveError={boardDraft.saveError}
            saving={boardDraft.saving}
          >
            {board && !isArchived ? (
              <BoardFiltersBar
                canSaveAsDefault={editable && !isArchived}
                catalog={catalog}
                catalogError={catalogQuery.error}
                catalogLoading={catalogQuery.isPending}
                filters={activeFilters}
                matchesDefault={matchesDefault}
                mode={editing ? "edit" : "view"}
                onChange={handleFiltersChange}
                onReset={() => onSearchChange({})}
                onSaveAsDefault={() =>
                  void handleSaveCurrentFiltersAsDefault(viewFilters, () => onSearchChange({}))
                }
                savingDefaults={boardDraft.saving}
                showOrgFilter={showOrgFilter}
              />
            ) : null}
          </BoardHeaderBar>

          {!board && !loadError ? (
            <LoadingMark className="py-24" label="正在加载看板…" />
          ) : board ? (
            <BoardCanvas
              activeOrgOverride={activeOrgOverride}
              boardId={board.id}
              boardRevision={board.revision}
              editable={editable}
              editing={editing}
              isArchived={isArchived}
              onChangeText={boardDraft.handleChangeText}
              onDrilldown={setRecordRequest}
              onEnterEdit={boardDraft.enterEdit}
              onLayoutChange={boardDraft.handleLayoutChange}
              onMoveTile={boardDraft.handleMoveTile}
              onOpenAddTile={openAddDialog}
              onRemoveTile={boardDraft.handleRemoveTile}
              persistedReportIds={persistedReportIds}
              tiles={tiles}
              timeOverride={activeFilters.time}
            />
          ) : null}
        </div>
      </div>

      <BoardRecordSheet onClose={() => setRecordRequest(null)} request={recordRequest} />

      {principal ? (
        <AddTileDialog
          addedReportIds={addedReportIds}
          onAddReport={boardDraft.handleAddReport}
          onAddText={boardDraft.handleAddText}
          onOpenChange={setAddDialogOpen}
          open={addDialogOpen}
          principal={principal}
        />
      ) : null}

      <AlertDialog
        onOpenChange={(open) => {
          if (!open) handleCancelLeave();
        }}
        open={leaveDialogOpen}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>放弃未保存的改动？</AlertDialogTitle>
            <AlertDialogDescription>
              你对这块看板的布局、标题或配置修改尚未保存，离开将丢失这些改动。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="tertiary" />}>留在此页</AlertDialogClose>
            <Button onClick={handleConfirmLeave} variant="primary-destructive">
              放弃改动
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
