import { errorText, isConflictError } from "#/lib/errors";
import { toastManager } from "#/ui/primitives/toast";

const UNDO_TIMEOUT_MS = 5000;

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
}): void {
  toastManager.add({
    type: "success",
    title,
    timeout,
    actionProps: {
      children: actionLabel,
      onClick: () => {
        void undo().catch((reason: unknown) => toastMutationFailure("撤销失败", reason));
      },
    },
  });
}

export function toastMutationFailure(title: string, reason: unknown): void {
  const message = errorText(reason);
  if (message === null) return;
  const conflict = isConflictError(reason);
  toastManager.add({
    type: "error",
    title: conflict ? "对象已被其他操作更新" : title,
    description: conflict ? "请刷新后重试。" : message,
  });
}
