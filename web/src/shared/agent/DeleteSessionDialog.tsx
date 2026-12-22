import type { ReactElement } from "react";
import { errorText } from "#/lib/errors";
import { useDeleteAgentSessionMutation } from "#/queries";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
} from "#/ui/index";
import { useAgentCopilot } from "./copilot_context";

/** Deletes a conversation for good, stopping whatever still runs in it. */
export function DeleteSessionDialog({
  sessionId,
  onClose,
}: {
  /** The conversation to delete; the dialog is open while there is one. */
  sessionId: string | undefined;
  onClose: () => void;
}): ReactElement {
  const { forgetSession } = useAgentCopilot();
  const { mutate, isPending, error, reset } = useDeleteAgentSessionMutation();
  const close = () => {
    reset();
    onClose();
  };
  return (
    <AlertDialog onOpenChange={(open) => !open && close()} open={sessionId !== undefined}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>删除对话？</AlertDialogTitle>
          <AlertDialogDescription>对话和其中的卡片将永久删除。</AlertDialogDescription>
        </AlertDialogHeader>
        {error ? (
          <p className="px-6 text-negative text-xs" role="alert">
            {errorText(error)}
          </p>
        ) : null}
        <AlertDialogFooter>
          <Button onClick={close} variant="tertiary">
            取消
          </Button>
          <Button
            disabled={isPending}
            loading={isPending}
            onClick={() => {
              if (sessionId === undefined) return;
              mutate(sessionId, {
                onSuccess: () => {
                  forgetSession(sessionId);
                  close();
                },
              });
            }}
            variant="primary-destructive"
          >
            确认删除
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
