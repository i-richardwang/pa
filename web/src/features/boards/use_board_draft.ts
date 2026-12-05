import type { BoardDto, ReportDto } from "@pa/semantic";
import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { Layout } from "react-grid-layout";
import { errorText, isConflictError } from "#/lib/errors";
import {
  queryKeys,
  useArchiveBoardMutation,
  useRestoreBoardMutation,
  useUpdateBoardMutation,
} from "#/queries";
import { toastManager, toastMutationFailure, toastWithUndo } from "#/ui/index";
import type { BoardFilterState } from "./board_filters";
import {
  applyGridLayout,
  type BoardDraftState,
  beginBoardDraft,
  createReportTile,
  createTextTile,
  hasDuplicateReport,
  isBoardDraftDirty,
  moveTile,
  toMutationTiles,
} from "./tile_sizing";

export type UseBoardDraftParams = {
  boardId: string;
  board: BoardDto | null;
  isAdmin: boolean;
  editable: boolean;
  onEnterEdit?: () => void;
  onExitEdit?: () => void;
};

export type UseBoardDraftResult = {
  draft: BoardDraftState | null;
  editing: boolean;
  dirty: boolean;
  dirtyRef: RefObject<boolean>;
  conflictDetected: boolean;
  saveError: string | null;
  saving: boolean;
  archiving: boolean;
  restoring: boolean;
  enterEdit: () => void;
  exitEditImmediately: () => void;
  handleSaveBoard: () => Promise<void>;
  handleArchiveBoard: () => Promise<void>;
  handleRestoreBoard: () => Promise<void>;
  handleReloadLatest: () => Promise<void>;
  handleSaveCurrentFiltersAsDefault: (
    viewFilters: BoardFilterState,
    onSaved: () => void,
  ) => Promise<void>;
  handleLayoutChange: (lgLayout: Layout) => void;
  handleAddReport: (report: Pick<ReportDto, "id" | "name" | "presentation">) => void;
  handleAddText: (text: string) => void;
  handleMoveTile: (tileId: string, direction: "up" | "down") => void;
  handleChangeText: (tileId: string, nextText: string) => void;
  handleRemoveTile: (tileId: string) => void;
  updateDraftName: (name: string) => void;
  updateDraftVisibility: (visibility: BoardDto["visibility"]) => void;
  updateDraftOfficial: (isOfficial: boolean) => void;
  updateDraftOrgFilterEnabled: (enabled: boolean) => void;
  updateDraftFilters: (nextFilters: BoardFilterState) => void;
};

