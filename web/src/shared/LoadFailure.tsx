import type { ReactElement } from "react";
import { errorText, normalizeAppError } from "#/lib/errors";
import { Button, Magpie } from "#/ui/index";

/** Whether the same request may succeed later: not while the request itself or its rights are wrong. */
export const mayPass = (error: unknown): boolean => {
  const { status } = normalizeAppError(error);
  return status >= 500 || status === 429;
};

/** Something that did not load, with a way to ask again whenever that can help. */
export function LoadFailure({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}): ReactElement | null {
  const message = errorText(error);
  if (!message) return null;
  return (
    <Magpie.Alert tone="danger" title={message} role="alert">
      {mayPass(error) ? (
        <Button onClick={retry} size="xs" variant="tertiary">
          重试
        </Button>
      ) : null}
    </Magpie.Alert>
  );
}
