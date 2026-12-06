import type { BoardDto } from "@pa/semantic";
import { useCallback } from "react";
import { useArchiveBoardMutation, useRestoreBoardMutation } from "#/queries";
import { usePublicationConsent } from "#/ui/kit/publication_consent";
import { toastMutationFailure, toastWithUndo } from "#/ui/index";

export function useBoardArchive() {
  const withConsent = usePublicationConsent();
  const { mutateAsync: archiveBoard, isPending: archiving } = useArchiveBoardMutation();
  const { mutateAsync: restoreBoard, isPending: restoring } = useRestoreBoardMutation();

  const restore = useCallback(
    (board: BoardDto, undo = false) =>
      withConsent(
        "restore",
        async (consent) => {
          const restored = await restoreBoard({
            id: board.id,
            if_revision: board.revision,
            publish_private_reports: consent,
          });
          if (!undo) {
            toastWithUndo({
              title: `已恢复看板「${restored.name}」`,
              undo: () => archiveBoard({ id: restored.id, if_revision: restored.revision }),
            });
          }
        },
        (error) => toastMutationFailure(undo ? "撤销失败" : "恢复失败", error),
      ),
    [archiveBoard, restoreBoard, withConsent],
  );

  const archive = useCallback(
    async (board: BoardDto) => {
      try {
        const archived = await archiveBoard({ id: board.id, if_revision: board.revision });
        toastWithUndo({
          title: `已归档看板「${archived.name}」`,
          undo: () => restore(archived, true),
        });
      } catch (error) {
        toastMutationFailure("归档失败", error);
      }
    },
    [archiveBoard, restore],
  );

  return { archive, restore, archiving, restoring };
}
