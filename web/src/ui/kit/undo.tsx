import { errorText } from "#/lib/errors";
import { toastManager } from "#/ui/primitives/toast";

const UNDO_TIMEOUT_MS = 5000;

/** Offers to take a change back, and returns the notice's id so that its page can withdraw the offer. */
export function toastWithUndo({
  title,
  undo,
  actionLabel = "撤销",
  timeout = UNDO_TIMEOUT_MS,
}: {
  title: string;
  undo: () => Promise<unknown>;
  actionLabel?: string;
  timeout?: number;
}): string {
  const toast = toastManager.add({
    type: "success",
    title,
    timeout,
    actionProps: {
      children: actionLabel,
      onClick: () => {
        toastManager.close(toast);
        void undo().catch((reason: unknown) => toastMutationFailure("撤销失败", reason));
      },
    },
  });
  return toast;
}

export function toastMutationFailure(title: string, reason: unknown): void {
  const message = errorText(reason);
  if (message === null) return;
  toastManager.add({ type: "error", title, description: message });
}