export function useBoardDraft({
  boardId,
  board,
  isAdmin,
  editable,
  onEnterEdit,
  onExitEdit,
}: UseBoardDraftParams): UseBoardDraftResult {
  const queryClient = useQueryClient();
  const updateBoard = useUpdateBoardMutation();
  const archiveBoard = useArchiveBoardMutation();
  const restoreBoard = useRestoreBoardMutation();

  const [draft, setDraft] = useState<BoardDraftState | null>(null);
  const [baseline, setBaseline] = useState<BoardDraftState | null>(null);
  const [conflictDetected, setConflictDetected] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const prevBoardIdRef = useRef(boardId);
  const editing = draft !== null && baseline !== null;
  const dirty = editing && isBoardDraftDirty(draft, baseline);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  useEffect(() => {
    if (prevBoardIdRef.current === boardId) return;
    prevBoardIdRef.current = boardId;
    dirtyRef.current = false;
    setDraft(null);
    setBaseline(null);
    setConflictDetected(false);
    setSaveError(null);
  }, [boardId]);

  const enterEdit = useCallback(() => {
    if (!board || board.archived_at) return;
    const initial = beginBoardDraft(board);
    onEnterEdit?.();
    setConflictDetected(false);
    setSaveError(null);
    setBaseline(initial);
    setDraft(initial);
  }, [board, onEnterEdit]);

  const exitEditImmediately = useCallback(() => {
    dirtyRef.current = false;
    setDraft(null);
    setBaseline(null);
    setConflictDetected(false);
    setSaveError(null);
    onExitEdit?.();
  }, [onExitEdit]);

  const handleSaveBoard = useCallback(async () => {
    if (!board || !draft) return;
    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      setSaveError("看板名称不能为空。");
      return;
    }
    setSaveError(null);
    setConflictDetected(false);
    try {
      const updated = await updateBoard.mutateAsync({
        id: board.id,
        if_revision: board.revision,
        name: trimmedName,
        visibility: draft.visibility,
        ...(isAdmin ? { is_official: draft.is_official } : {}),
        default_filters: {
          time: draft.default_filters.time ?? null,
          organizations: draft.default_filters.organizations ?? [],
          department_ids: draft.default_filters.department_ids ?? [],
          org_filter_enabled: draft.default_filters.org_filter_enabled !== false,
        },
        tiles: toMutationTiles(draft.tiles),
      });
      queryClient.setQueryData(queryKeys.boards.detail(updated.id), updated);
      exitEditImmediately();
      toastManager.add({ type: "success", title: "已保存看板" });
    } catch (reason) {
      if (isConflictError(reason)) {
        setConflictDetected(true);
      }
      setSaveError(errorText(reason));
      toastMutationFailure("保存失败", reason);
    }
  }, [board, draft, isAdmin, updateBoard, queryClient, exitEditImmediately]);

  const handleArchiveBoard = useCallback(async () => {
    if (!board || archiveBoard.isPending) return;
    try {
      const archived = await archiveBoard.mutateAsync({
        id: board.id,
        if_revision: board.revision,
      });
      toastWithUndo({
        title: `已归档看板「${archived.name}」`,
        undo: () =>
          restoreBoard.mutateAsync({
            id: archived.id,
            if_revision: archived.revision,
          }),
      });
    } catch (reason) {
      toastMutationFailure("归档失败", reason);
    }
  }, [board, archiveBoard, restoreBoard]);

  const handleRestoreBoard = useCallback(async () => {
    if (!board || restoreBoard.isPending) return;
    try {
      const restored = await restoreBoard.mutateAsync({
        id: board.id,
        if_revision: board.revision,
      });
      toastWithUndo({
        title: `已恢复看板「${restored.name}」`,
        undo: () =>
          archiveBoard.mutateAsync({
            id: restored.id,
            if_revision: restored.revision,
          }),
      });
    } catch (reason) {
      toastMutationFailure("恢复失败", reason);
    }
  }, [board, restoreBoard, archiveBoard]);

  const handleReloadLatest = useCallback(async () => {
    setConflictDetected(false);
    setSaveError(null);
    await queryClient.invalidateQueries({ queryKey: queryKeys.boards.detail(boardId) });
    exitEditImmediately();
    toastManager.add({ type: "info", title: "已重新载入最新版本" });
  }, [boardId, queryClient, exitEditImmediately]);

  const handleSaveCurrentFiltersAsDefault = useCallback(
    async (viewFilters: BoardFilterState, onSaved: () => void) => {
      if (!board || !editable || board.archived_at || updateBoard.isPending) return;
      setSaveError(null);
      setConflictDetected(false);
      try {
        const hasOrgSelection =
          viewFilters.organizations.length > 0 || viewFilters.department_ids.length > 0;
        const updated = await updateBoard.mutateAsync({
          id: board.id,
          if_revision: board.revision,
          default_filters: {
            time: viewFilters.time,
            organizations: viewFilters.organizations,
            department_ids: viewFilters.department_ids,
            org_filter_enabled: hasOrgSelection
              ? true
              : board.default_filters.org_filter_enabled !== false,
          },
        });
        queryClient.setQueryData(queryKeys.boards.detail(updated.id), updated);
        onSaved();
        toastManager.add({ type: "success", title: "已将当前筛选存为默认" });
      } catch (reason) {
        if (isConflictError(reason)) {
          setConflictDetected(true);
        }
        setSaveError(errorText(reason));
        toastMutationFailure("保存默认筛选失败", reason);
      }
    },
    [board, editable, updateBoard, queryClient],
  );

  const handleLayoutChange = useCallback((lgLayout: Layout) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const nextTiles = applyGridLayout(prev.tiles, lgLayout);
      return nextTiles === prev.tiles ? prev : { ...prev, tiles: nextTiles };
    });
  }, []);

  const handleAddReport = useCallback((report: Pick<ReportDto, "id" | "name" | "presentation">) => {
    setDraft((prev) => {
      if (!prev || hasDuplicateReport(prev.tiles, report.id)) return prev;
      return {
        ...prev,
        tiles: [...prev.tiles, createReportTile(report, prev.tiles)],
      };
    });
  }, []);

  const handleAddText = useCallback((text: string) => {
    setDraft((prev) =>
      prev ? { ...prev, tiles: [...prev.tiles, createTextTile(prev.tiles, text)] } : prev,
    );
  }, []);

  const handleMoveTile = useCallback((tileId: string, direction: "up" | "down") => {
    setDraft((prev) => (prev ? { ...prev, tiles: moveTile(prev.tiles, tileId, direction) } : prev));
  }, []);

  const handleChangeText = useCallback((tileId: string, nextText: string) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            tiles: prev.tiles.map((tile) =>
              tile.id === tileId && tile.type === "text" ? { ...tile, text: nextText } : tile,
            ),
          }
        : prev,
    );
  }, []);

  const handleRemoveTile = useCallback(
    (tileId: string) => {
      const removed = draft?.tiles.find((tile) => tile.id === tileId);
      if (!removed) return;
      setDraft((prev) =>
        prev ? { ...prev, tiles: prev.tiles.filter((tile) => tile.id !== tileId) } : prev,
      );
      toastWithUndo({
        title: "已从看板移除瓦片",
        undo: async () => {
          setDraft((prev) => {
            if (!prev || prev.tiles.some((tile) => tile.id === removed.id)) return prev;
            return { ...prev, tiles: [...prev.tiles, removed] };
          });
        },
      });
    },
    [draft?.tiles],
  );

  const updateDraftName = useCallback((name: string) => {
    setDraft((prev) => (prev ? { ...prev, name } : prev));
  }, []);

  const updateDraftVisibility = useCallback((visibility: BoardDto["visibility"]) => {
    setDraft((prev) => (prev ? { ...prev, visibility } : prev));
  }, []);

  const updateDraftOfficial = useCallback((isOfficial: boolean) => {
    setDraft((prev) => (prev ? { ...prev, is_official: isOfficial } : prev));
  }, []);

  const updateDraftOrgFilterEnabled = useCallback((enabled: boolean) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            default_filters: {
              ...prev.default_filters,
              org_filter_enabled: enabled,
            },
          }
        : prev,
    );
  }, []);

  const updateDraftFilters = useCallback((nextFilters: BoardFilterState) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            default_filters: {
              ...prev.default_filters,
              time: nextFilters.time,
              organizations: nextFilters.organizations,
              department_ids: nextFilters.department_ids,
              org_filter_enabled:
                nextFilters.organizations.length > 0 || nextFilters.department_ids.length > 0
                  ? true
                  : prev.default_filters.org_filter_enabled,
            },
          }
        : prev,
    );
  }, []);

  return {
    draft,
    editing,
    dirty,
    dirtyRef,
    conflictDetected,
    saveError,
    saving: updateBoard.isPending,
    archiving: archiveBoard.isPending,
    restoring: restoreBoard.isPending,
    enterEdit,
    exitEditImmediately,
    handleSaveBoard,
    handleArchiveBoard,
    handleRestoreBoard,
    handleReloadLatest,
    handleSaveCurrentFiltersAsDefault,
    handleLayoutChange,
    handleAddReport,
    handleAddText,
    handleMoveTile,
    handleChangeText,
    handleRemoveTile,
    updateDraftName,
    updateDraftVisibility,
    updateDraftOfficial,
    updateDraftOrgFilterEnabled,
    updateDraftFilters,
  };
}
