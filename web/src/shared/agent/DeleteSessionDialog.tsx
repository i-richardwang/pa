import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useLayoutEffect } from "react";
import { errorText } from "#/lib/errors";
import { agentSessionsQueryOptions, useDeleteAgentSessionMutation } from "#/queries";
import { ConfirmDialog, useOverlayTarget } from "#/ui/index";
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
  const { shown: title, onClosed } = useOverlayTarget(
    sessionId ? (sessions?.find((s) => s.id === sessionId)?.title ?? "") : null,
  );
  useLayoutEffect(() => {
    if (sessionId) reset();
  }, [sessionId, reset]);
  return (
    <ConfirmDialog
      onOpenChange={(open) => !open && onClose()}
      onClosed={onClosed}
      open={sessionId !== undefined}
      busy={isPending}
      title="删除这段对话？"
      description={
        <>
          {title ? `「${title}」的` : ""}
          问答记录将永久删除，无法恢复。已存下的视图和看板不受影响。
          {error ? (
            <span className="block text-negative text-xs" role="alert">
              {errorText(error)}
            </span>
          ) : null}
        </>
      }
      confirmLabel="删除"
      onConfirm={() => {
        if (sessionId === undefined) return;
        mutate(sessionId, {
          onSuccess: () => {
            forgetSession(sessionId);
            onClose();
          },
        });
      }}
      variant="danger"
    />
  );
}
