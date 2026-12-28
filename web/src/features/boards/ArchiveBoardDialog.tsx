import type { ReactElement } from "react";
import { useArchiveBoardMutation } from "#/queries";
import { Magpie, useOverlayTarget, toastManager, toastMutationFailure } from "#/ui/index";

/** Confirms before a board leaves the gallery: the console offers no way to restore it. */
export function ArchiveBoardDialog({
  board,
  onClose,
  onArchived,
}: {
  board: { id: string; title: string } | null;
  onClose: () => void;
  onArchived?: () => void;
}): ReactElement {
  const archive = useArchiveBoardMutation();
  const { shown: boardTitle, onClosed } = useOverlayTarget(board?.title);
  function confirm(): void {
    if (!board || archive.isPending) return;
    archive.mutate(board.id, {
      onSuccess: () => {
        toastManager.add({ type: "success", title: `已归档看板「${board.title}」` });
        onClose();
        onArchived?.();
      },
      onError: (error) => toastMutationFailure("归档看板失败", error),
    });
  }
  return (
    <Magpie.ConfirmDialog
      onClosed={onClosed}
      onOpenChange={(open) => !open && onClose()}
      open={board != null}
      busy={archive.isPending}
      title={boardTitle ? `归档看板「${boardTitle}」？` : "归档看板"}
      description="归档后它会从列表中消失，共享成员也打不开，且无法在控制台恢复。其中的视图不受影响。"
      confirmLabel="归档"
      onConfirm={confirm}
      variant="danger"
    />
  );
}
