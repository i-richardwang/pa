import { FileQuestionIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactElement } from "react";
import { errorText, normalizeAppError } from "#/lib/errors";
import { Button, EmptyPanel } from "#/ui/index";
import { mayPass } from "./LoadFailure";

/** Whether what was asked for is not there, or not for this reader, which look the same to them. */
export function isGone(error: unknown): boolean {
  if (!error) return false;
  const { status, diagnostics } = normalizeAppError(error);
  return status === 404 || diagnostics?.[0]?.code === "REFERENCE_UNKNOWN";
}

/** Stands in place of what the address names when it cannot be shown at all. */
export function PageFailure({
  error,
  noun,
  retry,
  leave,
}: {
  error: unknown;
  /** What the address names, in the reader's words: 这张卡片. */
  noun: string;
  retry: () => void;
  /** Where to go instead. */
  leave: { label: string; onClick: () => void };
}): ReactElement | null {
  const message = errorText(error);
  if (!message) return null;
  const gone = isGone(error);
  return (
    <div className="flex min-h-0 flex-1 flex-col" role="alert">
      <EmptyPanel
        action={
          <div className="flex flex-wrap justify-center gap-2">
            {mayPass(error) ? <Button onClick={retry}>重试</Button> : null}
            <Button onClick={leave.onClick} variant={mayPass(error) ? "tertiary" : "secondary"}>
              {leave.label}
            </Button>
          </div>
        }
        description={gone ? "它可能已被删除，或你没有查看权限。" : undefined}
        icon={gone ? <FileQuestionIcon /> : <TriangleAlertIcon />}
        text={gone ? `找不到${noun}` : message}
      />
    </div>
  );
}
