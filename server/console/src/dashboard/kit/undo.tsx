import { toastManager } from "@/components/ui/toast";
import { ApiError, errorText } from "../api";

const UNDO_TIMEOUT_MS = 5000;

export function toastWithUndo({
  title,
  undo,
}: {
  title: string;
  undo: () => Promise<unknown>;
}): void {
  toastManager.add({
    type: "success",
    title,
    timeout: UNDO_TIMEOUT_MS,
    actionProps: {
      children: "撤销",
      onClick: () => {
        void undo().catch((reason: unknown) => toastMutationFailure("撤销失败", reason));
      },
    },
  });
}

export function toastMutationFailure(title: string, reason: unknown): void {
  const message = errorText(reason);
  if (message === null) return;
  const conflict = reason instanceof ApiError && reason.status === 409;
  toastManager.add({
    type: "error",
    title: conflict ? "对象已被其他操作更新" : title,
    description: conflict ? "请刷新后重试。" : message,
  });
}
