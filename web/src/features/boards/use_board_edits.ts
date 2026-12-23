import type { BoardView } from "@pa/server/console-protocol";
import { useCallback, useRef } from "react";
import { errorText } from "#/lib/errors";
import { useUpdateBoardMutation } from "#/queries";
import { toastManager, toastMutationFailure, toastWithUndo } from "#/ui/index";
import { readingOrder, settleTiles, type TileInput, toTileInputs, undoTiles } from "./board_model";

/** Every change to a board's tiles: each is saved at once and can be taken back while its notice shows. */
export function useBoardEdits(board: BoardView) {
  const update = useUpdateBoardMutation();
  const undo = useUpdateBoardMutation();
  const undoNotice = useRef<string>(undefined);
  /** Counts withdrawals: a save still on its way when one happens no longer offers to be undone. */
  const withdrawals = useRef(0);
  const ordered = readingOrder(board.tiles);
  const tiles = toTileInputs(ordered);

  /**
   * Undoing restores the layout this render shows, at the revision `updated` produced: once any
   * later edit moved the board on, the server refuses it instead of overwriting that edit.
   */
  function offerUndo(updated: BoardView): void {
    const patch = { revision: updated.revision, tiles: undoTiles(ordered, updated.tiles) };
    // This save outdates the one before, which the server would no longer undo.
    if (undoNotice.current) toastManager.close(undoNotice.current);
    undoNotice.current = toastWithUndo({
      title: "已更新看板",
      undo: () => undo.mutateAsync({ id: board.id, patch }),
    });
  }
  const withdrawUndo = useCallback(() => {
    if (undoNotice.current) toastManager.close(undoNotice.current);
    undoNotice.current = undefined;
    withdrawals.current += 1;
  }, []);

  /** `onSaved` comes from a dialog, which stays open on a failure and shows it itself. */
  function save(next: TileInput[], onSaved?: () => void): void {
    const since = withdrawals.current;
    update.mutate(
      { id: board.id, patch: { revision: board.revision, tiles: next } },
      {
        onSuccess: (updated) => {
          onSaved?.();
          if (since === withdrawals.current) offerUndo(updated);
        },
        onError: onSaved ? undefined : (reason) => toastMutationFailure("保存看板失败", reason),
      },
    );
  }

  /** Drops unavailable tiles for good; the owner cannot put back a view that is no longer visible. */
  function clearUnavailable(ids: readonly string[]): void {
    const kept = settleTiles(tiles.filter((tile) => !tile.id || !ids.includes(tile.id)));
    update.mutate(
      {
        id: board.id,
        patch: { revision: board.revision, tiles: kept, clear_unavailable: [...ids] },
      },
      {
        onSuccess: () => toastManager.add({ type: "success", title: "已移出不可用的视图" }),
        onError: (reason) => toastMutationFailure("移出不可用的视图失败", reason),
      },
    );
  }

  return {
    ordered,
    tiles,
    unavailable: tiles.flatMap((tile) => (tile.kind === "retain" ? [tile.id] : [])),
    pending: update.isPending,
    error: errorText(update.error),
    resetError: update.reset,
    save,
    clearUnavailable,
    offerUndo,
    withdrawUndo,
  };
}
