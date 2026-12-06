import { useBoardArchive } from "./use_board_archive";
import { beginBoardDraft, isBoardDraftDirty, type BoardDraftState } from "./board_draft";
import type { BoardDto, ReportDto } from "@pa/semantic";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import type { Layout } from "react-grid-layout";
import { errorText, isConflictError } from "#/lib/errors";
import { queryKeys, useUpdateBoardMutation } from "#/queries";
import { toastManager, toastMutationFailure, toastWithUndo } from "#/ui/index";
import { usePublicationConsent } from "#/ui/kit/publication_consent";
import { type BoardFilterState, normalizeBoardDefaults } from "./board_filters";
import {
  applyGridLayout,
  createReportTile,
  createTextTile,
  hasDuplicateReport,
  moveTile,
  toMutationTiles,
} from "./tile_sizing";

type UseBoardDraftParams = {
  boardId: string;
  board: BoardDto | null;
  isAdmin: boolean;
  editable: boolean;
  onEnterEdit?: () => void;
  onExitEdit?: () => void;
};

type UpdateBoardInput = Parameters<ReturnType<typeof useUpdateBoardMutation>["mutateAsync"]>[0];
export function useBoardDraft({
  boardId,
  board,
  isAdmin,
  editable,
  onEnterEdit,
  onExitEdit,
}: UseBoardDraftParams) {
  const withConsent = usePublicationConsent();
  const queryClient = useQueryClient();
  const { mutateAsync: updateBoard, isPending: saving } = useUpdateBoardMutation();
  const { archive, restore, archiving, restoring } = useBoardArchive();

  const [draft, setDraft] = useState<BoardDraftState | null>(null);
  const [baseline, setBaseline] = useState<BoardDraftState | null>(null);
  const [conflictDetected, setConflictDetected] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const draftRevision = useRef<number | null>(null);
  const editing = draft !== null && baseline !== null;
  const dirty = editing && isBoardDraftDirty(draft, baseline);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  const enterEdit = useCallback(() => {
    if (!board || board.archived_at) return;
    const initial = beginBoardDraft(board);
    draftRevision.current = board.revision;
    onEnterEdit?.();
    setConflictDetected(false);
    setSaveError(null);
    setBaseline(initial);
    setDraft(initial);
  }, [board, onEnterEdit]);

  const exitEditImmediately = useCallback(() => {
    dirtyRef.current = false;
    draftRevision.current = null;
    setDraft(null);
    setBaseline(null);
    setConflictDetected(false);
    setSaveError(null);
    onExitEdit?.();
  }, [onExitEdit]);

  const saveBoard = useCallback(
    (input: UpdateBoardInput, onSaved: () => void, failureTitle: string) => {
      setSaveError(null);
      setConflictDetected(false);
      return withConsent(
        "save",
        async (consent) => {
          await updateBoard({ ...input, publish_private_reports: consent });
          onSaved();
        },
        (reason) => {
          setConflictDetected(isConflictError(reason));
          setSaveError(errorText(reason));
          toastMutationFailure(failureTitle, reason);
        },
      );
    },
    [updateBoard, withConsent],
  );

  const handleSaveBoard = useCallback(async () => {
    const revision = draftRevision.current;
    if (!board || !draft || revision === null || saving) return;
    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      setSaveError("看板名称不能为空。");
      return;
    }
    await saveBoard(
      {
        id: board.id,
        if_revision: revision,
        name: trimmedName,
        visibility: draft.visibility,
        ...(isAdmin ? { is_official: draft.is_official } : {}),
        default_filters: normalizeBoardDefaults(draft.default_filters),
        tiles: toMutationTiles(draft.tiles),
      },
      () => {
        exitEditImmediately();
        toastManager.add({ type: "success", title: "已保存看板" });
      },
      "保存失败",
    );
  }, [board, draft, exitEditImmediately, isAdmin, saveBoard, saving]);

  const handleArchiveBoard = useCallback(async () => {
    if (board && !archiving) await archive(board);
  }, [archive, archiving, board]);

  const handleRestoreBoard = useCallback(async () => {
    if (board && !restoring) await restore(board);
  }, [board, restore, restoring]);

  const handleReloadLatest = useCallback(async () => {
    setConflictDetected(false);
    setSaveError(null);
    await queryClient.invalidateQueries({ queryKey: queryKeys.boards.detail(boardId) });
    exitEditImmediately();
    toastManager.add({ type: "info", title: "已重新载入最新版本" });
  }, [boardId, queryClient, exitEditImmediately]);

  const handleSaveCurrentFiltersAsDefault = useCallback(
    async (viewFilters: BoardFilterState, onSaved: () => void) => {
      if (!board || !editable || board.archived_at || saving) return;
      const hasOrgSelection =
        viewFilters.organizations.length > 0 || viewFilters.department_ids.length > 0;
      await saveBoard(
        {
          id: board.id,
          if_revision: board.revision,
          default_filters: normalizeBoardDefaults({
            ...viewFilters,
            org_filter_enabled:
              hasOrgSelection || board.default_filters.org_filter_enabled !== false,
          }),
        },
        () => {
          onSaved();
          toastManager.add({ type: "success", title: "已将当前筛选存为默认" });
        },
        "保存默认筛选失败",
      );
    },
    [board, editable, saving, saveBoard],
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
    saving,
    archiving,
    restoring,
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
