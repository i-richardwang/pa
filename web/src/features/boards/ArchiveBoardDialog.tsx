import type { ReactElement } from "react";
import { useArchiveBoardMutation } from "#/queries";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
  toastManager,
  toastMutationFailure,
} from "#/ui/index";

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
    <AlertDialog
      onOpenChange={(open) => !open && !archive.isPending && onClose()}
      open={board != null}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{board ? `归档看板「${board.title}」？` : "归档看板"}</AlertDialogTitle>
          <AlertDialogDescription>
            归档后它会从列表中消失，共享成员也打不开，且无法在控制台恢复。其中的视图不受影响。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose disabled={archive.isPending} render={<Button variant="tertiary" />}>
            取消
          </AlertDialogClose>
          <Button loading={archive.isPending} onClick={confirm} variant="primary-destructive">
            归档
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
