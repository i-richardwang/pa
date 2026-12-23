import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useRef } from "react";
import { errorText } from "#/lib/errors";
import { agentSessionsQueryOptions, useDeleteAgentSessionMutation } from "#/queries";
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
  const { data: sessions } = useQuery({ ...agentSessionsQueryOptions, enabled: false });
  // Kept while the dialog leaves, by when nothing is to be deleted any more.
  const title = useRef<string>(undefined);
  if (sessionId) title.current = sessions?.find((s) => s.id === sessionId)?.title;
  const close = () => {
    reset();
    onClose();
  };
  return (
    <AlertDialog onOpenChange={(open) => !open && close()} open={sessionId !== undefined}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>删除这段对话？</AlertDialogTitle>
          <AlertDialogDescription>
            {title.current ? `「${title.current}」的` : ""}
            问答记录将永久删除，无法恢复。已存下的视图和看板不受影响。
          </AlertDialogDescription>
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
            删除
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
